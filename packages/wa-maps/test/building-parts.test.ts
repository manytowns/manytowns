import { describe, expect, it } from "vitest";
import {
  assembly,
  blockGroup,
  changePart,
  movePart,
  removePart,
  withFloorOnTop,
  withPartBeside,
} from "../packs/building-assembly.ts";
import {
  MANSARD_FAMILIES,
  MOST_PARTS,
  validateBuildingRecord,
  type BuildingRecord,
} from "../packs/building-bands.ts";
import {
  assemblyFault,
  buildingParts,
  openParts,
  seenOfPart,
} from "../packs/building-footprint.ts";
import { PROPS } from "../packs/prop-prefabs.ts";
import { applyBuildingRecords } from "../src/builder/apply-building-record.ts";
import { RoomBuilder } from "../src/builder.ts";
import { changeBuilding, blankPlan, boxAround } from "../src/plan/edit.ts";
import { padOf, pavingWithPads } from "../src/plan/pads.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import { shutTiles } from "../studio/shut-tiles.ts";

const SIZE = 60;

function build(record: BuildingRecord): RoomBuilder {
  const room = new RoomBuilder(SIZE, SIZE);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  applyBuildingRecords(room, [record]);
  return room;
}

const flat = {
  kind: "block",
  width: 7,
  depth: 4,
  wallRows: 3,
  roofFamily: "flat-tar",
  floors: [{ family: "brick-red" }],
} satisfies Omit<BuildingRecord, "x" | "y">;
const house = {
  kind: "banded",
  width: 7,
  depth: 2,
  roofRecipe: "long-ridge",
  roofFamily: "cobalt",
  floors: [{ family: "brick-red" }],
  windows: { prefab: "WINDOW_LIT_A" },
} satisfies Omit<BuildingRecord, "x" | "y">;
const cabin = {
  kind: "timber",
  width: 6,
  depth: 1,
  roofRecipe: "steep-porch",
  roofFamily: "plank-brown",
  floors: [{ family: "log" }],
} satisfies Omit<BuildingRecord, "x" | "y">;
const mansard = {
  kind: "mansard",
  width: 8,
  depth: 2,
  roofFamily: MANSARD_FAMILIES[0]!.id,
  floors: [{ family: "brick-red" }],
} satisfies Omit<BuildingRecord, "x" | "y">;
const door = { prefab: "DOOR_BOARD_BROWN", col: 3 };
const at = (x: number, y: number, one: object, parts: object[] = []): BuildingRecord =>
  ({ ...one, x, y, ...(parts.length ? { parts } : {}) }) as BuildingRecord;
const sizeOf = (name: string) => PROPS[name];
const keys = (cells: readonly { x: number; y: number }[]) =>
  new Set(cells.map(({ x, y }) => `${x},${y}`));

describe("the parts of a building", () => {
  it("are checked like buildings, and stay near the first", () => {
    const beside = (over: object) =>
      validateBuildingRecord(at(20, 20, flat, [{ ...flat, dx: 7, dy: 0, ...over }]));
    expect(beside({})).toBeNull();
    expect(beside({ width: 1 })).toMatch(/wide|width/);
    expect(beside({ dx: 99 })).toMatch(/within/);
    expect(beside({ dy: 0.5 })).toMatch(/whole/);
    expect(beside({ pad: "cobble" })).toMatch(/base/);
    const many = Array.from({ length: MOST_PARTS + 1 }, () => ({ ...flat, dx: 0, dy: 0 }));
    expect(validateBuildingRecord(at(20, 20, flat, many))).toMatch(/at most/);
  });

  it("change nothing about a building that has none", () => {
    for (const one of [flat, house, cabin, mansard]) {
      const record = at(20, 20, { ...one, door });
      const empty = { ...record, parts: [] };
      expect(assembly(record)).toEqual([record]);
      expect(build(empty).build()).toEqual(build(record).build());
    }
  });

  const kinds = { flat, high: { ...flat, wallRows: 6, width: 5 }, house, cabin, mansard };
  const pairs = Object.entries(kinds).flatMap(([a, first]) =>
    Object.entries(kinds).map(([b, second]) => [a, b, first, second] as const),
  );
  it.each(pairs)(
    "can be built wherever the check allows it: %s with %s",
    (_a, _b, first, second) => {
      // The steps of a porch are open too.
      const hasPorch = [first, second].some(({ kind }) => kind === "timber");
      let built = 0;
      for (let dy = -6; dy <= 6; dy += 1) {
        for (const dx of [-9, -6, -3, 0, 2, 5, 7, 9]) {
          const record = at(25, 30, { ...first, door }, [{ ...second, dx, dy }]);
          const where = `${dx},${dy}`;
          if (assemblyFault(record)) {
            expect(() => build(record), where).toThrow(/lie over each other/);
            continue;
          }
          built += 1;
          const isShut = shutTiles(build(record).build());
          const solid = keys(buildingParts(record).flatMap((part) => part.solid));
          // Only the way in is open, and only while it is seen.
          const isDoorSeen = openParts(record, sizeOf).some((one) => one.door);
          const open = [...solid].filter((key) => {
            const [x, y] = key.split(",").map(Number);
            return !isShut(x!, y!);
          });
          if (!isDoorSeen && !hasPorch) expect(open, where).toEqual([]);
          expect(open.length, where).toBeLessThanOrEqual(hasPorch ? 8 : 4);
          for (let y = 10; y < 50; y++) {
            for (let x = 10; x < 50; x++) {
              if (isShut(x, y)) expect(solid.has(`${x},${y}`), `${where}: ${x},${y}`).toBe(true);
            }
          }
        }
      }
      expect(built).toBeGreaterThan(40);
    },
  );

  it("share one roof when they are flat and of one height", () => {
    // An L: the corner where they meet has roof on every side but one.
    const { cells } = blockGroup(assembly(at(20, 20, flat, [{ ...flat, width: 4, dx: 7, dy: 3 }])));
    const roof = cells.filter(({ kind }) => kind === "roof");
    expect(roof).toHaveLength(7 * 4 + 4 * 4);
    const seam = roof.find(({ x, y }) => x === 26 && y === 18)!;
    expect(seam.around).toContain("1");
    // Nothing of the wall of the one behind is left where the other has its roof.
    expect(new Set(cells.map(({ x, y }) => `${x},${y}`)).size).toBe(cells.length);
  });

  it("keep a door only while it is seen", () => {
    const covered = (dx: number) =>
      openParts(at(20, 20, { ...flat, door }, [{ ...flat, width: 3, dx, dy: 3 }]), sizeOf)[0]!.door;
    expect(covered(7)).toEqual(door);
    expect(covered(2)).toBeUndefined();
  });
});

describe("the parts of a building in a map file", () => {
  const plan = blankPlan("Trial", SIZE, SIZE);
  const written = (record: object) => {
    const read = readMapPlan(JSON.parse(JSON.stringify({ ...plan, buildings: [record] })));
    if ("error" in read) throw new Error(read.error);
    return read.plan.buildings[0];
  };

  it("are read as they were written", () => {
    const record = at(20, 20, { ...flat, door }, [
      { ...house, dx: -7, dy: -1 },
      { ...flat, width: 5, depth: 2, wallRows: 6, dx: 1, dy: -2 },
    ]);
    expect(written(record)).toEqual(record);
  });

  it("are refused off the map, too far away or with parts of their own", () => {
    const beside = (over: object) => () =>
      written(at(SIZE - 12, 20, flat, [{ ...flat, dx: 7, dy: 0, ...over }]));
    expect(beside({ width: 5 })).not.toThrow();
    expect(beside({ width: 9 })).toThrow();
    expect(beside({ dx: -41 })).toThrow(/part of a building/);
    expect(beside({ parts: [] })).toThrow(/part of a building/);
  });
});

describe("working on one part", () => {
  const base = at(20, 20, flat);

  it("adds one that can be built, for every kind", () => {
    for (const one of [flat, house, cabin, mansard]) {
      const ways = withPartBeside(at(20, 20, { ...one, door }), 0);
      const good = ways.filter((way) => !validateBuildingRecord(way) && !assemblyFault(way));
      expect(good.length).toBeGreaterThan(2);
      for (const way of good) {
        expect(way.parts).toHaveLength(1);
        expect(way.parts![0]).not.toHaveProperty("door");
        expect(() => build(way)).not.toThrow();
      }
    }
  });

  it("adds a floor on a flat roof, which goes where that goes", () => {
    const two = withFloorOnTop(base, 0)!;
    expect(two.parts).toEqual([{ ...flat, width: 5, depth: 2, wallRows: 6, dx: 1, dy: -2 }]);
    expect(buildingParts(two)[1]!.above.length).toBeGreaterThan(0);
    // Its wall stands on the lower roof, and nobody can walk there.
    expect(buildingParts(two)[1]!.below).toEqual([]);

    const higher = changePart(two, 0, { ...base, wallRows: 5 });
    expect(higher.parts![0]).toMatchObject({ wallRows: 8 });
    const wing = {
      ...two,
      parts: [
        { ...flat, dx: 9, dy: 0 },
        { ...flat, width: 3, depth: 2, wallRows: 6, dx: 10, dy: -1 },
      ],
    };
    expect(movePart(wing, 1, 2, 1).parts).toMatchObject([
      { dx: 11, dy: 1 },
      { dx: 12, dy: 0 },
    ]);
    expect(removePart(wing, 1)).not.toHaveProperty("parts");
    expect(removePart(wing, 2).parts).toHaveLength(1);

    expect(withFloorOnTop(at(20, 20, { ...flat, wallRows: 10 }), 0)).toBeNull();
    expect(withFloorOnTop(at(20, 20, house), 0)).toBeNull();
  });

  it("knows what is seen of each", () => {
    const two = withFloorOnTop(
      { ...base, parts: [{ ...house, dx: 8, dy: 0 }] } as BuildingRecord,
      0,
    )!;
    expect(boxAround(seenOfPart(two, 2))).toEqual({ x: 21, y: 14, w: 5, h: 5 });
    expect(boxAround(seenOfPart(two, 1))).toMatchObject({ x: 28, w: 7 });
    const all = new Set(two.parts!.concat().flatMap((_, i) => [...keys(seenOfPart(two, i + 1))]));
    expect(all.size).toBeGreaterThan(40);
  });

  it("takes along what hangs on it, and lays its own base", () => {
    const plan = blankPlan("Trial", SIZE, SIZE);
    const record = { ...at(20, 20, flat, [{ ...flat, dx: 7, dy: 3 }]), pad: "cobble" };
    const sign = { prefab: "WINDOW_LIT_A", x: 29, y: 25, anchor: 26 };
    const before = { ...plan, buildings: [record as BuildingRecord], pieces: [sign] };
    const after = changeBuilding(before, 0, movePart(before.buildings[0]!, 1, 2, 1));
    expect(after.pieces).toEqual([{ ...sign, x: 31, y: 26, anchor: 27 }]);
    const paving = pavingWithPads(before)!;
    for (const part of assembly(before.buildings[0]!)) {
      const { x, y, h } = padOf(part);
      expect(paving[y + h]![x + 2]).toBe("cobble");
    }
  });
});
