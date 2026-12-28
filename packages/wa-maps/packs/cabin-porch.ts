/**
 * Porch and pavilion posts for timber buildings.
 *
 * The medieval fence sheet has one tall lashed log, two tiles high, at a
 * tile's west edge. Posts here run three or four tiles, from the eave to the
 * front of the deck, and stand mid-tile, where the same sheet's low rail has
 * its own posts. So this pack reads that sheet and cuts two tiles from the
 * log at build time: a length that repeats, and a foot that ends where the
 * rail's posts end. It also draws two tiles of roof shade, so a deck reads as
 * floor under a roof and not as more wall. Compiled tiles only; not in the editor's collection.
 */
import type { PNG } from "pngjs";
import { PACK_LPCT_FENCE_MED } from "./lpc-imported.ts";
import type { ProcessedPack } from "./types.ts";

const T = 32;
/** The log on the fence sheet, below the lashing and the pale cut top. */
const LOG = { x: 3 * T, top: 14 * T + 18, bottom: 16 * T, w: 7 };
/** Where the rail's own posts stand and end within a tile. */
const POST_X = 12;
const FOOT = 25;

export const PORCH_POST = {
  length: [0, 0],
  foot: [1, 0],
} as const satisfies Record<string, readonly [number, number]>;

/** Shade the roof throws on the deck: the back row, then the row before it. */
export const PORCH_SHADE = {
  deep: [2, 0],
  fading: [3, 0],
} as const satisfies Record<string, readonly [number, number]>;
/** Shade alpha per 8-pixel band, from the back of the deck forward. */
const SHADE_BANDS = { deep: [150, 135, 118, 100], fading: [82, 62, 42, 20] } as const;

/** Redraw the fence atlas so that only the post and shade tiles are left on it. */
export function cutPorchPosts(png: PNG): void {
  const source = Buffer.from(png.data);
  png.data.fill(0);
  const copy = (col: number, fromY: number, rows: number) => {
    for (let y = 0; y < rows; y++) {
      const start = ((fromY + y) * png.width + LOG.x) * 4;
      source.copy(png.data, (y * png.width + col * T + POST_X) * 4, start, start + LOG.w * 4);
    }
  };
  copy(PORCH_POST.length[0], LOG.top, T);
  copy(PORCH_POST.foot[0], LOG.bottom - FOOT, FOOT);
  for (const kind of ["deep", "fading"] as const) {
    for (let y = 0; y < T; y++) {
      for (let x = 0; x < T; x++) {
        const o = (y * png.width + PORCH_SHADE[kind][0] * T + x) * 4;
        png.data[o + 3] = SHADE_BANDS[kind][Math.floor(y / 8)]!;
      }
    }
  }
}

export const PACK_CABIN_PORCH: ProcessedPack = {
  ...PACK_LPCT_FENCE_MED,
  postProcess: cutPorchPosts,
  pack: {
    ...PACK_LPCT_FENCE_MED.pack,
    name: "props-cabin-porch",
    image: "tilesets/props-cabin-porch.png",
    collides: [],
    wangSets: [],
  },
};
