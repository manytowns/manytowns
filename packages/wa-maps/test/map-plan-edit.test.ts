import { describe, expect, it } from "vitest";
import { compileMapPlan } from "../src/plan/compile.ts";
import {
  blankPlan,
  boxOf,
  brushCorners,
  buildingBox,
  clearTrees,
  GROUNDS,
  hangGate,
  movePicked,
  overlap,
  paintGround,
  pickAt,
  pieceFoot,
  planConcerns,
  plantTrees,
  raiseWall,
  rectCorners,
  removePicked,
} from "../src/plan/edit.ts";
import { groundNames, type MapPlan } from "../src/plan/map-plan.ts";
import { clearPlants } from "../studio/clear-plants.ts";
import { shutTiles } from "../studio/shut-tiles.ts";

const build = (plan: MapPlan) => compileMapPlan(plan, { slug: "test", entityCollections: [] });

const cabin = {
  kind: "timber",
  x: 10,
  y: 14,
  width: 6,
  depth: 1,
  roofRecipe: "steep-gable",
  roofFamily: "plank-brown",
  floors: [{ family: "log" }],
} as const;

it("puts a house down on plants, and on nothing that is solid", () => {
  const plant = { prefab: "TREE_AUT_SAPLING", x: 22, y: 20, walk: true };
  const beside = { ...plant, x: 30 };
  const plan: MapPlan = {
    ...blankPlan("Yard", 40, 40),
    buildings: [{ ...cabin, floors: [{ family: "log" }] }],
    pieces: [plant, beside],
  };
  const move = (from: MapPlan) =>
    clearPlants(movePicked(from, { kind: "building", index: 0 }, 10, 6), 0);
  expect(move(plan).pieces).toEqual([beside]);
  expect(() => build(move(plan))).not.toThrow();
  const fire = { ...plan, pieces: [{ prefab: "STACKED_FIREWOOD_B", x: 22, y: 20 }] };
  expect(() => build(move(fire))).toThrow(/conflict/u);
});

describe("painting the ground", () => {
  it("gives deep water its shallows, since the two grounds share no tile with grass", () => {
    const plan = paintGround(
      blankPlan("Pond", 20, 20),
      rectCorners({ x: 6, y: 6, w: 6, h: 6 }),
      "Deep Water",
    );
    const names = groundNames(plan.ground);
    expect(names[8]![8]).toBe("Deep Water");
    expect(names[8]![5]).toBe("Shallow Water");
    expect(names[8]![4]).toBe("Grass");
    expect(() => build(plan)).not.toThrow();
  });

  it("always leaves ground the map can be built from, whatever is painted over what", () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return Math.floor((seed / 0x7fffffff) * n);
    };
    for (let round = 0; round < 12; round++) {
      let plan = blankPlan("Fuzz", 30, 30);
      for (let stroke = 0; stroke < 25; stroke++) {
        const at = () => ({ x: random(32) - 1, y: random(32) - 1 });
        plan = paintGround(
          plan,
          brushCorners(at(), at(), 1 + random(7)),
          GROUNDS[random(GROUNDS.length)]!,
        );
      }
      expect(() => build(plan)).not.toThrow();
    }
  });

  it("changes nothing when the stroke is off the map", () => {
    const plan = blankPlan("Edge", 20, 20);
    expect(paintGround(plan, [{ x: -3, y: 4 }], "Dirt")).toBe(plan);
  });
});

describe("planting trees", () => {
  const stroke = { from: { x: 8, y: 20 }, to: { x: 40, y: 20 }, size: 16 };
  const options = { wood: "mixed", apart: 2.5, seed: 3 } as const;
  const ground = paintGround(
    {
      ...blankPlan("Woods", 50, 40),
      buildings: [{ ...cabin, x: 18, y: 20, floors: [...cabin.floors] }],
    },
    brushCorners({ x: 0, y: 24 }, { x: 50, y: 24 }, 3),
    "Dirt",
  );

  it("keeps trees off the road and the cabin, and the map still builds", () => {
    const plan = plantTrees(ground, stroke, options);
    expect(plan.pieces.length).toBeGreaterThan(20);
    const home = buildingBox(plan.buildings[0]!);
    const names = groundNames(plan.ground);
    for (const tree of plan.pieces) {
      const foot = pieceFoot(tree);
      expect(overlap(foot, home)).toBe(false);
      for (const corner of rectCorners(foot)) expect(names[corner.y]![corner.x]).toBe("Grass");
    }
    expect(() => build(plan)).not.toThrow();
  });

  it("plants the same trees for the same stroke, and clears them again", () => {
    const plan = plantTrees(ground, stroke, options);
    expect(plantTrees(ground, stroke, options)).toEqual(plan);
    expect(clearTrees(plan, stroke.from, stroke.to, stroke.size).pieces).toEqual([]);
  });
});

describe("the wall", () => {
  it("joins stretches that meet, and hangs a gate only in a wall", () => {
    let plan = raiseWall(blankPlan("Fort", 40, 30), { x: 5, y: 6 }, { x: 15, y: 7 });
    plan = raiseWall(plan, { x: 16, y: 6 }, { x: 30, y: 6 });
    expect(plan.wall.runs).toEqual([{ x: 5, y: 6, w: 26 }]);
    expect(hangGate(plan, { x: 12, y: 20 }, true)).toBeNull();
    const gated = hangGate(plan, { x: 12, y: 5 }, false)!;
    expect(gated.wall.gates).toEqual([{ x: 10, y: 6, w: 4, open: false }]);
    expect(hangGate(gated, { x: 14, y: 6 }, true)).toBeNull();
    expect(() => build(hangGate(gated, { x: 24, y: 6 }, true)!)).not.toThrow();
    expect(removePicked(gated, { kind: "run", index: 0 }).wall).toEqual({
      runs: [],
      sides: [],
      gates: [],
    });
  });
});

describe("walls that meet", () => {
  const top = raiseWall(blankPlan("Fort", 40, 40), { x: 5, y: 10 }, { x: 15, y: 10 });

  it("stand in a box drawn from corner to corner", () => {
    let box = raiseWall(top, { x: 5, y: 20 }, { x: 15, y: 20 });
    box = raiseWall(box, { x: 5, y: 10 }, { x: 5, y: 20 });
    box = raiseWall(box, { x: 15, y: 20 }, { x: 15, y: 10 });
    expect(box.wall.sides).toHaveLength(2);
    const shut = shutTiles(build(box).tmj);
    for (let i = 10; i <= 20; i++) expect(shut(5, i) && shut(15, i)).toBe(true);
    expect(shut(10, 15)).toBe(false);
  });

  it("stand where one crosses the other, or ends in it", () => {
    for (const [from, to] of [
      [5, 15],
      [2, 10],
      [10, 20],
    ] as const) {
      expect(() => build(raiseWall(top, { x: 10, y: from }, { x: 10, y: to }))).not.toThrow();
    }
  });
});

describe("picking things up", () => {
  it("finds the building under a tile, moves it and takes it away", () => {
    const plan = {
      ...blankPlan("Camp", 40, 30),
      buildings: [{ ...cabin, floors: [...cabin.floors] }],
    };
    const [picked] = pickAt(plan, { x: 12, y: 13 });
    expect(picked).toEqual({ kind: "building", index: 0 });
    const moved = movePicked(plan, picked!, 5, 2);
    expect(boxOf(moved, picked!)).toEqual({
      ...boxOf(plan, picked!),
      x: boxOf(plan, picked!)!.x + 5,
      y: boxOf(plan, picked!)!.y + 2,
    });
    expect(removePicked(moved, picked!).buildings).toEqual([]);
  });
});

it("moves or removes a house without the way into the one beside it", () => {
  const house = (x: number, col: number) => ({
    ...cabin,
    x,
    floors: [...cabin.floors],
    door: { prefab: "DOOR_WOOD_SINGLE", col },
  });
  const [mine, next] = [house(10, 2), house(16, 0)];
  const wayInto = (key: string, x: number) => ({
    name: `to-${key}`,
    x,
    y: 14,
    w: 1,
    h: 1,
    exit: { url: `here:${key}` },
  });
  const plan: MapPlan = {
    ...blankPlan("Camp", 40, 30),
    buildings: [mine, next],
    areas: [
      wayInto("mine", 12),
      { name: "from-mine", x: 12, y: 15, w: 1, h: 1, arrive: true },
      wayInto("next", 16),
      { name: "from-next", x: 16, y: 15, w: 1, h: 1, arrive: true },
    ],
  };
  const at = (one: MapPlan) => one.areas.map(({ x, y }) => [x, y]);
  const [myDoor, myStep, itsDoor, itsStep] = at(plan) as [number[], number[], number[], number[]];
  const down = ([x, y]: number[]) => [x, y! + 5];
  const picked = { kind: "building", index: 0 } as const;
  expect(at(movePicked(plan, picked, 0, 5))).toEqual([
    down(myDoor),
    down(myStep),
    itsDoor,
    itsStep,
  ]);
  expect(at(removePicked(plan, picked))).toEqual([itsDoor, itsStep]);
});

describe("what to look at before building", () => {
  it("names a way out nobody can walk to", () => {
    const plan: MapPlan = {
      ...raiseWall(blankPlan("Fort", 40, 30), { x: 0, y: 10 }, { x: 39, y: 10 }),
      areas: [
        { name: "north-road", x: 18, y: 1, w: 3, h: 1, exit: { url: "./millbrook.wam" } },
        { name: "south-road", x: 18, y: 28, w: 3, h: 1, exit: { url: "" } },
      ],
    };
    const shut = (_x: number, y: number) => y === 10;
    expect(planConcerns(plan, shut).map((c) => c.text)).toEqual([
      'Nobody can walk to "north-road".',
      '"south-road" does not lead anywhere yet.',
    ]);
  });
});
