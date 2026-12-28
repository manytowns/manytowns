import type { ProcessedPack } from "../packs/types.ts";
import {
  assertSourceExists,
  downscaleAtlas,
  extrudeAtlas,
  repackSheet,
  repackSheetBytes,
  retoneToPalette,
  retoneWithLut,
} from "./process-assets.ts";
import { AUTHOR_TILE_PX, WORLD_DOWNSCALE } from "./tile-size.ts";

/**
 * Build the shipped tileset atlas for every art pack: repack/retone/postProcess
 * at AUTHOR_TILE_PX (where the palette passes are tuned), then BOX-downscale to
 * the shipped size and extrude the 1px seam guard LAST.
 * The palette + LUT are INJECTED (not read here) so the transforms
 * are testable against a synthetic pack with no palette/ dependency. Returns
 * the PNG per pack; the caller writes them per map directory.
 */
export function processAtlases(
  packs: ProcessedPack[],
  palettes: {
    masterPalette: [number, number, number][];
    liberatedLut: {
      source: [number, number, number][];
      target: [number, number, number][];
    };
  },
  sourceBytes?: ReadonlyMap<string, Uint8Array>,
) {
  const { masterPalette, liberatedLut } = palettes;
  return packs.map((entry) => {
    const capturedSource = sourceBytes?.get(entry.source.image);
    if (sourceBytes && capturedSource === undefined) {
      throw new Error(
        `immutable atlas source snapshot is missing ${entry.pack.name} (${entry.source.image})`,
      );
    }
    if (!sourceBytes) assertSourceExists(entry.source.image, entry.pack.name);
    // scale = AUTHOR/source: 2 for 16px Kenney sheets, 1 (identity copy +
    // geometry check) for native-32 packs like the demo tiers.
    const scale = AUTHOR_TILE_PX / entry.source.tileSize;
    const atlas =
      capturedSource === undefined
        ? repackSheet(entry.source, scale)
        : repackSheetBytes(entry.source, scale, capturedSource);
    // LPC sources retone rank-preserving via the Liberated LUT; other
    // retoned packs (Kenney fillers) keep the Oklab snap into the graded master.
    if (entry.retoneLut) retoneWithLut(atlas, liberatedLut, masterPalette);
    else if (entry.retone) retoneToPalette(atlas, masterPalette, entry.toneRange);
    entry.postProcess?.(atlas);
    const shipped = downscaleAtlas(atlas, WORLD_DOWNSCALE);
    const rows = entry.pack.tileCount / entry.pack.columns;
    const png = entry.pack.extruded
      ? extrudeAtlas(shipped, entry.pack.tileWidth, entry.pack.tileHeight, entry.pack.columns, rows)
      : shipped;
    return { name: entry.pack.name, png };
  });
}
