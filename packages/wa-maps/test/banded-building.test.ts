import { describe, expect, it } from "vitest";
import {
  MANSARD_FAMILIES,
  ROOF_FAMILIES,
  STOREFRONT_FAMILIES,
  WALL_VICTORIAN,
  buildingMaterialFamilyIds,
} from "../packs/building-bands.ts";
import { PACK_BRICK_FRONTS } from "../packs/brick-fronts.ts";
import { TIMBER_ROOF_FAMILIES, TIMBER_WALL_FAMILIES } from "../packs/timber-buildings.ts";
import { RoomBuilder } from "../src/builder.ts";
import type { TilesetPack } from "../src/pack.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import { bandLayer } from "./layers.ts";

const FLIP_H = 0x80000000;

// Geometry doubles for the real sheets: the stamp resolves raw (col,row)
// refs against pack.columns/tileCount, so tests only need matching geometry
// under the real pack names — no wangsets, no images.
const ROOFS_PACK: TilesetPack = {
  ...SYNTHETIC_PACK,
  name: "lpct-roofs",
  image: "tilesets/lpct-roofs.png",
  imageWidth: 2048,
  imageHeight: 2048,
  columns: 64,
  tileCount: 64 * 64,
  collides: [],
  wangSets: [],
};
const VICTORIAN_PACK: TilesetPack = {
  ...SYNTHETIC_PACK,
  name: "lpct-victorian",
  image: "tilesets/lpct-victorian.png",
  imageWidth: 1024,
  imageHeight: 3072,
  columns: 32,
  tileCount: 32 * 96,
  collides: [],
  wangSets: [],
};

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
const LPCR_DOUBLES = [
  sheetDouble("lpcr-roofing-gable", 24, 15),
  sheetDouble("lpcr-roofing-flat", 24, 12),
  sheetDouble("lpcr-roofing-trim", 48, 9),
  sheetDouble("lpcr-mansard-composed", 4, 6),
];

function makeRoom(): RoomBuilder {
  const room = new RoomBuilder(20, 24);
  room.registerPack(ROOFS_PACK);
  room.registerPack(VICTORIAN_PACK);
  for (const p of LPCR_DOUBLES) room.registerPack(p);
  room.registerPack(PACK_BRICK_FRONTS.pack);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  return room;
}
const GABLE_FIRST = 1 + 64 * 64 + 32 * 96; // after roofs + victorian

const gidAt = (layer: { data: number[]; width?: number }, w: number, x: number, y: number) =>
  layer.data[y * w + x]!;

describe("stampBandedBuilding", () => {
  // v6 target: 5-wide pyramid, two floors (rose below red), cream storefront.
  const stampV6 = (room: RoomBuilder) =>
    room.stampBandedBuilding(3, 20, 5, {
      roofRecipe: "pyramid-hip",
      roofFamily: "slate-mauve",
      floors: [{ family: "brick-rose" }, { family: "brick-red" }],
      storefront: "storefront-cream",
    });

  it("emits scaffold/field layers and the detail sublayers", () => {
    const room = makeRoom();
    stampV6(room);
    const map = room.build();
    for (const base of ["above-props", "structures", "structures-detail"]) {
      expect(bandLayer(map, base), base).toBeDefined();
    }
    // grey (offset 0) never creates the roof recolor sublayer
    expect(bandLayer(map, "above-props-detail")).toBeUndefined();
  });

  it("stacks the roof recolor overlay for non-zero family offsets", () => {
    const room = makeRoom();
    room.stampBandedBuilding(3, 20, 5, {
      roofRecipe: "pyramid-hip",
      roofFamily: "brown-shingle", // colOffset 25
      floors: [{ family: "brick-red" }],
    });
    const map = room.build();
    const scaffold = bandLayer(map, "above-props")!;
    const detail = bandLayer(map, "above-props-detail")!;
    // wallRows = cornice 1 + one floor 3 = 4 → wallTop = 17; roof rows = 4
    // (finial at odd w) → roofTop 13, eave (last roof row) at y 16; its left
    // cell is ref (1,11) → scaffold id 11*64+1, recolor id 11*64+26.
    const roofsFirst = 1; // first registered pack
    const eaveY = 16;
    expect(gidAt(scaffold, 20, 3, eaveY)).toBe(roofsFirst + 11 * 64 + 1);
    expect(gidAt(detail, 20, 3, eaveY)).toBe(roofsFirst + 11 * 64 + 1 + 25);
  });

  it("places the cornice strip over a brick field row and mirrors edge tiles", () => {
    const room = makeRoom();
    stampV6(room);
    const map = room.build();
    const field = bandLayer(map, "structures")!;
    const detail = bandLayer(map, "structures-detail")!;
    const victorianFirst = 1 + 64 * 64; // registered second
    // wallRows = 1 cornice + 2*3 floors + 1 string + 3 storefront = 11.
    const wallTop = 20 - 11 + 1; // = 10
    // cornice row: plain field behind (top floor = brick-red, rows 44-46),
    // since the sheet's first row draws the shadow line of a wall's top...
    expect(gidAt(field, 20, 4, wallTop)).toBe(victorianFirst + 45 * 32 + 9);
    // ...with the corner stones baked into its end cells...
    expect(gidAt(field, 20, 3, wallTop)).toBe(victorianFirst + 45 * 32);
    expect(gidAt(field, 20, 7, wallTop)).toBe(((victorianFirst + 45 * 32) | FLIP_H) >>> 0);
    // ...with the dentil strip on the detail sublayer (absolute row 61).
    expect(gidAt(detail, 20, 4, wallTop)).toBe(victorianFirst + 61 * 32 + 30);
    expect(gidAt(detail, 20, 3, wallTop)).toBe(victorianFirst + 61 * 32 + 29);
    // right-edge quoin on the first floor row below the cornice is mirrored.
    const rightQuoin = gidAt(detail, 20, 7, wallTop + 1);
    expect((rightQuoin & FLIP_H) >>> 0).toBe(FLIP_H);
    expect(rightQuoin & 0x0fffffff).toBe(victorianFirst + 45 * 32 + 3);
  });

  it("runs the corner stones up every brick row, string courses included", () => {
    const room = makeRoom();
    stampV6(room);
    const detail = bandLayer(room.build(), "structures-detail")!;
    for (let y = 11; y <= 17; y++) {
      expect(gidAt(detail, 20, 3, y), `left, row ${y}`).not.toBe(0);
      expect(gidAt(detail, 20, 7, y), `right, row ${y}`).not.toBe(0);
    }
  });

  it("runs a wide roof's ridge along the front, with a side slope at each end", () => {
    const rows = (w: number) => {
      const room = makeRoom();
      room.stampBandedBuilding(2, 20, w, {
        roofRecipe: "long-ridge",
        roofFamily: "slate-mauve",
        floors: [{ family: "brick-red" }],
      });
      const scaffold = bandLayer(room.build(), "above-props")!;
      // One floor and a cornice: the eave is at y 16, the ridge board at y 13.
      return [13, 14, 15, 16].map((y) =>
        Array.from({ length: w }, (_, i) => {
          const id = gidAt(scaffold, 20, 2 + i, y) - 1;
          return id < 0 ? "-" : `${id % 64},${Math.floor(id / 64)}`;
        }).join(" "),
      );
    };
    expect(rows(6)).toEqual([
      "- - 2,19 2,19 - -",
      "0,9 1,9 1,11 3,11 3,9 4,9",
      "0,10 1,11 2,11 2,11 3,11 4,10",
      "1,11 2,11 2,11 2,11 2,11 3,11",
    ]);
    expect(rows(9)[1]).toBe("0,9 1,9 1,11 2,11 2,11 2,11 3,11 3,9 4,9");
  });

  it("puts display windows on a storefront beside its door", () => {
    const room = makeRoom();
    room.stampBandedBuilding(2, 20, 9, {
      roofRecipe: "long-ridge",
      roofFamily: "slate-mauve",
      floors: [{ family: "brick-red" }],
      storefront: "storefront-cream", // rows 7-9, its window at rows 10-12
    });
    const detail = bandLayer(room.build(), "structures-detail")!;
    const id = (x: number, y: number) => gidAt(detail, 20, x, y) - (1 + 64 * 64);
    // No door: the seven tiles between the pilasters make windows of 4 and 3.
    expect([3, 4, 5, 6, 7, 8, 9].map((x) => id(x, 18))).toEqual(
      [16, 17, 17, 18, 16, 17, 18].map((col) => 10 * 32 + col),
    );
    expect(id(3, 20)).toBe(12 * 32 + 16);
  });

  it("gives the string-course divider the LOWER floor's family", () => {
    const room = makeRoom();
    stampV6(room);
    const map = room.build();
    const field = bandLayer(map, "structures")!;
    const victorianFirst = 1 + 64 * 64;
    // rows top-down from wallTop=10: cornice 10, red floor 11-13, string 14.
    // Lower floor is brick-rose (rowOffset 48) → string row 48+3=51, mid col 6.
    expect(gidAt(field, 20, 4, 14)).toBe(victorianFirst + 51 * 32 + 6);
    // left end tile, and mirrored left as the right end (v5 verify finding:
    // the sheet's own right tile carries a quoin remnant).
    expect(gidAt(field, 20, 3, 14)).toBe(victorianFirst + 51 * 32 + 5);
    expect(gidAt(field, 20, 7, 14)).toBe(((victorianFirst + 51 * 32 + 5) | FLIP_H) >>> 0);
  });

  it("rejects unknown families, recipes, and unsupported widths", () => {
    const room = makeRoom();
    const base = {
      roofRecipe: "pyramid-hip",
      roofFamily: "slate-mauve",
      floors: [{ family: "brick-red" }],
    };
    expect(() => room.stampBandedBuilding(3, 20, 6, base)).toThrow(/width 4-5/);
    expect(() => room.stampBandedBuilding(3, 20, 5, { ...base, roofFamily: "nope" })).toThrow(
      /unknown roof family/,
    );
    expect(() => room.stampBandedBuilding(3, 20, 5, { ...base, roofRecipe: "nope" })).toThrow(
      /unknown roof recipe/,
    );
    expect(() =>
      room.stampBandedBuilding(3, 20, 5, { ...base, floors: [{ family: "nope" }] }),
    ).toThrow(/unknown wall family/);
    expect(() => room.stampBandedBuilding(3, 20, 5, { ...base, floors: [] })).toThrow(
      /at least one wall floor/,
    );
  });

  it("widens the flat-top recipe and skips the pyramid finial at even widths", () => {
    const room = makeRoom();
    room.stampBandedBuilding(2, 20, 9, {
      roofRecipe: "flat-top-hip",
      roofFamily: "slate-mauve",
      floors: [{ family: "brick-red" }],
    });
    const map = room.build();
    const scaffold = bandLayer(map, "above-props")!;
    const roofsFirst = 1;
    // wallRows = 4 → wallTop 17; 3 roof rows (no finial) → plateau top at
    // y 14: left terminals (1,9)(1,15), rep (2,15) fills the middle cells.
    expect(gidAt(scaffold, 20, 2, 14)).toBe(roofsFirst + 9 * 64 + 1);
    expect(gidAt(scaffold, 20, 3, 14)).toBe(roofsFirst + 15 * 64 + 1);
    expect(gidAt(scaffold, 20, 6, 14)).toBe(roofsFirst + 15 * 64 + 2);

    const even = makeRoom();
    even.stampBandedBuilding(3, 20, 4, {
      roofRecipe: "pyramid-hip",
      roofFamily: "slate-mauve",
      floors: [{ family: "brick-red" }],
    });
    const evenMap = even.build();
    const evenScaffold = bandLayer(evenMap, "above-props")!;
    // 3 roof rows at even width (finial skipped) → ridge at y 14:
    // [0,9][1,9][3,9][4,9] with NO center apex.
    expect(gidAt(evenScaffold, 20, 3, 14)).toBe(roofsFirst + 9 * 64 + 0);
    expect(gidAt(evenScaffold, 20, 4, 14)).toBe(roofsFirst + 9 * 64 + 1);
    expect(gidAt(evenScaffold, 20, 5, 14)).toBe(roofsFirst + 9 * 64 + 3);
    expect(gidAt(evenScaffold, 20, 6, 14)).toBe(roofsFirst + 9 * 64 + 4);
  });

  it("assembles the lpcr mansard with flank rows overlapping the wall", () => {
    const room = makeRoom();
    room.stampMansardBuilding(3, 20, 9, {
      roofFamily: "shingle-bluegrey", // ground-truth family: gable origin (0,5)
      floors: [{ family: "brick-red" }],
      storefront: "storefront-cream",
    });
    const map = room.build();
    const scaffold = bandLayer(map, "above-props")!;
    const detail = bandLayer(map, "above-props-detail")!;
    const field = bandLayer(map, "structures")!;
    // wallRows = 1 floor (3) + storefront (3) = 6, NO cornice → wallTop = 15;
    // 3 overhead rows → roofTop = 12. The scaffold expands in the ROOF frame
    // (roofX = x-1, roofW = w+2): row 0's G(1,1) sweep sits at expand index 2
    // → absolute col x+1; family origin (0,5) → GABLE_FIRST + (5+1)*24 + 1.
    expect(gidAt(scaffold, 20, 3 + 1, 12)).toBe(GABLE_FIRST + 6 * 24 + 1);
    // the roof overhang: scaffold cells land one column OUTSIDE the wall.
    expect(gidAt(scaffold, 20, 3 - 1, 14)).not.toBe(0);
    // flank row 3 renders AT the top wall row (15): roof art AND wall field
    // coexist on the same cell in different bands.
    expect(gidAt(scaffold, 20, 3, 15)).not.toBe(0);
    expect(gidAt(field, 20, 3, 15)).not.toBe(0);
    // trim overlays land on the roof detail sublayer (rake trim, roof frame).
    expect(gidAt(detail, 20, 3 + 1, 14)).not.toBe(0);
    // middle of the flank rows is wall-only (no roof cells).
    expect(gidAt(scaffold, 20, 3 + 4, 16)).toBe(0);
  });

  it("rejects unknown mansard families and undersize widths", () => {
    const room = makeRoom();
    expect(() =>
      room.stampMansardBuilding(3, 20, 9, {
        roofFamily: "nope",
        floors: [{ family: "brick-red" }],
      }),
    ).toThrow(/unknown mansard family/);
    expect(() =>
      room.stampMansardBuilding(3, 20, 6, {
        roofFamily: "shingle-bluegrey",
        floors: [{ family: "brick-red" }],
      }),
    ).toThrow(/minimum width is 7/);
  });

  it("exposes a namespaced family catalog for the materials manager", () => {
    const ids = buildingMaterialFamilyIds();
    expect(ids).toContain("roof:slate-mauve");
    expect(ids).toContain("wall:brick-red");
    expect(ids).toContain("storefront:storefront-cream");
    expect(ids).toContain("roof:plank-brown");
    expect(ids).toContain("wall:log");
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(
      ROOF_FAMILIES.length +
        MANSARD_FAMILIES.length +
        WALL_VICTORIAN.families.length +
        STOREFRONT_FAMILIES.length +
        TIMBER_ROOF_FAMILIES.length +
        TIMBER_WALL_FAMILIES.length,
    );
  });
});
