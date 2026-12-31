/** Optional room finishes use only the configured game's existing ground art. */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../src/env.ts";
import {
  ALL_AROUND,
  gameProps,
  gameRoomMaterials,
  readyProps,
  setGameProps,
  type GameProps,
  type GroundSheet,
  type RoomMaterialDefinitions,
} from "../src/game-props.ts";
import {
  BOARDS,
  ROOM_WALLS,
  roomFloorChoices,
  roomWallChoices,
} from "../src/plan/room-materials.ts";
import { readGameProps } from "../src/read-game-props.ts";

const whole = (row: number) =>
  ALL_AROUND.map((around, i) => ({ x: i % 16, y: row + Math.floor(i / 16), around }));

const sheet: GroundSheet = {
  image: "room/finishes.png",
  packName: "props-room-finishes",
  retone: "none",
  copyright: "A neutral test fixture",
  columns: 16,
  rows: 12,
  grounds: { CLOTH: { x: 0, y: 9, w: 2, h: 3 } },
  joining: {
    TILES: { tiles: whole(0) },
    CEILING: { tiles: whole(3) },
    FACE: { tiles: whole(6) },
    SOFT_EDGE: {
      tiles: Array.from({ length: 15 }, (_, x) => ({
        x,
        y: 9,
        corners: (x + 1).toString(2).padStart(4, "0"),
      })),
    },
  },
};

const finishes: RoomMaterialDefinitions = {
  floors: [
    { id: "floor.tiles", name: "Tile floor", ground: "TILES" },
    { id: "floor.cloth", name: "Cloth floor", ground: "CLOTH" },
  ],
  walls: [{ id: "wall.panel", name: "Panel wall and ceiling", ceiling: "CEILING", face: "FACE" }],
};

const props = (): GameProps => ({
  game: "town",
  catalog: [],
  sheets: [],
  grounds: [structuredClone(sheet)],
  roomMaterials: structuredClone(finishes),
});

afterEach(() => setGameProps());

describe("the configured room-material catalog", () => {
  it("offers explicit plain and whole-tile floors, and keeps wall/ceiling parts paired", () => {
    setGameProps(props());
    expect(gameRoomMaterials()).toEqual(finishes);
    expect(roomFloorChoices(gameRoomMaterials()).filter(({ kind }) => kind === "game")).toEqual(
      finishes.floors.map((floor) => ({ kind: "game", ...floor })),
    );
    expect(roomWallChoices(gameRoomMaterials()).find(({ id }) => id === "wall.panel")).toEqual({
      kind: "game",
      ...finishes.walls[0],
    });
    expect(roomWallChoices(gameRoomMaterials())[0]).toMatchObject({
      kind: "builtin",
      material: ROOM_WALLS[0],
    });
  });

  it("resolves declarations after all configured layers have supplied their art", () => {
    const source = props();
    const own: GameProps = {
      game: "town",
      catalog: [],
      sheets: [],
      roomMaterials: source.roomMaterials!,
      setting: { ...source, game: "village", roomMaterials: undefined },
    };
    expect(readyProps(own).roomMaterials).toEqual(finishes);
  });

  it("rejects missing references and corner-only art without changing the active game", () => {
    const active = props();
    setGameProps(active);
    for (const ground of ["MISSING", "constructor", "SOFT_EDGE"]) {
      const invalid = props();
      invalid.roomMaterials = { ...finishes, floors: [{ ...finishes.floors[0]!, ground }] };
      expect(() => setGameProps(invalid)).toThrow("plain picture or whole-tile joining ground");
      expect(gameProps()).toBe(active);
      expect(gameRoomMaterials()).toEqual(finishes);
    }
    for (const part of ["ceiling", "face"] as const) {
      const invalid = props();
      invalid.roomMaterials = {
        ...finishes,
        walls: [{ ...finishes.walls[0]!, [part]: "CLOTH" }],
      };
      expect(() => setGameProps(invalid)).toThrow(`room ${part} needs a whole-tile joining ground`);
      expect(gameProps()).toBe(active);
    }
  });

  it("does not let duplicate or game-owned ids replace a built-in finish", () => {
    for (const id of [BOARDS, ROOM_WALLS[0]!.id]) {
      const invalid = props();
      invalid.roomMaterials = { ...finishes, floors: [{ ...finishes.floors[0]!, id }] };
      expect(() => setGameProps(invalid)).toThrow("engine already has a room finish");
    }
    const duplicate = props();
    duplicate.roomMaterials = {
      ...finishes,
      floors: [finishes.floors[0]!, { ...finishes.floors[1]!, id: finishes.floors[0]!.id }],
    };
    expect(() => setGameProps(duplicate)).toThrow("two room finishes");
    const layered = props();
    layered.setting = { game: "village", catalog: [], sheets: [], roomMaterials: finishes };
    expect(() => setGameProps(layered)).toThrow("both have room finishes");
  });

  it("clears finishes when changing games or removing the optional pack", () => {
    const active = props();
    setGameProps(active);
    active.roomMaterials!.floors[0]!.name = "Changed after loading";
    expect(gameRoomMaterials().floors[0]!.name).toBe("Tile floor");
    setGameProps({ game: "other-town", sheets: [], catalog: [] });
    expect(gameRoomMaterials()).toEqual({ floors: [], walls: [] });
    expect(roomFloorChoices(gameRoomMaterials()).some(({ kind }) => kind === "game")).toBe(false);
    setGameProps(props());
    setGameProps();
    expect(gameRoomMaterials()).toEqual({ floors: [], walls: [] });
  });
});

describe("room materials in the existing ground file", () => {
  const game = "test-room-material-loader";
  const folder = join(REPO_ROOT, "games", game);
  const filename = join(folder, "props", "grounds.json");
  let created = false;
  const write = (roomMaterials: unknown, include = true) =>
    writeFileSync(
      filename,
      JSON.stringify({
        schemaVersion: "game-ground-sheets@1",
        sheets: [sheet],
        ...(include ? { roomMaterials } : {}),
      }),
    );
  beforeAll(() => {
    if (existsSync(folder)) throw new Error(`Test folder already exists: ${folder}`);
    mkdirSync(join(folder, "props"), { recursive: true });
    created = true;
    writeFileSync(
      join(folder, "props", "catalog.json"),
      JSON.stringify({ schemaVersion: "game-prop-catalog@1", entries: [] }),
    );
  });
  afterAll(() => {
    if (created) rmSync(folder, { recursive: true });
  });

  it("reads the optional block from grounds.json without another settings file", () => {
    write(finishes);
    const loaded = readGameProps(game);
    expect(loaded.roomMaterials).toEqual(finishes);
    expect(readyProps(loaded).roomMaterials).toEqual(finishes);
    write(undefined, false);
    expect(readGameProps(game).roomMaterials).toBeUndefined();
  });

  it("rejects malformed declarations instead of silently dropping them", () => {
    for (const invalid of [
      null,
      { floors: [], walls: false },
      { ...finishes, other: true },
      { ...finishes, floors: [{ id: "bad/path", name: "Floor", ground: "TILES" }] },
      { ...finishes, walls: [{ ...finishes.walls[0]!, face: "" }] },
    ]) {
      write(invalid);
      expect(() => readGameProps(game)).toThrow();
    }
  });
});
