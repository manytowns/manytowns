/**
 * Centre a small room on the screen. The engine's camera never scrolls past a
 * map's edge, so a room smaller than the viewport is pinned to the top-left
 * corner. Padding the map with sealed void up to a screen-sized minimum lets
 * the camera follow the player and the room sit mid-screen.
 *
 * Works on the finished files, so a room is authored at its own origin and
 * every coordinate (tiles, objects, WAM areas) moves by the same offset.
 * Hand-placed props follow through the overlay merge's door re-anchor.
 */
import { INTENTIONAL_COLLISION } from "../tmj.ts";
import type { TmjLayer, TmjMap, TmjObjectLayer, TmjTileLayer } from "../tmj.ts";
import type { WamFile } from "../wam.ts";

/**
 * A little more than the engine shows at its default zoom on a common
 * window (about 27 x 17 tiles), so a modest zoom-out still stays centred.
 */
export const SCREEN_MIN_TILES = { width: 40, height: 26 } as const;

export interface RoomPadding {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The offset and new size for a map padded to at least `min`; undefined when it already fits. */
export function roomPadding(
  width: number,
  height: number,
  min: { width: number; height: number } = SCREEN_MIN_TILES,
): RoomPadding | undefined {
  const padded = { width: Math.max(width, min.width), height: Math.max(height, min.height) };
  if (padded.width === width && padded.height === height) return undefined;
  return {
    left: Math.floor((padded.width - width) / 2),
    top: Math.floor((padded.height - height) / 2),
    ...padded,
  };
}

function isTileLayer(layer: { type: string }): layer is TmjTileLayer {
  return layer.type === "tilelayer";
}

function tileLayers(map: TmjMap): TmjTileLayer[] {
  const flat: TmjTileLayer[] = [];
  for (const layer of map.layers) {
    if (layer.type === "group") flat.push(...layer.layers.filter(isTileLayer));
    else if (isTileLayer(layer)) flat.push(layer);
  }
  return flat;
}

export function padRoomToScreen(
  files: { tmj: TmjMap; wam: WamFile },
  min: { width: number; height: number } = SCREEN_MIN_TILES,
): { tmj: TmjMap; wam: WamFile } {
  const { tmj, wam } = files;
  const pad = roomPadding(tmj.width, tmj.height, min);
  if (pad === undefined) return files;
  const { width: W, height: H } = tmj;
  const dx = pad.left * tmj.tilewidth;
  const dy = pad.top * tmj.tileheight;
  const inside = (x: number, y: number): boolean =>
    x >= pad.left && x < pad.left + W && y >= pad.top && y < pad.top + H;

  // The margin is sealed with the room's own collider tile, so nobody can
  // step off an exit row into the void.
  const colliderGid = tileLayers(tmj)
    .find((layer) => layer.name === "collisions")
    ?.data.find((gid) => gid !== 0);

  const padTiles = (layer: TmjTileLayer): TmjTileLayer => {
    const fill = layer.name === "collisions" && colliderGid !== undefined ? colliderGid : 0;
    const data = new Array<number>(pad.width * pad.height).fill(fill);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        data[(y + pad.top) * pad.width + x + pad.left] = layer.data[y * W + x] ?? 0;
      }
    }
    // The game draws people behind or in front of a layer by the row in its name ("above-props@6").
    const name = layer.name.replace(/@(\d+)$/u, (_, row: string) => `@${Number(row) + pad.top}`);
    return { ...layer, name, width: pad.width, height: pad.height, data };
  };
  const padObjects = (layer: TmjObjectLayer): TmjObjectLayer => ({
    ...layer,
    objects: layer.objects.map((object) => ({ ...object, x: object.x + dx, y: object.y + dy })),
  });
  const padLeaf = (layer: TmjTileLayer | TmjObjectLayer): TmjTileLayer | TmjObjectLayer =>
    isTileLayer(layer) ? padTiles(layer) : padObjects(layer);
  const layers: TmjLayer[] = tmj.layers.map((layer) =>
    layer.type === "group" ? { ...layer, layers: layer.layers.map(padLeaf) } : padLeaf(layer),
  );

  const padded: TmjMap = { ...tmj, width: pad.width, height: pad.height, layers };
  const before = (tmj as { [INTENTIONAL_COLLISION]?: Set<number> })[INTENTIONAL_COLLISION];
  const intentional = new Set<number>();
  for (const index of before ?? []) {
    intentional.add((Math.floor(index / W) + pad.top) * pad.width + (index % W) + pad.left);
  }
  for (let y = 0; y < pad.height; y++) {
    for (let x = 0; x < pad.width; x++) {
      if (!inside(x, y)) intentional.add(y * pad.width + x);
    }
  }
  Object.defineProperty(padded, INTENTIONAL_COLLISION, { value: intentional, enumerable: false });

  return {
    tmj: padded,
    wam: {
      ...wam,
      areas: wam.areas.map((area) => ({ ...area, x: area.x + dx, y: area.y + dy })),
    },
  };
}
