/** What the map maker asks about a damaged building, and what it makes of the answers. */
import {
  brokenRoof,
  damageFault,
  fittedDamage,
  HOLES,
  sideOf,
  standingColumn,
  type Damage,
  type Fall,
  type RoofHole,
} from "../packs/broken-walls.ts";
import { blockWallRows, type BuildingRecord } from "../packs/building-bands.ts";

export const FALLEN = {
  "": "Nothing",
  left: "Left corner",
  right: "Right corner",
  both: "Both corners",
  middle: "Middle of the front",
} as const;
export type FallenPlace = keyof typeof FALLEN;

/** One for each of HOLES. */
export const HOLE_NAMES = ["Small", "Medium", "Large", "Very large"] as const;

/** How much of each fallen part is gone: tiles along the front and back from it, and rows of wall. */
export interface FallSize {
  w: number;
  depth: number;
  down: number;
}

/** Its damage put together again. A block without any has no such field. */
function withDamage(record: BuildingRecord, change: Damage): BuildingRecord {
  const { damage: was, ...whole } = record;
  const { falls = [], holes = [], cracked } = { ...was, ...change };
  const damage: Damage = {
    ...(falls.length ? { falls } : {}),
    ...(holes.length ? { holes } : {}),
    ...(cracked ? { cracked } : {}),
  };
  return Object.keys(damage).length ? { ...whole, damage } : whole;
}

export function fallenPlace({ width, damage }: BuildingRecord): FallenPlace {
  const sides = (damage?.falls ?? []).map((fall) => sideOf(fall, width));
  if (sides.includes("left") && sides.includes("right")) return "both";
  return sides[0] ?? "";
}

/** `foot` is how high the roof is that it stands on. */
export function fallSize(record: BuildingRecord, foot = 0): FallSize {
  const [first] = record.damage?.falls ?? [];
  const rows = blockWallRows(record);
  return first
    ? { w: first.w, depth: first.depth, down: rows - Math.max(foot, first.rows) }
    : {
        w: Math.max(2, Math.round(record.width / 3)),
        depth: Math.max(1, Math.round(record.depth / 2)),
        down: rows - foot,
      };
}

/** The most each can be. A bit of the front and the last row of the block always stand. */
export function mostFallen(record: BuildingRecord, place: FallenPlace, foot = 0): FallSize {
  const { width, depth } = record;
  const w =
    place === "both" ? Math.floor((width - 1) / 2) : place === "middle" ? width - 2 : width - 1;
  return { w, depth: depth - 1, down: blockWallRows(record) - foot };
}
export const leastFallen = (place: FallenPlace): number => (place === "middle" ? 2 : 1);

/** The block with these parts of its front down, and its holes where there is still a roof. */
export function withFallen(
  record: BuildingRecord,
  place: FallenPlace,
  size: FallSize = fallSize(record),
  foot = 0,
): BuildingRecord {
  const most = mostFallen(record, place, foot);
  const w = Math.max(leastFallen(place), Math.min(size.w, most.w));
  const depth = Math.min(size.depth, most.depth);
  const rows = size.down >= most.down ? 0 : blockWallRows(record) - size.down;
  const at = (col: number): Fall => ({ col, w, depth, rows });
  const right = record.width - w;
  const falls = {
    "": [],
    left: [at(0)],
    right: [at(right)],
    both: [at(0), at(right)],
    middle: [at(Math.floor(right / 2))],
  }[place];
  // A narrow front has no room in its middle.
  const isFine = !damageFault({ ...record, damage: { falls } }, blockWallRows(record));
  const next = withDamage(record, { falls: isFine ? falls : [] });
  return withDamage(next, { holes: freeHoles(next, next.damage?.holes ?? []) });
}

export const canFall = (record: BuildingRecord, place: FallenPlace): boolean =>
  place === "" || fallenPlace(withFallen(record, place)) === place;

/** Those with a roof all round them, as long as they don't meet. */
function freeHoles(
  record: BuildingRecord,
  holes: readonly RoofHole[],
  covered: ReadonlySet<string> = new Set(),
): RoofHole[] {
  const { falls = [] } = record.damage ?? {};
  const gone = brokenRoof({ ...record, damage: { falls } });
  const taken = new Set([...covered, ...gone.map(({ x, y }) => `${x},${y}`)]);
  return holes.filter((hole) => {
    const { col, row, w, d } = hole;
    const tiles = brokenRoof({ ...record, damage: { holes: [hole] } });
    if (damageFault({ ...record, damage: { holes: [hole] } }, blockWallRows(record))) return false;
    for (let y = row - 1; y <= row + d; y++) {
      for (let x = col - 1; x <= col + w; x++) {
        if (taken.has(`${record.x + x},${record.y + y}`)) return false;
      }
    }
    for (const { x, y } of tiles) taken.add(`${x},${y}`);
    return true;
  });
}

export const holeSize = ({ damage }: BuildingRecord): number => {
  const [first] = damage?.holes ?? [];
  return first ? HOLES.findIndex(([w, d]) => w === first.w && d === first.d) : 1;
};

/**
 * The block with so many holes of a size in its roof, or as many as have room. `covered` are tiles
 * of the map another part stands on. Another `turn` puts them elsewhere.
 */
export function withHoles(
  record: BuildingRecord,
  count: number,
  size: number,
  covered: ReadonlySet<string>,
  turn = 1,
): BuildingRecord {
  const [w, d] = HOLES[size]!;
  const places: RoofHole[] = [];
  for (let row = 1; row + d < record.depth; row++) {
    for (let col = 1; col + w < record.width; col++) places.push({ col, row, w, d });
  }
  let best: RoofHole[] = [];
  // The first ones can stand in the way of the others, so it tries a few times.
  for (let trial = 0; trial < 20 && best.length < count; trial++) {
    // Shuffled, the same way for each turn.
    let seed = (turn + trial) * 7919 + 17;
    for (let i = places.length - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      const j = (seed >>> 8) % (i + 1);
      [places[i], places[j]] = [places[j]!, places[i]!];
    }
    const holes = freeHoles(record, places, covered).slice(0, count);
    if (holes.length > best.length) best = holes;
  }
  return withDamage(record, { holes: best });
}

const holesIn = ({ damage }: BuildingRecord): number => damage?.holes?.length ?? 0;
/** How many holes its roof has room for, up to three. */
export const mostHoles = (record: BuildingRecord, covered: ReadonlySet<string>): number =>
  holesIn(withHoles(record, 3, 0, covered));
/** The sizes that so many holes can have. */
export const holeSizes = (
  record: BuildingRecord,
  count: number,
  covered: ReadonlySet<string>,
): number[] =>
  [...HOLES.keys()].filter((size) => holesIn(withHoles(record, count, size, covered)) === count);

export const withCracks = (record: BuildingRecord, cracked: boolean): BuildingRecord => {
  const { cracked: _was, ...damage } = record.damage ?? {};
  const { damage: _damage, ...whole } = record;
  return withDamage({ ...whole, damage }, cracked ? { cracked: true } : {});
};

/** After a change of its size: the same corners down, and the door where the front still stands. */
export function refitted(
  record: BuildingRecord,
  was: BuildingRecord,
  door: { w: number; h: number },
  range: { min: number; max: number },
): BuildingRecord {
  const place = fallenPlace(was);
  const size = fallSize(was);
  // What was down to the ground still is, however high the wall is now.
  const down = was.damage?.falls?.[0]?.rows === 0 ? blockWallRows(record) : size.down;
  const next = fittedDamage(
    place ? withFallen(record, place, { ...size, down }) : record,
    blockWallRows(record),
  );
  if (!next.door) return next;
  const col = standingColumn(next, next.door.col, door, range);
  if (col !== undefined) return { ...next, door: { ...next.door, col } };
  const { door: _door, ...shut } = next;
  return shut;
}

/** What stands round a part of a building. */
export interface Around {
  /** The tiles of the map where a part at least as high stands. */
  covered: ReadonlySet<string>;
  /** Those where one is higher than the foot of this one's walls. */
  hidden: ReadonlySet<string>;
  /** How high the roof is that it stands on, or 0. */
  foot: number;
  /** That roof slopes, so all of its walls hold. */
  isOnSlope: boolean;
}

export function aroundOf(all: readonly BuildingRecord[], at: number): Around {
  const one = all[at]!;
  const others = all.filter((other, i) => i !== at && other.kind === "block");
  const covers = ({ x, y, width, depth }: BuildingRecord) =>
    Array.from(
      { length: width * depth },
      (_, i) => `${x + (i % width)},${y + Math.floor(i / width)}`,
    );
  const higherThan = (rows: number) =>
    new Set(others.filter((other) => blockWallRows(other) > rows).flatMap(covers));
  const isBlock = one.kind === "block";
  const rows = isBlock ? blockWallRows(one) : 0;
  const under = others.filter(
    (other) => blockWallRows(other) < rows && covers(other).includes(`${one.x},${one.y}`),
  );
  const foot = Math.max(0, ...under.map(blockWallRows));
  const isOnSlope = under.some(({ roofRecipe }) => roofRecipe !== undefined);
  return { covered: higherThan(rows - 1), hidden: higherThan(foot), foot, isOnSlope };
}

/** Whether part of what should be down still stands, because another part is on it or before it. */
export const isPropped = (record: BuildingRecord, { covered, hidden }: Around): boolean =>
  brokenRoof({ ...record, damage: { falls: record.damage?.falls ?? [] } }).some(
    ({ x, y }) =>
      covered.has(`${x},${y}`) ||
      (y === record.y + record.depth - 1 && hidden.has(`${x},${y + 1}`)),
  );
