/**
 * Four ruined city buildings, each drawn as one picture by tools/build_ruined_shops.py from the
 * parts of Ranitaya Studios' "City Essential" pack. For whole maps, like the wrecks: compiled into
 * the map's tiles and not in the editor's prop collection.
 */
import { join } from "node:path";
import type { Prefab } from "../src/builder.ts";
import { REPO_ROOT } from "../src/env.ts";
import type { ProcessedPack } from "./types.ts";

const COLUMNS = 24;
const ROWS = 8;

// Not retoned: the tool has already brought it to the game's palette.
export const PACK_RUINED_SHOPS: ProcessedPack = {
  source: {
    image: join(REPO_ROOT, "assets/ranitaya-city-shops/ruined-shops.png"),
    tileSize: 32,
    columns: COLUMNS,
    rows: ROWS,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: "ruined-shops",
    image: "tilesets/ruined-shops.png",
    imageWidth: COLUMNS * 32,
    imageHeight: ROWS * 32,
    tileWidth: 32,
    tileHeight: 32,
    columns: COLUMNS,
    tileCount: COLUMNS * ROWS,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [],
    copyright:
      "50+ City Essential Assets Pack by Ranitaya Studios (CC BY 4.0, " +
      "https://ranitaya-studios.itch.io/ranitayas-city-essential), rebuilt larger and ruined for this game",
  },
};

/** Where a building's picture is, and where its door is, counted from its left edge. */
interface Shop {
  x: number;
  w: number;
  h: number;
  wallRows: number;
  door: { x: number; w: number };
}
const SHOPS = {
  RUINED_DINER: { x: 0, w: 6, h: 8, wallRows: 5, door: { x: 4, w: 2 } },
  RUINED_CORNER_STORE: { x: 6, w: 5, h: 8, wallRows: 5, door: { x: 2, w: 1 } },
  RUINED_BAKERY: { x: 11, w: 4, h: 8, wallRows: 5, door: { x: 0, w: 2 } },
  RUINED_HALL: { x: 15, w: 9, h: 7, wallRows: 4, door: { x: 3, w: 1 } },
} as const satisfies Record<string, Shop>;

/** Every one a map can have, in the order the map editor's shelf shows them. */
export const RUINED_SHOPS: Readonly<Record<string, Prefab>> = Object.fromEntries(
  Object.entries(SHOPS).map(([name, { x, w, h, wallRows }]) => [
    name,
    {
      pack: PACK_RUINED_SHOPS.pack.name,
      x,
      y: ROWS - h,
      w,
      h,
      footprintRows: wallRows,
      footprint: { x: 0, w },
      class: "structure",
    } satisfies Prefab,
  ]),
);

/** How each stands on the ground (src/plan/fronts.ts). */
export const RUINED_SHOP_FRONTS: Readonly<Record<string, Pick<Shop, "wallRows" | "door">>> = SHOPS;
