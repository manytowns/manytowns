import { describe, expect, it } from "vitest";
import { PROPS } from "../packs/prop-prefabs.ts";
import { PACK_RUINED_SHOPS, RUINED_SHOPS } from "../packs/ruined-shops.ts";
import { shutTiles } from "../studio/shut-tiles.ts";
import { compileRoomPlan } from "../src/plan/compile-room.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import { addRoom, blankRoom, freeDoor } from "../src/plan/edit-room.ts";
import { blankPlan, boxOf, houseAt, movePicked, pickAt, removePicked } from "../src/plan/edit.ts";
import { placePiece } from "../src/plan/fronts.ts";
import type { MapPlan, PlanPiece } from "../src/plan/map-plan.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import type { TmjMap } from "../src/tmj.ts";

const hall = {
  kind: "timber" as const,
  x: 30,
  y: 25,
  width: 10,
  depth: 1,
  roofRecipe: "long-hall",
  roofFamily: "metal-pale",
  floors: [{ family: "sheet-metal" }],
};
const field: MapPlan = { ...blankPlan("Field", 50, 40), buildings: [hall] };
const withPieces = (...pieces: PlanPiece[]): MapPlan => ({ ...field, pieces });
const build = (plan: MapPlan) => compileMapPlan(plan, { slug: "field", entityCollections: [] });
const shutIn = (plan: MapPlan) => shutTiles(build(plan).tmj);
const saved = (plan: MapPlan) => readMapPlan(JSON.parse(JSON.stringify(plan)));

type Layer = { name: string; data?: number[]; layers?: Layer[] };
const layersOf = (tmj: TmjMap): Layer[] => {
  const flat = (layer: Layer): Layer[] => layer.layers?.flatMap(flat) ?? [layer];
  return (tmj.layers as unknown as Layer[]).flatMap(flat);
};
/** The sheets the picture of one tile comes from. */
const sheetsAt = (tmj: TmjMap, x: number, y: number) =>
  layersOf(tmj).flatMap(({ data }) => {
    const gid = data?.[y * tmj.width + x];
    return gid ? [tmj.tilesets.findLast(({ firstgid }) => firstgid <= gid)!.name] : [];
  });

describe("a ruined shop", () => {
  const shops = Object.keys(RUINED_SHOPS);

  it("is on the sheet beside the others, sharing no tile", () => {
    expect(shops).toHaveLength(4);
    const { columns, tileCount } = PACK_RUINED_SHOPS.pack;
    const taken = shops.flatMap((name) => {
      const { x, y, w, h } = RUINED_SHOPS[name]!;
      expect(x + w, name).toBeLessThanOrEqual(columns);
      expect(y + h, name).toBe(tileCount / columns);
      return Array.from({ length: w }, (_, i) => x + i);
    });
    expect(new Set(taken).size).toBe(taken.length);
  });

  it.each(shops)("%s is shut but for its door, which leads to a room of its own", (prefab) => {
    const shop: PlanPiece = { prefab, x: 5, y: 25 };
    const { w, h, footprintRows } = RUINED_SHOPS[prefab]!;
    const plan = withPieces(shop);
    const door = freeDoor(plan, shop)!;
    const shut = shutIn(plan);
    for (let x = 5; x < 5 + w; x++) {
      expect(shut(x, 25), `${x}`).toBe(x < door.x || x >= door.x + door.w);
      expect(shut(x, 25 - footprintRows + 1), `${x}`).toBe(true);
      expect(shut(x, 25 - footprintRows), `${x}, behind`).toBe(false);
    }
    expect(shut(4, 25) || shut(5 + w, 25) || shut(5, 25 - h)).toBe(false);
    expect(saved(plan)).toEqual({ plan });
    expect(build(plan).tmj.tilesets.map(({ name }) => name)).toContain("ruined-shops");
  });

  it("leaves its art off a map without one", () => {
    expect(build(field).tmj.tilesets.map(({ name }) => name)).not.toContain("ruined-shops");
  });
});

describe("marks and gates", () => {
  it("lay a mark over the building under it, roof or wall, and in front of its roof", () => {
    const hole = placePiece(field, "ROOF_HOLE", { x: 34, y: 21 });
    expect(hole).toMatchObject({ anchor: 25, over: true });
    const boards = placePiece(field, "WINDOW_BOARDED", { x: 33, y: 24 });
    expect(boards).toMatchObject({ anchor: 25, over: true });
    const plan = withPieces(hole, boards);
    expect(layersOf(build(plan).tmj).map(({ name }) => name)).toContain("above-props-detail@26");
    expect(saved(plan)).toEqual({ plan });

    const moved = movePicked(plan, { kind: "building", index: 0 }, 1, -2);
    expect(moved.pieces).toMatchObject([
      { x: 35, y: 19, anchor: 23 },
      { x: 34, y: 22, anchor: 23 },
    ]);
  });

  it("hang a lamp on a wall as before, and stand it on the ground away from one", () => {
    const lamp = "IRON_WALL_LANTERN_LIT";
    const wall = placePiece(field, lamp, { x: 33, y: 25 });
    expect(wall).toEqual({ prefab: lamp, x: 33, y: 25, anchor: 25 });
    expect(placePiece(field, lamp, { x: 34, y: 20 })).toMatchObject({ standing: true });
    expect(placePiece(field, "ROOF_HOLE", { x: 3, y: 3 })).toMatchObject({ standing: true });
  });
});

it("closes ground that shows nothing", () => {
  const plan = { ...field, closed: [{ x: 2, y: 3, w: 4, h: 2 }] };
  const shut = shutIn(plan);
  expect(shut(2, 3) && shut(5, 4)).toBe(true);
  expect(shut(6, 4) || shut(2, 5)).toBe(false);
  expect(saved(plan)).toEqual({ plan });
  expect("error" in saved({ ...field, closed: [{ x: 48, y: 3, w: 4, h: 2 }] })).toBe(true);
  const picked = pickAt(plan, { x: 3, y: 3 })[0]!;
  expect(boxOf(movePicked(plan, picked, 1, 1), picked)).toEqual({ x: 3, y: 4, w: 4, h: 2 });
  expect(removePicked(plan, picked).closed).toEqual([]);
});

it("ends a room in stairs instead of a doormat, two tiles wide", () => {
  const room = blankRoom({
    key: "cellar",
    name: "Cellar",
    width: 12,
    height: 9,
    walls: "wall.lpc.gray",
    floor: "Cobble_1_Slate",
    doorWidth: 2,
  });
  const steps = { ...room, door: { ...room.door, stairs: true } };
  const atDoor = (one: typeof room) =>
    sheetsAt(
      compileRoomPlan(one, { slug: "field", entityCollections: [], unpadded: true }).tmj,
      one.door.x,
      one.height - 1,
    );
  expect(atDoor(steps)).toContain(PROPS.STONE_STEPS!.pack);
  expect(atDoor(steps)).not.toContain("lpct-floors");
  expect(atDoor(room)).toContain("lpct-floors");
  const plan = { ...field, rooms: [steps] };
  expect(saved(plan)).toEqual({ plan });
  const wide = { ...plan, rooms: [{ ...steps, door: { ...steps.door, w: 3 } }] };
  expect("error" in saved(wide)).toBe(true);
});
