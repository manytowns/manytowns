/** Tables and platforms dragged out to any size, and doors put in an opening. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROPS } from "../packs/prop-prefabs.ts";
import { setGamePieces } from "../src/game-pieces.ts";
import { NO_GAME_ROOMS, useGameRooms } from "../src/game-rooms.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import { BOARDS, compileRoomPlan } from "../src/plan/compile-room.ts";
import { blankRoom } from "../src/plan/edit-room.ts";
import { blankPlan } from "../src/plan/edit.ts";
import type { PlanPiece, RoomPlan } from "../src/plan/map-plan.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import { readGameProps } from "../src/read-game-props.ts";
import type { TmjMap, TmjTileLayer } from "../src/tmj.ts";
import { shutTiles } from "../studio/shut-tiles.ts";

beforeAll(() => {
  const props = readGameProps("themes/castles");
  useGameRooms({ ...NO_GAME_ROOMS, props });
});
afterAll(() => {
  useGameRooms(NO_GAME_ROOMS);
  setGamePieces();
});

const hall = blankRoom({
  key: "hall",
  name: "Hall",
  width: 14,
  height: 12,
  walls: "wall.lpc.cabin",
  floor: BOARDS,
  doorWidth: 2,
});
const build = (room: RoomPlan): TmjMap =>
  compileRoomPlan(room, { slug: "test", entityCollections: [], unpadded: true }).tmj;
const layerNames = (map: TmjMap) => map.layers.map(({ name }) => name);

/** What is drawn on a layer, as tiles of the prop's own picture: "column,row". */
function drawn(
  map: TmjMap,
  layer: string,
  prefab: string,
  rect: { x: number; y: number; w: number; h: number },
) {
  const art = PROPS[prefab]!;
  const { data } = map.layers.find(({ name }) => name === layer) as TmjTileLayer;
  const sheet = map.tilesets.find(({ name }) => name === art.pack)!;
  return Array.from({ length: rect.h }, (_, dy) =>
    Array.from({ length: rect.w }, (_, dx) => {
      const id = data[(rect.y + dy) * map.width + rect.x + dx]! - sheet.firstgid;
      return `${(id % sheet.columns) - art.x},${Math.floor(id / sheet.columns) - art.y}`;
    }).join(" "),
  );
}

describe("a table or a platform of any size", () => {
  const table = { x: 3, y: 5, w: 5, h: 4, look: "BANQUET_TABLE" };

  it("keeps its edges and repeats its middle", () => {
    const map = build({ ...hall, tables: [table] });
    expect(drawn(map, "own-tables@8", "BANQUET_TABLE", table)).toEqual([
      "0,0 1,0 1,0 1,0 2,0",
      "0,1 1,1 1,1 1,1 2,1",
      "0,1 1,1 1,1 1,1 2,1",
      "0,2 1,2 1,2 1,2 2,2",
    ]);
    const shut = shutTiles(map);
    expect([shut(3, 5), shut(7, 8), shut(8, 8), shut(3, 9)]).toEqual([true, true, false, false]);
  });

  it("is only its corners at two by two", () => {
    const small = { ...table, w: 2, h: 2 };
    const map = build({ ...hall, tables: [small] });
    expect(drawn(map, "own-tables@6", "BANQUET_TABLE", small)).toEqual(["0,0 2,0", "0,2 2,2"]);
    expect(() => build({ ...hall, tables: [{ ...table, w: 1 }] })).toThrow("at least two tiles");
  });

  it("is under a chair drawn up to it, and never on another table", () => {
    const names = layerNames(
      build({ ...hall, tables: [table], pieces: [{ prefab: "THRONE_N", x: 4, y: 9 }] }),
    );
    expect(names.indexOf("own-tables@8")).toBeLessThan(names.indexOf("props@9"));
    const plain = { x: 6, y: 6, w: 4, h: 3 };
    expect(() => build({ ...hall, tables: [plain, table] })).toThrow("two tables overlap");
    expect(() => build({ ...hall, tables: [table, plain] })).toThrow("two tables overlap");
  });

  it("lies over the rugs and under what stands on it, and people walk on it", () => {
    const steps = { color: 1, x: 3, y: 4, w: 6, h: 3, look: "DAIS_WITH_STEPS" };
    const map = build({
      ...hall,
      rugs: [steps, { color: 2, x: 5, y: 6, w: 2, h: 2 }],
      pieces: [{ prefab: "RED_THRONE_S", x: 5, y: 5 }],
    });
    const names = layerNames(map);
    expect(names.indexOf("decals")).toBeLessThan(names.indexOf("platforms"));
    expect(names.indexOf("platforms")).toBeLessThan(names.indexOf("props@5"));
    expect(shutTiles(map)(4, 6)).toBe(false);
    expect(shutTiles(map)(5, 5)).toBe(true);
  });

  it("is read back from a saved map only when the game has it", () => {
    const saved = (look: string) => ({
      ...blankPlan("Field", 40, 30),
      rooms: [{ ...hall, tables: [{ ...table, look }], rugs: [] }],
    });
    const read = readMapPlan(saved("BANQUET_TABLE"));
    expect("plan" in read && read.plan.rooms[0]!.tables).toEqual([table]);
    // A prop, but not one to stretch.
    expect(readMapPlan(saved("STONE_ALTAR"))).toEqual({
      error: "The map uses something this page does not have: STONE_ALTAR.",
    });
  });
});

describe("a door in an opening", () => {
  const bars: PlanPiece = { prefab: "JAIL_DOORWAY", x: 5, y: 7 };
  const door: PlanPiece = { prefab: "JAIL_DOOR", x: 6, y: 7, standing: true };
  const row = (map: TmjMap) => [5, 6, 7].map((x) => shutTiles(map)(x, 7));

  it("shuts it, inside and outdoors", () => {
    expect(row(build({ ...hall, pieces: [bars] }))).toEqual([true, false, true]);
    expect(row(build({ ...hall, pieces: [bars, door] }))).toEqual([true, true, true]);
    const field = { ...blankPlan("Field", 40, 30), pieces: [bars, door] };
    const { tmj } = compileMapPlan(field, { slug: "test", entityCollections: [] });
    expect(row(tmj)).toEqual([true, true, true]);
  });

  it("leaves it to a spot drawn there, or stands open when people walk through it", () => {
    const cell = { x: 6, y: 7, w: 1, h: 1, name: "cell", claim: true };
    expect(row(build({ ...hall, pieces: [bars, door], areas: [cell] }))[1]).toBe(false);
    expect(row(build({ ...hall, pieces: [bars, { ...door, walk: true }] }))[1]).toBe(false);
  });
});
