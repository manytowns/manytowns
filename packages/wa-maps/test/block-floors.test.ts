import { describe, expect, it } from "vitest";
import {
  blockFloors,
  fittedFloors,
  raisedFloors,
  withoutWallAbove,
  withWallAbove,
} from "../packs/block-floors.ts";
import { blockGroup, changePart } from "../packs/building-assembly.ts";
import {
  blockStoreys,
  blockWindowLayout,
  validateBuildingRecord,
  type BuildingRecord,
} from "../packs/building-bands.ts";
import { applyBuildingRecords } from "../src/builder/apply-building-record.ts";
import { RoomBuilder } from "../src/builder.ts";
import { blankPlan } from "../src/plan/edit.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";

const house = {
  kind: "block",
  x: 10,
  y: 20,
  width: 8,
  depth: 6,
  wallRows: 7,
  roofFamily: "flat-tar",
  floors: [{ family: "brick-slate", rows: 3 }, { family: "brick-red" }],
  ledges: true,
} satisfies BuildingRecord;
const most = 12;

function build(record: BuildingRecord) {
  const room = new RoomBuilder(40, 40);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  applyBuildingRecords(room, [record]);
  return room.build();
}

describe("walls of a flat block that change on the way up", () => {
  it("take the rows they say, and the last what is left", () => {
    expect(blockFloors(house, 7)).toEqual([
      { family: "brick-slate", from: 0, to: 3 },
      { family: "brick-red", from: 3, to: 7 },
    ]);
    const { cells } = blockGroup([house]);
    const front = cells.filter(({ kind, x }) => kind === "wall" && x === 12);
    expect(front.map(({ y, floor, ledge }) => [25 - y, floor, ledge ?? false]).sort()).toEqual([
      [0, 0, false],
      [1, 0, false],
      [2, 0, true],
      [3, 1, false],
      [4, 1, false],
      [5, 1, false],
      [6, 1, false],
    ]);
  });

  it("are refused where one of them has no room, and on other kinds of building", () => {
    expect(validateBuildingRecord(house)).toBeNull();
    const [low, high] = house.floors;
    for (const floors of [
      [{ ...low!, rows: 1 }, high!],
      [{ ...low!, rows: 6 }, high!],
      [{ family: "brick-slate" }, high!],
      [low!, { ...high!, rows: 4 }],
      [low!, low!, low!, high!],
    ]) {
      expect(validateBuildingRecord({ ...house, wallRows: 12, floors: [...floors] })).toEqual(
        floors[0]!.rows === 6 ? null : expect.any(String),
      );
    }
    expect(
      validateBuildingRecord({ ...house, wallRows: 7, floors: [{ ...low!, rows: 6 }, high!] }),
    ).not.toBeNull();
  });

  it("are added at the top, higher if they must be, and taken off again", () => {
    const low = { ...house, wallRows: 3, floors: [{ family: "brick-red" }] };
    const two = withWallAbove(low, { wallRows: 3, most, family: "brick-tan" })!;
    expect(two).toMatchObject({
      wallRows: 4,
      floors: [{ family: "brick-red", rows: 2 }, { family: "brick-tan" }],
      ledges: true,
    });
    expect(validateBuildingRecord(two)).toBeNull();
    expect(withoutWallAbove(two)).not.toHaveProperty("ledges");
    expect(withoutWallAbove(two).floors).toEqual([{ family: "brick-red" }]);
    expect(withWallAbove(house, { wallRows: 4, most: 4, family: "brick-tan" })).toBeNull();
  });

  it("give way when the block gets lower, and are lifted with what it stands on", () => {
    expect(fittedFloors(house, 4)[0]).toEqual({ family: "brick-slate", rows: 2 });
    expect(raisedFloors(house, 2, 9)[0]).toEqual({ family: "brick-slate", rows: 5 });
    const top = { ...house, dx: 1, dy: 0, width: 4, depth: 4, wallRows: 8 };
    const { ledges: _none, ...plain } = house;
    const under = { ...plain, wallRows: 4, floors: [{ family: "brick-red" }] };
    const { x: _x, y: _y, ...part } = top;
    const both: BuildingRecord = { ...under, parts: [part] };
    const higher = changePart(both, 0, { ...under, wallRows: 6 });
    expect(higher.parts![0]).toMatchObject({ wallRows: 10, floors: [{ rows: 5 }, {}] });
  });

  it("have storeys and rows of windows of their own", () => {
    expect(blockStoreys(house)).toEqual([0, 3]);
    expect(blockStoreys({ ...house, wallRows: 11 })).toEqual([0, 3, 7]);
    const spots = blockWindowLayout({
      width: 8,
      wallRows: 7,
      window: { w: 1, h: 2 },
      floors: blockFloors(house, 7),
    });
    // None lies over the line between them.
    for (const { rowsUp } of spots) expect(rowsUp + 2 <= 3 || rowsUp >= 3).toBe(true);
    expect(new Set(spots.map(({ rowsUp }) => rowsUp >= 3)).size).toBe(2);
  });

  it("are built with any corner, on the ground and on a roof", () => {
    for (const corners of [
      undefined,
      { shape: "cut", size: 3 },
      { shape: "round", size: 3 },
      { shape: "round", size: 1 },
    ] as const) {
      for (const rows of [2, 3, 5]) {
        const floors = [
          { family: "brick-slate", rows },
          { family: "brick-tan", rows: 2 },
          { family: "brick-red" },
        ];
        const one = { ...house, wallRows: 9, floors, ...(corners ? { corners } : {}) };
        expect(validateBuildingRecord(one)).toBeNull();
        const { x: _x, y: _y, ...part } = one;
        const { ledges: _l, ...base } = {
          ...house,
          wallRows: 2,
          floors: [{ family: "brick-red" }],
        };
        const onRoof: BuildingRecord = {
          ...base,
          width: 10,
          depth: 8,
          parts: [{ ...part, dx: 1, dy: 0 }],
        };
        for (const record of [one, onRoof]) expect(() => build(record)).not.toThrow();
      }
    }
  });

  it("are kept in a map file", () => {
    const plan = { ...blankPlan("A", 40, 40), buildings: [house] };
    const read = readMapPlan(JSON.parse(JSON.stringify(plan)), undefined);
    expect(read).toMatchObject({ plan: { buildings: [house] } });
  });
});
