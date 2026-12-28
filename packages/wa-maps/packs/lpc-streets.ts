import { join } from "node:path";
import type { FeatureKit } from "../src/builder.ts";
import type { TilesetPack } from "../src/pack.ts";
import type { SourceSheet } from "../src/process-assets.ts";
import { REPO_ROOT } from "../src/env.ts";
import type { ProcessedPack } from "./types.ts";

/**
 * LPC Modern Streets (Faufilage, CC0). LPC environment art matches the avatar camera BY
 * CONSTRUCTION, so this pack needs no perspective judgment call. The source
 * kit ships the chainlink fence as two layerable sheets meant for pixel-level
 * assembly; they are put together in the compact atlas declared here. Retoned to the master palette
 * at build like every off-spine pack.
 */

const ASSETS = join(REPO_ROOT, "assets");

const FENCE_COLS = 9;
const FENCE_ROWS = 4;
const PACK_FENCE = "lpc-fence";

/**
 * Front-facing (W-E) chainlink: 3-tall base-anchored columns — selvage top,
 * self-tiling mesh, bottom band + ground studs; posts with anchor feet at
 * ends, a heavy box-foot gate post for isolated cells. Corner columns exist
 * in the atlas (nw/ne pass the bars through the foot for a strip continuing
 * below; sw/se carry the N-S ribbon through their upper tiles), but a corner
 * cell's upper rows share rows with an adjacent LPC_CHAINLINK_V run, so rings
 * painted with BOTH kits should stop the v run clear of the corner column
 * (the hub leaves corners as plain end posts and lets the strip abut them).
 * Atlas column per role: 0 h | 1 back-layer spare (unreferenced) | 2 end-w |
 * 3 end-e | 4 gate post | 5-8 corners. NOTE height 3 -> a run's y must be
 * >= 2, or the builder bounds-checks a negative row.
 */
export const LPC_CHAINLINK: FeatureKit = {
  pack: PACK_FENCE,
  height: 3,
  rowOffsets: [0, 1, 2],
  roles: {
    h: [{ col: 0, row: 0 }],
    "end-w": [{ col: 2, row: 0 }],
    "end-e": [{ col: 3, row: 0 }],
    isolated: [{ col: 4, row: 0 }],
    "corner-nw": [{ col: 5, row: 0 }],
    "corner-ne": [{ col: 6, row: 0 }],
    "corner-sw": [{ col: 7, row: 0 }],
    "corner-se": [{ col: 8, row: 0 }],
  },
  // no dedicated N-S art in the front kit: vertical stretches are the
  // height-1 LPC_CHAINLINK_V strip; stray v/T/cross cells get the gate post
  fallbacks: {
    v: "isolated",
    "end-n": "isolated",
    "end-s": "isolated",
    "t-n": "isolated",
    "t-e": "isolated",
    "t-s": "isolated",
    "t-w": "isolated",
    cross: "isolated",
  },
};

/**
 * Edge-on (N-S) chainlink strip: HEIGHT 1, one tile per cell, so contiguous
 * vertical runs never overlap-stamp the way a base-anchored column kit does
 * (each taller column would rewrite the rows of the cell above it — L14).
 * Twin bars + a narrow mesh ribbon; end-n = rounded bar tops, end-s = anchor
 * foot. Bars share the west-post x, so a strip hanging under a front run's
 * end-w post (the hub's W side) is pixel-continuous through the foot.
 */
export const LPC_CHAINLINK_V: FeatureKit = {
  pack: PACK_FENCE,
  height: 1,
  rowOffsets: [0],
  roles: {
    v: [
      { col: 1, row: 3 },
      { col: 2, row: 3 },
    ],
    "end-n": [{ col: 0, row: 3 }],
    "end-s": [{ col: 3, row: 3 }],
  },
  fallbacks: { isolated: "end-s" },
};

export const PACK_LPC_FENCE: ProcessedPack = {
  source: {
    image: join(ASSETS, "lpc-modern-streets/composed/chainlink-atlas.png"),
    tileSize: 32,
    columns: FENCE_COLS,
    rows: FENCE_ROWS,
    margin: 0,
    spacing: 0,
  } satisfies SourceSheet,
  pack: {
    name: PACK_FENCE,
    image: "tilesets/lpc-fence.png",
    imageWidth: FENCE_COLS * 32,
    imageHeight: FENCE_ROWS * 32,
    tileWidth: 32,
    tileHeight: 32,
    columns: FENCE_COLS,
    tileCount: FENCE_COLS * FENCE_ROWS,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [],
    copyright:
      "LPC Modern Streets (Faufilage), CC0 1.0 — composed chainlink atlas",
  } satisfies TilesetPack,
  retone: true,
  camera: "avatar-band", // LPC low front-oblique by construction
};
