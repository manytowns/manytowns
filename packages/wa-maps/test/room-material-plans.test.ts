import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setGameProps } from "../src/game-props.ts";
import { blankPlan } from "../src/plan/edit.ts";
import { blankRoom } from "../src/plan/edit-room.ts";
import { withoutLostArt } from "../src/plan/lost-art.ts";
import type { MapPlan } from "../src/plan/map-plan.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import { BOARDS, ROOM_WALLS } from "../src/plan/room-materials.ts";
import {
  TEST_ROOM_FLOOR,
  TEST_ROOM_PLAIN,
  TEST_ROOM_PROPS,
  TEST_ROOM_WALL,
} from "./fixtures/room-materials.ts";

const planWithMaterials = (): MapPlan => {
  const room = blankRoom({
    key: "workroom",
    name: "Workroom",
    width: 12,
    height: 12,
    walls: TEST_ROOM_WALL,
    floor: TEST_ROOM_PLAIN,
    doorWidth: 2,
  });
  return {
    ...blankPlan("Town", 40, 30),
    rooms: [
      {
        ...room,
        floors: { a: TEST_ROOM_FLOOR },
        tiles: room.tiles.map((row, y) => (y === 5 ? row.slice(0, 3) + "aa" + row.slice(5) : row)),
      },
    ],
  };
};

beforeEach(() => setGameProps(TEST_ROOM_PROPS));
afterEach(() => setGameProps());

describe("saved room materials", () => {
  it("round trips exact floor, painted floor and paired-wall IDs", () => {
    const plan = planWithMaterials();
    expect(readMapPlan(JSON.parse(JSON.stringify(plan)))).toEqual({ plan });
    expect(withoutLostArt(plan)).toEqual({ plan, lost: 0 });
    expect(withoutLostArt(plan).plan).toBe(plan);
  });

  it.each(["floor", "walls", "painted"])("rejects a forged %s finish", (field) => {
    const plan = planWithMaterials();
    const room = plan.rooms[0]!;
    const bad = {
      ...plan,
      rooms: [
        {
          ...room,
          ...(field === "painted" ? { floors: { a: "constructor" } } : { [field]: "constructor" }),
        },
      ],
    };
    expect(readMapPlan(bad)).toHaveProperty("error");
  });

  it("rejects removed finishes but recovers a stored plan without changing its shape", () => {
    const plan = planWithMaterials();
    const original = JSON.stringify(plan);
    setGameProps();
    expect(readMapPlan(plan)).toHaveProperty("error");
    const recovered = withoutLostArt(plan);
    expect(recovered.lost).toBe(3);
    expect(recovered.plan.rooms[0]).toEqual({
      ...plan.rooms[0],
      floor: BOARDS,
      walls: ROOM_WALLS[0]!.id,
      floors: { a: BOARDS },
    });
    expect(readMapPlan(JSON.parse(JSON.stringify(recovered.plan)))).toEqual({
      plan: recovered.plan,
    });
    expect(JSON.stringify(plan)).toBe(original);
  });

  it("does not offer every loaded ground as a room finish", () => {
    const plan = planWithMaterials();
    const { roomMaterials: _materials, ...groundsOnly } = TEST_ROOM_PROPS;
    setGameProps(groundsOnly);
    expect(readMapPlan(plan)).toHaveProperty("error");
    expect(withoutLostArt(plan).lost).toBe(3);
  });

  it("keeps a surviving main finish when only a painted finish was removed", () => {
    const plan = planWithMaterials();
    setGameProps({
      ...TEST_ROOM_PROPS,
      roomMaterials: {
        ...TEST_ROOM_PROPS.roomMaterials!,
        floors: TEST_ROOM_PROPS.roomMaterials!.floors.filter(({ id }) => id === TEST_ROOM_PLAIN),
      },
    });
    const recovered = withoutLostArt(plan);
    expect(recovered.lost).toBe(1);
    expect(recovered.plan.rooms[0]).toEqual({
      ...plan.rooms[0],
      floors: { a: TEST_ROOM_PLAIN },
    });
  });
});
