import { expect, it } from "vitest";
import type { BuildingRecord } from "../packs/building-bands.ts";
import { blankPlan, hangGate, raiseFence, raiseWall } from "../src/plan/edit.ts";
import { blankRoom } from "../src/plan/edit-room.ts";
import type { MapPlan } from "../src/plan/map-plan.ts";
import {
  hidesAnother,
  pasteInRoom,
  pasteOutdoors,
  placesFor,
  whyNotCopied,
} from "../studio/copy.ts";

const cabin: BuildingRecord = {
  kind: "timber",
  x: 10,
  y: 14,
  width: 6,
  depth: 1,
  roofRecipe: "steep-gable",
  roofFamily: "plank-brown",
  floors: [{ family: "log" }],
  door: { prefab: "DOOR_BOARD_BROWN", col: 2 },
};
const plan = blankPlan("Millbrook", 60, 40);

it("copies a building with what hangs on it, but not the way into its room", () => {
  const lamp = { prefab: "WALL_LANTERN", x: 11, y: 13, anchor: 14 };
  const bush = { prefab: "BUSH_GREEN", x: 30, y: 30 };
  const way = { name: "door", x: 12, y: 14, w: 1, h: 1, exit: { url: "own:cottage" } };
  const was: MapPlan = { ...plan, buildings: [cabin], pieces: [bush, lamp], areas: [way] };
  const next = pasteOutdoors(was, { plan: was, what: { kind: "building", index: 0 } }, 20, 5);
  expect(next.buildings).toEqual([cabin, { ...cabin, x: 30, y: 19 }]);
  expect(next.pieces).toEqual([bush, lamp, { ...lamp, x: 31, y: 18, anchor: 19 }]);
  expect(next.areas).toEqual([way]);
});

it("pastes what has been taken away since, and leaves what came since", () => {
  const was: MapPlan = { ...plan, buildings: [cabin] };
  const now: MapPlan = { ...plan, decks: [{ x: 1, y: 1, w: 3, h: 3 }] };
  const next = pasteOutdoors(now, { plan: was, what: { kind: "building", index: 0 } }, 0, 0);
  expect(next).toEqual({ ...now, buildings: [cabin] });
});

it("copies a wall with its gate, and a fence without making empty lists", () => {
  const walled = hangGate(
    raiseWall(plan, { x: 5, y: 20 }, { x: 25, y: 20 }),
    { x: 14, y: 20 },
    false,
  )!;
  const next = pasteOutdoors(walled, { plan: walled, what: { kind: "run", index: 0 } }, 0, 6);
  expect(next.wall.runs).toHaveLength(2);
  expect(next.wall.gates.map(({ y }) => y)).toEqual([20, 26]);
  expect(next).not.toHaveProperty("fences");

  const fenced = raiseFence(plan, { x: 5, y: 5 }, { x: 9, y: 5 }, "picket");
  const more = pasteOutdoors(fenced, { plan: fenced, what: { kind: "fence", index: 0 } }, 0, 3);
  expect(more.fences?.map(({ y }) => y)).toEqual([5, 8]);
});

it("copies a table with what stands on it", () => {
  const room = {
    ...blankRoom({
      key: "inn",
      name: "Inn",
      width: 18,
      height: 12,
      walls: "wall.lpc.cabin",
      floor: "Boards",
      doorWidth: 2,
    }),
    tables: [{ x: 3, y: 5, w: 3, h: 2 }],
    pieces: [{ prefab: "MUG_BLUE", x: 4, y: 5, on: true }],
  };
  const next = pasteInRoom(room, { room, what: { kind: "table", index: 0 } }, 5, 0);
  expect(next.tables.map(({ x }) => x)).toEqual([3, 8]);
  expect(next.pieces.map(({ x }) => x)).toEqual([4, 9]);
});

it("looks for a place under the pointer first, then beside it, and never off the map", () => {
  const place = { width: 10, height: 6 };
  const box = { x: 4, y: 2, w: 2, h: 2 };
  expect([...placesFor(box, { x: 0, y: 5 }, place)].slice(0, 2)).toEqual([
    { x: 0, y: 4 },
    { x: 2, y: 4 },
  ]);
  const beside = [...placesFor(box, null, place)];
  expect(beside[0]).toEqual({ x: 6, y: 2 });
  expect(beside).not.toContainEqual({ x: 4, y: 2 });
  for (const { x, y } of beside) {
    expect(x >= 0 && y >= 0 && x + 2 <= 10 && y + 2 <= 6).toBe(true);
  }
});

it("counts a copy as hidden only where most of it lies on another", () => {
  const box = { x: 4, y: 4, w: 2, h: 2 };
  expect(hidesAnother(box, [{ ...box, x: 5 }])).toBe(true);
  expect(hidesAnother(box, [{ ...box, x: 5, y: 5 }])).toBe(false);
  expect(hidesAnother(box, [{ ...box, x: 6 }])).toBe(false);
});

it("says why gates, ways and a room's door stay single", () => {
  for (const kind of ["gate", "sideGate", "area", "spawn", "door"] as const) {
    expect(whyNotCopied({ kind, index: 0 } as Parameters<typeof whyNotCopied>[0])).toBeTruthy();
  }
  expect(whyNotCopied({ kind: "piece", index: 0 })).toBeNull();
});
