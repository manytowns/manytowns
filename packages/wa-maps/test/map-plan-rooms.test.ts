import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { shutTiles } from "../studio/shut-tiles.ts";
import { PROPS } from "../packs/prop-prefabs.ts";
import { LpcWallPlanError } from "../src/interiors/lpc-wall-plan.ts";
import {
  BOARDS,
  compileRoomPlan,
  ROOM_FLOORS,
  ROOM_RUGS,
  ROOM_WALLS,
} from "../src/plan/compile-room.ts";
import {
  addArea,
  addRoom,
  blankRoom,
  canStandOn,
  freeDoor,
  freeRoomKey,
  joinConcerns,
  layFloor,
  moveInRoom,
  pickInRoom,
  removeInRoom,
  removeRoom,
  resizeRoom,
  roomConcerns,
} from "../src/plan/edit-room.ts";
import { blankPlan, movePicked, removePicked } from "../src/plan/edit.ts";
import { placeUrl, type MapPlan, type RoomPlan } from "../src/plan/map-plan.ts";
import { assertRoomValid } from "../src/validate.ts";
import { setGameProps } from "../src/game-props.ts";
import {
  TEST_ROOM_FLOOR,
  TEST_ROOM_PLAIN,
  TEST_ROOM_PROPS,
  TEST_ROOM_WALL,
} from "./fixtures/room-materials.ts";
import type { TmjMap } from "../src/tmj.ts";

const inn = blankRoom({
  key: "inn",
  name: "The Inn",
  width: 14,
  height: 11,
  walls: "wall.lpc.cabin",
  floor: BOARDS,
  doorWidth: 2,
});
const build = (room: RoomPlan) =>
  compileRoomPlan(room, { slug: "test", entityCollections: [], unpadded: true });
const concernsOf = (room: RoomPlan) =>
  roomConcerns(room, shutTiles(build(room).tmj)).map(({ text }) => text);

/** A field with a cabin on it, the inn behind the cabin's door. */
const cabin = {
  kind: "timber" as const,
  x: 12,
  y: 12,
  width: 6,
  depth: 1,
  roofRecipe: "steep-porch",
  roofFamily: "plank-brown",
  floors: [{ family: "log" }],
  door: { prefab: "DOOR_BOARD_BROWN", col: 2 },
};
const field: MapPlan = { ...blankPlan("Field", 40, 30), buildings: [cabin] };
const joined = addRoom(field, inn, freeDoor(field, cabin));

describe("a room of a saved plan", () => {
  it("builds new, with every wall, floor and rug the page offers", () => {
    const { tmj, wam } = compileRoomPlan(inn, { slug: "test", entityCollections: [] });
    expect(() => assertRoomValid("inn", tmj, wam)).not.toThrow();
    expect(concernsOf(inn)).toEqual([]);
    for (const { id } of ROOM_WALLS) expect(() => build({ ...inn, walls: id })).not.toThrow();
    for (const floor of ROOM_FLOORS) expect(() => build({ ...inn, floor })).not.toThrow();
    const rugs = Array.from({ length: ROOM_RUGS }, (_, i) => i + 1);
    for (const color of rugs) {
      const laid = { ...inn, rugs: [{ color, x: 3, y: 4, w: 2, h: 2 }] };
      expect(() => build(laid), `rug ${color}`).not.toThrow();
    }
  });

  it("draws walls round whatever floor is laid, and shuts the rest", () => {
    // Two rooms side by side, two tiles of wall between them and a passage.
    const split = layFloor(inn, { x: 6, y: 3, w: 2, h: 5 }, false);
    const shut = shutTiles(build(split).tmj);
    expect([shut(5, 4), shut(6, 4), shut(7, 4), shut(8, 4)]).toEqual([false, true, true, false]);
    expect(shut(6, 9)).toBe(false);
    expect(concernsOf(split)).toEqual([]);
  });

  it("refuses a wall the art cannot draw", () => {
    const thin = layFloor(inn, { x: 6, y: 3, w: 1, h: 5 }, false);
    expect(() => build(thin)).toThrow(LpcWallPlanError);
  });

  it("keeps its outer walls whatever is laid over them", () => {
    expect(layFloor(inn, { x: 0, y: 0, w: 14, h: 11 }, true)).toBe(inn);
  });

  it.each([
    ["east", { x: 13, y: 5, w: 1, h: 2 }, [13, 5]],
    ["west", { x: 0, y: 5, w: 1, h: 2 }, [0, 5]],
    ["north", { x: 4, y: 1, w: 2, h: 2 }, [4, 0]],
    ["south", { x: 2, y: 10, w: 2, h: 1 }, [2, 10]],
  ])("cuts a doorway through its %s wall, and fills it in again", (_side, rect, [x, y]) => {
    const cut = addArea(inn, { ...rect, name: "way-out", exit: { url: placeUrl("") } })!;
    const { tmj, wam } = build(cut);
    expect(shutTiles(build(inn).tmj)(x!, y!)).toBe(true);
    expect(shutTiles(tmj)(x!, y!)).toBe(false);
    expect(concernsOf(cut)).toEqual([]);
    expect(() => assertRoomValid("inn", tmj, wam)).not.toThrow();
    expect(removeInRoom(cut, { kind: "area", index: 0 })).toEqual(inn);
  });

  it("slides a doorway along its wall and no further", () => {
    const rect = { x: 13, y: 5, w: 1, h: 2 };
    const cut = addArea(inn, { ...rect, name: "way-out", exit: { url: placeUrl("") } })!;
    const moved = moveInRoom(cut, { kind: "area", index: 0 }, -4, 9);
    expect(moved.areas[0]).toMatchObject({ x: 13, y: 8, w: 1, h: 2 });
    expect(moved.tiles.map((row) => row[13]).join("")).toBe("########..#");
  });

  it("will not cut a doorway where its own door is", () => {
    const over = { x: 6, y: 10, w: 2, h: 1, name: "way-out", exit: { url: "" } };
    expect(addArea(inn, over)).toBeNull();
  });

  it("grows and shrinks at its right and bottom walls", () => {
    const rect = { x: 13, y: 5, w: 1, h: 2 };
    const cut = addArea(inn, { ...rect, name: "way-out", exit: { url: placeUrl("") } })!;
    const grown = resizeRoom(cut, 20, 13)!;
    expect(grown.areas[0]).toMatchObject({ x: 19, y: 5 });
    expect(concernsOf(grown)).toEqual([]);
    expect(resizeRoom(grown, 14, 11)).toEqual(cut);
    const lamp = { prefab: "WATER_BARREL", x: 11, y: 6 };
    expect(resizeRoom({ ...inn, pieces: [lamp] }, 10, 11)).toBeNull();
    // Its door comes in with the wall.
    expect(resizeRoom({ ...inn, door: { x: 11, w: 2 } }, 8, 11)!.door).toEqual({ x: 5, w: 2 });
  });

  it("carries what stands on a table with it, and clears it away with it", () => {
    const small = Object.keys(PROPS).includes("MUG_BLUE") ? "MUG_BLUE" : "BOTTLE_A";
    const laid: RoomPlan = {
      ...inn,
      tables: [{ x: 3, y: 5, w: 3, h: 2 }],
      pieces: [
        { prefab: "WATER_BARREL", x: 9, y: 6 },
        { prefab: small, x: 4, y: 5, on: true },
      ],
    };
    expect(canStandOn(laid, { x: 4, y: 5 })).toBe(true);
    expect(canStandOn(laid, { x: 7, y: 5 })).toBe(false);
    expect(pickInRoom(laid, { x: 4, y: 5 }).map(({ kind }) => kind)).toEqual(["piece", "table"]);
    const moved = moveInRoom(laid, { kind: "table", index: 0 }, 2, 1);
    expect(moved.tables[0]).toMatchObject({ x: 5, y: 6 });
    expect(moved.pieces.map(({ x, y }) => [x, y])).toEqual([
      [9, 6],
      [6, 6],
    ]);
    expect(() => build(moved)).not.toThrow();
    expect(removeInRoom(laid, { kind: "table", index: 0 }).pieces).toHaveLength(1);
  });

  it("says when something stands in the doorway, or a spot cannot be reached", () => {
    const blocked = { ...inn, pieces: [{ prefab: "WATER_BARREL", x: 6, y: 8 }] };
    expect(concernsOf(blocked)).toEqual(['Something stands in the doorway of "The Inn".']);
    const walled = layFloor(inn, { x: 9, y: 3, w: 2, h: 7 }, false);
    const spot = { name: "bed", x: 11, y: 5, w: 1, h: 1, arrive: true };
    expect(concernsOf({ ...walled, areas: [spot] })).toEqual(['Nobody can walk to "bed".']);
  });
});

describe("rooms and the map they belong to", () => {
  it("joins a room to a building's door, both ways", () => {
    expect(joined.areas).toEqual([
      { name: "door-inn", x: 14, y: 10, w: 2, h: 1, exit: { url: placeUrl("inn") } },
      { name: "from-inn", x: 14, y: 11, w: 2, h: 1, arrive: true },
    ]);
    expect(joinConcerns(joined)).toEqual([]);
    expect(freeDoor(joined, cabin)).toBeUndefined();
  });

  it("moves a building with its doors, and takes them away with it", () => {
    const picked = { kind: "building" as const, index: 0 };
    const moved = movePicked(joined, picked, 5, 3);
    expect(moved.areas.map(({ x, y }) => [x, y])).toEqual([
      [19, 13],
      [19, 14],
    ]);
    const gone = removePicked(joined, picked);
    expect(gone.areas).toEqual([]);
    expect(joinConcerns(gone).map(({ text }) => text)).toEqual([
      'Nobody can get into "The Inn" yet. Draw a way out that leads there.',
    ]);
    const lost = { ...joined, areas: joined.areas.filter(({ exit }) => exit) };
    expect(joinConcerns(lost).map(({ text }) => text)).toEqual([
      'The door of "The Inn" comes out at "from-inn", and there is no arrival spot outdoors with that name.',
    ]);
  });

  it("takes a room away with every way that led to it", () => {
    const cellar = { ...inn, key: "cellar", name: "The cellar" };
    const stair = { x: 13, y: 5, w: 1, h: 2, name: "stair", exit: { url: placeUrl("cellar") } };
    const both: MapPlan = { ...joined, rooms: [addArea(inn, stair)!, cellar] };
    expect(joinConcerns(both).map(({ room }) => room)).toEqual(["cellar"]);
    expect(removeRoom(both, "cellar")).toEqual(joined);
    expect(removeRoom(joined, "inn")).toEqual(field);
  });

  it("gives every room an address of its own", () => {
    expect(freeRoomKey(field, "The Inn!")).toBe("the-inn");
    expect(freeRoomKey(joined, "Inn")).toBe("inn-2");
    expect(freeRoomKey(field, "???")).toBe("room");
  });
});

describe("configured room materials", () => {
  beforeEach(() => setGameProps(TEST_ROOM_PROPS));
  afterEach(() => setGameProps());

  const tiles = (map: TmjMap, name: string): number[] => {
    const layer = map.layers.find((layer) => layer.name === name);
    if (!layer || !("data" in layer)) throw new Error(`missing ${name} layer`);
    return layer.data as number[];
  };
  const own = (map: TmjMap) => map.tilesets.find(({ name }) => name === "props-town-room");

  it("leaves a built-in room byte-identical with configured materials loaded", () => {
    setGameProps();
    const before = build(inn);
    setGameProps(TEST_ROOM_PROPS);
    expect(build(inn)).toEqual(before);
    expect(own(before.tmj)).toBeUndefined();
  });

  it.each([TEST_ROOM_PLAIN, TEST_ROOM_FLOOR])(
    "draws %s with built-in walls, or with the configured wall pair, on the same physical shell",
    (floor) => {
      const normal = build(inn);
      for (const walls of [inn.walls, TEST_ROOM_WALL]) {
        const { tmj, wam } = build({ ...inn, floor, walls });
        expect(own(tmj)).toBeDefined();
        expect(tiles(tmj, "collisions")).toEqual(tiles(normal.tmj, "collisions"));
        const shut = shutTiles(tmj);
        expect(shut(inn.door.x, inn.height - 1)).toBe(false);
        expect(shut(0, 5)).toBe(true);
        expect(() => assertRoomValid("inn", tmj, wam)).not.toThrow();
      }
    },
  );

  it("draws the configured ceiling and face while retaining a built-in floor", () => {
    const { tmj } = build({ ...inn, walls: TEST_ROOM_WALL });
    const first = own(tmj)!.firstgid;
    const localIds = tiles(tmj, "structures")
      .filter((gid) => gid >= first)
      .map((gid) => gid - first);
    expect(localIds.some((id) => id >= 48 && id <= 94)).toBe(true);
    expect(localIds.some((id) => id >= 96 && id <= 142)).toBe(true);
    expect(tiles(tmj, "collisions")).toEqual(tiles(build(inn).tmj, "collisions"));
  });

  it.each([TEST_ROOM_PLAIN, TEST_ROOM_FLOOR])(
    "keeps %s continuous when one finish is split among several floor letters and runs",
    (floor) => {
      const room = { ...inn, floor, walls: TEST_ROOM_WALL };
      const marked = room.tiles.map((row, y) =>
        y === 5 ? row.slice(0, 3) + "aaa" + row.slice(6) : row,
      );
      expect(build({ ...room, floors: { a: floor }, tiles: marked })).toEqual(build(room));
    },
  );

  it("anchors a plain picture to the room instead of restarting at each painted patch", () => {
    const marked = inn.tiles.map((row, y) =>
      y === 4
        ? row.slice(0, 3) + "aaaa" + row.slice(7)
        : y === 5
          ? row.slice(0, 4) + "aaaa" + row.slice(8)
          : row,
    );
    const { tmj } = build({ ...inn, tiles: marked, floors: { a: TEST_ROOM_PLAIN } });
    const first = own(tmj)!.firstgid;
    const ground = tiles(tmj, "ground");
    expect(ground[4 * inn.width + 3]! - first).toBe(9 * 16 + 1);
    expect(ground[5 * inn.width + 4]! - first).toBe(9 * 16);
  });

  it("keeps concave runs and a cut doorway on the same collision authority", () => {
    const split = layFloor(inn, { x: 6, y: 3, w: 2, h: 5 }, false);
    const cut = addArea(split, { x: 0, y: 5, w: 1, h: 2, name: "way", exit: { url: "" } })!;
    const before = build(cut);
    const { tmj, wam } = build({ ...cut, floor: TEST_ROOM_FLOOR, walls: TEST_ROOM_WALL });
    expect(tiles(tmj, "collisions")).toEqual(tiles(before.tmj, "collisions"));
    expect(shutTiles(tmj)(0, 5)).toBe(false);
    expect(() => assertRoomValid("inn", tmj, wam)).not.toThrow();
  });

  it("refuses unconfigured room IDs without substituting a built-in finish", () => {
    expect(() => build({ ...inn, floor: "missing-floor" })).toThrow("unknown room floor");
    expect(() => build({ ...inn, walls: "missing-wall" })).toThrow("unknown room walls");
  });
});
