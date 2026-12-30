/**
 * What a building on a modern street has beside the brick walls: shop windows with the lights on, a
 * flat roof's raised edge, iron balconies and fire escapes, and the loose pieces of both. One sheet,
 * made by tools/build_city_art.py. For whole maps, like the wrecks: a map carries the sheet only
 * when something on it is used, and nothing of it is in the editor's prop collection.
 */
import { join } from "node:path";
import type { Prefab } from "../src/builder.ts";
import { REPO_ROOT } from "../src/env.ts";
import { CITY_FRONT_PIECES, CITY_FRONT_SHEET } from "./city-art.generated.ts";
import type { ProcessedPack } from "./types.ts";

export const CITY_FRONTS = "city-fronts";
const { columns, rows } = CITY_FRONT_SHEET;

export const PACK_CITY_FRONTS: ProcessedPack = {
  // Not retoned: it is made from sheets that already are.
  source: {
    image: join(REPO_ROOT, "assets/lpc-city-fronts/city-fronts.png"),
    tileSize: 32,
    columns,
    rows,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: CITY_FRONTS,
    image: `tilesets/${CITY_FRONTS}.png`,
    imageWidth: columns * 32,
    imageHeight: rows * 32,
    tileWidth: 32,
    tileHeight: 32,
    columns,
    tileCount: columns * rows,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [],
    copyright:
      "[LPC] Victorian Buildings by bluecarrot16 et al. and [LPC] Streets by Baŝto and Skorpio " +
      "(CC-BY-SA elected), rearranged, and added to, for this game; lpc-city-fronts/CREDITS.txt ships",
  },
};

export type CityPiece = keyof typeof CITY_FRONT_PIECES;
export const cityPiece = (name: CityPiece): { x: number; y: number; w: number; h: number } =>
  CITY_FRONT_PIECES[name];

/** A shopfront's window with the lights on, by the shopfront and the window's width (shopWindows).
 * One tile takes a narrow window, `dark` or pale like its frame. */
export function litShopWindow(storefront: string, w: number, dark: boolean): CityPiece {
  if (w === 1) return dark ? "PANE_DARK" : "PANE_PALE";
  const color = storefront.replace("storefront-", "").toUpperCase();
  const name = `SHOP_${color}_${w}`;
  if (!(name in CITY_FRONT_PIECES)) throw new Error(`no lit window ${name}`);
  return name as CityPiece;
}

/** The raised edge of a flat roof in the bricks of this wall. */
export const parapetOf = (wall: string): CityPiece =>
  `PARAPET_${wall.replace("brick-", "").replaceAll("-", "_").toUpperCase()}` as CityPiece;
/** The same edge where it turns outwards: two tiles by two, by the corner without roof. */
export const parapetInnerOf = (wall: string): CityPiece => `${parapetOf(wall)}_INNER` as CityPiece;

const loose = (
  name: CityPiece,
  kind: NonNullable<Prefab["class"]>,
  footprintRows = 1,
): readonly [string, Prefab] => [
  name,
  { pack: CITY_FRONTS, ...cityPiece(name), footprintRows, class: kind },
];

/** Ironwork to hang on a wall or stand on the ground. */
export const IRONWORK: Readonly<Record<string, Prefab>> = Object.fromEntries([
  loose("IRON_STAIRS_RIGHT", "wall-mount"),
  loose("IRON_STAIRS_LEFT", "wall-mount"),
  loose("IRON_LANDING", "wall-mount"),
  loose("IRON_LADDER", "wall-mount"),
  loose("IRON_RAILING", "prop"),
  loose("IRON_RAILING_WIDE", "prop"),
  loose("IRON_POST", "prop"),
]);

/** Things that stand on a flat roof. Put down where there is no building, they stand on the ground. */
export const ROOFTOP: Readonly<Record<string, Prefab>> = Object.fromEntries(
  (
    [
      "ROOFTOP_CHIMNEY_RED",
      "ROOFTOP_CHIMNEY_DARK",
      "ROOFTOP_CHIMNEY_CREAM",
      "ROOFTOP_CHIMNEY_SOOT",
      "ROOFTOP_VENT",
      "ROOFTOP_PIPE",
      "ROOFTOP_COOLER",
      "ROOFTOP_HATCH",
      "ROOFTOP_SKYLIGHT",
      "ROOFTOP_WATER_TANK",
    ] as const
  ).map((name) => loose(name, "drape")),
);
