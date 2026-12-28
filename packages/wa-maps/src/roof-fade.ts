import type { TmjLayer, TmjMap } from "./tmj.ts";

/**
 * A roof with nothing under it but floor (a pavilion) goes see-through for
 * the walker who steps under it, so they can see themselves and the floor.
 *
 * The map carries everything the engine needs: the roof (its slopes and the
 * face of its gable) on layers of its own, the same roof again on hidden
 * layers at falling opacity (the engine draws a tile layer at its Tiled
 * opacity), and an area over the covered ground. The room's script
 * (client/roof-fade-script.ts) steps through those layers when the walker
 * enters or leaves the area. It changes that walker's screen only.
 */

/** Opacity of each see-through step, from the first to the resting one. */
export const ROOF_FADE_OPACITIES: readonly number[] = [0.6, 0.25];

const AREA_PREFIX = "under-roof-";

/** Layer name stems by part of the roof. The slopes hang over the walker
 * (`above-`); the gable's face stands behind them, so it sorts with the things
 * on the ground and still casts a shadow (`structures`). */
const STEMS = {
  roof: "above-roof",
  "roof-detail": "above-roof-detail",
  wall: "structures-roof",
} as const;
// Longest stem first, so `above-roof-detail` is not read as `above-roof`.
const LAYER = new RegExp(
  `^(?:${Object.values(STEMS)
    .sort((a, b) => b.length - a.length)
    .join("|")})-(.+?)(?:-f(\\d+))?@\\d+$`,
);

export function roofFadeAreaName(id: string): string {
  return `${AREA_PREFIX}${id}`;
}

/**
 * The layer a part of the roof is drawn on. `step` 0 is the solid roof; step
 * n is the copy at `ROOF_FADE_OPACITIES[n - 1]`.
 */
export function roofFadeLayerName(
  id: string,
  part: keyof typeof STEMS,
  row: number,
  step = 0,
): string {
  return `${STEMS[part]}-${id}${step > 0 ? `-f${step}` : ""}@${row}`;
}

export interface FadingRoof {
  /** Name of the Tiled area over the ground the roof covers. */
  area: string;
  /** Layer paths as the engine names them, the solid roof first, then each
   * see-through step. */
  stages: string[][];
}

/** Every fading roof a built map carries, in the order of their areas. A map
 * with no layers (a stub in a test) has none. */
export function fadingRoofs(map: Partial<Pick<TmjMap, "layers">>): FadingRoof[] {
  const areas: string[] = [];
  const tileLayers: string[] = [];
  const walk = (layers: readonly TmjLayer[], prefix: string) => {
    for (const layer of layers) {
      if (layer.type === "group") walk(layer.layers, `${prefix}${layer.name}/`);
      else if (layer.type === "tilelayer") tileLayers.push(`${prefix}${layer.name}`);
      else {
        for (const object of layer.objects) {
          if (object.type === "area" && object.name.startsWith(AREA_PREFIX)) {
            areas.push(object.name);
          }
        }
      }
    }
  };
  walk(map.layers ?? [], "");
  return areas.map((area) => {
    const id = area.slice(AREA_PREFIX.length);
    const stages: string[][] = [];
    for (const path of tileLayers) {
      const name = path.slice(path.lastIndexOf("/") + 1);
      const match = LAYER.exec(name);
      if (!match || match[1] !== id) continue;
      (stages[Number(match[2] ?? 0)] ??= []).push(path);
    }
    for (let step = 0; step < stages.length; step++) {
      if (!stages[step]) throw new Error(`fadingRoofs: ${area} has no layer for step ${step}`);
    }
    if (stages.length < 2) throw new Error(`fadingRoofs: ${area} has no see-through layers`);
    return { area, stages };
  });
}
