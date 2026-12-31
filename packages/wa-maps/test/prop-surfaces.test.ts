import { afterEach, describe, expect, it } from "vitest";
import { setGameProps, type GameProp, type GameProps } from "../src/game-props.ts";
import { blankPlan, movePiece } from "../src/plan/edit.ts";
import { placePiece, surfaceOffset } from "../src/plan/fronts.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import type { TmjLayer } from "../src/tmj.ts";
import { blankRoom, canStandOn, moveInRoom } from "../src/plan/edit-room.ts";
import { compileRoomPlan } from "../src/plan/compile-room.ts";

const prop = (over: Partial<GameProp>): GameProp => ({
  x: 0,
  y: 0,
  w: 1,
  h: 1,
  footprintRows: 0,
  class: "prop",
  semanticRoles: [],
  zoneTags: [],
  terrainTags: [],
  placementAnchors: [],
  source: {} as GameProp["source"],
  ...over,
});
const furniture = (surfaceHeight?: number, tableOver: Partial<GameProp> = {}): GameProps => ({
  game: "town",
  catalog: [],
  sheets: [
    {
      image: "furniture.png",
      packName: "props-test-furniture",
      retone: "none",
      copyright: "Drawn for this test",
      columns: 8,
      rows: 8,
      prefabs: {
        TABLE: prop({
          w: 2,
          footprintRows: 1,
          solid: ["##"],
          ...(surfaceHeight === undefined ? {} : { surfaceHeight }),
          ...tableOver,
        }),
        RADIO: prop({ x: 2 }),
        LAMP: prop({ x: 3 }),
        TALL_DETAIL: prop({ x: 4, h: 2, footprintRows: 1 }),
      },
    },
  ],
});
const layers = (all: TmjLayer[]): TmjLayer[] =>
  all.flatMap((l) => (l.type === "group" ? layers(l.layers) : [l]));
const build = (plan: ReturnType<typeof blankPlan>) =>
  compileMapPlan(plan, { slug: "town", entityCollections: [] }).tmj;
afterEach(() => setGameProps());

describe("measured supporting surfaces", () => {
  it("uses the same measured height indoors and carries the attachment when moved", () => {
    setGameProps(furniture(24));
    const room = blankRoom({
      key: "room",
      name: "Room",
      width: 20,
      height: 20,
      walls: "wall.lpc.gray",
      floor: "Cobble_1_Slate",
      doorWidth: 2,
    });
    room.pieces = [
      { prefab: "TABLE", x: 5, y: 10 },
      { prefab: "RADIO", x: 5, y: 10, on: true },
    ];
    expect(canStandOn(room, { x: 5, y: 10 })).toBe(true);
    expect(canStandOn(room, { x: 5, y: 9 })).toBe(false);
    const map = compileRoomPlan(room, { slug: "town", entityCollections: [], unpadded: true }).tmj;
    expect(
      layers(map.layers).some(
        (l) => l.type === "tilelayer" && l.offsety === -24 && l.name.endsWith("@10"),
      ),
    ).toBe(true);
    const moved = moveInRoom(room, { kind: "piece", index: 0 }, 2, 1);
    expect(moved.pieces).toMatchObject([
      { x: 7, y: 11 },
      { x: 7, y: 11, on: true },
    ]);
    expect(surfaceOffset(moved, moved.pieces[1]!)).toBe(-24);
    const padded = compileRoomPlan(room, { slug: "town", entityCollections: [] }).tmj;
    expect(layers(padded.layers).some((l) => l.type === "tilelayer" && l.offsety === -24)).toBe(
      true,
    );
  });
  it.each([40, 64])("aligns a surface above the bottom tile row at %i pixels", (height) => {
    setGameProps(furniture(height, { h: 2 }));
    const table = { prefab: "TABLE", x: 5, y: 10 };
    const plan = { ...blankPlan("Town", 24, 24), pieces: [table] };
    const radio = placePiece(plan, "RADIO", { x: 5, y: 9 });
    plan.pieces.push(radio);
    expect(radio).toMatchObject({ on: true, anchor: 10 });
    expect(surfaceOffset(plan, radio)).toBe(32 - height);
  });
  it.each([1, 24, 25, 32])(
    "places and carries a small item at %i world pixels above a one-row base",
    (height) => {
      setGameProps(furniture(height));
      const table = { prefab: "TABLE", x: 5, y: 10 };
      const plan = { ...blankPlan("Town", 24, 24), pieces: [table] };
      const radio = placePiece(plan, "RADIO", { x: 5, y: 10 });
      const lamp = placePiece(plan, "LAMP", { x: 6, y: 10 });
      expect(radio).toEqual({ prefab: "RADIO", x: 5, y: 10, anchor: 10, on: true });
      plan.pieces.push(radio, lamp);
      expect(surfaceOffset(plan, radio)).toBe(-height);
      const compiled = build(plan);
      const shifted = layers(compiled.layers).filter((l) => l.type === "tilelayer" && l.offsety);
      expect(shifted).toHaveLength(2);
      expect(
        shifted.every(
          (l) => l.type === "tilelayer" && l.offsety === -height && l.name.endsWith("@10"),
        ),
      ).toBe(true);
      const collisions = layers(compiled.layers).find((l) => l.name === "collisions");
      expect(collisions?.type).toBe("tilelayer");
      if (collisions?.type === "tilelayer") {
        expect(collisions.data[10 * 24 + 5] && collisions.data[10 * 24 + 6]).toBeTruthy();
        expect(collisions).toEqual(
          layers(build({ ...plan, pieces: [table] }).layers).find((l) => l.name === "collisions"),
        );
      }
      const moved = movePiece(plan, 0, 3, 2);
      expect(moved.pieces).toMatchObject([
        { x: 8, y: 12 },
        { x: 8, y: 12, anchor: 12, on: true },
        { x: 9, y: 12, anchor: 12, on: true },
      ]);
      const reopened = readMapPlan(JSON.parse(JSON.stringify(moved)));
      expect(reopened).toEqual({ plan: moved });
      expect(surfaceOffset(moved, moved.pieces[1]!)).toBe(-height);
      expect(build(moved)).toEqual(build(JSON.parse(JSON.stringify(moved))));
    },
  );

  it("keeps taller attachments off the ground collision and uses the carrier's depth", () => {
    const props = furniture(25, { h: 2 });
    setGameProps(props);
    const table = { prefab: "TABLE", x: 5, y: 10 };
    const detail = { prefab: "TALL_DETAIL", x: 5, y: 9, anchor: 10, on: true };
    const plan = { ...blankPlan("Town", 24, 24), pieces: [table, detail] };
    expect(surfaceOffset(plan, detail)).toBe(7);
    const map = build(plan);
    expect(layers(map.layers).find((l) => l.type === "tilelayer" && l.offsety === 7)?.name).toMatch(
      /above-props-detail.*@10$/,
    );
    expect(layers(map.layers).find((l) => l.name === "collisions")).toEqual(
      layers(build({ ...plan, pieces: [table] }).layers).find((l) => l.name === "collisions"),
    );
  });

  it("retains the old height heuristic when no measurement is supplied", () => {
    setGameProps(furniture());
    const table = { prefab: "TABLE", x: 5, y: 10 };
    const plan = { ...blankPlan("Town", 24, 24), pieces: [table] };
    expect(placePiece(plan, "RADIO", { x: 5, y: 10 }).on).toBeUndefined();
    const props = furniture(undefined, { h: 2 });
    setGameProps(props);
    expect(placePiece(plan, "RADIO", { x: 5, y: 9 })).toMatchObject({ on: true, anchor: 10 });
    expect(
      surfaceOffset(plan, { prefab: "RADIO", x: 5, y: 9, on: true, anchor: 10 }),
    ).toBeUndefined();
  });

  it.each([0, -1, 33, 1.5, NaN, null, true])("rejects an invalid surface height %s", (value) => {
    expect(() => setGameProps(furniture(value as number))).toThrow("surfaceHeight");
  });
});
