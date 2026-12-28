import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { RoomBuilder } from "../src/builder.ts";
import {
  addSceneMarks,
  SCENE_LAYERS,
  SCENE_MARKS,
  SCENE_MARKS_TILESET,
  sceneMarksPng,
} from "../src/scene-marks.ts";
import { lintTmj } from "../src/validate.ts";

describe("the ground action mode draws on", () => {
  it("lies empty and right under the figures", () => {
    const builder = new RoomBuilder(8, 6);
    builder.floorLayer();
    const map = builder.build();
    const before = lintTmj(map);
    addSceneMarks(map, "tilesets/scene-marks.png");
    expect(lintTmj(map)).toEqual(before);
    const names = map.layers.map(({ name }) => name);
    const own = Object.values(SCENE_LAYERS);
    const figures = names.indexOf("floorLayer");
    expect(names.slice(figures - own.length, figures)).toEqual(own);
    const layers = map.layers.filter(({ name }) => own.some((layer) => layer === name));
    expect(layers.every((layer) => layer.type === "tilelayer" && !layer.data.some(Boolean))).toBe(
      true,
    );
  });

  it("has a tile for every mark, each with something on it", () => {
    const png = PNG.sync.read(sceneMarksPng());
    const count = Object.keys(SCENE_MARKS).length;
    const cell = png.width / count;
    expect([cell, png.height]).toEqual([34, 34]);
    for (let tile = 0; tile < count; tile++) {
      const inked = Array.from({ length: cell * cell }, (_, at) => {
        const x = tile * cell + (at % cell);
        return png.data[(Math.floor(at / cell) * png.width + x) * 4 + 3]!;
      }).some(Boolean);
      expect(inked).toBe(true);
    }
    expect(SCENE_MARKS_TILESET).toBe("scene-marks");
  });
});
