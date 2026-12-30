import { describe, expect, it } from "vitest";
import { assembly, blockFronts, blockGroup, withLookOf } from "../packs/building-assembly.ts";
import { ROOFTOP } from "../packs/city-fronts.ts";
import { validateBuildingRecord, type BuildingRecord } from "../packs/building-bands.ts";
import { assemblyFault } from "../packs/building-footprint.ts";
import { planOfShape, readShape, shapeAt, shapeOf } from "../src/plan/building-shapes.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import { blankPlan, boxOf } from "../src/plan/edit.ts";
import { READY_SHAPES, readyBuilding } from "../src/plan/ready-shapes.ts";

const look = {
  wall: "brick-red",
  base: "brick-slate",
  roofFamily: "flat-tar",
  door: "DOOR_BOARD_BROWN",
  windows: { prefab: "WINDOW_LIT_A" },
};
const compile = (plan: ReturnType<typeof planOfShape>) =>
  compileMapPlan(plan, { slug: "shape", entityCollections: [] });

describe("ready-made shapes", () => {
  it.each(READY_SHAPES.map((ready) => [ready.name, ready] as const))("%s", (_name, ready) => {
    for (const some of [look, { ...look, windows: undefined }]) {
      const { windows, ...rest } = some;
      const building = readyBuilding(ready, { ...rest, ...(windows ? { windows } : {}) });
      expect(validateBuildingRecord(building)).toBeNull();
      expect(assemblyFault(building)).toBeNull();
      expect(() => compile(planOfShape({ building, pieces: [] }))).not.toThrow();
    }
  });
});

describe("a building kept as a shape", () => {
  const building = { ...readyBuilding(READY_SHAPES[1]!, look), x: 30, y: 40 };
  const row = building.y + building.depth - 1;
  const mast = { prefab: Object.keys(ROOFTOP)[0]!, x: 33, y: 37, over: true, anchor: row } as const;
  const plan = {
    ...blankPlan("Town", 80, 80),
    buildings: [building],
    pieces: [{ prefab: mast.prefab, x: 5, y: 5 }, mast],
  };

  it("takes along what hangs on it, and nothing else", () => {
    const shape = shapeOf(plan, 0);
    expect(shape.pieces).toHaveLength(1);
    const there = shapeAt(shape, 30, 40);
    expect(there).toEqual({ building, pieces: [mast] });
  });

  it("fits on a map of its own", () => {
    const alone = planOfShape(shapeOf(plan, 0));
    const box = boxOf(alone, { kind: "building", index: 0 })!;
    expect(box.x).toBeGreaterThan(0);
    expect(box.y).toBeGreaterThan(0);
    expect(box.x + box.w).toBeLessThan(alone.width);
    expect(box.y + box.h).toBeLessThan(alone.height);
  });

  it("is checked when it comes from outside", () => {
    const { building: kept, pieces } = shapeOf(plan, 0);
    const sent = JSON.parse(JSON.stringify({ kept, pieces }));
    expect(readShape(sent.kept, sent.pieces)).toEqual({ building: kept, pieces });
    expect(readShape({ ...kept, width: 900 }, [])).toHaveProperty("error");
    expect(readShape(undefined, [])).toHaveProperty("error");
    expect(readShape(kept, "none")).toHaveProperty("error");
  });
});

it("gives all flat parts the look of one, each with as many walls as it had", () => {
  const house = readyBuilding(READY_SHAPES[7]!, look);
  const [main, annex] = assembly(house);
  const next = withLookOf(
    { ...house, parts: [{ ...house.parts![0]!, floors: [{ family: "brick-tan" }] }] },
    1,
  );
  expect(assembly(next).map(({ floors }) => floors)).toEqual([
    main!.floors.map((floor) => ({ ...floor, family: "brick-tan" })),
    [{ family: "brick-tan" }],
  ]);
  expect(annex!.floors).toHaveLength(1);
});

it("hangs no window where the round corner of something nearer is in front of the wall", () => {
  const flat: Omit<BuildingRecord, "x" | "y" | "width" | "depth"> = {
    kind: "block",
    roofFamily: "flat-tar",
    floors: [{ family: "brick-red" }],
  };
  const behind = { ...flat, x: 10, y: 10, width: 9, depth: 4, wallRows: 5 };
  const corners = { shape: "round", size: 2 } as const;
  const tower = { ...flat, x: 11, y: 14, width: 4, depth: 4, wallRows: 6, corners };
  const { cells } = blockGroup([behind, tower]);
  const fronts = blockFronts(behind, 0, cells);
  const hidden = new Set(cells.filter(({ of }) => of === 1).map(({ x, y }) => `${x},${y}`));
  expect(fronts.length).toBeGreaterThan(0);
  for (const { col, w, low } of fronts) {
    for (let x = behind.x + col; x < behind.x + col + w; x++) {
      for (let up = low; up < 5; up++) expect(hidden.has(`${x},${13 - up}`)).toBe(false);
    }
  }
});
