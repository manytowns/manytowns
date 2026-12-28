import type { TmjGroupLayer, TmjMap, TmjTileLayer } from "../src/tmj.ts";

/**
 * Depth-sublayer-aware lookup: object bands emit as `base@row`
 * sublayers (props@9, above-flora@8). Tests assert against the band's
 * COMPOSITE — matching sublayers merged in emit order (southern rows
 * later), which is exactly what the renderer composites — so band-level
 * assertions survive the sub-banding without caring how many sublayers
 * a scene produced. Exact names (ground, structures, collisions) pass
 * straight through.
 */
export function bandLayer(map: TmjMap, base: string): TmjTileLayer | undefined {
  const matches: TmjTileLayer[] = [];
  const walk = (layers: TmjMap["layers"]) => {
    for (const l of layers) {
      if (l.type === "group") walk((l as TmjGroupLayer).layers);
      else if (l.type === "tilelayer" && (l.name === base || l.name.startsWith(`${base}@`)))
        matches.push(l as TmjTileLayer);
    }
  };
  walk(map.layers);
  if (matches.length === 0) return undefined;
  if (matches.length === 1) return matches[0];
  const merged: TmjTileLayer = {
    ...matches[0]!,
    name: base,
    data: [...matches[0]!.data],
  };
  for (const m of matches.slice(1)) {
    m.data.forEach((gid, i) => {
      if (gid !== 0) merged.data[i] = gid;
    });
  }
  return merged;
}
