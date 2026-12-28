import { join } from "node:path";
import type { ProcessedPack } from "./types.ts";

/**
 * LPC-Revised roofing kits — curated extraction from
 * lpc-revised-upstream/Structure/Roofing per the catalog's mining rule
 * ("curated extraction, not direct registration"). Consumed by the
 * lpcr-mansard band recipe (packs/building-bands.ts), which was derived
 * pixel-exact from the upstream Test Landscape house (16,674/16,676 roof px
 * reproduced; 2 hand-touched scene pixels documented irreproducible).
 *
 * No wangsets: the banded stamp resolves raw (col,row) refs. The composed
 * sheet bakes the ONE sub-tile placement in the kit — the deck fascia strip
 * renders at dy=-8 in the upstream assembly, which tile layers cannot
 * express — via tools/compose-lpcr-mansard.py (dev-composed + rsynced, like
 * the prefab atlases; regenerate with that tool if geometry drifts).
 */

const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");
const COPYRIGHT =
  "LPC Revised Roofing — Lanea Zimmerman (Sharm) / Eliza Wyatt (DeathsDarling); " +
  "OGA-BY 3.0 elected (CREDITS-lpcr-roofing.txt ships)";

function roofingSheetPack(
  name: string,
  dir: string,
  file: string,
  columns: number,
  rows: number,
): ProcessedPack {
  return {
    retoneLut: true,
    source: {
      image: join(REPO_ROOT, "assets", dir, file),
      tileSize: 32,
      columns,
      rows,
      margin: 0,
      spacing: 0,
    },
    pack: {
      name,
      image: `tilesets/${name}.png`,
      imageWidth: columns * 32,
      imageHeight: rows * 32,
      tileWidth: 32,
      tileHeight: 32,
      columns,
      tileCount: columns * rows,
      margin: 0,
      spacing: 0,
      collides: [], // collision is builder-owned
      wangSets: [],
      copyright: COPYRIGHT,
    },
  };
}

/** Gable Shingle Roof A — slope planes, hip diagonals, side edges (6 families, 12x5 blocks). */
export const PACK_LPCR_ROOF_GABLE = roofingSheetPack(
  "lpcr-roofing-gable",
  "lpcr-roofing",
  "gable-shingle-a.png",
  24,
  15,
);
/** Flat Shingle Roof A — mansard deck planes (6 families, 12x4 blocks). */
export const PACK_LPCR_ROOF_FLAT = roofingSheetPack(
  "lpcr-roofing-flat",
  "lpcr-roofing",
  "flat-shingle-a.png",
  24,
  12,
);
/** Roof Trim — ridge/rake/fascia overlay strips (12 colorways, 12x3 blocks). */
export const PACK_LPCR_ROOF_TRIM = roofingSheetPack(
  "lpcr-roofing-trim",
  "lpcr-roofing",
  "roof-trim.png",
  48,
  9,
);
/** Composed deck-fascia cells (4 cols x 6 family rows; tools/compose-lpcr-mansard.py). */
export const PACK_LPCR_MANSARD_COMPOSED = roofingSheetPack(
  "lpcr-mansard-composed",
  "lpc-composed",
  "lpcr-mansard.png",
  4,
  6,
);

export const LPCR_ROOFING_PACKS: ProcessedPack[] = [
  PACK_LPCR_ROOF_GABLE,
  PACK_LPCR_ROOF_FLAT,
  PACK_LPCR_ROOF_TRIM,
  PACK_LPCR_MANSARD_COMPOSED,
];
