import { describe, expect, it } from "vitest";
import type { TilesetPack } from "../src/pack.ts";
import { gameMaterialSwatch } from "../studio/room-material-swatches.ts";

const pack: TilesetPack = {
  name: "room-patterns",
  image: "tilesets/room-patterns.png",
  imageWidth: 256,
  imageHeight: 192,
  tileWidth: 32,
  tileHeight: 32,
  columns: 8,
  tileCount: 48,
  margin: 0,
  spacing: 0,
  collides: [],
  wangSets: [
    {
      name: "paint",
      type: "mixed",
      colors: ["paint"],
      tiles: [
        { tileId: 4, wangId: [0, 0, 0, 0, 0, 0, 0, 0] },
        { tileId: 27, wangId: [1, 1, 1, 1, 1, 1, 1, 1] },
      ],
    },
  ],
};

describe("room finish swatches", () => {
  it("shows a native tile inside the full plain picture", () => {
    expect(
      gameMaterialSwatch("tiles", {
        grounds: { tiles: { pack: "room-patterns", x: 2, y: 4, w: 2, h: 3 } },
        joining: {},
      }),
    ).toEqual({ sheet: "room-patterns", x: 3, y: 5 });
  });

  it("finds the whole-tile middle in the material's own joining set", () => {
    expect(gameMaterialSwatch("paint", { grounds: {}, joining: { paint: pack } })).toEqual({
      sheet: "room-patterns",
      x: 3,
      y: 3,
    });
  });

  it("refuses an unavailable or incomplete joining preview", () => {
    expect(() => gameMaterialSwatch("missing", { grounds: {}, joining: {} })).toThrow(
      "No room-material preview",
    );
    expect(() =>
      gameMaterialSwatch("paint", {
        grounds: {},
        joining: { paint: { ...pack, wangSets: [{ ...pack.wangSets[0]!, tiles: [] }] } },
      }),
    ).toThrow("No room-material preview");
  });
});
