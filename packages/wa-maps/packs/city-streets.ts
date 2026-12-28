/**
 * The ground of a modern street: asphalt with edges of its own, the sidewalk with its curb, and
 * road markings, on one sheet made by tools/build_city_art.py. For whole maps (src/plan/overlays.ts);
 * the rooms built in code keep the sheets in packs/lpc-roads.ts.
 */
import { join } from "node:path";
import { REPO_ROOT } from "../src/env.ts";
import type { WangSetDef, WangTileAnnotation } from "../src/pack.ts";
import type { ProcessedPack } from "./types.ts";

const COLUMNS = 16;
const ROWS = 8;

/** One color that ends in the open: row `row` holds a tile for each mix of corners, by the sum of
 * 1 top left, 2 top right, 4 bottom right, 8 bottom left. `fills` are more tiles for the middle. */
function ground(name: string, row: number, fills: readonly number[] = []): WangSetDef {
  const corners = (tileId: number, sum: number): WangTileAnnotation => {
    const bit = (value: number) => (sum & value ? 1 : 0);
    return { tileId, wangId: [0, bit(2), 0, bit(4), 0, bit(8), 0, bit(1)] };
  };
  return {
    name,
    type: "corner",
    colors: [name],
    tiles: [
      ...Array.from({ length: 14 }, (_, i) => corners(row * COLUMNS + i + 1, i + 1)),
      ...(fills.length ? fills : [row * COLUMNS + 15]).map((tile) => corners(tile, 15)),
    ],
  };
}

/** Lines that join, by the sides they run to: 1 north, 2 east, 4 south, 8 west. */
function line(name: string, row: number): WangSetDef {
  return {
    name,
    type: "edge",
    colors: [name],
    tiles: Array.from({ length: 15 }, (_, i): WangTileAnnotation => {
      const bit = (value: number) => ((i + 1) & value ? 1 : 0);
      return { tileId: row * COLUMNS + i + 1, wangId: [bit(1), 0, bit(2), 0, bit(4), 0, bit(8), 0] };
    }),
  };
}

const fillsOf = (row: number) => Array.from({ length: COLUMNS }, (_, i) => row * COLUMNS + i);

export const PACK_CITY_STREETS: ProcessedPack = {
  // Not retoned: it is made from sheets that already are.
  source: {
    image: join(REPO_ROOT, "assets/lpc-city-streets/city-streets.png"),
    tileSize: 32,
    columns: COLUMNS,
    rows: ROWS,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: "city-streets",
    image: "tilesets/city-streets.png",
    imageWidth: COLUMNS * 32,
    imageHeight: ROWS * 32,
    tileWidth: 32,
    tileHeight: 32,
    columns: COLUMNS,
    tileCount: COLUMNS * ROWS,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [
      ground("Asphalt_Dark", 0, fillsOf(2)),
      ground("Asphalt_Light", 1, fillsOf(3)),
      ground("Sidewalk", 4),
      line("Line_White", 5),
      line("Line_Yellow", 6),
    ],
    copyright:
      "[LPC] Streets by Baŝto and Skorpio (CC-BY-SA) and LPC Modern Streets by Faufilage (CC0), " +
      "given edges and rearranged for this game; lpc-city-streets/CREDITS.txt ships",
  },
};

/** The tile of a line that runs to these sides: the sum of 1 north, 2 east, 4 south, 8 west. */
export const markingLineTile = (color: "white" | "yellow", sides: number): number =>
  (color === "white" ? 5 : 6) * COLUMNS + sides;

/** The markings that repeat and don't join, by their place on the sheet's last row. */
const REPEATED = 7 * COLUMNS;
export const MARKING_TILES = {
  whiteDashEastWest: REPEATED,
  whiteDashNorthSouth: REPEATED + 1,
  yellowDashEastWest: REPEATED + 2,
  yellowDashNorthSouth: REPEATED + 3,
  crossingNorthSouth: REPEATED + 4,
  crossingEastWest: REPEATED + 5,
} as const;
