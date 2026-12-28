import { describe, expect, it } from "vitest";
import { collidesAt } from "../src/gallery/util.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import {
  blankPlan,
  boxOf,
  hangGate,
  layOverlay,
  movePicked,
  openFence,
  pickAt,
  raiseFence,
  raiseWall,
  rectCorners,
  removePicked,
  turnSideGate,
} from "../src/plan/edit.ts";
import { blankRoom, layFloor } from "../src/plan/edit-room.ts";
import { placePiece, standWith } from "../src/plan/fronts.ts";
import type { MapPlan } from "../src/plan/map-plan.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";

const build = (plan: MapPlan) => compileMapPlan(plan, { slug: "town", entityCollections: [] });
const shut = (plan: MapPlan) => {
  const { tmj } = build(plan);
  return (x: number, y: number) => collidesAt(tmj, x, y);
};
const layer = (plan: MapPlan, name: string): readonly number[] => {
  const found = build(plan).tmj.layers.find((one) => one.name === name);
  return found && "data" in found ? (found.data as number[]) : [];
};
const field = () => blankPlan("Town", 40, 30);
const saved = (plan: MapPlan) => {
  const read = readMapPlan(JSON.parse(JSON.stringify(plan)));
  if ("error" in read) throw new Error(read.error);
  return read.plan;
};

describe("paths and paving", () => {
  const lay = (plan: MapPlan, x: number, name: string) =>
    layOverlay(plan, "paving", rectCorners({ x, y: 10, w: 4, h: 4 }), name);

  it("lie over the ground, and come up again", () => {
    const paved = lay(field(), 10, "Cobble_1_Grey");
    expect(saved(paved)).toEqual(paved);
    expect(layer(paved, "sidewalks")[11 * 40 + 11]).toBeGreaterThan(0);
    expect(paved.ground).toEqual(field().ground);
    expect(lay(paved, 10, "")).toEqual(field());
  });

  it("keep bare ground between two kinds, which have no tile to meet on", () => {
    const plan = lay(lay(field(), 10, "Cobble_1_Grey"), 13, "Cobble_2_Grey");
    expect(() => build(plan)).not.toThrow();
    const { legend, rows } = plan.paving!;
    const along = [...rows[12]!].map((letter) => legend[letter]);
    expect(along.slice(9, 19)).toEqual([
      "",
      "Cobble_1_Grey",
      "Cobble_1_Grey",
      "",
      ...new Array<string>(5).fill("Cobble_2_Grey"),
      "",
    ]);
  });
});

describe("fences", () => {
  const run = raiseFence(field(), { x: 5, y: 8 }, { x: 12, y: 9 }, "Fence 4_Picket");

  it("join their own kind, block the way, and open where a gap is cut", () => {
    const longer = raiseFence(run, { x: 13, y: 8 }, { x: 16, y: 8 }, "Fence 4_Picket");
    expect(longer.fences).toEqual([{ x: 5, y: 8, w: 12, h: 1, kind: "Fence 4_Picket" }]);
    expect(saved(longer)).toEqual(longer);
    expect(shut(longer)(10, 8)).toBe(true);
    const gap = openFence(longer, { x: 10, y: 8 })!;
    expect(gap.fences!.map(({ x, w }) => [x, w])).toEqual([
      [5, 5],
      [11, 6],
    ]);
    expect(shut(gap)(10, 8)).toBe(false);
    expect(openFence(gap, { x: 10, y: 8 })).toBeNull();
  });

  it("are picked up, moved and taken away", () => {
    const picked = pickAt(run, { x: 6, y: 8 }).find(({ kind }) => kind === "fence")!;
    const moved = movePicked(run, picked, 2, 3);
    expect(boxOf(moved, picked)).toMatchObject({ x: 7, y: 11, w: 8, h: 1 });
    expect(removePicked(moved, picked).fences ?? []).toEqual([]);
  });
});

describe("a gate in a side wall", () => {
  const walled = raiseWall(field(), { x: 8, y: 5 }, { x: 8, y: 22 });

  it("lets people through sideways when it is open, and not when it is shut", () => {
    for (const open of [true, false]) {
      const plan = hangGate(walled, { x: 8, y: 13 }, open)!;
      expect(plan.wall.sideGates).toEqual([{ x: 8, y: 11, out: -1, open }]);
      expect(saved(plan)).toEqual(plan);
      const solid = shut(plan);
      const through = Array.from({ length: 4 }, (_, i) => 11 + i).some(
        (y) => !solid(6, y) && !solid(7, y) && !solid(8, y) && !solid(9, y),
      );
      expect(through).toBe(open);
    }
  });

  it("turns about, follows its wall, and goes when the wall goes", () => {
    const plan = hangGate(walled, { x: 8, y: 13 }, true)!;
    expect(hangGate(plan, { x: 8, y: 14 }, true)).toBeNull();
    expect(turnSideGate(plan, 0)!.wall.sideGates![0]!.out).toBe(1);
    const side = { kind: "side", index: 0 } as const;
    expect(movePicked(plan, side, 3, 1).wall.sideGates).toMatchObject([{ x: 11, y: 12 }]);
    expect(removePicked(plan, side).wall.sideGates ?? []).toEqual([]);
    expect(removePicked(plan, { kind: "sideGate", index: 0 }).wall.sides).toHaveLength(1);
  });
});

describe("things on other things", () => {
  const table = { prefab: "CARD_TABLE_CREAM", x: 10, y: 10 };

  it("go where the thing under them goes", () => {
    const under = { ...field(), pieces: [table] };
    const on = placePiece(under, "FLOWERBOX_A", { x: 10, y: 9 });
    expect(on).toMatchObject({ anchor: 10, on: true });
    const plan: MapPlan = { ...under, pieces: [table, on] };
    expect(movePicked(plan, { kind: "piece", index: 0 }, 4, 2).pieces).toMatchObject([
      { x: 14, y: 12 },
      { x: 14, y: 11, anchor: 12 },
    ]);
    expect(removePicked(plan, { kind: "piece", index: 0 }).pieces).toEqual([]);
    expect(standWith(plan, on)).toEqual({ prefab: on.prefab, x: on.x, y: on.y });
  });

  it("stand with nothing where there is nothing", () => {
    expect(standWith(field(), table)).toBeNull();
  });
});

describe("floors of more than one kind in a room", () => {
  it("are kept by name, and forgotten once they are covered", () => {
    const room = blankRoom({
      key: "shop",
      name: "Shop",
      width: 12,
      height: 10,
      walls: "LPCT Wall Tops_Stone_Dark",
      floor: "Plain",
      doorWidth: 2,
    });
    const rect = { x: 3, y: 5, w: 3, h: 2 };
    const laid = layFloor(room, rect, true, "Brick_1_Red");
    expect(Object.values(laid.floors!)).toEqual(["Brick_1_Red"]);
    expect(layFloor(laid, rect, true)).toEqual(room);
  });
});
