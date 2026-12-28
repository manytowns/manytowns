import { PNG } from "pngjs";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FRONT_PIECES, FRONT_SHEET } from "../packs/brick-fronts.generated.ts";
import {
  FRONT_LIT_WINDOWS,
  FRONT_PREFABS,
  PACK_BRICK_FRONTS,
  brickFinish,
  type FinishArgs,
} from "../packs/brick-fronts.ts";
import {
  ROOF_RECIPES,
  validateBuildingRecord,
  type BuildingRecord,
} from "../packs/building-bands.ts";
import { facadeFitError } from "../packs/building-footprint.ts";
import { buildingSignPrefabs, facadePrefab } from "../packs/prop-prefabs.ts";
import { applyBuildingRecords } from "../src/builder/apply-building-record.ts";
import { RoomBuilder } from "../src/builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import { bandLayer } from "./layers.ts";

const T = 32;
const W = 20;

const shop: BuildingRecord = {
  kind: "banded",
  x: 5,
  y: 20,
  width: 7,
  depth: 1,
  roofRecipe: "steep-hip-dormers",
  roofFamily: "slate-mauve",
  floors: [{ family: "brick-brown" }],
  door: { prefab: "DOOR_TOWN_WHITE", col: 3, sign: "HANGING_SHOP_SIGN_BAG" },
  windows: { prefab: "WINDOW_SASH_PALE_LIT" },
};

function stamp(record: BuildingRecord) {
  const room = new RoomBuilder(W, 24);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  applyBuildingRecords(room, [record]);
  return room.build();
}
/** Rows and columns of a layer that hold something, measured from the building. */
function cells(record: BuildingRecord, layer: string): [col: number, up: number][] {
  const data = bandLayer(stamp(record), layer)?.data ?? [];
  const base = record.y + record.depth - 1;
  return data.flatMap((gid, i) =>
    gid ? [[(i % W) - record.x, base - Math.floor(i / W)] as [number, number]] : [],
  );
}

describe("the sheet of fronts", () => {
  const png = PNG.sync.read(readFileSync(PACK_BRICK_FRONTS.source.image));

  it("is the size the pack says, and every piece is on it", () => {
    expect([png.width, png.height]).toEqual([FRONT_SHEET.columns * T, FRONT_SHEET.rows * T]);
    for (const [name, { x, y, w, h }] of Object.entries(FRONT_PIECES)) {
      let drawn = 0;
      for (let py = y * T; py < (y + h) * T; py++) {
        for (let px = x * T; px < (x + w) * T; px++) {
          if (png.data[(py * png.width + px) * 4 + 3]) drawn++;
        }
      }
      expect(drawn, name).toBeGreaterThan(50);
    }
  });

  it("has a dark twin for every lit window", () => {
    expect(FRONT_LIT_WINDOWS.length).toBeGreaterThan(0);
    for (const name of FRONT_LIT_WINDOWS) expect(FRONT_PREFABS).toHaveProperty(name.slice(0, -4));
  });

  it("keeps its names apart from the props'", () => {
    for (const [name, piece] of Object.entries(FRONT_PREFABS)) {
      expect(facadePrefab(name), name).toBe(piece);
    }
  });
});

describe("the finish on a brick building", () => {
  it("puts a chimney on every roof, standing in the roof and clear of its ends", () => {
    for (const { id, minWidth, experimental, flat } of ROOF_RECIPES) {
      // What stands on a flat roof is put there by hand.
      if (experimental || flat) continue;
      const { door: _door, windows: _windows, ...bare } = shop;
      const record = { ...bare, roofRecipe: id, width: minWidth };
      const at = cells(record, "above-props-chimneys");
      expect(at.length, id).toBeGreaterThan(0);
      for (const [col] of at) {
        expect(col, id).toBeGreaterThan(0);
        expect(col, id).toBeLessThan(minWidth);
      }
    }
  });

  it("leaves out a chimney the map has no room for", () => {
    // Four rows of wall and four of roof: the ridge is on the map's top row.
    expect(cells({ ...shop, y: 7 }, "above-props-chimneys")).toEqual([]);
    expect(cells({ ...shop, y: 12 }, "above-props-chimneys")).not.toEqual([]);
  });

  it("spaces dormers evenly about the middle", () => {
    for (let width = 5; width <= 12; width++) {
      const { door: _door, ...bare } = shop;
      const cols = new Set(cells({ ...bare, width }, "above-props-dormers").map(([col]) => col));
      expect(new Set([...cols].map((col) => width - 1 - col)), `width ${width}`).toEqual(cols);
    }
    expect(cells({ ...shop, roofRecipe: "steep-hip" }, "above-props-dormers")).toEqual([]);
  });

  it("stands a house on stone, and leaves a shop on its own front", () => {
    const stones = (shop?: FinishArgs["shop"]) =>
      brickFinish({ width: 7, wallRows: 4, wallFloors: 1, windows: [], ...(shop ? { shop } : {}) })
        .filter(({ up }) => up === 0)
        .map(({ col }) => col);
    expect(stones().sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(stones({ panes: [], dark: false })).toEqual([]);
  });
});

describe("a sign over the door", () => {
  const door = { w: 1, h: 2 };

  it("is one of the boards that hang, over a single door, on brick", () => {
    expect(buildingSignPrefabs().map((s) => s.name)).toContain("HANGING_SHOP_SIGN_INN");
    expect(validateBuildingRecord(shop)).toBeNull();
    expect(facadeFitError(shop, door, undefined)).toBeNull();
    expect(facadeFitError(shop, { w: 2, h: 2 }, undefined)).toMatch(/sign/);
  });

  it("and the doors and windows drawn for brick, are refused on a cabin", () => {
    const cabin: BuildingRecord = {
      kind: "timber",
      x: 5,
      y: 20,
      width: 6,
      depth: 1,
      roofRecipe: "steep-gable",
      roofFamily: "plank-brown",
      floors: [{ family: "log" }],
    };
    const sign = "HANGING_SHOP_SIGN_INN";
    expect(validateBuildingRecord(cabin)).toBeNull();
    expect(
      validateBuildingRecord({ ...cabin, door: { prefab: "DOOR_BOARD_BROWN", col: 2, sign } }),
    ).toMatch(/sign/);
    expect(
      validateBuildingRecord({ ...cabin, door: { prefab: "DOOR_TOWN_WHITE", col: 2 } }),
    ).toMatch(/made for brick/);
    expect(validateBuildingRecord({ ...cabin, windows: { prefab: "WINDOW_SASH_PALE" } })).toMatch(
      /made for brick/,
    );
  });
});
