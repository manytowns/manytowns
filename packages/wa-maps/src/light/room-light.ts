/**
 * What the game client needs to light a room: where the compiled lamps are, how
 * far each kind of lamp reaches, and what each one looks like switched off.
 * Carried as one map property and read by
 * rpgjs/src/shared/room-light.ts, which must agree with
 * the shapes and names here (test/wa-room-light.test.ts).
 */
import { FRONT_LIT_WINDOWS, FRONT_PREFABS } from "../../packs/brick-fronts.ts";
import { CITY_FRONTS } from "../../packs/city-fronts.ts";
import { LIT_SHOP_WINDOWS } from "../../packs/lit-shops.ts";
import { RAISED_WINDOWS } from "../../packs/cabin-fronts.ts";
import { PROPS } from "../../packs/prop-prefabs.ts";
import type { LightBakeResult, LightMode, TmjTilesetLike } from "./bake.ts";
import { gamePieces } from "../game-pieces.ts";
import { flickerSets } from "./flicker.ts";
import { lightSources, type LightKind, type LightSource } from "./sources.ts";

const TILE = 32;

/** Map property holding a RoomLight as JSON. */
export const ROOM_LIGHT_PROPERTY = "roomLight";
/** Shared variable with the hour staff have picked: "real" or "20:30". */
export const TOWN_CLOCK_VARIABLE = "townClock";
export const REAL_TIME = "real";
/** Shared variable with the lights somebody has switched: { "fire": "off" }. */
export const LIGHT_SWITCHES_VARIABLE = "lightSwitches";
/** Tag the api gives staff and GMs, who may write both variables. */
export const LIGHT_KEEPER_TAG = "lightkeeper";

/** The room's colour with every lamp out, when it does not follow the sun. */
const INDOOR_DIM = [172, 168, 166] as const;
/** How much further a flame reaches inside four walls. */
const INDOOR_REACH = 1.5;

/**
 * What a light looks like when it is off: the same object unlit or burnt out.
 * Lights not listed (the brass street lanterns, the wall sconce, the twig
 * lantern, the floor lamp, the candle and the oil lamps) have no such drawing:
 * switched off they stop giving light and keep their picture.
 */
const UNLIT: Readonly<Record<string, string>> = {
  ...Object.fromEntries(FRONT_LIT_WINDOWS.map((name) => [name, name.replace(/_LIT$/u, "")])),
  WINDOW_LIT_A: "WINDOW_VIOLET_A",
  WINDOW_LIT_B: "WINDOW_VIOLET_B",
  WINDOW_LIT_C: "WINDOW_VIOLET_C",
  WINDOW_LIT_D: "WINDOW_VIOLET_A",
  WINDOW_LIT_E: "WINDOW_VIOLET_E",
  WINDOW_LIT_F: "WINDOW_VIOLET_F",
  WINDOW_LIT_G: "WINDOW_VIOLET_G",
  CAMPFIRE_A: "CAMPFIRE_BURNT",
  CAMPFIRE_B: "CAMPFIRE_BURNT",
  CAMPFIRE_C: "CAMPFIRE_BURNT",
  CAMPFIRE_G: "CAMPFIRE_BURNT",
  BRAZIER_LIT: "BRAZIER_BOWL_UNLIT",
  BRAZIER_LARGE_FLAME: "BRAZIER_BOWL_UNLIT",
  BRICK_HEARTH_BURNING_A: "BRICK_HEARTH_OUT",
  BRICK_HEARTH_BURNING_B: "BRICK_HEARTH_OUT",
  BRICK_HEARTH_BURNING_C: "BRICK_HEARTH_OUT",
  IRON_STOVE_BURNING_A: "IRON_HEATER_OUT",
  CAGE_TORCH_LEFT_1: "CAGE_TORCH_LEFT_UNLIT",
  CAGE_TORCH_LEFT_2: "CAGE_TORCH_LEFT_UNLIT",
  CAGE_TORCH_LEFT_3: "CAGE_TORCH_LEFT_UNLIT",
  CAGE_TORCH_RIGHT_1: "CAGE_TORCH_RIGHT_UNLIT",
  CAGE_TORCH_RIGHT_2: "CAGE_TORCH_RIGHT_UNLIT",
  CAGE_TORCH_RIGHT_3: "CAGE_TORCH_RIGHT_UNLIT",
  CAGE_TORCH_STRAIGHT_1: "CAGE_TORCH_CENTER_UNLIT",
  CAGE_TORCH_STRAIGHT_2: "CAGE_TORCH_CENTER_UNLIT",
  BURNING_CAGE_TORCH_STRAIGHT_1: "CAGE_TORCH_CENTER_UNLIT",
  // The hanging lanterns are three lanterns (see flicker.ts), each with its own.
  HANGING_CAGE_OR_LANTERN_F: "HANGING_CAGE_OR_LANTERN_A",
  HANGING_CAGE_OR_LANTERN_Q: "HANGING_CAGE_OR_LANTERN_A",
  HANGING_CAGE_OR_LANTERN_H: "HANGING_CAGE_OR_LANTERN_C",
  HANGING_CAGE_OR_LANTERN_X: "HANGING_CAGE_OR_LANTERN_C",
  HANGING_CAGE_OR_LANTERN_Y: "HANGING_CAGE_OR_LANTERN_C",
  HANGING_CAGE_OR_LANTERN_G: "HANGING_CAGE_OR_LANTERN_D",
  HANGING_CAGE_OR_LANTERN_W: "HANGING_CAGE_OR_LANTERN_D",
  HANGING_CAGE_OR_LANTERN_Z: "HANGING_CAGE_OR_LANTERN_D",
  // The second cut of LPC Revised: every lamp was cut with its own unlit twin.
  IRON_STREET_LAMP_LIT: "IRON_STREET_LAMP_UNLIT",
  POLE_TORCH_LIT_A: "POLE_TORCH_UNLIT",
  POLE_TORCH_LIT_B: "POLE_TORCH_UNLIT",
  POLE_TORCH_LIT_C: "POLE_TORCH_UNLIT",
  CANDLE_STAND_LIT_A: "CANDLE_STAND_UNLIT",
  CANDLE_STAND_LIT_B: "CANDLE_STAND_UNLIT",
  FLOOR_LAMP_WOOD_LIT: "FLOOR_LAMP_WOOD_UNLIT",
  TABLE_LAMP_GLASS_LIT: "TABLE_LAMP_GLASS_UNLIT",
  TABLE_CANDLE_LIT_A: "TABLE_CANDLE_UNLIT",
  TABLE_CANDLE_LIT_B: "TABLE_CANDLE_UNLIT",
  WALL_LAMP_GLASS_LIT: "WALL_LAMP_GLASS_UNLIT",
  BRASS_SCONCE_LIT: "BRASS_SCONCE_UNLIT",
  // The stove's fire is drawn over the cold stove, so "out" is the cold door.
  CAST_IRON_STOVE_FIRE_A: "CAST_IRON_STOVE_FIRE_OUT",
  CAST_IRON_STOVE_FIRE_B: "CAST_IRON_STOVE_FIRE_OUT",
  CAST_IRON_STOVE_FIRE_C: "CAST_IRON_STOVE_FIRE_OUT",
  IRON_WALL_LANTERN_LIT: "IRON_WALL_LANTERN_UNLIT",
};

/** The same for every light, the game's own too. */
export const unlitTwins = (): Readonly<Record<string, string>> => ({
  ...UNLIT,
  ...gamePieces().unlit,
});

/**
 * A compiled light is known by the map cell its flame is drawn on, "31,23"; a
 * hand-placed one by its id in the map editor.
 */
export interface RoomLight {
  /** Set for a room that ignores the clock: its colour with the lamps out. */
  dim?: readonly [red: number, green: number, blue: number];
  /** Compiled lights: pool centre and reach in pixels, then the cell and kind. */
  lights: [x: number, y: number, radius: number, column: number, row: number, kind: LightKind][];
  /**
   * One tile of a light's drawing: lit gid, unlit gid (0 for nothing there),
   * its kind, and how far right and up it is from the light's own cell.
   */
  tiles: [lit: number, unlit: number, kind: LightKind, right: number, up: number][];
  /**
   * Hand-placed lights by prefab name: reach in pixels, kind, unlit prefab, and where the light
   * is, in tiles from the leftmost one, when it isn't in the middle.
   */
  props: Record<string, [radius: number, kind: LightKind, unlit?: string | null, across?: number]>;
  /** Cells of solid masonry, which lamplight does not reach: first, count. */
  solid: [first: number, count: number][];
}

/** Every prop that gives light, with the other flame drawings of the same lamp. */
export function litProps(): Map<string, LightSource> {
  const sources = new Map(Object.entries(lightSources()));
  for (const { frames } of flickerSets()) {
    const known = frames.map((frame) => sources.get(frame)).find(Boolean);
    // Things of a game's own may move and give no light.
    if (!known) continue;
    for (const frame of frames) if (!sources.has(frame)) sources.set(frame, known);
  }
  return sources;
}

interface Drawing {
  pack: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function drawnTiles(tilesets: readonly TmjTilesetLike[]): RoomLight["tiles"] {
  const byName = new Map(tilesets.map((tileset) => [tileset.name, tileset]));
  const sources = litProps();
  const tiles: RoomLight["tiles"] = [];
  for (const drawings of [PROPS, RAISED_WINDOWS, FRONT_PREFABS] as unknown as Record<
    string,
    Drawing
  >[]) {
    for (const [litName, unlitName] of Object.entries(unlitTwins())) {
      const lit = drawings[litName];
      const unlit = drawings[unlitName];
      if (!lit) continue;
      if (!unlit || unlit.pack !== lit.pack || unlit.w !== lit.w || unlit.h > lit.h) {
        throw new Error(`${unlitName} cannot stand in for ${litName}`);
      }
      const tileset = byName.get(lit.pack);
      if (!tileset) continue;
      const kind = sources.get(litName)!.kind;
      // Both stand on their bottom row; a flame's upper tile has nothing under it.
      const gid = (drawing: Drawing, right: number, up: number) =>
        up < drawing.h
          ? tileset.firstgid +
            (drawing.y + drawing.h - 1 - up) * tileset.columns +
            drawing.x +
            right
          : 0;
      for (let up = 0; up < lit.h; up++) {
        for (let right = 0; right < lit.w; right++) {
          tiles.push([gid(lit, right, up), gid(unlit, right, up), kind, right, up]);
        }
      }
    }
  }
  return [...tiles, ...shopTiles(byName)];
}

/** Shop windows go dark into another sheet. */
function shopTiles(byName: ReadonlyMap<string, TmjTilesetLike>): RoomLight["tiles"] {
  const city = byName.get(CITY_FRONTS);
  if (!city) return [];
  return LIT_SHOP_WINDOWS.flatMap(({ lit, dark }) => {
    const sheet = byName.get(dark.pack);
    if (!sheet) return [];
    return Array.from({ length: lit.w * lit.h }, (_, i): RoomLight["tiles"][number] => {
      const [right, down] = [i % lit.w, Math.floor(i / lit.w)];
      const [col, row] = dark.tileAt(right, down);
      const gid = city.firstgid + (lit.y + down) * city.columns + lit.x + right;
      const unlit = sheet.firstgid + row * sheet.columns + col;
      return [gid, unlit, "window", right, lit.h - 1 - down];
    });
  });
}

function runs(cells: readonly number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const cell of cells) {
    const last = out.at(-1);
    if (last && last[0] + last[1] === cell) last[1] += 1;
    else out.push([cell, 1]);
  }
  return out;
}

export function roomLightFor(
  tilesets: readonly TmjTilesetLike[],
  baked: Pick<LightBakeResult, "lights" | "solid">,
  mode: LightMode,
): RoomLight {
  const indoor = mode === "indoor";
  const reach = indoor ? INDOOR_REACH : 1;
  // A window seen from inside the room is only glass.
  const twins = unlitTwins();
  const counts = ({ kind }: { kind: LightKind }) => !(indoor && kind === "window");
  return {
    ...(indoor ? { dim: INDOOR_DIM } : {}),
    lights: baked.lights.map(({ x, y, radius, column, row, kind }) => [
      Math.round(x),
      Math.round(y),
      Math.round(radius * reach),
      column,
      row,
      kind,
    ]),
    tiles: drawnTiles(tilesets).filter(([, , kind]) => counts({ kind })),
    props: Object.fromEntries(
      [...litProps()]
        .filter(([, source]) => counts(source))
        .map(([name, { radius, kind, across }]) => {
          const pixels = Math.round(radius * TILE * reach);
          const unlit = twins[name];
          if (across !== undefined) return [name, [pixels, kind, unlit ?? null, across]];
          return [name, unlit ? [pixels, kind, unlit] : [pixels, kind]];
        }),
    ),
    solid: runs(baked.solid),
  };
}
