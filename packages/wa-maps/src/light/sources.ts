/**
 * Which props give light, and how much. One list for compiled tiles and
 * hand-placed props alike, so a brazier lights its ground whoever put it there.
 *
 * `radius` is the pool's reach in tiles. `drop` moves the pool down from the
 * tile that holds the flame to the ground under it (a lantern on a post or a
 * wall hangs above the ground it lights). `across` moves it to the right, for a
 * wide prop whose light isn't at its left end.
 */
import { FRONT_LIT_WINDOWS, FRONT_WINDOW_SILL } from "../../packs/brick-fronts.ts";
import { RAISED_WINDOWS, WINDOW_LIFT } from "../../packs/cabin-fronts.ts";
import { CITY_FRONTS } from "../../packs/city-fronts.ts";
import { LIT_SHOP_WINDOWS } from "../../packs/lit-shops.ts";
import { facadePrefab } from "../../packs/prop-prefabs.ts";
import { gamePieces } from "../game-pieces.ts";

const TILE_PX = 32;

/**
 * A window is lit after dark; lamps and fires burn day and night unless somebody
 * puts them out. A window seen from the street glows, but seen from inside the
 * room it is only glass, so an indoor bake leaves it out.
 */
export type LightKind = "window" | "lamp" | "fire";

export interface LightSource {
  radius: number;
  drop: number;
  /** In tiles, from the middle of the prop's leftmost one. Default: 0. */
  across?: number;
  kind: LightKind;
}

const STREET_LANTERN: LightSource = { radius: 4.2, drop: 1.6, kind: "lamp" };
const WALL_LANTERN: LightSource = { radius: 2.6, drop: 1, kind: "lamp" };
const FIRE: LightSource = { radius: 3.4, drop: 0, kind: "fire" };
const HEARTH: LightSource = { radius: 3.2, drop: 0.8, kind: "fire" };
const SMALL: LightSource = { radius: 1.8, drop: 0.3, kind: "lamp" };
// A lit window: a soft glow on the wall round it, spilling to the ground below.
const WINDOW: LightSource = { radius: 1.9, drop: -0.15, kind: "window" };
const SMALL_WINDOW: LightSource = { radius: 1.5, drop: 0.1, kind: "window" };

/** A shop window: its light falls on the pavement before it, further the wider it is. */
const shopWindow = (w: number): LightSource => ({
  radius: 1.6 + w * 0.35,
  drop: 0.9,
  ...(w > 1 ? { across: (w - 1) / 2 } : {}),
  kind: "window",
});

const LIGHT_SOURCES: Readonly<Record<string, LightSource>> = {
  FLAT_TOP_BRASS_STREET_LANTERN: STREET_LANTERN,
  ORNATE_BRASS_STREET_LANTERN: STREET_LANTERN,
  POINTED_BRASS_STREET_LANTERN: STREET_LANTERN,
  HANGING_CAGE_OR_LANTERN_F: WALL_LANTERN,
  HANGING_CAGE_OR_LANTERN_G: WALL_LANTERN,
  HANGING_CAGE_OR_LANTERN_H: WALL_LANTERN,
  HANGING_CAGE_OR_LANTERN_Q: WALL_LANTERN,
  HANGING_CAGE_OR_LANTERN_W: WALL_LANTERN,
  HANGING_CAGE_OR_LANTERN_X: WALL_LANTERN,
  HANGING_CAGE_OR_LANTERN_Y: WALL_LANTERN,
  HANGING_CAGE_OR_LANTERN_Z: WALL_LANTERN,
  WALL_SCONCE_LIT: WALL_LANTERN,
  CAGE_TORCH_STRAIGHT_1: WALL_LANTERN,
  CAGE_TORCH_STRAIGHT_2: WALL_LANTERN,
  CAGE_TORCH_LEFT_1: WALL_LANTERN,
  CAGE_TORCH_RIGHT_1: WALL_LANTERN,
  TWIG_LANTERN_A: WALL_LANTERN,
  BURNING_CAGE_TORCH_STRAIGHT_1: WALL_LANTERN,
  BRAZIER_LIT: FIRE,
  BRAZIER_LARGE_FLAME: FIRE,
  CAMPFIRE_A: FIRE,
  CAMPFIRE_B: FIRE,
  CAMPFIRE_C: FIRE,
  CAMPFIRE_E: FIRE,
  CAMPFIRE_G: FIRE,
  BRICK_HEARTH_BURNING_A: HEARTH,
  BRICK_HEARTH_BURNING_B: HEARTH,
  BRICK_HEARTH_BURNING_C: HEARTH,
  IRON_STOVE_BURNING_A: { radius: 2.4, drop: 0.8, kind: "fire" },
  FLOOR_LAMP_WARM: { radius: 2.8, drop: 1, kind: "lamp" },
  CANDLESTICK_LIT: SMALL,
  LAMP_OIL_A: SMALL,
  LAMP_OIL_B: SMALL,
  // The second cut of LPC Revised (2026-12-23). These stand on the ground or
  // a table, so the flame's tile is the one the pool belongs to.
  IRON_STREET_LAMP_LIT: { radius: 4.2, drop: 0, kind: "lamp" },
  POLE_TORCH_LIT_A: { radius: 3, drop: 0, kind: "lamp" },
  CANDLE_STAND_LIT_A: { radius: 2.4, drop: 0, kind: "lamp" },
  FLOOR_LAMP_WOOD_LIT: { radius: 2.8, drop: 1, kind: "lamp" },
  TABLE_LAMP_GLASS_LIT: { radius: 2.2, drop: 0.3, kind: "lamp" },
  TABLE_CANDLE_LIT_A: SMALL,
  WALL_LAMP_GLASS_LIT: WALL_LANTERN,
  BRASS_SCONCE_LIT: WALL_LANTERN,
  CAST_IRON_STOVE_FIRE_A: { radius: 2.4, drop: 0.8, kind: "fire" },
  // The third cut (the work yards): the street lamp's head hung on a wall or
  // a rock face, a tile above the ground it lights.
  IRON_WALL_LANTERN_LIT: { radius: 3.4, drop: 1, kind: "lamp" },
  WINDOW_LIT_A: WINDOW,
  WINDOW_LIT_B: WINDOW,
  WINDOW_LIT_C: WINDOW,
  WINDOW_LIT_D: WINDOW,
  WINDOW_LIT_E: SMALL_WINDOW,
  WINDOW_LIT_F: SMALL_WINDOW,
  WINDOW_LIT_G: SMALL_WINDOW,
  ...Object.fromEntries(
    FRONT_LIT_WINDOWS.map((name) => [
      name,
      { ...WINDOW, drop: WINDOW.drop - FRONT_WINDOW_SILL / TILE_PX },
    ]),
  ),
};

/** Every prop that gives light, the game's own too. */
export const lightSources = (): Readonly<Record<string, LightSource>> => ({
  ...LIGHT_SOURCES,
  ...gamePieces().lights,
});

/**
 * Tiles that hold a flame: tileset name -> local tile id -> light. A prefab's
 * light is hung on its bottom left tile; `drop` and `across` are measured from there.
 */
export function lightTilesByTileset(
  columnsOf: (tilesetName: string) => number | undefined,
): Map<string, Map<number, LightSource>> {
  const out = new Map<string, Map<number, LightSource>>();
  const sources = lightSources();
  for (const [name, source] of Object.entries(sources)) {
    const prefab = facadePrefab(name) as
      { pack: string; x: number; y: number; h: number } | undefined;
    if (!prefab) continue;
    const columns = columnsOf(prefab.pack);
    if (columns === undefined) continue;
    let tiles = out.get(prefab.pack);
    if (!tiles) out.set(prefab.pack, (tiles = new Map()));
    // Taller prefabs (a campfire is two tiles) burn on their bottom tile.
    tiles.set((prefab.y + prefab.h - 1) * columns + prefab.x, source);
  }
  // A cabin's windows are the same drawings lifted off the tile grid, on a
  // sheet of their own (packs/cabin-fronts.ts): the glow rises with the glass.
  for (const [name, twin] of Object.entries(RAISED_WINDOWS)) {
    const source = sources[name];
    const columns = columnsOf(twin.pack);
    if (!source || columns === undefined) continue;
    let tiles = out.get(twin.pack);
    if (!tiles) out.set(twin.pack, (tiles = new Map()));
    tiles.set((twin.y + twin.h - 1) * columns + twin.x, {
      ...source,
      drop: source.drop - WINDOW_LIFT / TILE_PX,
    });
  }
  // The lit shop windows of whole maps, which nobody puts down by hand.
  const columns = columnsOf(CITY_FRONTS);
  if (columns !== undefined) {
    const windows = LIT_SHOP_WINDOWS.map(
      ({ lit: { x, y, w, h } }): [number, LightSource] => [(y + h - 1) * columns + x, shopWindow(w)],
    );
    out.set(CITY_FRONTS, new Map(windows));
  }
  return out;
}
