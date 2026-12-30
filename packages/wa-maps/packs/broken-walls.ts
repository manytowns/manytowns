/**
 * Damage to flat blocks: parts of the front that have come down, holes in the roof and cracks. What
 * is left of a wall has pieces of its own, made from it by tools/broken_walls.py: the engine's bricks
 * on one sheet here, and a game's own walls beside theirs (tools/dropped_art.py). What is seen
 * inside, and holes and cracks, are the same for all.
 */
import { join } from "node:path";
import { REPO_ROOT } from "../src/env.ts";
import {
  BROKEN_ANY_PIECES,
  BROKEN_ANY_ROWS,
  BROKEN_COLUMNS,
  BROKEN_WALL_PIECES,
  BROKEN_WALL_ROWS,
  CRACKS,
  HEAP,
  HOLES,
} from "./broken-walls.generated.ts";
import type { BentArt } from "./bent-walls.ts";
import type { BlockFloor } from "./block-floors.ts";
import { isSlope } from "./sloped-roofs.ts";
import type { ProcessedPack } from "./types.ts";

export { HOLES };

/** A stretch of a front that has come down with the roof over it: a corner, when it is at an end. */
export interface Fall {
  /** Its first column, and how many it has. */
  col: number;
  w: number;
  /** How many tiles it goes back. The last row of the block always stands. */
  depth: number;
  /** How many rows of the wall still stand there. */
  rows: number;
}

/** A hole in the roof, in tiles from the back left of the block. `w` by `d` is one of HOLES. */
export interface RoofHole {
  col: number;
  row: number;
  w: number;
  d: number;
}

export interface Damage {
  falls?: Fall[];
  holes?: RoofHole[];
  /** Its walls have cracks. */
  cracked?: true;
}

export const MOST_FALLS = 3;
export const MOST_HOLES = 6;

interface Block {
  width: number;
  depth: number;
  roofRecipe?: string;
  damage?: Damage;
}

export type FallSide = "left" | "right" | "middle";
export const sideOf = ({ col, w }: Fall, width: number): FallSide =>
  col === 0 ? "left" : col + w === width ? "right" : "middle";

/** Why a block of so many rows can't be damaged like this, or null. */
export function damageFault(
  { width, depth, roofRecipe, damage = {} }: Block,
  wallRows: number,
): string | null {
  const { falls = [], holes = [] } = damage;
  if (isSlope(roofRecipe) && falls.length + holes.length > 0) {
    return "a block with a sloped roof has only cracks in its walls";
  }
  if (falls.length > MOST_FALLS || holes.length > MOST_HOLES) {
    return `a block has at most ${MOST_FALLS} fallen parts and ${MOST_HOLES} holes in its roof`;
  }
  const numbers = [...falls, ...holes].flatMap((one) => Object.values(one));
  if (!numbers.every(Number.isInteger)) return "damage is in whole tiles";
  for (const [i, fall] of falls.entries()) {
    const { col, w, depth: back, rows } = fall;
    if (col < 0 || w < 1 || col + w > width) return "a fallen part is wider than its front";
    if (w >= width) return "some of the front always stands";
    if (w < 2 && sideOf(fall, width) === "middle") {
      return "a fallen part in the middle of a front is at least 2 tiles wide";
    }
    if (back < 1 || back >= depth) return "the last row of a block always stands";
    if (rows < 0 || rows >= wallRows) return "a fallen part is lower than the wall";
    if (falls.some((other, j) => j < i && other.col <= col + w && col <= other.col + other.w)) {
      return "a bit of wall stands between two fallen parts";
    }
  }
  for (const { col, row, w, d } of holes) {
    if (!HOLES.some(([wide, deep]) => wide === w && deep === d)) {
      return `a hole in a roof is ${HOLES.map((size) => size.join(" by ")).join(", ")} tiles`;
    }
    if (col < 1 || row < 1 || col + w >= width || row + d >= depth) {
      return "a hole in a roof is inside its edge";
    }
  }
  return null;
}

/** Its damage without what no longer fits, after the block has another size. */
export function fittedDamage<T extends Block>(block: T, wallRows: number): T {
  const { damage, ...whole } = block;
  if (!damage) return block;
  const falls: Fall[] = [];
  const holes: RoofHole[] = [];
  const fits = (next: Damage) => !damageFault({ ...whole, damage: next } as Block, wallRows);
  for (const fall of damage.falls ?? []) {
    const made = {
      ...fall,
      depth: Math.min(fall.depth, block.depth - 1),
      rows: Math.min(fall.rows, wallRows - 1),
    };
    if (fits({ falls: [...falls, made] })) falls.push(made);
  }
  for (const hole of damage.holes ?? []) if (fits({ holes: [hole] })) holes.push(hole);
  const next: Damage = {
    ...(falls.length ? { falls } : {}),
    ...(holes.length ? { holes } : {}),
    ...(damage.cracked ? { cracked: true } : {}),
  };
  return (Object.keys(next).length ? { ...whole, damage: next } : whole) as T;
}

/** Whether so many columns of the front from this one stand, up to this many rows. */
export const standsAt = ({ damage }: Block, col: number, w: number, rows: number): boolean =>
  !(damage?.falls ?? []).some(
    (fall) => fall.rows < rows && fall.col < col + w && col < fall.col + fall.w,
  );

/** The column nearest to this one where a door of this size has its wall, or undefined. */
export function standingColumn(
  block: Block,
  col: number,
  door: { w: number; h: number },
  { min, max }: { min: number; max: number },
): number | undefined {
  return Array.from({ length: Math.max(0, max - min + 1) }, (_, i) => min + i)
    .filter((at) => standsAt(block, at, door.w, door.h))
    .sort((a, b) => Math.abs(a - col) - Math.abs(b - col))[0];
}

/** The tiles of its ground without a roof over them, on the map. Nobody can stand up there. */
export function brokenRoof(block: Block & { x: number; y: number }): { x: number; y: number }[] {
  const { falls = [], holes = [] } = block.damage ?? {};
  return [
    ...falls.map(({ col, w, depth }) => ({ col, row: block.depth - depth, w, d: depth })),
    ...holes,
  ].flatMap(({ col, row, w, d }) =>
    Array.from({ length: w * d }, (_, i) => ({
      x: block.x + col + (i % w),
      y: block.y + row + Math.floor(i / w),
    })),
  );
}

// ── Pieces ───────────────────────────────────────────────────────────────

/** One picture of a damaged tile: of its own wall, or one that goes with any. */
export type BrokenPiece = readonly ["wall" | "any", string];

/** Changes from tile to tile, always the same way. */
const turnOf = (n: number, turns: readonly number[]): number =>
  turns[((n % turns.length) + turns.length) % turns.length]!;
const alongRoom = (x: number): number => turnOf(x, [0, 1, 2, 0, 3, 1, 2, 1]);

const kindOf = (row: number, floors: readonly BlockFloor[]): "f" | "m" | "t" =>
  floors.some(({ from }) => row === from) ? "f" : floors.some(({ to }) => row === to - 1) ? "t" : "m";

/** How many steps the wall comes down in beside each end of a fallen part. */
function stepsOf({ w, rows }: Fall, side: FallSide, wallRows: number): number {
  const room = side === "middle" ? Math.floor((w - 2) / 2) : w - 1;
  return Math.max(0, Math.min(2, room, wallRows - rows - 1));
}

/**
 * What is left of the front in one column of a fallen part, over the rows that stand there: the
 * piece in each row of the wall, or "all" where the whole tile is left.
 */
export function brokenFront(
  fall: Fall,
  column: number,
  width: number,
  floors: readonly BlockFloor[],
): { row: number; piece: BrokenPiece | "all" }[] {
  const wallRows = floors.at(-1)!.to;
  const side = sideOf(fall, width);
  const steps = stepsOf(fall, side, wallRows);
  const lost = wallRows - fall.rows;
  // Counted from the wall that still stands. In the middle that is the nearer one.
  const fromRight = fall.w - 1 - column;
  const isEast = side === "right" || (side === "middle" && column <= fromRight);
  const at = isEast ? column : fromRight;
  const down = isEast ? "east" : "west";
  const edge = (row: number, name: string): BrokenPiece => [
    "wall",
    `${name} ${kindOf(row, floors)} ${down} ${(column + row) % 2}`,
  ];
  const out: { row: number; piece: BrokenPiece | "all" }[] = [];
  for (let up = 0; up < lost; up++) {
    const row = fall.rows + up;
    if (at === 0) {
      const name =
        lost - steps === 1 ? "slope" : up === lost - 1 ? "top" : up === steps ? "base" : "middle";
      out.push({ row, piece: up < steps ? "all" : edge(row, name) });
    } else if (at <= steps) {
      if (up < steps - at) out.push({ row, piece: "all" });
      else if (up === steps - at) out.push({ row, piece: edge(row, "slope") });
    } else if (up === 0) {
      out.push({ row, piece: ["wall", `stub ${kindOf(row, floors)} ${(column * 7) % 3}`] });
    }
  }
  return out;
}

/** The rubble on one tile of a fallen part. `isOuter`: past its outer end is open ground. */
export function rubble(
  fall: Fall,
  column: number,
  y: number,
  width: number,
  isOuter: boolean,
): BrokenPiece {
  const side = sideOf(fall, width);
  const down = ((y % HEAP) + HEAP) % HEAP;
  const isWest = side === "left";
  // It thins out on the outer tile, so the pattern begins there.
  const from = isWest ? column : fall.w - 1 - column;
  if (isOuter && from === 0 && side !== "middle")
    return ["wall", `rubble ${isWest ? "west" : "east"} ${down}`];
  const across = from % HEAP;
  return ["wall", `rubble all ${isWest ? across : HEAP - 1 - across} ${down}`];
}

/** Rows between two floors, as they are seen where a wall has come down. */
const FLOOR_ROWS = 4;

/** What is seen of the inside behind a fallen part, in one row of the wall that was before it. */
export function brokenInside(
  fall: Fall,
  column: number,
  row: number,
  { x, width, floors }: { x: number; width: number; floors: readonly BlockFloor[] },
): BrokenPiece[] {
  const wallRows = floors.at(-1)!.to;
  const fromTop = wallRows - 1 - row;
  const name =
    fromTop === 0
      ? "top"
      : fromTop % FLOOR_ROWS === 0 && row > fall.rows + 1
        ? "floor"
        : row === fall.rows
          ? "foot"
          : "middle";
  const side = sideOf(fall, width);
  const isEnd = side === "left" ? column === 0 : side === "right" && column === fall.w - 1;
  return [
    ["any", `inside ${name} ${alongRoom(x)}`],
    ...(isEnd
      ? [["wall", `end ${kindOf(row, floors)} ${side === "left" ? "west" : "east"} 0`] as const]
      : []),
  ];
}

/** The torn edge of the roof where it ends before a fallen part, on this side of a tile. */
export const tornRoof = (side: "south" | "west" | "east", x: number, y: number): BrokenPiece => [
  "any",
  `bite ${side} ${side === "south" ? alongRoom(x) : turnOf(y, [0, 1, 2, 3])}`,
];

export const holePiece = ({ col, row, w, d }: RoofHole, x: number, y: number): BrokenPiece => [
  "any",
  `hole ${w} ${d} ${(col + row) % 2} ${x} ${y}`,
];

/** The crack on this tile of a wall, if it has one. About one in five has. */
export function crackAt(x: number, y: number): BrokenPiece | undefined {
  let mixed = Math.imul(x * 73 + y * 179 + 11, 2654435761) >>> 0;
  mixed = Math.imul(mixed ^ (mixed >>> 15), 1540483477) >>> 0;
  const number = mixed >>> 12;
  return number % 5 === 0 ? ["any", `crack ${Math.floor(number / 5) % CRACKS}`] : undefined;
}

// ── Sheets ───────────────────────────────────────────────────────────────

const BRICKS = [
  "brick-red",
  "brick-rose",
  "brick-maroon",
  "brick-brown",
  "brick-orange",
  "brick-pale-mortar",
  "brick-tan",
  "brick-cream",
  "brick-slate",
  "brick-soot",
];
const SHEET = "city-damage";
const ROWS = BRICKS.length * BROKEN_WALL_ROWS + BROKEN_ANY_ROWS;

export const PACK_CITY_DAMAGE: ProcessedPack = {
  // Not retoned: it is made from sheets that already are.
  source: {
    image: join(REPO_ROOT, `assets/lpc-city-fronts/${SHEET}.png`),
    tileSize: 32,
    columns: BROKEN_COLUMNS,
    rows: ROWS,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: SHEET,
    image: `tilesets/${SHEET}.png`,
    imageWidth: BROKEN_COLUMNS * 32,
    imageHeight: ROWS * 32,
    tileWidth: 32,
    tileHeight: 32,
    columns: BROKEN_COLUMNS,
    tileCount: BROKEN_COLUMNS * ROWS,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [],
    copyright:
      "[LPC] Victorian Buildings by bluecarrot16 et al. (CC-BY-SA elected), rearranged, and added " +
      "to, for this game; lpc-city-fronts/CREDITS.txt ships",
  },
};

/** The pieces of one of the engine's bricks. A wall that has none of its own gets those of slate. */
export const brickDamage = (family: string): BentArt => ({
  pack: SHEET,
  row:
    Math.max(0, BRICKS.includes(family) ? BRICKS.indexOf(family) : BRICKS.indexOf("brick-slate")) *
    BROKEN_WALL_ROWS,
});

/** The sheet, column and row of a piece, for a wall with these pieces. */
export function brokenTile(
  [of, name]: BrokenPiece,
  wall: BentArt,
): { pack: string; col: number; row: number } {
  const number = (of === "wall" ? BROKEN_WALL_PIECES : BROKEN_ANY_PIECES)[name];
  if (number === undefined) throw new Error(`There is no piece "${name}" of a damaged wall.`);
  const from = of === "wall" ? wall : { pack: SHEET, row: BRICKS.length * BROKEN_WALL_ROWS };
  return {
    pack: from.pack,
    col: number % BROKEN_COLUMNS,
    row: from.row + Math.floor(number / BROKEN_COLUMNS),
  };
}
