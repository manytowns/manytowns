/**
 * Sloped roofs of blocks. Blocks as high as each other that touch have one roof, which joins by
 * itself wherever the building turns a corner. It rises one tile for each tile it is away from the
 * nearest wall, so a hipped roof is seen on just the tiles a flat one would be. A gabled one is
 * open at the ends of its wings, and rises over them by half their width.
 *
 * Each roof has its pieces on a sheet of its own, made by tools/sloped_roofs.py, which also wrote
 * which piece is where: a tile is known by what is seen at a few places in and round it.
 */
import { join } from "node:path";
import { REPO_ROOT } from "../src/env.ts";
import {
  SLOPED_COLUMNS,
  SLOPED_LIKELY,
  SLOPED_PIECES,
  SLOPED_ROWS,
} from "./sloped-roofs.generated.ts";
import type { ProcessedPack } from "./types.ts";

/** How a block's roof slopes. Without it the roof is flat. */
export const SLOPES = [
  { id: "gabled", name: "Sloped, with gables" },
  { id: "hipped", name: "Sloped on every side" },
] as const;
export type Slope = (typeof SLOPES)[number]["id"];
export const isSlope = (value: unknown): value is Slope => SLOPES.some(({ id }) => id === value);

const FAMILIES = [
  "slate-mauve",
  "slate-pale",
  "cobalt",
  "green-shingle",
  "red-tile",
  "brown-shingle",
  "white-shake",
  "dark-slate",
  "maroon",
  "dark-green",
];
/** The sheet a roof is drawn from. */
export const slopedSheet = (family: string): string => `sloped-${family}`;

export const SLOPED_ROOF_PACKS: readonly ProcessedPack[] = FAMILIES.map(slopedSheet).map(
  (name) => ({
    // Not retoned: they are made from a sheet that already is.
    source: {
      image: join(REPO_ROOT, `assets/lpc-sloped-roofs/${name}.png`),
      tileSize: 32,
      columns: SLOPED_COLUMNS,
      rows: SLOPED_ROWS,
      margin: 0,
      spacing: 0,
    },
    pack: {
      name,
      image: `tilesets/${name}.png`,
      imageWidth: SLOPED_COLUMNS * 32,
      imageHeight: SLOPED_ROWS * 32,
      tileWidth: 32,
      tileHeight: 32,
      columns: SLOPED_COLUMNS,
      tileCount: SLOPED_COLUMNS * SLOPED_ROWS,
      margin: 0,
      spacing: 0,
      collides: [],
      wangSets: [],
      copyright:
        "[LPC] Roofs by bluecarrot16 et al. (CC-BY-SA elected), rearranged, and added to, for " +
        "this game; lpc-sloped-roofs/CREDITS.txt ships",
    },
  }),
);

const T = 32;
const SIDES = { south: [0, 1], north: [0, -1], west: [-1, 0], east: [1, 0] } as const;
type Side = keyof typeof SIDES;
interface Place {
  x: number;
  y: number;
}
/** The end of a wing: its side, how wide it is, and its first tile. */
export interface RoofEnd extends Place {
  side: Side;
  wide: number;
}
const keyOf = (x: number, y: number): string => `${x},${y}`;

/** The ends of the wings of this ground, where its roof can be left open: between two outer
 * corners, with a face that would close to a point. Of two at one corner, the narrower one. */
export function roofEnds(ground: readonly Place[]): RoofEnd[] {
  const cells = new Set(ground.map(({ x, y }) => keyOf(x, y)));
  const has = (x: number, y: number) => cells.has(keyOf(x, y));
  const found: RoofEnd[] = [];
  const sides = Object.keys(SIDES) as Side[];
  for (const side of sides) {
    const [dx, dy] = SIDES[side];
    const [ax, ay] = dx ? [0, 1] : [1, 0];
    for (const { x, y } of ground) {
      if (has(x + dx, y + dy) || has(x - ax, y - ay)) continue;
      let wide = 0;
      while (
        has(x + ax * wide, y + ay * wide) &&
        !has(x + ax * wide + dx, y + ay * wide + dy)
      ) {
        wide++;
      }
      const [afterX, afterY] = [x + ax * wide, y + ay * wide];
      if (has(afterX, afterY) || has(afterX + dx, afterY + dy) || has(x - ax + dx, y - ay + dy)) {
        continue;
      }
      // A gable at the front shows, so there it is enough that the face closes to a point.
      const deep = side === "south" ? Math.ceil(wide / 2) : wide;
      const isDeep = Array.from({ length: wide * deep }, (_, i) => [
        i % wide,
        Math.floor(i / wide),
      ]).every(([i, k]) => has(x + ax * i! - dx * k!, y + ay * i! - dy * k!));
      if (isDeep) found.push({ side, wide, x, y });
    }
  }
  found.sort(
    (a, b) =>
      a.wide - b.wide || sides.indexOf(a.side) - sides.indexOf(b.side) || a.x - b.x || a.y - b.y,
  );
  const taken: RoofEnd[] = [];
  const cornersOf = ({ side, wide, x, y }: RoofEnd) =>
    SIDES[side][0] ? [keyOf(x, y), keyOf(x, y + wide - 1)] : [keyOf(x, y), keyOf(x + wide - 1, y)];
  for (const end of found) {
    const meets = taken.some(
      (other) =>
        Boolean(SIDES[other.side][0]) !== Boolean(SIDES[end.side][0]) &&
        cornersOf(other).some((corner) => cornersOf(end).includes(corner)),
    );
    if (!meets) taken.push(end);
  }
  return taken;
}

/** How many rows of wall stand over the eaves in each column of a gable, from its first tile. */
export const gableRows = ({ wide }: RoofEnd): number[] =>
  Array.from({ length: wide }, (_, i) => Math.min(i + 1, wide - i));

/** One tile that shows some of a roof. */
export interface SlopedTile extends Place {
  piece: number;
  /** Whether it hides whatever is behind it. */
  isFull: boolean;
  /** The row of the ground under the nearest of what is seen there. */
  under: number;
}

// What is seen at a place, as in tools/sloped_roofs.py.
const NOTHING = 0;
const SOUTH = 1;
const WEST = 2;
const EAST = 3;
const WALL = 4;

/** The numbers after their keys, as the tool writes them: eight digits, then three. */
function readTable(text: string): ReadonlyMap<number, number> {
  const table = new Map<number, number>();
  for (let at = 0; at < text.length; at += 11) {
    const piece = parseInt(text.slice(at + 8, at + 11), 16);
    table.set(parseInt(text.slice(at, at + 8), 16), piece === 0xfff ? -1 : piece);
  }
  return table;
}
const PIECES = readTable(SLOPED_PIECES);
const LIKELY = readTable(SLOPED_LIKELY);

/** The roof over this ground, with walls of so many rows under it and open at these ends. */
export function slopedRoof(
  ground: readonly Place[],
  wallRows: number,
  open: readonly RoofEnd[],
): SlopedTile[] {
  if (!ground.length) return [];
  const wall = wallRows * T;
  // A roof with an open end is as high there as if it went on.
  const over = new Set(ground.map(({ x, y }) => keyOf(x, y)));
  for (const { side, wide, x, y } of open) {
    const [dx, dy] = SIDES[side];
    for (let k = 1; k < wide + 2; k++) {
      for (let i = 0; i < wide; i++) {
        over.add(dx ? keyOf(x + dx * k, y + i) : keyOf(x + i, y + dy * k));
      }
    }
  }
  /** The nearest tiles without a roof, for each tile that has one. */
  const near = new Map<string, Place[]>();
  const nearestTo = (tileX: number, tileY: number): Place[] => {
    const key = keyOf(tileX, tileY);
    const known = near.get(key);
    if (known) return known;
    const outside = (far: number) =>
      Array.from({ length: (2 * far + 1) ** 2 }, (_, i) => ({
        x: tileX - far + (i % (2 * far + 1)),
        y: tileY - far + Math.floor(i / (2 * far + 1)),
      })).filter(({ x, y }) => !over.has(keyOf(x, y)));
    let far = 0;
    while (!outside(far).length) far++;
    const made = outside(far + 1);
    near.set(key, made);
    return made;
  };
  /** How many pixels it is from here to the nearest wall, which is how high the roof is. */
  const heightAt = (x: number, y: number): number =>
    nearestTo(Math.floor(x / T), Math.floor(y / T)).reduce(
      (least, tile) =>
        Math.min(
          least,
          Math.max(
            x - tile.x * T - T + 1,
            tile.x * T - x,
            y - tile.y * T - T + 1,
            tile.y * T - y,
            0,
          ),
        ),
      Infinity,
    );
  const rowAt = (x: number, y: number) => y - heightAt(x, y) - wall;

  /** The ground in each column, in runs from front to back. */
  const runs = new Map<number, { back: number; front: number }[]>();
  for (const { x, y } of [...ground].sort((a, b) => b.y - a.y)) {
    const column = runs.get(x) ?? [];
    const last = column.at(-1);
    if (last?.back === y + 1) last.back = y;
    else column.push({ back: y, front: y });
    runs.set(x, column);
  }
  const seenAt = (x: number, row: number): { what: number; under: number } => {
    for (const { back, front } of runs.get(Math.floor(x / T)) ?? []) {
      const foot = front * T + T - 1;
      if (row > foot) break;
      if (row > rowAt(x, foot)) return { what: WALL, under: front };
      let low = back * T;
      if (row < rowAt(x, low)) continue;
      let high = foot + 1;
      while (high - low > 1) {
        const middle = (low + high) >> 1;
        if (rowAt(x, middle) <= row) low = middle;
        else high = middle;
      }
      const height = heightAt(x, low);
      const what =
        heightAt(x, low + 1) < height
          ? SOUTH
          : heightAt(x - 1, low) < height
            ? WEST
            : heightAt(x + 1, low) < height
              ? EAST
              : SOUTH;
      return { what, under: Math.floor(low / T) };
    }
    return { what: NOTHING, under: -Infinity };
  };

  const rows = ground.map(({ y }) => y);
  const rise = Math.max(0, ...open.map(({ wide }) => Math.ceil(wide / 2)));
  const first = Math.min(...rows) - wallRows - rise;
  const last = Math.max(...rows) - wallRows + 1;
  const tiles: SlopedTile[] = [];
  for (const x of runs.keys()) {
    for (let y = first; y <= last; y++) {
      const tile = tileOf(seenAt, x, y);
      if (tile) tiles.push(tile);
    }
  }
  return tiles;
}

/** The piece on one tile of the screen. The places it looks at are those of `key_of` in the tool. */
function tileOf(
  seenAt: (x: number, row: number) => { what: number; under: number },
  tileX: number,
  tileY: number,
): SlopedTile | undefined {
  let [whole, inside] = [0x811c9dc5, 0x811c9dc5];
  let nearest = -Infinity;
  let isFull = true;
  for (let x = -2; x < T + 4; x += 4) {
    let isUnder = false;
    for (let y = -11; y < T + 4; y += 4) {
      const { what: found, under } = seenAt(tileX * T + x, tileY * T + y);
      const isRoof = found >= SOUTH && found <= EAST;
      isUnder ||= isRoof;
      const what = isRoof ? found : isUnder ? WALL : NOTHING;
      const isAcross = x >= 0 && x < T;
      if (isRoof && isAcross && y < T) nearest = Math.max(nearest, under);
      whole = Math.imul(whole ^ what, 0x01000193);
      if (!isAcross || y < 0 || y >= T) continue;
      inside = Math.imul(inside ^ what, 0x01000193);
      isFull &&= isRoof;
    }
  }
  if (nearest === -Infinity) return undefined;
  const piece = PIECES.get(whole >>> 0) ?? LIKELY.get(inside >>> 0) ?? -1;
  return piece < 0 ? undefined : { x: tileX, y: tileY, piece, isFull, under: nearest };
}
