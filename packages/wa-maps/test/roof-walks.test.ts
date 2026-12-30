import { describe, expect, it } from "vitest";
import { assembled, assembly, changePart } from "../packs/building-assembly.ts";
import type { BuildingRecord } from "../packs/building-bands.ts";
import { validateBuildingRecord } from "../packs/building-bands.ts";
import { buildingWalks } from "../packs/building-footprint.ts";
import { heightAt } from "../packs/roof-walks.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import { blankPlan, doorsOfBuilding, planConcerns, shutToStand } from "../src/plan/edit.ts";
import type { MapPlan } from "../src/plan/map-plan.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import { readRoofs } from "../src/roofs.ts";
import type { TmjMap } from "../src/tmj.ts";
import { reachabilityErrors } from "../src/validate.ts";
import { shutTiles, type Layer } from "../studio/shut-tiles.ts";

const flat = {
  kind: "block",
  roofFamily: "flat-tar",
  floors: [{ family: "brick-red" }],
} satisfies Partial<BuildingRecord>;
/** Ten tiles wide and six deep, its front on row 19 and its roof four rows up. */
const low: BuildingRecord = {
  ...{ ...flat, x: 10, y: 14, width: 10, depth: 6, wallRows: 4 },
  terrace: { ladder: 8 },
};
/** A floor on top of its back half. Its front is on row 16, and its foot is seen on row 12. */
const upper = {
  ...{ ...flat, dx: 2, dy: -3, width: 6, depth: 3, wallRows: 7 },
  door: { prefab: "DOOR_BOARD_BROWN", col: 2 },
};
const tower: BuildingRecord = { ...low, parts: [upper] };

const planOf = (buildings: BuildingRecord[], more: Partial<MapPlan> = {}): MapPlan => {
  const read = readMapPlan({
    ...blankPlan("Roofs", 40, 40),
    ...{ buildings, spawn: [{ x: 30, y: 30 }] },
    ...more,
  });
  if ("error" in read) throw new Error(read.error);
  return read.plan;
};
const compiled = (plan: MapPlan) =>
  compileMapPlan(plan, { slug: "roofs", entityCollections: [] }).tmj;
const concernsOf = (plan: MapPlan) => {
  const tmj = compiled(plan);
  return planConcerns(plan, shutTiles(tmj), readRoofs(tmj)).map(({ text }) => text);
};
/** The overhead layers that show something on this tile, without what they share. */
const above = (tmj: TmjMap, x: number, y: number): string[] => {
  const all = (layers: readonly Layer[]): readonly Layer[] =>
    layers.flatMap((layer) => (layer.layers ? all(layer.layers) : [layer]));
  return all(tmj.layers as unknown as Layer[])
    .filter(({ name, data }) => name.startsWith("above-") && data?.[y * tmj.width + x])
    .map(({ name }) => name);
};

describe("roofs people walk on", () => {
  it("are as many rows up as the wall is high", () => {
    const { roofs, ladders } = buildingWalks(low);
    expect(roofs).toHaveLength(1);
    expect(roofs[0]!.height).toBe(4);
    expect(roofs[0]!.cells).toHaveLength(60);
    expect(roofs[0]!.cells).toContainEqual({ x: 10, y: 10 });
    expect(roofs[0]!.cells).toContainEqual({ x: 19, y: 15 });
    expect(ladders).toEqual([{ x: 18, foot: 20, low: 0, top: 15, height: 4 }]);
  });

  it("stop where a higher part stands", () => {
    const walks = buildingWalks(tower);
    expect(heightAt(walks, 11, 11)).toBe(4);
    expect(heightAt(walks, 13, 12)).toBe(0);
    expect(heightAt(walks, 13, 13)).toBe(4);
  });

  it("are only for flat blocks, with a ladder on the front", () => {
    expect(validateBuildingRecord(low)).toBeNull();
    expect(validateBuildingRecord({ ...low, terrace: { ladder: 10 } })).toContain("ladder");
    const corners = { shape: "cut", size: 2 } as const;
    expect(validateBuildingRecord({ ...low, corners })).toContain("ladder");
    const house = {
      ...{ kind: "mansard", x: 1, y: 1, width: 8, depth: 2 },
      ...{ roofFamily: "shingle-bluegrey", floors: [{ family: "brick-red" }], terrace: {} },
    } as BuildingRecord;
    expect(validateBuildingRecord(house)).toContain("flat blocks");
  });

  it("leave out the tiles that a cut corner takes part of", () => {
    const { roofs } = buildingWalks({
      ...low,
      corners: { shape: "cut", size: 2 },
      terrace: {},
    });
    const [{ cells }] = roofs as [(typeof roofs)[number]];
    expect(cells).not.toContainEqual({ x: 10, y: 10 });
    expect(cells).toContainEqual({ x: 12, y: 10 });
  });

  it("have a ladder only where it ends on a roof, and starts where people stand", () => {
    const withLadder = (terrace: BuildingRecord["terrace"]) =>
      buildingWalks({
        ...low,
        ...(terrace ? { terrace } : { terrace: undefined }),
        parts: [{ ...upper, terrace: { ladder: 0 } }],
      }).ladders;
    expect(withLadder({})).toEqual([{ x: 12, foot: 13, low: 4, top: 9, height: 7 }]);
    expect(withLadder(undefined)).toEqual([]);
  });

  it("have no floor where they have come down or have a hole", () => {
    const damage = {
      falls: [{ col: 7, w: 3, depth: 2, rows: 0 }],
      holes: [{ col: 2, row: 2, w: 2, d: 2 }],
    };
    const broken: BuildingRecord = { ...low, terrace: { ladder: 1 }, damage };
    const walks = buildingWalks(broken);
    expect(walks.roofs[0]!.cells).toHaveLength(60 - 6 - 4);
    expect(heightAt(walks, 19, 15)).toBe(0);
    expect(heightAt(walks, 19, 13)).toBe(4);
    expect(heightAt(walks, 12, 12)).toBe(0);
    expect(walks.ladders).toHaveLength(1);
    // No ladder goes up what has fallen.
    expect(buildingWalks({ ...broken, terrace: { ladder: 8 } }).ladders).toEqual([]);
    // It is drawn, read and built.
    expect(readRoofs(compiled(planOf([broken])))).toBeTruthy();

    // What another part holds up is still there.
    const propped = {
      ...broken,
      parts: [{ ...upper, dx: 6, dy: 0, width: 4, depth: 2, door: undefined }],
    };
    expect(heightAt(buildingWalks(propped as BuildingRecord), 15, 15)).toBe(4);
  });

  it("can be where people arrive and leave", () => {
    const areas = (y: number) => [
      { name: "out", x: 12, y, w: 2, h: 1, exit: { url: "./lobby/module-lobby.wam" } },
    ];
    const errorsOf = (building: BuildingRecord, spot: { x: number; y: number }, y: number) => {
      const plan = planOf([building], { spawn: [spot], areas: areas(y) } as Partial<MapPlan>);
      const { tmj, wam } = compileMapPlan(plan, { slug: "roofs", entityCollections: [] });
      return reachabilityErrors(tmj, wam);
    };
    const [street, roof] = [
      { x: 12, y: 25 },
      { x: 12, y: 13 },
    ];
    expect(errorsOf(low, roof, 25)).toEqual([]);
    expect(errorsOf(low, street, 11)).toEqual([]);
    // Without a ladder nobody gets from one to the other.
    const bare = { ...low, terrace: {} };
    expect(errorsOf(bare, roof, 25).join()).toContain("unreachable");
    expect(errorsOf(bare, street, 11).join()).toContain("unreachable");
    // Where it has come down there is nothing to stand on.
    const damage = { falls: [{ col: 0, w: 4, depth: 3, rows: 0 }] };
    expect(errorsOf({ ...low, damage }, { x: 12, y: 14 }, 25).join()).toContain("trapped");
  });

  it("are never sloped", () => {
    const sloped = { ...low, roofRecipe: "hipped", roofFamily: "cobalt" };
    expect(validateBuildingRecord(sloped)).toContain("flat roofs only");
    // It is the roof of all the parts that share it, so nobody walks on theirs.
    const wing = { ...low, y: 20 };
    const { terrace: _terrace, ...bare } = sloped;
    const parts = assembly(changePart(assembled([low, wing]), 0, bare));
    expect(parts.map(({ roofRecipe }) => roofRecipe)).toEqual(["hipped", "hipped"]);
    expect(parts.every((part) => validateBuildingRecord(part) === null)).toBe(true);
  });

  it("join up with a neighbour's of the same height", () => {
    const tmj = compiled(planOf([low, { ...low, x: 20 }]));
    const { roofs } = readRoofs(tmj);
    expect(roofs).toHaveLength(1);
    expect(roofs[0]!.floor[0]).toEqual([10, 10, 20]);
  });

  it("say nothing in a map without one", () => {
    const tmj = compiled(planOf([{ ...low, terrace: undefined }]));
    expect(tmj.properties?.some(({ name }) => name === "roofs")).toBe(false);
    expect(above(tmj, 12, 12)[0]).toMatch(/@19$/u);
  });

  it("are drawn behind whoever walks on them", () => {
    expect(
      new Set(above(compiled(planOf([low])), 12, 12).map((name) => name.split("@")[1])),
    ).toEqual(new Set(["14"]));
  });
});

describe("a door on an upper floor", () => {
  it("opens onto the roof before it", () => {
    const plan = planOf([tower]);
    expect(doorsOfBuilding(plan, plan.buildings[0]!)).toEqual([
      { door: { x: 14, y: 12, w: 1, h: 1 } },
    ]);
    expect(above(compiled(plan), 14, 12)).toContain("above-props-dormers@16");
  });

  it("is left out over a roof that nobody walks on", () => {
    const plan = planOf([{ ...tower, terrace: undefined }]);
    expect(doorsOfBuilding(plan, plan.buildings[0]!)).toEqual([]);
    expect(above(compiled(plan), 14, 12)).not.toContain("above-props-dormers@16");
  });
});

describe("what stands on a roof", () => {
  const cooler = { prefab: "ROOFTOP_COOLER", x: 11, y: 14, anchor: 19, over: true };
  it("is drawn at its own row there, and stops people", () => {
    const tmj = compiled(planOf([low], { pieces: [cooler] }));
    expect(above(tmj, 11, 14)).toContain("above-standing@19");
    expect(readRoofs(tmj).roofs[0]!.solid).toEqual([[11, 14, 2]]);
    const shut = shutToStand(shutTiles(tmj), readRoofs(tmj));
    expect([shut(11, 14), shut(14, 14), shut(14, 18)]).toEqual([true, false, true]);
  });
  it("lies under everybody when it is flat", () => {
    const pieces = [{ prefab: "ROOF_PATCH_GREY", x: 11, y: 14, anchor: 19, over: true }];
    const tmj = compiled(planOf([low], { pieces }));
    expect(readRoofs(tmj).roofs[0]!.solid).toEqual([]);
  });
});

describe("what the map maker warns of", () => {
  const door = {
    name: "door-bar",
    x: 14,
    y: 12,
    w: 1,
    h: 1,
    exit: { url: "./lobby/module-lobby.wam" },
  };
  const isOf = (text: string) => /get up|walk to/u.test(text);
  it("finds the way up a ladder and through a door", () => {
    expect(concernsOf(planOf([tower], { areas: [door] })).filter(isOf)).toEqual([]);
  });
  it("says when nobody can get up", () => {
    const shut = { ...tower, terrace: {} };
    expect(concernsOf(planOf([shut], { areas: [door] })).filter(isOf)).toEqual([
      "Nobody can get up to this roof. Give it a ladder or a door.",
      expect.stringContaining("Nobody can walk to"),
    ]);
    const out = { name: "from-bar", x: 14, y: 13, w: 1, h: 1, arrive: true };
    expect(concernsOf(planOf([shut], { areas: [door, out] })).filter(isOf)).toEqual([]);
  });
});
