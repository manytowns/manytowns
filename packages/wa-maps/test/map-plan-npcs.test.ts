import { describe, expect, it } from "vitest";
import { BOARDS, compileRoomPlan } from "../src/plan/compile-room.ts";
import { addRoom, blankRoom } from "../src/plan/edit-room.ts";
import { blankPlan } from "../src/plan/edit.ts";
import { gameOffset, npcConcerns, onPlan, placePaths, type MapNpc } from "../src/plan/npcs.ts";

const inn = blankRoom({
  key: "inn",
  name: "The inn",
  width: 14,
  height: 11,
  walls: "wall.lpc.cabin",
  floor: BOARDS,
  doorWidth: 2,
});
const plan = addRoom(blankPlan("A field", 60, 40), inn);

const marta: MapNpc = {
  key: "marta",
  name: "Old Marta",
  place: "",
  onDuty: true,
  spots: [
    { x: 12, y: 9 },
    { x: 20, y: 9 },
  ],
  watches: [{ x: 10, y: 7, w: 5, h: 5 }],
  page: "/marta",
};

describe("the NPCs of a map", () => {
  it("are found by the address of the place they are in", () => {
    const hidden = { ...plan, rooms: [{ ...inn, address: "0123abc" }] };
    expect(placePaths("field", plan)).toEqual({
      "": "built/field/field.wam",
      inn: "built/field/interiors/field/inn.wam",
    });
    expect(placePaths("field", hidden)["inn"]).toBe("built/field/interiors/field/0123abc.wam");
  });

  it("stand on the plan where they stand in the game, whose small rooms have an edge", () => {
    const { tmj } = compileRoomPlan(inn, { slug: "field", entityCollections: [] });
    const { x, y } = gameOffset(plan, "inn");
    expect([x, y]).toEqual([
      Math.floor((tmj.width - inn.width) / 2),
      Math.floor((tmj.height - inn.height) / 2),
    ]);
    expect(x + y).toBeGreaterThan(0);

    const inside = onPlan(plan, { ...marta, place: "inn", spots: [{ x: x + 3, y: y + 5 }] });
    expect(inside.spots).toEqual([{ x: 3, y: 5 }]);
    expect(inside.watches[0]).toEqual({ x: 10 - x, y: 7 - y, w: 5, h: 5 });
    expect(onPlan(plan, marta)).toEqual(marta);
  });

  it("are pointed out when a redraw leaves them nowhere to stand", () => {
    const open = () => false;
    expect(npcConcerns(plan, [marta], open)).toEqual([]);
    expect(npcConcerns(plan, [marta], (_, at) => at.x === 20)).toEqual([
      { text: expect.stringContaining("Old Marta"), at: { x: 20, y: 9 }, room: "" },
    ]);
    // Cut off the edge of the map, or in a room that was taken away.
    expect(npcConcerns({ ...plan, width: 15 }, [marta], open)).toHaveLength(1);
    expect(npcConcerns({ ...plan, rooms: [] }, [{ ...marta, place: "inn" }], open)).toEqual([
      { text: "Old Marta is in a room this map no longer has." },
    ]);
  });
});
