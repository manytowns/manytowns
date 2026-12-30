import { describe, expect, it } from "vitest";
import {
  assembly,
  changePart,
  removePart,
  withFloorOnTop,
  withPartBeside,
} from "../packs/building-assembly.ts";
import {
  blockStoreys,
  validateBuildingRecord,
  type BuildingRecord,
} from "../packs/building-bands.ts";
import { buildingShape, unseenIronwork } from "../packs/building-footprint.ts";
import { PACK_FITTINGS, ROOF_FITTINGS, WALL_FITTINGS } from "../packs/fittings.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import { planOfShape, shapeOf } from "../src/plan/building-shapes.ts";
import {
  blankPlan,
  changeBuilding,
  movePicked,
  movePiece,
  pickAt,
  resizePiece,
} from "../src/plan/edit.ts";
import { placePiece } from "../src/plan/fronts.ts";
import type { MapPlan, PlanPiece } from "../src/plan/map-plan.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import type { TmjMap } from "../src/tmj.ts";
import { shutTiles } from "../studio/shut-tiles.ts";

/** Its wall is seen on rows 25 to 30, and its roof on rows 19 to 24. */
const tower: BuildingRecord = {
  kind: "block",
  x: 20,
  y: 25,
  width: 8,
  depth: 6,
  wallRows: 6,
  roofFamily: "flat-tar",
  floors: [{ family: "brick-red" }],
};
const TANK = "ROOFTOP_WATER_TANK";
const SIGN = "HANGING_SHOP_SIGN_INN";
const TABLE = "HOME_TABLE";
const BARREL = "WATER_BARREL";
const field = (house: BuildingRecord = tower, ...pieces: PlanPiece[]): MapPlan => ({
  ...blankPlan("Field", 60, 50),
  buildings: [house],
  pieces,
});
const put = (plan: MapPlan, prefab: string, x: number, y: number): MapPlan => ({
  ...plan,
  pieces: [...plan.pieces, placePiece(plan, prefab, { x, y })],
});
const build = (plan: MapPlan) => compileMapPlan(plan, { slug: "field", entityCollections: [] }).tmj;

type Layer = { name: string; data?: number[]; layers?: Layer[] };
const layersAt = (tmj: TmjMap, x: number, y: number): string[] => {
  const flat = (layer: Layer): Layer[] => layer.layers?.flatMap(flat) ?? [layer];
  return (tmj.layers as unknown as Layer[])
    .flatMap(flat)
    .filter(({ data }) => data?.[y * tmj.width + x])
    .map(({ name }) => name);
};

describe("a thing put on a building", () => {
  it("hangs on the wall, or stands on a flat roof", () => {
    expect(validateBuildingRecord(tower)).toBeNull();
    const plan = field();
    expect(placePiece(plan, SIGN, { x: 22, y: 27 })).toEqual({
      prefab: SIGN,
      x: 22,
      y: 27,
      anchor: 30,
    });
    for (const prefab of [TANK, BARREL, SIGN]) {
      expect(placePiece(plan, prefab, { x: 22, y: 21 }), prefab).toMatchObject({
        anchor: 30,
        over: true,
      });
    }
    expect(placePiece(plan, BARREL, { x: 22, y: 27 })).toEqual({ prefab: BARREL, x: 22, y: 27 });
    expect(placePiece(plan, SIGN, { x: 5, y: 5 })).toMatchObject({ standing: true });
  });

  it("goes a tile aside to have all of itself there", () => {
    expect(placePiece(field(), TANK, { x: 27, y: 21 })).toMatchObject({ x: 26, y: 21, over: true });
    expect(placePiece(field(), TANK, { x: 19, y: 21 })).toMatchObject({ x: 20, over: true });
    expect(placePiece(field(), TANK, { x: 18, y: 21 })).toMatchObject({ x: 18, standing: true });
  });

  it("stands on a pitched roof only where it is made for one", () => {
    const { wallRows: _, ...brick } = tower;
    const pitched: BuildingRecord = {
      ...brick,
      kind: "banded",
      roofRecipe: "steep-hip",
      roofFamily: "slate-mauve",
    };
    const [x, y] = buildingShape(pitched).roof[20]!;
    expect(placePiece(field(pitched), TANK, { x, y })).toMatchObject({ over: true });
    expect(placePiece(field(pitched), BARREL, { x, y })).toEqual({ prefab: BARREL, x, y });
  });

  it("is in nobody's way, and over what it hangs before", () => {
    const plan = put(put(put(field(), BARREL, 22, 21), SIGN, 24, 27), SIGN, 24, 27);
    expect(readMapPlan(JSON.parse(JSON.stringify(plan)))).toEqual({ plan });
    const before = build(field());
    const after = build(plan);
    const shut = [shutTiles(before), shutTiles(after)];
    for (let y = 15; y < 33; y++) {
      for (let x = 18; x < 30; x++) expect(shut[1]!(x, y), `${x},${y}`).toBe(shut[0]!(x, y));
    }
    expect(layersAt(after, 22, 21)).toContain("above-props-detail@31");
    // Two over each other are both there.
    expect(layersAt(after, 24, 27)).toEqual(
      expect.arrayContaining(["above-props@30", "above-props-detail@30"]),
    );
  });

  it("is picked before the building, and holds what stands on it", () => {
    let plan = put(put(field(), SIGN, 24, 26), TABLE, 22, 22);
    expect(pickAt(plan, { x: 24, y: 26 })[0]).toEqual({ kind: "piece", index: 0 });
    plan = put(plan, "MUG_BLUE", 22, 21);
    expect(plan.pieces[2]).toMatchObject({ on: true, over: true, anchor: 30 });
    build(plan);
    const higher = changeBuilding(plan, 0, { ...tower, wallRows: 8 });
    expect(higher.pieces.map(({ y }) => y)).toEqual([26, 20, 19]);
    const down = movePiece(plan, 1, -10, 10);
    expect(down.pieces[1]).toEqual({ prefab: TABLE, x: 12, y: 32 });
    expect(down.pieces[2]).toEqual({ prefab: "MUG_BLUE", x: 12, y: 31, on: true, anchor: 32 });
  });
});

describe("what is drawn to hang and to stand there", () => {
  it("is all on its sheet, and stretches where it says so", () => {
    const all = { ...WALL_FITTINGS, ...ROOF_FITTINGS };
    const { columns, tileCount } = PACK_FITTINGS.pack;
    const taken = Object.values(all).flatMap(({ x, y, w, h }) =>
      Array.from({ length: w * h }, (_, i) => (y + Math.floor(i / w)) * columns + x + (i % w)),
    );
    expect(new Set(taken).size).toBe(taken.length);
    expect(Math.max(...taken)).toBeLessThan(tileCount);
    const pipe = placePiece(field(), "WALL_DOWNPIPE_GREY", { x: 21, y: 30 }, { h: 6 });
    expect(pipe).toMatchObject({ h: 6, y: 30, anchor: 30 });
    expect(resizePiece([pipe], pipe, { h: 4 })).toEqual([{ ...pipe, h: 4 }]);
    const names = (plan: MapPlan) => build(plan).tilesets.map(({ name }) => name);
    expect(names(field(tower, pipe))).toContain("building-fittings");
    expect(names(field())).not.toContain("building-fittings");
  });

  it("goes over a door without shutting it", () => {
    const plan = field({ ...tower, door: { prefab: "DOOR_BOARD_BROWN", col: 3 } });
    const shut = shutTiles(build(put(plan, "AWNING_STRIPED_RED", 22, 29)));
    expect(shut(23, 30)).toBe(shutTiles(build(plan))(23, 30));
    expect(shut(22, 31)).toBe(false);
  });
});

describe("a building with things on it", () => {
  const two = withPartBeside(tower, 0)[0]!;

  it("takes them along", () => {
    const plan = put(put(field(), SIGN, 24, 27), TANK, 22, 21);
    const moved = movePicked(plan, { kind: "building", index: 0 }, 3, 2);
    expect(moved.pieces).toMatchObject([
      { x: 27, y: 29, anchor: 32 },
      { x: 25, y: 23, anchor: 32 },
    ]);
  });

  it("lets go of one that is dragged off, and takes one that is dragged on", () => {
    const plan = put(field(), SIGN, 24, 27);
    expect(movePiece(plan, 0, 0, -6).pieces).toMatchObject([{ y: 21, anchor: 30, over: true }]);
    expect(movePiece(plan, 0, -10, 0).pieces).toEqual([
      { prefab: SIGN, x: 14, y: 27, standing: true },
    ]);
    const loose = put(field(), BARREL, 10, 21);
    expect(movePiece(loose, 0, 12, 0).pieces).toMatchObject([{ x: 22, anchor: 30, over: true }]);
  });

  it("keeps them on a wall and a roof when it gets smaller", () => {
    const plan = put(put(field(), SIGN, 27, 25), TANK, 26, 21);
    const slim = changeBuilding(plan, 0, { ...tower, width: 5, wallRows: 4 });
    expect(slim.pieces).toEqual([
      { prefab: SIGN, x: 24, y: 27, anchor: 30 },
      { prefab: TANK, x: 23, y: 23, anchor: 30, over: true },
    ]);
  });

  it("puts what stood on the roof on the floor that is built there", () => {
    const plan = put(field(), TANK, 23, 22);
    const topped = withFloorOnTop(tower, 0)!;
    const after = changeBuilding(plan, 0, topped).pieces[0]!;
    const again = placePiece({ ...plan, buildings: [topped], pieces: [] }, TANK, after);
    expect(again).toEqual(after);
    expect(after.over).toBe(true);
  });

  it("is kept as a shape with what is on it", () => {
    const awning = Object.keys(WALL_FITTINGS)[0]!;
    let plan = put(put(field(), awning, 22, 27), TANK, 22, 20);
    plan = put(put(plan, TABLE, 25, 22), BARREL, 40, 40);
    const { pieces } = planOfShape(shapeOf(plan, 0));
    expect(pieces.map(({ prefab }) => prefab)).toEqual([awning, TANK, TABLE]);
    expect(pieces.every(({ anchor }) => anchor !== undefined)).toBe(true);
  });

  it("loses them only with the part they are on", () => {
    const { x, width } = tower;
    const plan = put(put(field(two), SIGN, 22, 27), SIGN, x + width + 1, 30);
    expect(plan.pieces.every(({ anchor }) => anchor)).toBe(true);
    const less = changeBuilding(plan, 0, removePart(two, 1));
    expect(less.pieces).toEqual([plan.pieces[0]]);
    expect(changeBuilding(field(tower, plan.pieces[0]!), 0, two).pieces).toEqual([plan.pieces[0]]);
  });
});

describe("ironwork on a flat block", () => {
  const high = { ...tower, wallRows: 12 };
  const balcony = { floor: 1, col: 1, w: 4 };

  it("is at the floors its windows are on", () => {
    expect(blockStoreys(high)).toEqual([0, 4, 8]);
    expect(blockStoreys(tower)).toEqual([0]);
    const bare = build(field(high));
    const iron = build(field({ ...high, balconies: [balcony], fireEscape: { col: 5 } }));
    expect(layersAt(bare, 22, 27).some((name) => name.includes("balcony"))).toBe(false);
    expect(layersAt(iron, 22, 27)).toContain("above-props-balcony@31");
    expect(layersAt(iron, 26, 23)).toContain("above-props-balcony@31");
    expect(shutTiles(iron)(22, 31)).toBe(false);
    const posts = build(field({ ...high, balconies: [{ ...balcony, posts: true }] }));
    expect(shutTiles(posts)(21, 32)).toBe(true);
    expect(iron.tilesets.map(({ name }) => name)).toContain("city-fronts");
  });

  it("needs a floor above the street and a straight wall", () => {
    const why = (over: Partial<BuildingRecord>) => validateBuildingRecord({ ...high, ...over });
    expect(why({ balconies: [balcony] })).toBeNull();
    expect(why({ wallRows: 6, balconies: [balcony] })).toMatch(/floor above/u);
    expect(
      why({ corners: { shape: "round", size: 2 }, balconies: [{ ...balcony, col: 0 }] }),
    ).toMatch(/wider/u);
  });

  it("is left out where another part hides the wall", () => {
    const topped = withFloorOnTop({ ...tower, wallRows: 4 }, 0)!;
    const iron = (at: Partial<BuildingRecord>) =>
      changePart(topped, 1, { ...assembly(topped)[1]!, wallRows: 12, ...at });
    const balconyOn = (floor: number) => iron({ balconies: [{ floor, col: 0, w: 3 }] });
    for (const [record, unseen] of [
      [balconyOn(1), 1],
      [balconyOn(2), 0],
      [iron({ fireEscape: { col: 0 } }), 0],
    ] as const) {
      expect(validateBuildingRecord(record)).toBeNull();
      expect(unseenIronwork(record)).toBe(unseen);
      build(field(record));
    }
  });
});
