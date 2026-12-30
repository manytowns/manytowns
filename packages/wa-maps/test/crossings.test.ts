import { describe, expect, it } from "vitest";
import type { BuildingRecord } from "../packs/building-bands.ts";
import { crossingFault, readCrossings, tilesBetween } from "../src/crossings.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import {
  addCrossing,
  blankPlan,
  boxOf,
  movePicked,
  pickAt,
  planConcerns,
  removePicked,
} from "../src/plan/edit.ts";
import type { MapPlan, PlanCrossing } from "../src/plan/map-plan.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import { readRoofs } from "../src/roofs.ts";
import { reachabilityErrors } from "../src/validate.ts";
import { pasteOutdoors } from "../studio/copy.ts";
import { shutTiles } from "../studio/shut-tiles.ts";

const zipline: PlanCrossing = {
  ...{ id: "zipline-1", kind: "zipline", name: "Zipline" },
  ...{ from: { x: 10, y: 10 }, to: { x: 20, y: 10 } },
};
/** Closed ground from top to bottom keeps the two halves of the map apart. */
const ravine = { x: 14, y: 0, w: 2, h: 40 };
const wayOut = { name: "way-out", x: 30, y: 12, w: 2, h: 1, exit: { url: "../other/other.wam" } };
const planOf = (more: Partial<MapPlan>): MapPlan => {
  const read = readMapPlan({
    ...blankPlan("Crossings", 40, 40),
    ...{ closed: [ravine], spawn: [{ x: 5, y: 10 }], areas: [wayOut] },
    ...more,
  });
  if ("error" in read) throw new Error(read.error);
  return read.plan;
};
const compiled = (plan: MapPlan) =>
  compileMapPlan(plan, { slug: "crossings", entityCollections: [] });
const concernsOf = (plan: MapPlan) => {
  const { tmj } = compiled(plan);
  return planConcerns(plan, shutTiles(tmj), readRoofs(tmj)).map(({ text }) => text);
};

describe("crossings", () => {
  it("are read back as they were saved, and written into the map", () => {
    const plan = planOf({ crossings: [{ ...zipline, oneWay: true }] });
    expect(plan.crossings).toEqual([{ ...zipline, oneWay: true }]);
    expect(readCrossings(compiled(plan).tmj)).toEqual([
      { ...zipline, from: [10, 10], to: [20, 10], oneWay: true },
    ]);
    expect(readCrossings(compiled(planOf({})).tmj)).toEqual([]);
  });

  it("are refused when nobody could build them", () => {
    const refused = (crossing: object) =>
      readMapPlan({ ...planOf({}), crossings: [{ ...zipline, ...crossing }] });
    expect(refused({ kind: "teleporter" })).toHaveProperty("error");
    expect(refused({ kind: "ladder" })).toHaveProperty("error");
    expect(refused({ to: { x: 11, y: 10 } })).toHaveProperty("error");
    expect(refused({ to: { x: 60, y: 10 } })).toHaveProperty("error");
    expect(readMapPlan({ ...planOf({}), crossings: [zipline, zipline] })).toHaveProperty("error");
    expect(crossingFault({ kind: "rope", from: { x: 0, y: 0 }, to: { x: 50, y: 0 } })).toBeTruthy();
  });

  it("take people where they can't walk, one way or both", () => {
    const cutOff = 'Nobody can walk to "Way out".';
    const errors = (plan: MapPlan) => {
      const { tmj, wam } = compiled(plan);
      return reachabilityErrors(tmj, wam);
    };
    const nobody = concernsOf(planOf({})).filter((text) => text.startsWith("Nobody can walk"));
    expect(nobody).toHaveLength(1);
    expect(errors(planOf({}))).toHaveLength(1);
    expect(concernsOf(planOf({ crossings: [zipline] })), cutOff).toEqual([]);
    expect(errors(planOf({ crossings: [zipline] }))).toEqual([]);
    const back = { ...zipline, from: zipline.to, to: zipline.from, oneWay: true as const };
    expect(concernsOf(planOf({ crossings: [back] }))).toEqual(nobody);
    expect(errors(planOf({ crossings: [back] }))).toHaveLength(1);
  });

  it("reach roofs, which then need no ladder", () => {
    const flat: BuildingRecord = {
      ...{ kind: "block", roofFamily: "flat-tar", floors: [{ family: "brick-red" }] },
      ...{ x: 18, y: 14, width: 8, depth: 6, wallRows: 4, terrace: {} },
    };
    const noWay = "Nobody can get up to this roof. Give it a ladder or a door.";
    expect(concernsOf(planOf({ closed: [], buildings: [flat] }))).toContain(noWay);
    const [roof] = readRoofs(compiled(planOf({ closed: [], buildings: [flat] })).tmj).roofs;
    const [x, y] = roof!.floor[0]!;
    const up = { ...zipline, to: { x, y } };
    const plan = planOf({ closed: [], buildings: [flat], crossings: [up] });
    expect(concernsOf(plan)).toEqual([]);
  });

  it("say when nobody can stand at an end, or two start on one tile", () => {
    const blocked = { ...zipline, to: { x: 14, y: 10 } };
    expect(concernsOf(planOf({ crossings: [blocked] }))).toContain(
      'Nobody can stand at this end of "Zipline".',
    );
    const rope = { ...zipline, id: "rope-1", kind: "rope" as const, name: "Rope" };
    expect(concernsOf(planOf({ crossings: [zipline, rope] }))).toContain(
      '"Zipline" and "Rope" start on one tile. Move one of them.',
    );
  });

  it("lay stones to climb over, but not where something is in the way already", () => {
    const rubble = { ...zipline, kind: "rubble" as const, to: { x: 16, y: 10 } };
    const stones = (plan: MapPlan) => {
      const shut = shutTiles(compiled(plan).tmj);
      return tilesBetween(rubble).filter(({ x, y }) => shut(x, y)).length;
    };
    expect(stones(planOf({ closed: [] }))).toBe(0);
    expect(stones(planOf({ closed: [], crossings: [rubble] }))).toBe(5);
    expect(stones(planOf({ crossings: [rubble] }))).toBe(5);
  });

  it("are picked, moved, copied and removed as one", () => {
    const plan = addCrossing(planOf({}), "zipline", zipline.from, zipline.to);
    expect(plan.crossings).toEqual([zipline]);
    const [what] = pickAt(plan, { x: 20, y: 10 });
    expect(what).toEqual({ kind: "crossing", index: 0 });
    expect(boxOf(plan, what!)).toEqual({ x: 10, y: 10, w: 11, h: 1 });
    const { from, to } = movePicked(plan, what!, 1, 2).crossings![0]!;
    expect([from, to]).toEqual([
      { x: 11, y: 12 },
      { x: 21, y: 12 },
    ]);
    const twice = pasteOutdoors(plan, { plan, what: what! }, 0, 3);
    expect(twice.crossings!.map(({ id, from: { y } }) => [id, y])).toEqual([
      ["zipline-1", 10],
      ["zipline-2", 13],
    ]);
    expect(removePicked(plan, what!).crossings).toEqual([]);
  });
});
