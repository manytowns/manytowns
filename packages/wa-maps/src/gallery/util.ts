import type { TmjGroupLayer, TmjMap, TmjTileLayer } from "../tmj.ts";

/** All tile layers, depth-first through groups, in render order. */
export function flatLayers(tmj: TmjMap): TmjTileLayer[] {
  const out: TmjTileLayer[] = [];
  const walk = (ls: TmjMap["layers"]) => {
    for (const l of ls) {
      if (l.type === "group") walk((l as TmjGroupLayer).layers);
      else if (l.type === "tilelayer") out.push(l as TmjTileLayer);
    }
  };
  walk(tmj.layers);
  return out;
}

/** Render-order index of the first layer named `name` (-1 if absent). */
export function layerIndex(tmj: TmjMap, name: string): number {
  return flatLayers(tmj).findIndex((l) => l.name === name);
}

/** Render-order index of the first layer whose name starts with `base@` or is `base`. */
export function bandIndex(tmj: TmjMap, base: string): number {
  return flatLayers(tmj).findIndex(
    (l) => l.name === base || l.name.startsWith(`${base}@`),
  );
}

/** True if any layer in band `base` has a non-zero gid at (x,y). */
export function bandHasArt(
  tmj: TmjMap,
  base: string,
  x: number,
  y: number,
): boolean {
  const w = tmj.width;
  return flatLayers(tmj).some(
    (l) =>
      (l.name === base || l.name.startsWith(`${base}@`)) &&
      (l.data[y * w + x] ?? 0) !== 0,
  );
}

/** True if the `collisions` layer has a collider at (x,y). */
export function collidesAt(tmj: TmjMap, x: number, y: number): boolean {
  const coll = flatLayers(tmj).find((l) => l.name === "collisions");
  return !!coll && (coll.data[y * tmj.width + x] ?? 0) !== 0;
}

/**
 * Mandatory render-assert primitive (the plan's `defaultRenderAssert`):
 * throw unless EVERY probe cell has art in its band. Probes are `[band, x, y]`
 * tuples in absolute (origin-offset) bay coords. Lets a render case prove "the
 * recipe drew into the bands it targets" in one call — the floor that replaces
 * the silent `c.assert?.()` no-op. Richer cases still write bespoke asserts.
 */
export function assertBandArt(
  tmj: TmjMap,
  probes: readonly (readonly [band: string, x: number, y: number])[],
): void {
  for (const [band, x, y] of probes)
    if (!bandHasArt(tmj, band, x, y))
      throw new Error(`render assert: no "${band}" art at (${x},${y})`);
}

/** Topmost non-zero gid in band `base` at (x,y), or 0 if none. */
export function bandGid(
  tmj: TmjMap,
  base: string,
  x: number,
  y: number,
): number {
  const w = tmj.width;
  let gid = 0;
  for (const l of flatLayers(tmj))
    if (l.name === base || l.name.startsWith(`${base}@`)) {
      const v = l.data[y * w + x] ?? 0;
      if (v !== 0) gid = v;
    }
  return gid;
}

/**
 * True if any `accent` cell drew a tile OUTSIDE the base palette. The base
 * palette is sampled from the bay's OUTER BORDER, which every terrain bay
 * leaves as the unaccented fill (accents are painted interior). Discriminates
 * "an accent MATERIAL actually resolved a transition tile" from the vacuous
 * "the always-full base band has some tile at (x,y)" — no hard-coded gids.
 */
export function accentResolved(
  tmj: TmjMap,
  base: string,
  accent: readonly (readonly [x: number, y: number])[],
): boolean {
  const w = tmj.width;
  const h = tmj.height;
  const palette = new Set<number>();
  for (let x = 0; x < w; x++) {
    palette.add(bandGid(tmj, base, x, 0));
    palette.add(bandGid(tmj, base, x, h - 1));
  }
  for (let y = 0; y < h; y++) {
    palette.add(bandGid(tmj, base, 0, y));
    palette.add(bandGid(tmj, base, w - 1, y));
  }
  return accent.some(([x, y]) => !palette.has(bandGid(tmj, base, x, y)));
}
