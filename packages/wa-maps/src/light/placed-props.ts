/**
 * Hand-placed props as the shadow bake sees them. Props placed in the map
 * editor live in the served room file, which the build never reads, so a
 * tracked snapshot (the game's tools/snapshot-placed-props.ts) records where each one
 * will stand after the next overlay merge and which atlas tiles draw it. The
 * bake then gives them the same shadows as compiled props. A prop placed or
 * moved after the snapshot keeps its old shadow until the snapshot is taken
 * again; its light, if it has any, is the game client's and follows at once.
 */
import type { Pixels, PlacedSprite } from "./bake.ts";

export interface PlacedProp {
  /** Prefab name without its collection prefix, e.g. `BRAZIER_LIT`. */
  prefab: string;
  /** Top-left corner of the prop's picture in the room, in pixels. */
  x: number;
  y: number;
  /** The shipped pack atlas that draws it, and its column count. */
  pack: string;
  columns: number;
  /** The prop's rectangle on that atlas, in tiles. */
  tile: { x: number; y: number; width: number; height: number };
}

/** Rooms keyed by build path (`millbrook`, `interiors/millbrook/hall`). */
export type PlacedPropSnapshot = Readonly<Record<string, readonly PlacedProp[]>>;

const TILE = 32;

/** Cut one prop out of its pack atlas, plain or extruded (1px guard round each tile). */
export function placedPropPixels(prop: PlacedProp, atlas: Pixels): Pixels | undefined {
  const extruded = atlas.width === prop.columns * (TILE + 2);
  if (!extruded && atlas.width !== prop.columns * TILE) return undefined;
  const step = extruded ? TILE + 2 : TILE;
  const margin = extruded ? 1 : 0;
  const width = prop.tile.width * TILE;
  const height = prop.tile.height * TILE;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let ty = 0; ty < prop.tile.height; ty++) {
    for (let tx = 0; tx < prop.tile.width; tx++) {
      const sx = margin + (prop.tile.x + tx) * step;
      const sy = margin + (prop.tile.y + ty) * step;
      if (sx + TILE > atlas.width || sy + TILE > atlas.height) return undefined;
      for (let v = 0; v < TILE; v++) {
        const from = ((sy + v) * atlas.width + sx) * 4;
        const to = ((ty * TILE + v) * width + tx * TILE) * 4;
        data.set(atlas.data.subarray(from, from + TILE * 4), to);
      }
    }
  }
  return { width, height, data };
}

/** The bake's sprites for one room; a prop whose atlas is missing still gives light. */
export function placedSprites(
  props: readonly PlacedProp[],
  atlasFor: (pack: string) => Pixels | undefined,
): PlacedSprite[] {
  return props.map((prop) => {
    const atlas = atlasFor(prop.pack);
    const pixels = atlas ? placedPropPixels(prop, atlas) : undefined;
    return { name: prop.prefab, x: prop.x, y: prop.y, ...(pixels ? { pixels } : {}) };
  });
}
