import { assertSourceAllowed } from "../packs/catalog.ts";
import type { ProcessedPack } from "../packs/types.ts";
import { AUTHOR_TILE_PX, WORLD_TILE_PX } from "./tile-size.ts";

/**
 * Rewrite each art pack's EMITTED geometry to the shipped tile size:
 * assert the source is shippable, that it was
 * hand-authored at AUTHOR_TILE_PX, and that AI-generated art is camera-attested,
 * then flag it extruded at WORLD_TILE_PX so toTmjTileset stamps the shipped
 * geometry. MUTATES the packs in place (they are the shared SHIPPED_PACKS
 * singleton). Policy checks run on every call; an already-extruded pack is
 * accepted only when its emitted geometry still matches WORLD_TILE_PX.
 */
export function rewritePackGeometry(packs: ProcessedPack[]): void {
  for (const entry of packs) {
    assertSourceAllowed(entry.source.image);
    if (entry.source.image.includes("/generated/") && entry.camera == null) {
      throw new Error(
        `pack "${entry.pack.name}" is AI-generated but not camera-attested — ` +
          `judge the sprite against the canonical camera (docs/art.md) ` +
          `and set camera: "avatar-band" (or "hero-band") on its ProcessedPack`,
      );
    }
    if (entry.pack.extruded) {
      if (entry.pack.tileWidth !== WORLD_TILE_PX || entry.pack.tileHeight !== WORLD_TILE_PX) {
        throw new Error(
          `extruded pack "${entry.pack.name}" emits ${entry.pack.tileWidth}x${entry.pack.tileHeight}px tiles, expected ${WORLD_TILE_PX}x${WORLD_TILE_PX}px`,
        );
      }
      continue;
    }
    if (entry.pack.tileWidth !== AUTHOR_TILE_PX || entry.pack.tileHeight !== AUTHOR_TILE_PX) {
      throw new Error(
        `pack "${entry.pack.name}" authored at ${entry.pack.tileWidth}px, expected ${AUTHOR_TILE_PX}px`,
      );
    }
    entry.pack.extruded = true;
    entry.pack.tileWidth = WORLD_TILE_PX;
    entry.pack.tileHeight = WORLD_TILE_PX;
  }
}
