/**
 * The finish on a brick building: what the wall and roof bands of
 * packs/building-bands.ts leave out. A stone footing, a step and a frame at the
 * door, stone above and below each window, a chimney, dormers, and the doors
 * and tall windows drawn for these fronts.
 *
 * The art is one sheet cut from [LPC] Victorian Buildings by
 * tools/build_building_fronts.py. `brickFinish` says which piece goes where;
 * the stamps draw what it returns. Compiled tiles only; not in the editor's
 * collection.
 */
import { join } from "node:path";
import type { Prefab } from "../src/builder.ts";
import { REPO_ROOT } from "../src/env.ts";
import { FRONT_PIECES, FRONT_SHEET } from "./brick-fronts.generated.ts";
import type { ProcessedPack } from "./types.ts";

const T = 32;
export const BRICK_FRONTS = "brick-fronts";

export const PACK_BRICK_FRONTS: ProcessedPack = {
  retone: true,
  // What victorian-tenement.png measures: the pieces take the walls' colors.
  toneRange: [0.22454, 0.91607],
  source: {
    image: join(REPO_ROOT, "assets/lpc-building-fronts/building-fronts.png"),
    tileSize: T,
    columns: FRONT_SHEET.columns,
    rows: FRONT_SHEET.rows,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: BRICK_FRONTS,
    image: `tilesets/${BRICK_FRONTS}.png`,
    imageWidth: FRONT_SHEET.columns * T,
    imageHeight: FRONT_SHEET.rows * T,
    tileWidth: T,
    tileHeight: T,
    columns: FRONT_SHEET.columns,
    tileCount: FRONT_SHEET.columns * FRONT_SHEET.rows,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [],
    copyright:
      "[LPC] Victorian Buildings by bluecarrot16 et al. (CC-BY-SA elected), rearranged for " +
      "this game; lpc-building-fronts/CREDITS.txt ships",
  },
};

export type FrontPiece = keyof typeof FRONT_PIECES;

/** Doors and windows a building record can name, beside the ones in PROPS. They
 * are drawn for a three-tile brick floor: too tall for a cabin. */
export const FRONT_PREFABS: Record<string, Prefab> = Object.fromEntries(
  Object.entries(FRONT_PIECES)
    .filter(([name]) => /^(?:DOOR|WINDOW)_/u.test(name))
    .map(([name, at]) => [
      name,
      { pack: BRICK_FRONTS, ...at, footprintRows: 1, class: "wall-mount" } satisfies Prefab,
    ]),
);

/** Those windows with a light behind them; each has a dark twin without "_LIT". */
export const FRONT_LIT_WINDOWS = Object.keys(FRONT_PREFABS).filter((name) => name.endsWith("_LIT"));

/** Pixels between the foot of one of these windows and the floor under it. */
export const FRONT_WINDOW_SILL = 26;

/** Tiles of the sheet, placed. `col` counts from the front's left end, `up`
 * from its ground row, and roof cells run on above the walls. */
export interface FinishCell {
  /** "footing" lies on the wall; "trim" on the footing and under the doors and
   * windows; dormers stand in front of chimneys. */
  layer: "footing" | "trim" | "chimneys" | "dormers";
  col: number;
  up: number;
  /** [col, row] on the sheet. */
  ref: readonly [number, number];
}

function place(
  piece: FrontPiece,
  layer: FinishCell["layer"],
  col: number,
  up: number,
): FinishCell[] {
  const { x, y, w, h } = FRONT_PIECES[piece];
  return Array.from({ length: w * h }, (_, i) => {
    const right = i % w;
    const down = Math.floor(i / w);
    return { layer, col: col + right, up: up + h - 1 - down, ref: [x + right, y + down] };
  });
}

/** Where each window picture starts in its frame, in pixels down. Stone goes
 * over the ones listed; the tall windows of this sheet carry their own. */
const HEADS = [0, 5, 20, 24, 28, 30] as const;
const WINDOW_TOPS: readonly [RegExp, number][] = [
  [/^WINDOW_CURTAIN_([T-W]|WIDE_[AB])$/u, -1],
  [/^WINDOW_BLUE_(H|K|C)$|^WINDOW_OAK_[CG]$/u, 5],
  [/^WINDOW_BLUE_(G|WIDE)$/u, 24],
  [/^WINDOW_CURTAIN_[EFNO]$/u, 28],
  [/^WINDOW_(BLUE|LIT|OAK|VIOLET)_B$|^WINDOW_(LIT|VIOLET)_C$|^WINDOW_BLACK_A$/u, 30],
  [/^WINDOW_DARKOAK_[BCIQ]$/u, 30],
];
/** Which stone head fits over a window style; undefined for none. */
export function windowHead(name: string, h: number): (typeof HEADS)[number] | undefined {
  if (h > 2) return undefined;
  const listed = WINDOW_TOPS.find(([pattern]) => pattern.test(name))?.[1];
  return HEADS.find((top) => top === (listed ?? (h === 2 ? 20 : 0)));
}

export interface FinishWindow {
  col: number;
  rowsUp: number;
  w: number;
  h: number;
  head?: (typeof HEADS)[number];
}

export interface FinishArgs {
  width: number;
  /** Rows of wall, up to and including the cornice. */
  wallRows: number;
  wallFloors: number;
  /** `lit`: its windows are drawn from another sheet (packs/city-fronts.ts). */
  shop?: { panes: readonly { col: number; w: number }[]; dark: boolean; lit?: boolean };
  /** `raised`: the door's picture stands on a step. */
  door?: { col: number; w: number; raised: boolean };
  windows: readonly FinishWindow[];
  /** Its ground floor is a wall that takes no stone at its foot. */
  bareFoot?: boolean;
  /** Rows that get a pale line across the brick. */
  bands?: readonly number[];
  chimney?: { color: "RED" | "DARK" | "SOOT"; col: number; peak: boolean; up: number };
  dormers?: { style: "PALE" | "RED" | "TEAL"; size: "BIG" | "SMALL"; up: number };
}

/** Everything the finish adds to one front. */
export function brickFinish(args: FinishArgs): FinishCell[] {
  const { width, shop, door, windows, chimney, dormers } = args;
  const out: FinishCell[] = [];
  const atDoor = (col: number) => door !== undefined && col >= door.col && col < door.col + door.w;

  if (!shop && !args.bareFoot) {
    for (let col = 0; col < width; col++) {
      if (atDoor(col)) continue;
      // The corner stones already lie where the footing goes.
      if (col === 0) out.push(...place("FOOT_LEFT", "trim", col, 0));
      else if (col === width - 1) out.push(...place("FOOT_RIGHT", "trim", col, 0));
      else out.push(...place(`FOOT_${(col % 3) as 0 | 1 | 2}`, "footing", col, 0));
    }
  }

  for (const up of args.bands ?? []) {
    for (let col = 0; col < width; col++) out.push(...place("BAND", "footing", col, up));
  }

  for (const window of windows) {
    if (window.head === undefined || window.w > 2) continue;
    const w = window.w as 1 | 2;
    const top = window.rowsUp + window.h - (window.head === 0 ? 0 : 1);
    out.push(...place(`HEAD_${w}_${window.head}`, "trim", window.col, top));
    out.push(...place(`SILL_${w}`, "trim", window.col, window.rowsUp - 1));
  }

  for (const pane of shop?.lit ? [] : (shop?.panes ?? [])) {
    if (pane.w === 1)
      out.push(...place(shop!.dark ? "PANE_DARK" : "PANE_PALE", "trim", pane.col, 0));
  }

  if (door?.raised) {
    out.push(...place("STEP", "footing", door.col, 0));
    const beside = [door.col - 1, door.col + 1];
    // The frame's posts stand in the tiles beside the door.
    const room =
      beside.every((col) => col > 0 && col < width - 1) &&
      !shop?.panes.some((pane) => pane.w === 1 && beside.includes(pane.col)) &&
      !windows.some((w) => w.rowsUp < 3 && beside.some((col) => col >= w.col && col < w.col + w.w));
    if (room) {
      const frame = shop?.dark
        ? "FRAME_DARK"
        : !shop && args.wallFloors > 1
          ? "FRAME_PEDIMENT"
          : "FRAME_PALE";
      out.push(...place(frame, "trim", beside[0]!, 0));
    }
  }

  if (chimney) {
    out.push(
      ...place(
        chimney.peak ? `CHIMNEY_${chimney.color}_PEAK` : `CHIMNEY_${chimney.color}`,
        "chimneys",
        chimney.col,
        chimney.up,
      ),
    );
  }
  if (dormers) out.push(...dormerRow(width, dormers));
  return out;
}

/** Dormers every second tile, even about the middle of the roof. An odd front
 * has them on whole tiles, sharing the tile between two; an even one has them
 * across two tiles each. */
function dormerRow(width: number, { style, size, up }: NonNullable<FinishArgs["dormers"]>) {
  if (width % 2 === 0) {
    return Array.from({ length: width / 2 - 1 }, (_, i) =>
      place(`DORMER_${size}_${style}`, "dormers", 1 + 2 * i, up),
    ).flat();
  }
  const { x, y, h } = FRONT_PIECES[`DORMERS_${size}_${style}`];
  return Array.from({ length: width - 2 }, (_, i) => {
    // Left end, dormer, the tile two share, dormer, right end.
    const part = i === 0 ? 0 : i === width - 3 ? 3 : i % 2 === 1 ? 1 : 2;
    return Array.from({ length: h }, (_, down): FinishCell => ({
      layer: "dormers",
      col: 1 + i,
      up: up + h - 1 - down,
      ref: [x + part, y + down],
    }));
  }).flat();
}
