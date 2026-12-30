/**
 * Buildings of more than one part. Flat blocks are worked out together from how high each tile of
 * their ground is, so those of one height share a roof, a lower one leaves the wall over it in
 * sight, and four round a yard leave it open. Any other part stands before or behind the rest, as
 * a house of its own would (packs/building-footprint.ts).
 */
import { gameTops, gameWalls } from "../src/game-props.ts";
import { blockFloors, raisedFloors, type BlockFloor } from "./block-floors.ts";
import { bentLedge, bentRoof, bentWall, cityCorners, isOpenCorner, type BentArt, type CornerPlace } from "./bent-walls.ts";
import {
  brickDamage,
  brokenFront,
  brokenInside,
  crackAt,
  fittedDamage,
  holePiece,
  rubble,
  tornRoof,
  type BrokenPiece,
  type Fall,
} from "./broken-walls.ts";
import {
  BLOCK_DEPTH,
  BLOCK_WALL_ROWS,
  blockWallRows,
  FLAT_ROOF_FAMILIES,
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
  /** Which wall of its block it is, from the ground up (packs/block-floors.ts). */
  floor?: number;
  /** A ledge goes over it. At a corner that isn't square it is the ledge: `bent` is its piece. */
  ledge?: true;
  /** For a wall that stands on a lower roof: nobody can walk in front of it. */
  raised?: true;
  /** At a corner that is cut off or round: which piece it is (packs/bent-walls.ts). It doesn't fill
   * its tile, so what is behind it has a cell there too, earlier in the list. */
  bent?: number;
  /** Something behind it is over whoever walks by, and is anchored on this row: it goes over that. */
  over?: number;
  /** Damaged there: these pieces go over it, the first below the others (packs/broken-walls.ts). */
  broken?: BrokenPiece[];
  /** Nothing is left there but those pieces. */
  gone?: true;
  /** A crack in the wall. */
  crack?: BrokenPiece;
}

export interface BlockGroup {
  cells: BlockCell[];
  /** The ground each block takes up, without what a higher one has of it. */
  ground: { x: number; y: number }[][];
  /** Tiles before the corners where people can stand, though a bit of wall is seen there. */
  open: { x: number; y: number }[];
}

/** Roof on all sides. */
const ALL_ROUND = "11111111";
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

/** What walls beside each other have to share to be one wall. */
const wallOf = ({ floors, ledges }: BuildingRecord): string => JSON.stringify([floors, ledges]);

/** Whether there are pieces for its corners. A game's own walls may be older than those. */
export function canBend(block: BuildingRecord): boolean {
  const walls = block.floors.map(({ family }) => gameWalls()[family]);
  const own = [...walls, gameTops()[block.roofFamily]];
  return own.every((art) => !art || art.bent !== undefined);
}

/** The brick whose stone goes round the roof and along the ledges of this wall. */
export const stoneOf = (family: string): string =>
  Object.hasOwn(gameWalls(), family) ? "brick-slate" : family;

/** What the corners of such a block are drawn from: its wall, its roof, and the edge that goes over
 * one of the engine's roofs. */
export function cornerArt({ floors, roofFamily }: BuildingRecord): {
  /** One for each of its floors. */
  walls: BentArt[];
  ledges: BentArt[];
  top: BentArt;
  edge?: BentArt;
} {
  const walls = floors.map(({ family }) => gameWalls()[family]?.bent ?? cityCorners(family).wall);
  const top = gameTops()[roofFamily]?.bent;
  const city = cityCorners(stoneOf(floors.at(-1)!.family));
  const flat = FLAT_ROOF_FAMILIES.find(({ id }) => id === roofFamily);
  return {
    walls,
    ledges: floors.map(({ family }) => cityCorners(stoneOf(family)).ledge),
    ...(top ? { top } : { top: city.laid(flat!.piece), edge: city.edge }),
  };
}

/** What is left of each of a damaged block's walls is drawn from these. */
export const damageArt = ({ floors }: BuildingRecord): BentArt[] =>
  floors.map(({ family }) => gameWalls()[family]?.broken ?? brickDamage(family));

/** Which of its walls a block has in this row, if there is more than one. */
const floorAt = (floors: readonly BlockFloor[], row: number): { floor?: number } =>
  floors.length > 1 ? { floor: floors.findIndex(({ to }) => row < to) } : {};

const CORNERS: readonly CornerPlace[] = [
  ["north", "west"],
  ["north", "east"],
  ["south", "west"],
  ["south", "east"],
];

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
      wall: wallOf(block),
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

  interface Fallen {
    fall: Fall;
    /** Its column in that, and how high the foot of the wall is. */
    col: number;
    low: number;
    /** The tile before that. */
    was: Tile;
  }
  /** The ground where a block has come down, which is as low now as what still stands of it. */
  const fallen = new Map<string, Fallen>();
  blocks.forEach((block, of) => {
    for (const fall of block.damage?.falls ?? []) {
      const last = block.y + block.depth - 1;
      const tiles = Array.from({ length: fall.w * fall.depth }, (_, i) => ({
        col: i % fall.w,
        x: block.x + fall.col + (i % fall.w),
        y: last - Math.floor(i / fall.w),
      }));
      // What it stands on: the ground, or the roof of a lower one.
      const lowAt = (x: number, y: number) =>
        blocks.reduce((low, other, i) => {
          const isUnder =
            i !== of &&
            x >= other.x &&
            y >= other.y &&
            x < other.x + other.width &&
            y < other.y + other.depth;
          return isUnder ? Math.max(low, blockWallRows(other)) : low;
        }, 0);
      const low = lowAt(tiles[0]!.x, last);
      const rows = Math.max(low, fall.rows);
      // Only where nothing stands on it or before it, and its own roof goes on behind.
      const isFree =
        rows < blockWallRows(block) &&
        tiles.every(
          ({ x, y }) =>
            at(x, y)?.of === of &&
            lowAt(x, y) === low &&
            (y < last || heightAt(x, y + 1) === low) &&
            at(x, last - fall.depth)?.of === of,
        );
      if (!isFree) continue;
      for (const { x, y, col } of tiles) fallen.set(key(x, y), { fall: { ...fall, rows }, low, col, was: at(x, y)! });
    }
  });
  for (const [where, { fall, was }] of fallen) plan.set(where, { ...was, height: fall.rows });
  /** As it was before anything came down: what still stands has no new edges there. */
  const wasAt = (x: number, y: number) => fallen.get(key(x, y))?.was ?? at(x, y);

  /** The tiles of the corners that aren't square, counted from their outer ends. */
  const bends = new Map<string, { place: CornerPlace; x: number; y: number }>();
  /** The lower roof under such blocks: it is seen past their corners, and has no edge round them. */
  const under = new Map<string, Tile>();
  blocks.forEach((block, of) => {
    const { corners } = block;
    if (!corners || !canBend(block)) return;
    const height = blockWallRows(block);
    const last = [block.x + block.width - 1, block.y + block.depth - 1] as const;
    const below = (x: number, y: number): Tile | undefined => {
      const others = blocks.flatMap((other, i) =>
        i !== of &&
        x >= other.x &&
        y >= other.y &&
        x < other.x + other.width &&
        y < other.y + other.depth
          ? [{ other, i }]
          : [],
      );
      const highest = others.sort((a, b) => blockWallRows(b.other) - blockWallRows(a.other))[0];
      if (!highest) return undefined;
      const { other, i } = highest;
      const [roof, wall] = [other.roofFamily, wallOf(other)];
      return { x, y, of: i, height: blockWallRows(other), roof, wall };
    };
    let isBent = false;
    for (const place of CORNERS) {
      const tileAt = (x: number, y: number) =>
        [
          place[1] === "west" ? block.x + x : last[0] - x,
          place[0] === "north" ? block.y + y : last[1] - y,
        ] as const;
      const run = Array.from({ length: corners.size }, (_, i) => i);
      const tiles = run.flatMap((y) => run.map((x) => ({ x, y })));
      const beside = [-1, ...run].flatMap((i) => [tileAt(i, -1), tileAt(-1, i)]);
      const lows = [
        ...beside.map(([x, y]) => heightAt(x, y)),
        ...tiles.map(({ x, y }) => below(...tileAt(x, y))?.height ?? 0),
      ];
      const isFree =
        tiles.every(({ x, y }) => at(...tileAt(x, y))?.of === of) &&
        !tiles.some(({ x, y }) => {
          const [mapX, mapY] = tileAt(x, y);
          return [[0, 0], ...AROUND].some(([dx, dy]) => fallen.has(key(mapX + dx!, mapY + dy!)));
        }) &&
        // It stands alone, or all of it on one roof.
        lows.every((low) => low === lows[0] && low < height);
      if (!isFree) continue;
      isBent = true;
      for (const { x, y } of tiles) bends.set(key(...tileAt(x, y)), { place, x, y });
    }
    if (!isBent) return;
    for (const { x, y, of: owner } of plan.values()) {
      const lower = owner === of ? below(x, y) : undefined;
      if (lower) under.set(key(x, y), lower);
    }
  });

  const seen = new Map<string, BlockCell[]>();
  const fill = (cell: BlockCell) => seen.set(key(cell.x, cell.y), [cell]);
  const rowOf = (of: number) => blocks[of]!.y + blocks[of]!.depth - 1;
  /** Put a piece that doesn't fill its tile over what is there. */
  const lay = (cell: BlockCell) => {
    const behind = seen.get(key(cell.x, cell.y)) ?? [];
    const others = behind.filter(
      (one) => (one.of !== cell.of || cell.raised) && (one.kind === "roof" || one.raised),
    );
    const over = Math.max(rowOf(cell.of), ...others.map((one) => one.over ?? rowOf(one.of)));
    seen.set(key(cell.x, cell.y), [...behind, { ...cell, ...(others.length ? { over } : {}) }]);
  };
  const joinsOf = ({ x, y, height, roof }: Tile) =>
    codeOf(
      AROUND.map(([dx, dy]) =>
        [wasAt(x + dx, y + dy), under.get(key(x + dx, y + dy))].some(
          (other) => other?.height === height && other.roof === roof,
        ),
      ),
    );
  /** Rubble where a part of a block has come down, and what is left of the front before it. */
  const fallenCells = ({ x, y, of, wall }: Tile, { fall, col, low, was }: Fallen) => {
    const { x: left, width, depth, y: back, ledges } = blocks[of]!;
    const floors = blockFloors(blocks[of]!, was.height);
    const isLow = fall.rows === 0;
    const beside = fall.col === 0 ? left - 1 : left + width;
    const heap = rubble(fall, col, y, width, isLow && heightAt(beside, y) === 0);
    const kind = isLow ? ("wall" as const) : ("roof" as const);
    const lies = { ...floorAt(floors, fall.rows), broken: [heap], gone: true as const };
    fill({ x, y: y - fall.rows, of, kind, around: "", ...lies });
    if (y < back + depth - 1) return;
    const raised = low > 0 ? { raised: true as const } : {};
    const whole = (row: number) => {
      const joins = (other: Tile | undefined) =>
        other?.height === was.height && other.wall === wall;
      const [west, east] = [joins(wasAt(x - 1, y)), joins(wasAt(x + 1, y))];
      const { from, to } = floors.find((one) => row < one.to)!;
      const [up, down] = [row < to - 1, row > Math.max(from, low)];
      const around = codeOf([west, up, east, east, east, down, west, west]);
      const ledge = ledges && !up && to < was.height ? { ledge: true as const } : {};
      const cell = { x, y: y - row, of, kind: "wall" as const, around };
      fill({ ...cell, ...floorAt(floors, row), ...ledge, ...raised });
    };
    for (let row = low; row < fall.rows; row++) whole(row);
    for (const { row, piece } of brokenFront(fall, col, width, floors)) {
      if (piece === "all") {
        whole(row);
        continue;
      }
      const behind = seen.get(key(x, y - row)) ?? [];
      const cell = { x, y: y - row, of, kind: "wall" as const, around: "", broken: [piece] };
      const isOver = behind.some((one) => one.kind === "roof" || one.raised);
      seen.set(key(x, y - row), [
        ...behind,
        {
          ...cell,
          ...floorAt(floors, row),
          gone: true,
          ...(isOver ? { raised: true } : {}),
          ...(behind.length ? { over: rowOf(of) } : {}),
        },
      ]);
    }
  };
  // From the back to the front.
  for (const tile of [...plan.values()].sort((a, b) => a.y - b.y)) {
    const { x, y, of, height, wall } = tile;
    const down = fallen.get(key(x, y));
    if (down) {
      fallenCells(tile, down);
      continue;
    }
    const lower = under.get(key(x, y));
    if (lower) {
      fill({ x, y: y - lower.height, of: lower.of, kind: "roof", around: joinsOf(lower) });
    }
    const top = y - height;
    const bend = bends.get(key(x, y));
    const { corners } = blocks[of]!;
    const roofCell = { x, y: top, of, kind: "roof" as const, around: joinsOf(tile) };
    const piece = bend ? bentRoof(corners!, bend.place, bend.x, bend.y) : "all";
    if (piece === "all") {
      const torn = (["south", "west", "east"] as const).filter((side) => {
        const [dx, dy] = { south: [0, 1], west: [-1, 0], east: [1, 0] }[side] as [number, number];
        return fallen.get(key(x + dx, y + dy))?.was.of === of;
      });
      // On the west of what has come down is the east side of what stands.
      const broken = torn.map((side) => tornRoof(side, x, y));
      fill({ ...roofCell, ...(broken.length ? { broken } : {}) });
    } else if (piece !== "none") lay({ ...roofCell, bent: piece });
    const low = heightAt(x, y + 1);
    if (low >= height) continue;
    /** Whether the wall beside it runs on, this many rows from its top. */
    const runsOn = (beside: number, row: number) => {
      const other = wasAt(beside, y);
      return (
        other?.height === height && other.wall === wall && height - heightAt(beside, y + 1) > row
      );
    };
    const raised = low > 0 ? { raised: true as const } : {};
    const floors = blockFloors(blocks[of]!, height);
    const before = fallen.get(key(x, y + 1));
    if (!bend && before?.was.of === of) {
      const { width } = blocks[of]!;
      for (let row = low; row < height; row++) {
        const broken = brokenInside(before.fall, before.col, row, { x, width, floors });
        const cell = { x, y: y - row, of, kind: "wall" as const, around: "", broken };
        fill({ ...cell, ...floorAt(floors, row), gone: true, ...raised });
      }
      continue;
    }
    floors.forEach(({ from, to }, floor) => {
      if (to <= low) return;
      const foot = Math.max(from, low);
      const isLedge = blocks[of]!.ledges && floor < floors.length - 1;
      const part = { x, of, kind: "wall" as const, ...raised, ...(floors.length > 1 ? { floor } : {}) };
      if (bend) {
        const side = bend.place[1];
        for (const { up, piece } of bentWall(corners!, side, bend.x, to - foot)) {
          lay({ ...part, y: y - foot - up, around: "", bent: piece });
        }
        for (const { up, piece } of isLedge ? bentLedge(corners!, side, bend.x) : []) {
          lay({ ...part, y: y - to + 1 - up, around: "", bent: piece, ledge: true });
        }
        return;
      }
      for (let at = foot; at < to; at++) {
        const row = height - 1 - at;
        const [up, down] = [at < to - 1, at > foot];
        const [west, east] = [runsOn(x - 1, row), runsOn(x + 1, row)];
        const around = codeOf([west, up, east, east, east, down, west, west]);
        const ledge = isLedge && !up ? { ledge: true as const } : {};
        fill({ ...part, y: y - at, around, ...ledge });
      }
    });
  }
  damageRoofsAndWalls(blocks, seen);
  const ground = blocks.map((): { x: number; y: number }[] => []);
  const open: BlockGroup["open"] = [];
  for (const { x, y, of } of plan.values()) {
    const bend = bends.get(key(x, y));
    const isOpen = bend && isOpenCorner(blocks[of]!.corners!, bend.x, bend.y);
    const lower = under.get(key(x, y));
    if (!isOpen) ground[of]!.push({ x, y });
    else if (lower) ground[lower.of]!.push({ x, y });
    else if (bend.place[0] === "south") open.push({ x, y });
  }
  return { cells: [...seen.values()].flat(), ground, open };
}

/** Holes in the roofs, where all of one is seen, and cracks in the walls. */
function damageRoofsAndWalls(
  blocks: readonly BuildingRecord[],
  seen: ReadonlyMap<string, BlockCell[]>,
): void {
  blocks.forEach(({ x, y, damage }, of) => {
    if (!damage) return;
    const top = y - blockWallRows(blocks[of]!);
    for (const hole of damage.holes ?? []) {
      const tiles = Array.from({ length: hole.w * hole.d }, (_, i) => {
        const [col, row] = [i % hole.w, Math.floor(i / hole.w)];
        const cells = seen.get(`${x + hole.col + col},${top + hole.row + row}`) ?? [];
        return { cells, piece: holePiece(hole, col, row) };
      });
      const isFree = tiles.every(
        ({ cells: [cell, more] }) =>
          !more && cell?.of === of && cell.around === ALL_ROUND && !cell.broken,
      );
      if (!isFree) continue;
      for (const { cells, piece } of tiles) cells[0]!.broken = [piece];
    }
    if (!damage.cracked) return;
    for (const [cell, more] of seen.values()) {
      if (more || cell?.of !== of || cell.kind !== "wall" || cell.broken || cell.bent !== undefined || cell.ledge)
        continue;
      if (cell.around[3] !== "1" || cell.around[7] !== "1") continue;
      const crack = crackAt(cell.x - x, cell.y - y);
      if (crack) cell.crack = crack;
    }
  });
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
  const keyOf = ({ x, y }: BlockCell) => `${x},${y}`;
  // The round corner of something nearer may hide part of a tile. What lies over it comes later.
  const nearest = new Map(cells.map((cell) => [keyOf(cell), cell.of]));
  const lows = Array.from({ length: block.width }, (_, col) => {
    const walls = cells.filter(
      (cell) =>
        cell.of === of &&
        cell.kind === "wall" &&
        cell.bent === undefined &&
        !cell.gone &&
        cell.x === block.x + col,
    );
    const clear = walls.filter((cell) => nearest.get(keyOf(cell)) === of);
    const low = Math.min(...clear.map(({ y }) => foot - y));
    const above = walls.filter(({ y }) => foot - y >= low);
    return above.length === clear.length ? low : Infinity;
  });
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
      const higher = { ...one, wallRows, floors: raisedFloors(one, rise, wallRows) };
      return fittedDamage(higher, wallRows);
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

/** The building with the walls and the roof of one flat part on all its flat parts. */
export function withLookOf(record: BuildingRecord, at: number): BuildingRecord {
  const all = assembly(record);
  const { floors, roofFamily, kind } = all[at]!;
  if (kind !== "block") return record;
  return assembled(
    all.map((one) => {
      if (one.kind !== "block") return one;
      const isAlike = one.floors.length === floors.length;
      const families = one.floors.map((floor, i) => ({
        ...floor,
        family: floors.at(isAlike ? i : -1)!.family,
      }));
      return { ...one, roofFamily, floors: families };
    }),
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
    // It goes on with the wall at the top.
    floors: [{ family: floors.at(kind === "block" ? -1 : 0)!.family }],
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
