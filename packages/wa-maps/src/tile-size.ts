/**
 * Shipped vs authoring tile resolution.
 *
 * Packs are authored and shipped at their native 32px LPC grid. Platform-owned
 * WOKAs use native 64px LPC frames in the patched play client, preserving the
 * intended roughly two-tile character-to-world scale without shrinking the
 * environment atlas.
 *
 * Everything EMITTED uses `WORLD_TILE_PX`: the map header tilewidth/tileheight,
 * each tileset's tilewidth/tileheight + image dims, WAM area pixel coords, TMJ
 * object-area pixel coords, and the synthetic collision pack. Set
 * Keeping author and world tile sizes separate still makes accidental geometry
 * drift fail closed, while `WORLD_DOWNSCALE = 1` makes the asset bridge lossless.
 */
export const AUTHOR_TILE_PX = 32;
export const WORLD_TILE_PX = 32;

if (AUTHOR_TILE_PX % WORLD_TILE_PX !== 0) {
  throw new Error(
    `AUTHOR_TILE_PX (${AUTHOR_TILE_PX}) must be an integer multiple of WORLD_TILE_PX (${WORLD_TILE_PX})`,
  );
}

/** Integer factor bridging authoring resolution to shipped (e.g. 32/16 = 2). */
export const WORLD_DOWNSCALE = AUTHOR_TILE_PX / WORLD_TILE_PX;
