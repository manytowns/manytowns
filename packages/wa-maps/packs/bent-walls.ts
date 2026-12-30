/**
 * Corners of flat blocks that are cut off at an angle or rounded. The walls there are the same walls
 * with every column of pixels moved up by as much as the ground lies further back, so each has a
 * sheet with those pieces, made by tools/bent_walls.py: the engine's bricks here, and a game's own
 * walls beside their own sheets (tools/dropped_art.py).
 */
import { join } from "node:path";
import { REPO_ROOT } from "../src/env.ts";
import {
  BENT_COLUMNS,
  BENT_LEDGE_PIECES,
  BENT_LEDGE_ROWS,
  BENT_OPEN,
  BENT_REACH,
  BENT_ROOF_PIECES,
  BENT_ROOF_ROWS,
  BENT_WALL_PIECES,
  BENT_WALL_ROWS,
} from "./bent-walls.generated.ts";
import type { ProcessedPack } from "./types.ts";

/** How the corners of a flat block are, and how many tiles of each side they take. */
export interface BlockCorners {
  shape: "cut" | "round";
  size: number;
}
export const MOST_CORNER = { cut: 3, round: 4 } as const;

/** Where the pieces of one wall or one roof begin on a sheet. */
export interface BentArt {
  pack: string;
  row: number;
}

/** Column and row of a piece on its sheet. */
export const bentTile = ({ row }: BentArt, piece: number): readonly [number, number] => [
  piece % BENT_COLUMNS,
  row + Math.floor(piece / BENT_COLUMNS),
];

/** Which end of a side a corner is at, and which side. */
export type CornerPlace = readonly ["north" | "south", "west" | "east"];

/** What is seen of a roof on one tile of a corner, counted from its outer end and from the back or
 * the front: a piece, all of the tile or nothing. */
export function bentRoof(
  { shape, size }: BlockCorners,
  [end, side]: CornerPlace,
  x: number,
  y: number,
): number | "all" | "none" {
  const piece = BENT_ROOF_PIECES[`${shape} ${size} ${end} ${side} ${x} ${y}`];
  return piece ?? (isOpenCorner({ shape, size }, x, y) ? "none" : "all");
}

/** Whether people can stand on this tile of a corner. */
export const isOpenCorner = ({ shape, size }: BlockCorners, x: number, y: number): boolean =>
  BENT_OPEN[`${shape} ${size}`]!.some(([openX, openY]) => openX === x && openY === y);

/** The pieces in one column of the wall at a corner, by how many rows they are over its front. */
export function bentWall(
  { shape, size }: BlockCorners,
  side: CornerPlace[1],
  column: number,
  rows: number,
): { up: number; piece: number }[] {
  const reach = BENT_REACH[`${shape} ${size} ${column}`]!;
  const kind = (row: number) => {
    if (row < 0 || row >= rows) return "-";
    if (rows === 1) return "o";
    return row === 0 ? "f" : row === rows - 1 ? "t" : "m";
  };
  return Array.from({ length: rows + size + 1 }, (_, up) => {
    const kinds = reach.map((row) => kind(up + row)).join("");
    return { up, piece: BENT_WALL_PIECES[`${shape} ${size} ${side} ${column} ${kinds}`] };
  }).filter((one): one is { up: number; piece: number } => one.piece !== undefined);
}

/** The pieces of a ledge along the top row of such a wall, by how many rows they are over that. */
export function bentLedge(
  { shape, size }: BlockCorners,
  side: CornerPlace[1],
  column: number,
): { up: number; piece: number }[] {
  return Array.from({ length: size + 1 }, (_, up) => ({
    up,
    piece: BENT_LEDGE_PIECES[`${shape} ${size} ${side} ${column} ${up}`],
  })).filter((one): one is { up: number; piece: number } => one.piece !== undefined);
}
/** The one of a straight wall. */
export const STRAIGHT_LEDGE = 0;

/** How many columns at each end of a front turn too far aside for a door. */
export const cornerColumns = ({ shape, size }: BlockCorners): number =>
  shape === "round" && size > 2 ? size - 1 : size;

const BRICKS = [
  "red",
  "rose",
  "maroon",
  "brown",
  "orange",
  "pale-mortar",
  "tan",
  "cream",
  "slate",
  "soot",
] as const;
/** What lies on a flat roof, in the order it has on each of these sheets. */
const LAID = ["DECK_TAR", "DECK_GRAVEL", "DECK_CLAY"];
const ROOFS = BENT_WALL_ROWS + (1 + LAID.length) * BENT_ROOF_ROWS;
const ROWS = ROOFS + BENT_LEDGE_ROWS;

const sheetOf = (brick: string): string => `city-corners-${brick}`;

export const CITY_CORNER_PACKS: readonly ProcessedPack[] = BRICKS.map((brick) => ({
  // Not retoned: they are made from sheets that already are.
  source: {
    image: join(REPO_ROOT, `assets/lpc-city-fronts/${sheetOf(brick)}.png`),
    tileSize: 32,
    columns: BENT_COLUMNS,
    rows: ROWS,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: sheetOf(brick),
    image: `tilesets/${sheetOf(brick)}.png`,
    imageWidth: BENT_COLUMNS * 32,
    imageHeight: ROWS * 32,
    tileWidth: 32,
    tileHeight: 32,
    columns: BENT_COLUMNS,
    tileCount: BENT_COLUMNS * ROWS,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [],
    copyright:
      "[LPC] Victorian Buildings by bluecarrot16 et al. and [LPC] Streets by Baŝto and Skorpio " +
      "(CC-BY-SA elected), rearranged, and added to, for this game; lpc-city-fronts/CREDITS.txt ships",
  },
}));

/** The sheet of one of the engine's bricks: its walls, the edge of its roof, what lies there, and
 * its ledges. */
export function cityCorners(wall: string): {
  wall: BentArt;
  edge: BentArt;
  ledge: BentArt;
  laid: (piece: string) => BentArt;
} {
  const pack = sheetOf(wall.replace("brick-", ""));
  return {
    wall: { pack, row: 0 },
    edge: { pack, row: BENT_WALL_ROWS },
    ledge: { pack, row: ROOFS },
    laid: (piece) => ({ pack, row: BENT_WALL_ROWS + (1 + LAID.indexOf(piece)) * BENT_ROOF_ROWS }),
  };
}
