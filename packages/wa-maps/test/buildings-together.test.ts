import { describe, expect, it } from "vitest";
import { validateBuildingRecord, type BuildingRecord } from "../packs/building-bands.ts";
import { blockIronwork } from "../packs/balconies.ts";
import { assembly } from "../packs/building-assembly.ts";
import { unseenIronwork } from "../packs/building-footprint.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import { blankPlan } from "../src/plan/edit.ts";
import { placePiece } from "../src/plan/fronts.ts";
import type { MapPlan } from "../src/plan/map-plan.ts";
import { readRoofs } from "../src/roofs.ts";
import type { TmjMap } from "../src/tmj.ts";

/** Damage, slopes, roofs to walk on, and what hangs and stands on buildings, on the same one. */
const flat = {
  kind: "block",
  roofFamily: "flat-tar",
  floors: [{ family: "brick-red" }],
} satisfies Partial<BuildingRecord>;
/** Its wall is seen on rows 14 to 18, its roof on rows 7 to 13. */
const terrace: BuildingRecord = {
  ...{ ...flat, x: 10, y: 12, width: 12, depth: 7, wallRows: 5 },
  terrace: { ladder: 1 },
};
const broken: BuildingRecord = {
  ...terrace,
  damage: {
    falls: [{ col: 9, w: 3, depth: 3, rows: 0 }],
    holes: [{ col: 5, row: 4, w: 2, d: 1 }],
  },
};
/** A floor on top of its back half: its wall is seen on rows 5 to 9, over the roof. */
const upper: NonNullable<BuildingRecord["parts"]>[number] = {
  ...{ ...flat, dx: 1, dy: -4, width: 9, depth: 3, wallRows: 12 },
  balconies: [{ floor: 2, col: 0, w: 3 }],
};
const TANK = "ROOFTOP_STEEL_TANK";
const AWNING = "AWNING_STRIPED_RED";

const field = (house: BuildingRecord): MapPlan => ({
  ...blankPlan("Field", 40, 40),
  buildings: [house],
});
const put = (plan: MapPlan, prefab: string, x: number, y: number): MapPlan => ({
  ...plan,
  pieces: [...plan.pieces, placePiece(plan, prefab, { x, y })],
});
const build = (plan: MapPlan) => compileMapPlan(plan, { slug: "field", entityCollections: [] }).tmj;

type Layer = { name: string; data?: number[]; layers?: Layer[] };
const layersOf = (tmj: TmjMap): string[] => {
  const all = (layer: Layer): Layer[] => layer.layers?.flatMap(all) ?? [layer];
  return (tmj.layers as unknown as Layer[]).flatMap(all).map(({ name }) => name);
};
const solidOf = (plan: MapPlan) => readRoofs(build(plan)).roofs.flatMap(({ solid }) => solid);

describe("what buildings have together", () => {
  it("hangs and stands only on what is left of a damaged one", () => {
    expect(validateBuildingRecord(broken)).toBeNull();
    const plan = field(broken);
    expect(placePiece(plan, AWNING, { x: 13, y: 17 })).toMatchObject({ x: 13, anchor: 18 });
    // Partly over what has fallen, it goes aside.
    expect(placePiece(plan, AWNING, { x: 18, y: 17 })).toMatchObject({ x: 17, anchor: 18 });
    expect(placePiece(plan, "ROOFTOP_FAN", { x: 20, y: 12 }).anchor).toBeUndefined();
    expect(placePiece(plan, "ROOFTOP_FAN", { x: 15, y: 11 }).anchor).toBeUndefined();
    expect(placePiece(plan, "ROOFTOP_FAN", { x: 14, y: 11 })).toMatchObject({ over: true });
  });

  it("keeps iron off a front that has fallen", () => {
    const high: BuildingRecord = {
      ...{ ...broken, wallRows: 10 },
      balconies: [
        { floor: 1, col: 2, w: 3 },
        { floor: 1, col: 9, w: 3 },
      ],
    };
    expect(validateBuildingRecord(high)).toBeNull();
    expect(unseenIronwork(high)).toBe(1);
    expect(unseenIronwork({ ...high, damage: { cracked: true } })).toBe(0);
  });

  it("stands in the way of people on a roof, with what is on it", () => {
    const tank = put(field(broken), TANK, 12, 10);
    expect(tank.pieces[0]).toMatchObject({ anchor: 18, over: true });
    expect(solidOf(tank)).toEqual([[12, 10, 2]]);
    const table = put(put(field(terrace), "HOME_TABLE", 12, 10), "TABLE_CANDLE_LIT_A", 12, 9);
    expect(table.pieces[1]).toMatchObject({ on: true, over: true });
    // Both are drawn at the table's row, five rows further down than it is seen.
    expect(layersOf(build(table))).toEqual(
      expect.arrayContaining(["above-standing@16", "above-standing-on@16"]),
    );
  });

  it("hangs on a wall over a roof, and people walk before it", () => {
    const house: BuildingRecord = { ...terrace, parts: [upper] };
    expect(validateBuildingRecord(house)).toBeNull();
    const plan = put(field(house), AWNING, 15, 7);
    expect(plan.pieces[0]).toMatchObject({ anchor: 14, over: true });
    // The roof goes on behind that wall, but this isn't on it.
    expect(solidOf(plan)).toEqual([]);
    const rows = (one: BuildingRecord) =>
      blockIronwork(assembly(one)).ironwork.map(({ row }) => row);
    const { terrace: _terrace, ...plain } = house;
    expect(rows(house)).toEqual([15]);
    expect(rows(plain)).toEqual([19]);
  });

  it("does not stand on a slope, but hangs under it", () => {
    const { terrace: _terrace, ...plain } = terrace;
    const plan = field({ ...plain, roofRecipe: "hipped", roofFamily: "cobalt" });
    expect(placePiece(plan, "HOME_TABLE", { x: 14, y: 10 }).anchor).toBeUndefined();
    expect(placePiece(plan, AWNING, { x: 14, y: 16 })).toMatchObject({ anchor: 18 });
  });
});
