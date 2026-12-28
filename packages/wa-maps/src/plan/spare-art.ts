import type { TmjMap } from "../tmj.ts";

/** The low bits of a tile say which it is; the others turn it round. */
const TILE_OF = 0x1fffffff;

/** Only the art a room really shows: a running game may not have the newest sheets yet. */
export function withoutSpareArt(map: TmjMap): void {
  const rows: number[][] = [];
  const read = (layers: TmjMap["layers"]): void => {
    for (const layer of layers) {
      if ("layers" in layer) read(layer.layers);
      else if ("data" in layer) rows.push(layer.data);
    }
  };
  read(map.layers);
  const shown = new Set(rows.flat().map((tile) => tile & TILE_OF));
  const moved = new Map<number, number>();
  let next = 1;
  map.tilesets = map.tilesets.filter((tileset) => {
    const own = Array.from({ length: tileset.tilecount }, (_, index) => tileset.firstgid + index);
    if (!own.some((tile) => shown.has(tile))) return false;
    // Tiles are counted on from one sheet to the next.
    own.forEach((tile, index) => moved.set(tile, next + index));
    tileset.firstgid = next;
    next += tileset.tilecount;
    return true;
  });
  for (const row of rows) {
    row.forEach((tile, index) => {
      const to = moved.get(tile & TILE_OF);
      if (to) row[index] = ((tile & ~TILE_OF) | to) >>> 0;
    });
  }
}
