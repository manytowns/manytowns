/**
 * What a built map keeps walkers off. Apart from map-view.ts so that our tests can use it:
 * whatever they import brings its types along, and that file is written for a browser.
 */
import type { TmjMap } from "../src/tmj.ts";

export interface Layer {
  type: string;
  name: string;
  visible?: boolean;
  offsety?: number;
  data?: number[];
  layers?: Layer[];
}

/** Which tiles a built map keeps walkers off. */
export function shutTiles(tmj: TmjMap): (x: number, y: number) => boolean {
  const find = (layers: readonly Layer[]): number[] | undefined => {
    for (const layer of layers) {
      const data = layer.name === "collisions" ? layer.data : layer.layers && find(layer.layers);
      if (data) return data;
    }
    return undefined;
  };
  const data = find(tmj.layers as unknown as Layer[]) ?? [];
  return (x, y) => Boolean(data[y * tmj.width + x]);
}
