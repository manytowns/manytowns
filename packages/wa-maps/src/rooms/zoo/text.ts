import type { RoomBuilder } from "../../builder.ts";
import { SYNTHETIC_PACK, glyphTile } from "../../synthetic-pack.ts";

/**
 * Stamp a short UPPERCASE string as synthetic glyph tiles on a layer, left
 * to right from (x, y). Spaces/unknown chars advance a cell but paint
 * nothing. Used for in-world labels (hall names, EXIT markers). Clips at the
 * room edge.
 */
export function stampText(
  room: RoomBuilder,
  layerName: string,
  x: number,
  y: number,
  text: string,
): void {
  const layer = room.layer(layerName);
  const s = text.toUpperCase();
  for (let i = 0; i < s.length; i++) {
    const cx = x + i;
    if (cx < 0 || cx >= room.width || y < 0 || y >= room.height) continue;
    const tile = glyphTile(s[i]!);
    if (tile >= 0) layer.set(cx, y, room.gid(SYNTHETIC_PACK.name, tile));
  }
}
