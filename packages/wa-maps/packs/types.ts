import type { TilesetPack } from "../src/pack.ts";
import type { SourceSheet } from "../src/process-assets.ts";

/**
 * A pack that flows through the asset pipeline: SOURCE sheet geometry in,
 * PROCESSED atlas out (repack/retone/downscale/extrude — process-assets.ts).
 */
export interface ProcessedPack {
  pack: TilesetPack;
  source: SourceSheet;
  /** Snap the atlas to the master palette at build time (off-spine packs). */
  retone?: boolean;
  /** For `retone`: the sheet's darkest and lightest, held still so that changing one prop leaves the
   * others' colors alone. Without it they are measured from the sheet at each build. */
  toneRange?: readonly [number, number];
  /**
   * Rank-preserving retone for LPC-authored sources: exact Liberated-
   * palette hits map via palette/liberated-lut.json (same ramp position,
   * zero step collisions); misses fall back to plain Oklab nearest into the
   * graded master. Takes precedence over `retone`.
   */
  retoneLut?: boolean;
  /** Atlas fix-up after repack (e.g. synthesize missing plain-base tiles). */
  postProcess?: (png: import("pngjs").PNG) => void;
  /**
   * Attestation that a human LOOKED at the art and judged its camera against
   * the canonical contract (ART-DIRECTION "Canonical camera"). REQUIRED for
   * AI-generated sources — build.ts refuses a generated pack without it, so
   * the generate-N-and-pick step can't silently ship an iso-drifted asset.
   * "avatar-band" = low front-oblique (props/characters interplay);
   * "hero-band" = an older camera for buildings — roof-plane dominant.
   */
  camera?: "avatar-band" | "hero-band";
}
