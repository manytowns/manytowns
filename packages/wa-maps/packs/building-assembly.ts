/**
 * Buildings of more than one part. Flat blocks are worked out together from how high each tile of
 * their ground is, so those of one height share a roof, a lower one leaves the wall over it in
 * sight, and four round a yard leave it open. Any other part stands before or behind the rest, as
 * a house of its own would (packs/building-footprint.ts).
 */
import {
  BLOCK_DEPTH,
  BLOCK_WALL_ROWS,
  blockWallRows,
  minBuildingWidth,
  validateBuildingRecord,
  type BuildingRecord,
} from "./building-bands.ts";

/** Every part as a building by itself, at its own place on the map. The first comes first. */
export function assembly(record: BuildingRecord): BuildingRecord[] {
  const { parts = [], ...first } = record;
  const front = record.y + record.depth - 1;
  return [
    first,
    ...parts.map(({ dx, dy, ...part }) => ({
      ...part,
      x: record.x + dx,
      y: front + dy - part.depth + 1,
    })),
  ];
}

/** One tile that is seen of a group of flat blocks. */
export interface BlockCell {
  x: number;
  y: number;
  /** Which block it belongs to. */
  of: number;
  kind: "roof" | "wall";
  /** What has the same around it, as in ALL_AROUND (src/game-props.ts). */
  around: string;
  /** For a wall that stands on a lower roof: nobody can walk in front of it. */
  raised?: true;
}

export interface BlockGroup {
  cells: BlockCell[];
  /** The ground each block takes up, without what a higher one has of it. */
  ground: { x: number; y: number }[][];
}

const AROUND = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
] as const;

/** From whether it goes on in each of the eight directions. A corner counts only between two sides. */
const codeOf = (on: readonly boolean[]): string =>
  on
    .map((is, i) => (is && (i % 2 === 1 || (on[(i + 7) % 8] && on[(i + 1) % 8])) ? "1" : "0"))
    .join("");

/** What is seen of these blocks, once each lies over what is behind it. */
export function blockGroup(blocks: readonly BuildingRecord[]): BlockGroup {
  interface Tile {
    x: number;
    y: number;
    of: number;
    height: number;
    roof: string;
    wall: string;
  }
  const key = (x: number, y: number) => `${x},${y}`;
  const plan = new Map<string, Tile>();
  blocks.forEach((block, of) => {
    const tile = {
      of,
      height: blockWallRows(block),
      roof: block.roofFamily,
      wall: block.floors[0]!.family,
    };
    for (let y = block.y; y < block.y + block.depth; y++) {
      for (let x = block.x; x < block.x + block.width; x++) {
        const was = plan.get(key(x, y));
        if (!was || tile.height > was.height) plan.set(key(x, y), { ...tile, x, y });
      }
    }
  });
  const at = (x: number, y: number) => plan.get(key(x, y));
  const heightAt = (x: number, y: number) => at(x, y)?.height ?? 0;
  const seen = new Map<string, BlockCell>();
  // From the back to the front.
  for (const { x, y, of, height, roof, wall } of [...plan.values()].sort((a, b) => a.y - b.y)) {
    const joins = AROUND.map(([dx, dy]) => {
      const other = at(x + dx, y + dy);
      return other?.height === height && other.roof === roof;
    });
    const top = y - height;
    seen.set(key(x, top), { x, y: top, of, kind: "roof", around: codeOf(joins) });
    const low = heightAt(x, y + 1);
    if (low >= height) continue;
    /** Whether the wall beside it runs on, this many rows from its top. */
    const runsOn = (beside: number, row: number) => {
      const other = at(beside, y);
      return (
        other?.height === height && other.wall === wall && height - heightAt(beside, y + 1) > row
      );
    };
    const rows = height - low;
    for (let row = 0; row < rows; row++) {
      const [up, down] = [row > 0, row < rows - 1];
      const [west, east] = [runsOn(x - 1, row), runsOn(x + 1, row)];
      const around = codeOf([west, up, east, east, east, down, west, west]);
      const cell = { x, y: top + 1 + row, of, kind: "wall" as const, around };
      seen.set(key(x, cell.y), low > 0 ? { ...cell, raised: true } : cell);
    }
  }
  const ground = blocks.map((): { x: number; y: number }[] => []);
  for (const { x, y, of } of plan.values()) ground[of]!.push({ x, y });
  return { cells: [...seen.values()], ground };
}

/** A stretch of a block's front without a step in what it stands on. */
export interface BlockFront {
  col: number;
  w: number;
  /** How many rows over the ground its foot is seen. */
  low: number;
}

/** The stretches of one block's front that are seen, from its left end. */
export function blockFronts(
  block: BuildingRecord,
  of: number,
  cells: readonly BlockCell[],
): BlockFront[] {
  const foot = block.y + block.depth - 1;
  const lows = Array.from({ length: block.width }, (_, col) =>
    cells
      .filter((cell) => cell.of === of && cell.kind === "wall" && cell.x === block.x + col)
      .reduce((low, { y }) => Math.min(low, foot - y), Infinity),
  );
  const fronts: BlockFront[] = [];
  lows.forEach((low, col) => {
    if (low === Infinity) return;
    const last = fronts.at(-1);
    if (last?.low === low && last.col + last.w === col) last.w++;
    else fronts.push({ col, w: 1, low });
  });
  return fronts;
}

/** Which other parts stand on the roof of this one: higher blocks with all their ground on it. */
function standingOn(all: readonly BuildingRecord[], at: number): number[] {
  const under = all[at]!;
  if (under.kind !== "block") return [];
  return all.flatMap((one, i) => {
    const isOnIt =
      i !== at &&
      one.kind === "block" &&
      blockWallRows(one) > blockWallRows(under) &&
      one.x >= under.x &&
      one.y >= under.y &&
      one.x + one.width <= under.x + under.width &&
      one.y + one.depth <= under.y + under.depth;
    return isOnIt ? [i] : [];
  });
}

/** A building of these parts, each at its own place on the map. The first keeps the paved base. */
export function assembled([first, ...others]: readonly BuildingRecord[]): BuildingRecord {
  const front = first!.y + first!.depth;
  const parts = others.map(({ x, y, pad: _pad, parts: _parts, ...part }) => ({
    ...part,
    dx: x - first!.x,
    dy: y + part.depth - front,
  }));
  return { ...first!, ...(parts.length ? { parts } : {}) };
}

/** One part built another way. What stands on its roof goes up and down with it. */
export function changePart(
  record: BuildingRecord,
  at: number,
  next: BuildingRecord,
): BuildingRecord {
  const all = assembly(record);
  const rise = next.kind === "block" ? blockWallRows(next) - blockWallRows(all[at]!) : 0;
  const on = new Set(rise ? standingOn(all, at) : []);
  return assembled(
    all.map((one, i) => {
      if (i === at) return next;
      if (!on.has(i)) return one;
      const wallRows = Math.min(BLOCK_WALL_ROWS.max, blockWallRows(one) + rise);
      return { ...one, wallRows };
    }),
  );
}

/** Move one part, with what stands on its roof. The first has all the others with it. */
export function movePart(
  record: BuildingRecord,
  at: number,
  dx: number,
  dy: number,
): BuildingRecord {
  if (at === 0) return { ...record, x: record.x + dx, y: record.y + dy };
  const all = assembly(record);
  const going = new Set([at, ...standingOn(all, at)]);
  return assembled(
    all.map((one, i) => (going.has(i) ? { ...one, x: one.x + dx, y: one.y + dy } : one)),
  );
}

/** Take one part away, with what stands on its roof. The first always stays. */
export function removePart(record: BuildingRecord, at: number): BuildingRecord {
  const all = assembly(record);
  const gone = new Set([at, ...standingOn(all, at)]);
  return assembled(all.filter((_, i) => i === 0 || !gone.has(i)));
}

/** How far a new wing of a flat block comes forward, which makes the building an L. */
const WING_STEP = 2;
/** How much higher a new floor on a roof is than that roof. */
const FLOOR_ROWS = BLOCK_WALL_ROWS.usual;

/** A plain part in the look of another one, narrower, without its door or anything else on it. */
function plainPart({ kind, roofRecipe, roofFamily, floors, windows, ...from }: BuildingRecord) {
  const part: BuildingRecord = {
    kind,
    x: from.x,
    y: from.y,
    width: Math.max(minBuildingWidth(kind, roofRecipe), Math.ceil(from.width / 2)),
    depth: from.depth,
    ...(roofRecipe ? { roofRecipe } : {}),
    roofFamily,
    floors: floors.slice(0, 1),
    ...(windows ? { windows } : {}),
    ...(from.wallRows === undefined ? {} : { wallRows: from.wallRows }),
  };
  // Some shapes come only in every other width.
  if (validateBuildingRecord(part)) part.width += 1;
  return part;
}

/** The building with one more part against this one, in each place it could go, the best first. */
export function withPartBeside(record: BuildingRecord, at: number): BuildingRecord[] {
  const all = assembly(record);
  const from = all[at]!;
  const part = plainPart(from);
  const [left, right] = [from.x - part.width, from.x + from.width];
  const middle = from.x + Math.floor((from.width - part.width) / 2);
  const step = from.kind === "block" ? WING_STEP : -1;
  const before = part.kind === "block" ? part.depth : WING_STEP;
  return [
    { x: right, y: from.y + step },
    { x: left, y: from.y + step },
    { x: right, y: from.y },
    { x: left, y: from.y },
    { x: middle, y: from.y + before },
  ].map((place) => assembled([...all, { ...part, ...place }]));
}

/** The building with one more floor on the roof of this flat block, set back from its front. */
export function withFloorOnTop(record: BuildingRecord, at: number): BuildingRecord | null {
  const all = assembly(record);
  const from = all[at]!;
  const wallRows = blockWallRows(from) + FLOOR_ROWS;
  if (from.kind !== "block" || wallRows > BLOCK_WALL_ROWS.max) return null;
  const back = Math.min(WING_STEP, from.depth - BLOCK_DEPTH.min);
  const width = Math.max(minBuildingWidth("block"), from.width - 2);
  const x = from.x + Math.floor((from.width - width) / 2);
  const depth = from.depth - back;
  return assembled([...all, { ...plainPart(from), x, y: from.y, width, depth, wallRows }]);
}
