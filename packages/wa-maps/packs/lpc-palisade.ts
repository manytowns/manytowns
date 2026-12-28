import type { FeatureKit, Prefab } from "../src/builder/kits.ts";
import { PACK_LPCT_FENCE_MED } from "./lpc-imported.ts";

/**
 * The tall log stockade of the LPC medieval fence sheet (bluecarrot16,
 * fence_medieval.png, columns 8-11, rows 12-15): a two-tile-tall wall of
 * sharpened logs, painted with paintLinearFeature as two kits:
 *
 *  - PALISADE_RUN: an east-west run, two tiles tall. The sheet's far-side
 *    tiles are used for near-side runs too: its near-side tiles carry a stub
 *    of side lashing on every tile, which only suits a two-tile-wide pen;
 *  - PALISADE_SIDE: a north-south run, seen end on: a log top every tile
 *    with the lashing between, drawn at the cell's west edge.
 *
 * Contract for a ring: a side run stands in the SAME column as the first
 * cell of the east-west runs (west side) or their last cell, the end post
 * (east side). Paint the side runs first and let the east-west runs
 * overwrite the cells they share, so the corner posts stand in front of the
 * lashing.
 */
const pack = PACK_LPCT_FENCE_MED.pack.name;

export const PALISADE_RUN: FeatureKit = {
  pack,
  height: 2,
  rowOffsets: [0, 1],
  roles: {
    h: [
      { col: 8, row: 12 },
      { col: 9, row: 12 },
    ],
    "end-w": [{ col: 8, row: 12 }],
    "end-e": [{ col: 10, row: 12 }],
  },
  fallbacks: { isolated: "end-e" },
};

/**
 * East ends that meet a side run. The plain end post (col 10, row 12) carries
 * its lashing half a tile east of the post, so a side run, which hugs its
 * cell's west edge, met it as a doubled, stepped column. These take the end
 * pieces whose lashing lies in the side run's own line:
 *  - PALISADE_RUN_END_SOUTHWARD: the wall turns south from the end (a
 *    north-east corner): post top with the lashing running down from it;
 *  - PALISADE_RUN_END_NORTHWARD: the wall arrives from the north (a
 *    south-east corner): the lashing stub above a full post.
 */
export const PALISADE_RUN_END_SOUTHWARD: FeatureKit = {
  ...PALISADE_RUN,
  roles: { ...PALISADE_RUN.roles, "end-e": [{ col: 11, row: 12 }] },
};

export const PALISADE_RUN_END_NORTHWARD: FeatureKit = {
  ...PALISADE_RUN,
  roles: { ...PALISADE_RUN.roles, "end-e": [{ col: 11, row: 14 }] },
};

/** A run whose east end is closed by something else's post (a gate leaf). */
export const PALISADE_RUN_TO_LEAF: FeatureKit = {
  ...PALISADE_RUN,
  roles: { ...PALISADE_RUN.roles, "end-e": [{ col: 9, row: 12 }] },
};

export const PALISADE_SIDE: FeatureKit = {
  pack,
  height: 1,
  rowOffsets: [0],
  roles: {
    v: [{ col: 11, row: 14 }],
    "end-n": [{ col: 11, row: 14 }],
    "end-s": [{ col: 11, row: 14 }],
  },
  fallbacks: { isolated: "v" },
};

/**
 * One side-run tile as a ground decal. The run's top row has clear pixels
 * between its log tips, so where a side run meets a run to its SOUTH, stamp
 * this under the run's top-row corner cell to carry the side line into it.
 */
export const PALISADE_SIDE_UNDER: Prefab = {
  pack,
  x: 11,
  y: 14,
  w: 1,
  h: 1,
  footprintRows: 0,
  class: "ground-decal",
};

/**
 * Gate leaves, from the sheet's plank palisade (rows 18-19): two tiles tall
 * like the stockade, but sawn planks between posts, so a leaf reads as a made
 * door against the wall's rough logs.
 *
 *  - PALISADE_LEAF: one leaf seen face on, two tiles wide (an east-west wall);
 *  - PALISADE_LEAF_END: the post that closes a leaf's east end;
 *  - PALISADE_LEAF_SIDE: a shut leaf in a north-south wall, seen end on.
 */
export const PALISADE_LEAF: Prefab = {
  pack,
  x: 0,
  y: 18,
  w: 2,
  h: 2,
  footprintRows: 1,
  class: "prop",
};

export const PALISADE_LEAF_END: Prefab = {
  pack,
  x: 2,
  y: 18,
  w: 1,
  h: 2,
  footprintRows: 1,
  class: "prop",
};

export const PALISADE_LEAF_SIDE: Prefab = {
  pack,
  x: 3,
  y: 18,
  w: 1,
  h: 2,
  footprintRows: 1,
  class: "prop",
};
