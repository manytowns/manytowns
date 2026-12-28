import { describe, expect, it } from "vitest";
import {
  buildingWindowLayout,
  shopWindows,
  validateBuildingRecord,
  type BuildingRecord,
} from "../packs/building-bands.ts";
import { PACK_BRICK_FRONTS } from "../packs/brick-fronts.ts";
import { PROPS } from "../packs/prop-prefabs.ts";
import { applyBuildingRecord } from "../src/builder/apply-building-record.ts";
import { RoomBuilder } from "../src/builder.ts";
import type { TilesetPack } from "../src/pack.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import { bandLayer } from "./layers.ts";

const sheetDouble = (name: string, columns: number, rows: number): TilesetPack => ({
  ...SYNTHETIC_PACK,
  name,
  image: `tilesets/${name}.png`,
  imageWidth: columns * 32,
  imageHeight: rows * 32,
  columns,
  tileCount: columns * rows,
  collides: [],
  wangSets: [],
});

function makeRoom(): RoomBuilder {
  const room = new RoomBuilder(24, 28);
  room.registerPack(sheetDouble("lpct-roofs", 64, 64));
  room.registerPack(sheetDouble("lpct-victorian", 32, 96));
  room.registerPack(sheetDouble("lpcr-roofing-gable", 24, 15));
  room.registerPack(sheetDouble("lpcr-roofing-flat", 24, 12));
  room.registerPack(sheetDouble("lpcr-roofing-trim", 48, 9));
  room.registerPack(sheetDouble("lpcr-mansard-composed", 4, 6));
  room.registerPack(sheetDouble("props-windows", 64, 64));
  room.registerPack(PACK_BRICK_FRONTS.pack);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  return room;
}

const banded: BuildingRecord = {
  kind: "banded",
  x: 3,
  y: 3,
  width: 5,
  depth: 2,
  roofRecipe: "pyramid-hip",
  roofFamily: "slate-mauve",
  floors: [{ family: "brick-red" }],
  storefront: "storefront-cream",
};

describe("validateBuildingRecord", () => {
  it("accepts a well-formed banded record", () => {
    expect(validateBuildingRecord(banded)).toBeNull();
  });

  it("enforces the recipe's minimum width and rejects experimental recipes", () => {
    expect(validateBuildingRecord({ ...banded, width: 3 })).toMatch(/width ≥ 4/);
    expect(validateBuildingRecord({ ...banded, roofRecipe: "flat-top-hip" })).toMatch(
      /not placeable/,
    );
  });

  it("rejects unknown families and empty floors", () => {
    expect(validateBuildingRecord({ ...banded, roofFamily: "nope" })).toMatch(/roof family/);
    expect(validateBuildingRecord({ ...banded, floors: [{ family: "nope" }] })).toMatch(
      /wall family/,
    );
    expect(validateBuildingRecord({ ...banded, floors: [] })).toMatch(/at least one floor/);
  });

  it("closes the width-6 hole with the long-ridge recipe", () => {
    expect(validateBuildingRecord({ ...banded, width: 6, roofRecipe: "long-ridge" })).toBeNull();
    expect(validateBuildingRecord({ ...banded, width: 9, roofRecipe: "long-ridge" })).toBeNull();
    expect(validateBuildingRecord({ ...banded, width: 5, roofRecipe: "long-ridge" })).toMatch(
      /width ≥ 6/,
    );
    expect(validateBuildingRecord({ ...banded, width: 6 })).toMatch(/width 4-5/);
  });

  it("requires mansard width ≥ 7 (the roof-frame scaffold's floor)", () => {
    // The scaffold's 4+4 fixed rows live in the ROOF frame (wall + 2 overhang
    // columns), so wall width 7 — the upstream ground-truth house — is legal.
    const m: BuildingRecord = { ...banded, kind: "mansard", roofFamily: "shingle-bluegrey" };
    delete (m as { roofRecipe?: string }).roofRecipe;
    expect(validateBuildingRecord({ ...m, width: 6 })).toMatch(/width ≥ 7/);
    expect(validateBuildingRecord({ ...m, width: 7 })).toBeNull();
    expect(validateBuildingRecord({ ...m, width: 8 })).toBeNull();
  });

  it("honors a per-world enabled-family set", () => {
    const all = new Set(["roof:slate-mauve", "wall:brick-red", "storefront:storefront-cream"]);
    expect(validateBuildingRecord(banded, all)).toBeNull();
    const noRoof = new Set(["wall:brick-red", "storefront:storefront-cream"]);
    expect(validateBuildingRecord(banded, noRoof)).toMatch(/roof family .* disabled/);
  });

  it("validates the window style's shape", () => {
    expect(validateBuildingRecord({ ...banded, windows: { prefab: "WINDOW_BLUE_A" } })).toBeNull();
    expect(validateBuildingRecord({ ...banded, windows: { prefab: "lower case" } })).toMatch(
      /window prefab style/,
    );
    expect(
      validateBuildingRecord({
        ...banded,
        windows: "WINDOW_BLUE_A" as unknown as { prefab: string },
      }),
    ).toMatch(/window prefab style/);
  });
});

describe("buildingWindowLayout", () => {
  const win1x2 = { w: 1, h: 2 };

  it("centres an evenly spaced run on interior columns of every wall floor", () => {
    const placements = buildingWindowLayout({
      width: 7,
      wallFloors: 2,
      storefront: true,
      window: win1x2,
    });
    // Interior cols 1..5, step 2 → 3 windows per floor at cols 1,3,5.
    expect(placements.map((p) => p.col)).toEqual([1, 3, 5, 1, 3, 5]);
    // Storefront band is 3 rows; short windows lift one row above the sill.
    expect(placements[0]!.rowsUp).toBe(4);
    expect(placements[3]!.rowsUp).toBe(8);
  });

  it("skips ground-floor placements that overlap the door on a wall ground", () => {
    const placements = buildingWindowLayout({
      width: 7,
      wallFloors: 2,
      storefront: false,
      window: win1x2,
      door: { col: 3, w: 1 },
    });
    const ground = placements.filter((p) => p.rowsUp === 1).map((p) => p.col);
    const upper = placements.filter((p) => p.rowsUp === 5).map((p) => p.col);
    expect(ground).toEqual([1, 5]);
    expect(upper).toEqual([1, 3, 5]);
  });

  const front = (width: number, door?: { col: number; w: number }, w = 1) =>
    buildingWindowLayout({
      width,
      wallFloors: 1,
      storefront: false,
      window: { w, h: 2 },
      ...(door ? { door } : {}),
    }).map((p) => p.col);

  it("stands the same distance in from both ends at every width", () => {
    for (let width = 4; width <= 24; width++) {
      const cols = front(width);
      expect(cols.map((col) => width - 1 - col).reverse(), `width ${width}`).toEqual(cols);
    }
    expect(front(4)).toEqual([1, 2]);
    expect(front(8)).toEqual([1, 6]);
    expect(front(12)).toEqual([1, 3, 8, 10]);
    expect(front(8, undefined, 2)).toEqual([1, 5]);
  });

  it("keeps a clear tile beside the door, and never blanks a side for it", () => {
    expect(front(11, { col: 5, w: 1 })).toEqual([1, 3, 7, 9]);
    expect(front(9, { col: 4, w: 1 })).toEqual([1, 7]);
    // Even fronts hang the door half a tile off the middle and stay even.
    expect(front(10, { col: 4, w: 1 })).toEqual([1, 8]);
    // Too narrow for the clear tile: the windows beside the door stay.
    expect(front(5, { col: 2, w: 1 })).toEqual([1, 3]);
    expect(front(7, { col: 2, w: 2 })).toEqual([1, 5]);
    for (let width = 4; width <= 16; width++) {
      for (let col = 0; col < width; col++) {
        for (const at of front(width, { col, w: 1 })) expect(at).not.toBe(col);
      }
    }
  });

  it("fills the band with a 3-row window and places none when too narrow", () => {
    const tall = buildingWindowLayout({
      width: 8,
      wallFloors: 1,
      storefront: false,
      window: { w: 3, h: 3 },
    });
    expect(tall.every((p) => p.rowsUp === 0)).toBe(true);
    expect(
      buildingWindowLayout({ width: 4, wallFloors: 1, storefront: false, window: { w: 3, h: 3 } }),
    ).toEqual([]);
  });

  it("always satisfies the stamps' facade bounds check", () => {
    // wallRows(banded) = storefront + floors*3 + (floors-1) strings + cornice;
    // every placement must keep rowsUp + h ≤ wallRows + 1.
    for (const storefront of [true, false]) {
      for (let wallFloors = 1; wallFloors <= 4; wallFloors++) {
        for (let width = 4; width <= 12; width++) {
          for (const win of [
            { w: 1, h: 1 },
            { w: 1, h: 2 },
            { w: 2, h: 2 },
            { w: 3, h: 3 },
          ]) {
            const wallRows = (storefront ? 3 : 0) + wallFloors * 3 + (wallFloors - 1) + 1;
            for (const p of buildingWindowLayout({ width, wallFloors, storefront, window: win })) {
              expect(p.rowsUp + win.h).toBeLessThanOrEqual(wallRows + 1);
              expect(p.col).toBeGreaterThanOrEqual(1);
              expect(p.col + win.w).toBeLessThanOrEqual(width - 1);
            }
          }
        }
      }
    }
  });
});

describe("shopWindows", () => {
  it("fills the front on both sides of the door, clear of door and pilasters", () => {
    expect(shopWindows(9, { col: 4, w: 1 })).toEqual([
      { col: 1, w: 3 },
      { col: 5, w: 3 },
    ]);
    expect(shopWindows(8)).toEqual([
      { col: 1, w: 3 },
      { col: 4, w: 3 },
    ]);
    for (let width = 4; width <= 24; width++) {
      for (let col = 1; col < width - 1; col++) {
        let next = 1;
        for (const pane of shopWindows(width, { col, w: 1 })) {
          expect(pane.w).toBeGreaterThanOrEqual(1);
          expect(pane.w).toBeLessThanOrEqual(5);
          expect(pane.col).toBeGreaterThanOrEqual(next);
          expect(pane.col + pane.w <= col || pane.col > col).toBe(true);
          next = pane.col + pane.w;
        }
        expect(next).toBeLessThanOrEqual(width - 1);
      }
    }
  });

  it("gives a side one tile wide a narrow window", () => {
    expect(shopWindows(5, { col: 2, w: 1 })).toEqual([
      { col: 1, w: 1 },
      { col: 3, w: 1 },
    ]);
  });
});

describe("applyBuildingRecord", () => {
  it("stamps the facade with its base at the footprint's south edge", () => {
    const room = makeRoom();
    // A building rises many rows ABOVE its footprint base, so seat it low: with
    // y=20, depth=2 the facade base (yBase) is row 21 and the roof clears row 0.
    applyBuildingRecord(room, { ...banded, y: 20 });
    const map = room.build();
    expect(bandLayer(map, "structures")).toBeDefined();
    expect(bandLayer(map, "above-props")).toBeDefined();
  });

  it("dispatches mansard records to the mansard stamp", () => {
    const room = makeRoom();
    applyBuildingRecord(room, {
      kind: "mansard",
      x: 2,
      y: 20,
      width: 9,
      depth: 2,
      roofFamily: "shingle-bluegrey",
      floors: [{ family: "brick-red" }],
    });
    const map = room.build();
    expect(bandLayer(map, "above-props")).toBeDefined();
  });

  it("throws on an invalid record rather than corrupting the room", () => {
    const room = makeRoom();
    expect(() => applyBuildingRecord(room, { ...banded, width: 2 })).toThrow(/invalid record/);
  });

  it("stamps a six-wide long-ridge building end to end", () => {
    const room = makeRoom();
    applyBuildingRecord(room, { ...banded, y: 20, width: 6, roofRecipe: "long-ridge" });
    const map = room.build();
    expect(bandLayer(map, "above-props")).toBeDefined();
  });

  it("stamps a window style through the shared layout rule", () => {
    const room = makeRoom();
    applyBuildingRecord(room, { ...banded, y: 20, windows: { prefab: "WINDOW_BLUE_A" } });
    const map = room.build();
    expect(bandLayer(map, "above-props")).toBeDefined();
  });

  it("rejects unknown and non-wall-mount window prefabs", () => {
    expect(() =>
      applyBuildingRecord(makeRoom(), { ...banded, y: 20, windows: { prefab: "WINDOW_NOPE" } }),
    ).toThrow(/unknown window prefab/);
    const nonWallMount = Object.entries(PROPS).find(([, p]) => p.class !== "wall-mount")?.[0];
    expect(nonWallMount).toBeDefined();
    expect(() =>
      applyBuildingRecord(makeRoom(), { ...banded, y: 20, windows: { prefab: nonWallMount! } }),
    ).toThrow(/not a wall-mount/);
  });
});
