import { PNG } from "pngjs";
import { shippedPacks } from "../../packs/shipped.ts";
import { EXTRUSION } from "../../src/process-assets.ts";
import { WORLD_TILE_PX } from "../../src/tile-size.ts";

const sheets = new Map<string, Uint8Array>();

/** A tileset's picture at its shipped size, with nothing drawn on it. */
export function blankArt(tileset: string): Uint8Array {
  const known = sheets.get(tileset);
  if (known) return known;
  const pack = shippedPacks().find((entry) => entry.pack.name === tileset)?.pack;
  if (!pack) throw new Error(`no such tileset: ${tileset}`);
  const pitch = WORLD_TILE_PX + 2 * EXTRUSION;
  const bytes = PNG.sync.write(
    new PNG({
      width: pack.columns * pitch,
      height: Math.ceil(pack.tileCount / pack.columns) * pitch,
    }),
  );
  sheets.set(tileset, bytes);
  return bytes;
}
