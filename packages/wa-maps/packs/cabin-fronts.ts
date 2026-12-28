/**
 * Doors and windows moved off the tile grid for timber buildings.
 *
 * A gable's width is even, so its middle falls between two tiles: a one-tile
 * door can only stand half a tile off the peak. And on a two-row wall a
 * two-tile window can only sit on the ground. These two packs read the same
 * composed door and window atlases as the prop catalog and shift the art at
 * build time: each door half a tile right in a two-tile frame, each window up
 * in a three-tile one. Compiled tiles only; not in the editor's collection.
 *
 * A third pack does the same for the doors of brick buildings, which stand on a
 * stone step (packs/brick-fronts.ts).
 */
import { join } from "node:path";
import type { PNG } from "pngjs";
import type { Prefab } from "../src/builder.ts";
import { REPO_ROOT } from "../src/env.ts";
import { PROP_PREFAB_SHEETS } from "./prop-prefabs.generated.ts";
import type { ProcessedPack } from "./types.ts";

const T = 32;
/** Pixels a window is lifted off the ground row. */
export const WINDOW_LIFT = 12;
/** Pixels the step at a brick building's door lifts it: STEP in
 * tools/build_building_fronts.py. */
const DOOR_STEP = 12;

type Slot = { name: string; from: { x: number; y: number }; to: Prefab };

function slots(args: {
  sheet: "doors" | "windows";
  pack: string;
  /** Frame size in tiles. */
  w: number;
  h: number;
  names: readonly string[];
}): Slot[] {
  const sheet = PROP_PREFAB_SHEETS[args.sheet]!;
  const perRow = Math.floor(sheet.columns / args.w);
  return args.names.map((name, i) => {
    const p = sheet.prefabs[name];
    if (!p || p.w !== 1 || p.h !== 2) throw new Error(`cabin-fronts: ${name} is not 1x2`);
    const y = Math.floor(i / perRow) * args.h;
    if (y + args.h > sheet.rows) throw new Error(`cabin-fronts: no room for ${name}`);
    return {
      name,
      from: { x: p.x, y: p.y },
      to: {
        pack: args.pack,
        x: (i % perRow) * args.w,
        y,
        w: args.w,
        h: args.h,
        footprintRows: 1,
        class: "wall-mount",
      },
    };
  });
}

/** Redraw an atlas so that only the shifted copies are left on it. */
function shift(list: readonly Slot[], dx: number, dy: number): (png: PNG) => void {
  return (png) => {
    const source = Buffer.from(png.data);
    png.data.fill(0);
    for (const { from, to } of list) {
      for (let y = 0; y < 2 * T; y++) {
        // A raised door starts below its frame's top; its clear rows are left out.
        if (dy + y < 0) continue;
        const start = ((from.y * T + y) * png.width + from.x * T) * 4;
        const target = ((to.y * T + dy + y) * png.width + to.x * T + dx) * 4;
        source.copy(png.data, target, start, start + T * 4);
      }
    }
  };
}

function frontPack(
  sheetKey: "doors" | "windows",
  name: string,
  postProcess: (png: PNG) => void,
): ProcessedPack {
  const sheet = PROP_PREFAB_SHEETS[sheetKey]!;
  return {
    retone: true,
    postProcess,
    source: {
      image: join(REPO_ROOT, "assets", sheet.image),
      tileSize: T,
      columns: sheet.columns,
      rows: sheet.rows,
      margin: 0,
      spacing: 0,
    },
    pack: {
      name,
      image: `tilesets/${name}.png`,
      imageWidth: sheet.columns * T,
      imageHeight: sheet.rows * T,
      tileWidth: T,
      tileHeight: T,
      columns: sheet.columns,
      tileCount: sheet.columns * sheet.rows,
      margin: 0,
      spacing: 0,
      collides: [],
      wangSets: [],
      copyright:
        "[LPC] Windows and Doors — bluecarrot16 et al., shifted off the tile grid at build " +
        "time (CC-BY-SA elected; folder credits ship)",
    },
  };
}

const oneByTwo = (sheet: "doors" | "windows", pattern: RegExp) =>
  Object.entries(PROP_PREFAB_SHEETS[sheet]!.prefabs)
    .filter(([name, p]) => pattern.test(name) && p.w === 1 && p.h === 2)
    .map(([name]) => name);

const DOOR_SLOTS = slots({
  sheet: "doors",
  pack: "props-cabin-doors",
  w: 2,
  h: 2,
  names: oneByTwo("doors", /^DOOR_(BOARD|RUSTIC|SLOTTED|WINDOWED|PANEL_(AMBER|BROWN|GRAY|RUST))/u),
});
const WINDOW_SLOTS = slots({
  sheet: "windows",
  pack: "props-cabin-windows",
  w: 1,
  h: 3,
  names: oneByTwo("windows", /^WINDOW_(BLACK|DARKOAK|OAK|LIT|CURTAIN|VIOLET)/u),
});

// The one door that fills its two tiles has no room to rise.
const STEP_SLOTS = slots({
  sheet: "doors",
  pack: "props-step-doors",
  w: 1,
  h: 2,
  names: oneByTwo("doors", /^DOOR_(?!DOUBLE_)/u),
});

export const PACK_STEP_DOORS = frontPack(
  "doors",
  "props-step-doors",
  shift(STEP_SLOTS, 0, -DOOR_STEP),
);
export const PACK_CABIN_DOORS = frontPack(
  "doors",
  "props-cabin-doors",
  shift(DOOR_SLOTS, T / 2, 0),
);
export const PACK_CABIN_WINDOWS = frontPack(
  "windows",
  "props-cabin-windows",
  shift(WINDOW_SLOTS, 0, T - WINDOW_LIFT),
);

const twins = (list: readonly Slot[]): Record<string, Prefab> =>
  Object.fromEntries(list.map((s) => [s.name, s.to]));
/** The half-tile-shifted twin of a one-tile door, by the door's name. */
export const CENTRED_DOORS = twins(DOOR_SLOTS);
/** The raised twin of a one-tile door, by the door's name. */
export const STEP_DOORS = twins(STEP_SLOTS);
/** The lifted twin of a one-tile window, by the window's name. */
export const RAISED_WINDOWS = twins(WINDOW_SLOTS);
