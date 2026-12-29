/** Things dragged out to a size, and doors put in an opening. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type GameProp, type GameProps, setGameProps } from "../src/game-props.ts";
import { NO_GAME_ROOMS, useGameRooms } from "../src/game-rooms.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import { BOARDS, compileRoomPlan } from "../src/plan/compile-room.ts";
import { blankRoom } from "../src/plan/edit-room.ts";
import { blankPlan, dragOut, pieceBox, resizePiece } from "../src/plan/edit.ts";
import { placePiece } from "../src/plan/fronts.ts";
import type { PlanPiece, RoomPlan } from "../src/plan/map-plan.ts";
import { PIECES } from "../src/plan/pieces.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import { readGameProps } from "../src/read-game-props.ts";
import type { Stretch } from "../src/stretch.ts";
import type { TmjMap, TmjTileLayer } from "../src/tmj.ts";
import { shutTiles } from "../studio/shut-tiles.ts";
import { makeGameProps } from "../tools/game-props.ts";
import { PropGame } from "./support/prop-game.ts";

const thing = (at: Partial<GameProp>): GameProp => ({
  x: 0,
  y: 0,
  w: 3,
  h: 2,
  footprintRows: 1,
  class: "prop",
  semanticRoles: [],
  zoneTags: [],
  terrainTags: [],
  placementAnchors: [],
  source: { candidateId: "", sourceSha256: "", candidateSha256: "", selectionSha256: "" },
  ...at,
});
const mill = (prefabs: Record<string, GameProp>): GameProps => ({
  ...readGameProps("themes/castles"),
  sheets: [
    ...readGameProps("themes/castles").sheets,
    {
      image: "drawn-castles/mill.png",
      packName: "props-mill",
      retone: "none",
      copyright: "Made up",
      columns: 16,
      rows: 16,
      prefabs,
    },
  ],
});
const THINGS = {
  MILL_COUCH: thing({ stretch: { across: { min: 3, max: 6 } } }),
  // Its cushions are two tiles wide.
  MILL_PEW: thing({ y: 2, w: 4, stretch: { across: { ends: [1, 1] } } }),
  MILL_RUG: thing({
    y: 4,
    h: 3,
    footprintRows: 0,
    class: "ground-decal",
    stretch: { across: {}, down: {} },
  }),
  MILL_BARS: thing({ y: 8, w: 4, solid: ["##.#"], stretch: { across: { ends: [1, 2] } } }),
  MILL_CHEST: thing({ y: 10 }),
};

beforeAll(() => useGameRooms({ ...NO_GAME_ROOMS, props: mill(THINGS) }));
afterAll(() => useGameRooms(NO_GAME_ROOMS));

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
const outdoors = (pieces: PlanPiece[]): TmjMap =>
  compileMapPlan({ ...blankPlan("Field", 40, 30), pieces }, { slug: "test", entityCollections: [] })
    .tmj;

const layersOf = (map: TmjMap): TmjTileLayer[] =>
  map.layers.flatMap((layer) =>
    "layers" in layer ? (layer.layers as TmjTileLayer[]) : [layer as TmjTileLayer],
  );
const layerNames = (map: TmjMap) => layersOf(map).map(({ name }) => name);

/** What is drawn of a thing, as tiles of its own picture: "column,row". */
function drawn(map: TmjMap, piece: PlanPiece): string[] {
  const art = PIECES[piece.prefab]!;
  const sheet = map.tilesets.find(({ name }) => name === art.pack)!;
  const box = pieceBox(piece);
  return Array.from({ length: box.h }, (_, dy) =>
    Array.from({ length: box.w }, (_, dx) => {
      const at = (box.y + dy) * map.width + box.x + dx;
      const id = layersOf(map)
        .map(({ data }) => (data?.[at] ?? 0) - sheet.firstgid)
        .find((id) => id >= 0 && id < sheet.tilecount);
      return id === undefined
        ? "-"
        : `${(id % sheet.columns) - art.x},${Math.floor(id / sheet.columns) - art.y}`;
    }).join(" "),
  );
}

describe("a thing dragged to size", () => {
  const couch: PlanPiece = { prefab: "MILL_COUCH", x: 3, y: 6, w: 5 };

  it("keeps its ends, repeats its middle and is in the way all along", () => {
    for (const map of [build({ ...hall, pieces: [couch] }), outdoors([couch])]) {
      expect(drawn(map, couch)).toEqual(["0,0 1,0 1,0 1,0 2,0", "0,1 1,1 1,1 1,1 2,1"]);
      const shut = shutTiles(map);
      expect([2, 3, 4, 5, 6, 7, 8].map((x) => shut(x, 6))).toEqual(
        [false, true, true, true, true, true, false], // prettier-ignore
      );
      expect(shut(4, 5)).toBe(false);
    }
  });

  it("repeats a wide middle whole", () => {
    const pew = (w: number) => pieceBox({ prefab: "MILL_PEW", x: 0, y: 6, w }).w;
    expect([1, 2, 3, 4, 5, 6, 7].map(pew)).toEqual([2, 2, 2, 4, 4, 6, 6]);
    const piece = { prefab: "MILL_PEW", x: 3, y: 6, w: 6 };
    expect(drawn(build({ ...hall, pieces: [piece] }), piece)[1]).toBe("0,1 1,1 2,1 1,1 2,1 3,1");
  });

  it("lies flat under what stands on it, and people walk on it", () => {
    const rug: PlanPiece = { prefab: "MILL_RUG", x: 2, y: 8, w: 6, h: 4 };
    // Put down last, and still under the couch.
    const map = build({ ...hall, pieces: [{ ...couch, y: 6 }, rug] });
    expect(drawn(build({ ...hall, pieces: [rug] }), rug)).toEqual([
      "0,0 1,0 1,0 1,0 1,0 2,0",
      "0,1 1,1 1,1 1,1 1,1 2,1",
      "0,1 1,1 1,1 1,1 1,1 2,1",
      "0,2 1,2 1,2 1,2 1,2 2,2",
    ]);
    const names = layerNames(map);
    expect(names.indexOf("decals@5")).toBeLessThan(names.indexOf("props@6"));
    expect(names.indexOf("decals@5")).toBeGreaterThan(-1);
    expect([shutTiles(map)(2, 7), shutTiles(map)(3, 6)]).toEqual([false, true]);
  });

  it("is deeper as well, with the pack's tables", () => {
    const table: PlanPiece = { prefab: "BANQUET_TABLE", x: 3, y: 8, w: 5, h: 5 };
    const map = build({ ...hall, pieces: [table] });
    expect(drawn(map, table).map((row) => row.split(" ")[0])).toEqual(
      ["0,0", "0,1", "0,1", "0,1", "0,2"], // prettier-ignore
    );
    // Only its back edge can be walked behind.
    expect([4, 5, 6, 7, 8, 9].map((y) => shutTiles(map)(3, y))).toEqual(
      [false, true, true, true, true, false], // prettier-ignore
    );
    const small = { ...table, w: 2, h: 2 };
    expect(drawn(build({ ...hall, pieces: [small] }), small)).toEqual(["0,0 2,0", "0,2 2,2"]);
  });

  it("keeps its clear tiles clear, however often they repeat", () => {
    const bars: PlanPiece = { prefab: "MILL_BARS", x: 3, y: 6, w: 6 };
    const shut = shutTiles(build({ ...hall, pieces: [bars] }));
    expect([3, 4, 5, 6, 7, 8].map((x) => shut(x, 6))).toEqual(
      [true, true, true, true, false, true], // prettier-ignore
    );
  });

  it("does not overlap another", () => {
    const chest: PlanPiece = { prefab: "MILL_CHEST", x: 6, y: 6 };
    expect(() => build({ ...hall, pieces: [{ ...couch, w: 3 }, chest] })).not.toThrow();
    expect(() => build({ ...hall, pieces: [couch, chest] })).toThrow("placement conflict");
  });
});

describe("dragging", () => {
  const drag = (prefab: string, from: [number, number], to: [number, number]) =>
    dragOut(prefab, { x: from[0], y: from[1] }, { x: to[0], y: to[1] }, { width: 14, height: 12 });

  it("goes from where it began, either way", () => {
    expect(drag("MILL_RUG", [2, 3], [6, 8])).toMatchObject({ x: 2, y: 8, w: 5, h: 6 });
    expect(drag("MILL_RUG", [6, 8], [2, 3])).toMatchObject({ x: 2, y: 8, w: 5, h: 6 });
    // It only goes across, whatever else the hand does.
    expect(drag("MILL_COUCH", [6, 5], [2, 9])).toEqual({ prefab: "MILL_COUCH", x: 2, y: 5, w: 5 });
    expect(drag("MILL_COUCH", [1, 5], [12, 5])).toMatchObject({ x: 1, w: 6 });
  });

  it("puts it down as it was drawn on one tile, and never over the edge", () => {
    expect(drag("MILL_RUG", [2, 3], [2, 3])).toEqual({ prefab: "MILL_RUG", x: 2, y: 3 });
    expect(drag("MILL_COUCH", [12, 5], [13, 5])).toMatchObject({ x: 11, w: 3 });
  });

  it("changes its size later, and what stands on it stays", () => {
    const table: PlanPiece = { prefab: "BANQUET_TABLE", x: 3, y: 8, w: 5, h: 4 };
    const plan = { ...blankPlan("Field", 40, 30), pieces: [table] };
    const cup = placePiece(plan, "TABLE_CANDLE_LIT_A", { x: 7, y: 6 });
    expect(cup).toMatchObject({ on: true, anchor: 8 });
    const pieces = [table, cup];
    expect(resizePiece(pieces, table, { h: 6 })).toEqual([
      { ...table, h: 6, y: 10 },
      { ...cup, anchor: 10 },
    ]);
    expect(resizePiece(pieces, table, { w: 4 })).toBeNull();
    expect(resizePiece([table], table, { w: 4 })).toEqual([{ ...table, w: 4 }]);
  });
});

describe("a saved map", () => {
  const read = (piece: object) => {
    const saved = readMapPlan({
      ...blankPlan("Field", 40, 30),
      rooms: [{ ...hall, pieces: [piece] }],
    });
    return "plan" in saved ? saved.plan.rooms[0]!.pieces[0] : saved.error;
  };

  it("keeps the thing and its size", () => {
    const rug = { prefab: "MILL_RUG", x: 2, y: 8, w: 6, h: 4 };
    expect(read(rug)).toEqual(rug);
    expect(read({ prefab: "MILL_CHEST", x: 2, y: 8 })).toEqual({
      prefab: "MILL_CHEST",
      x: 2,
      y: 8,
    });
    expect(read({ ...rug, w: 0 })).toBe("A thing on the map has a size it cannot have.");
    expect(read({ ...rug, w: 15 })).toBe("A thing on the map has a size it cannot have.");
  });

  it("still opens when the thing can't have that size any more", () => {
    const [far, fixed] = [
      { prefab: "MILL_COUCH", x: 2, y: 8, w: 10 },
      { prefab: "MILL_CHEST", x: 2, y: 8, w: 10 },
    ];
    expect(read(far)).toEqual(far);
    expect([pieceBox(far).w, pieceBox(fixed).w]).toEqual([6, 3]);
  });
});

describe("what a game says of it", () => {
  const put = (more: Partial<GameProp>) => () =>
    setGameProps(mill({ ...THINGS, MILL_COUCH: thing(more) }));
  const stretch = (value: unknown) => ({ stretch: value as Stretch });

  it.each([
    [stretch({}), '"across", "down" or both'],
    [stretch({ sideways: {} }), '"across", "down" or both'],
    [stretch({ across: { least: 2 } }), 'can have "ends", "min" and "max"'],
    [stretch({ across: { ends: [1] } }), "two numbers of tiles"],
    [stretch({ across: { ends: [2, 1] } }), "nothing is left between its ends"],
    [stretch({ down: {} }), "nothing is left between its ends"],
    [stretch({ across: { min: 4 } }), "is between them"],
    [stretch({ across: { max: 61 } }), "tiles from 1 to 60"],
    [{ h: 4, ...stretch({ down: {} }) }, undefined],
    [{ h: 4, footprintRows: 2, ...stretch({ down: {} }) }, "the rows that repeat"],
    [{ w: 4, footprint: { x: 0, w: 2 }, ...stretch({ across: {} }) }, "the columns that repeat"],
  ])("is checked: %j", (more, fault) => {
    if (fault) expect(put(more)).toThrow(fault);
    else expect(put(more)).not.toThrow();
  });

  it("goes from its list to its sheets, if it is cut on whole tiles", { timeout: 60_000 }, () => {
    const game = new PropGame("test-mill-stretch");
    try {
      type Regions = {
        sources: { keepFrame?: boolean; prefabs: Record<string, Record<string, unknown>> }[];
      };
      const regions = game.read<Regions>("props/regions.json");
      const [source] = regions.sources;
      source!.prefabs["MILL_FENCE_SLANTED"]!["stretch"] = { across: { ends: [0, 2] } };
      game.json("props/regions.json", regions);
      game.approveAll();
      expect(() => makeGameProps(game.game)).toThrow('MILL_FENCE_SLANTED: "stretch" needs');
      source!.keepFrame = true;
      game.removeFile("props/approvals.json");
      game.json("props/regions.json", regions);
      game.approveAll();
      makeGameProps(game.game);
      const { prefabs } = readGameProps(game.game).sheets[0]!;
      expect(prefabs["MILL_FENCE_SLANTED"]).toMatchObject({
        stretch: { across: { ends: [0, 2] } },
      });
    } finally {
      setGameProps(mill(THINGS));
      game.remove();
    }
  });
});

describe("a door in an opening", () => {
  const bars: PlanPiece = { prefab: "JAIL_DOORWAY", x: 5, y: 7 };
  const door: PlanPiece = { prefab: "JAIL_DOOR", x: 6, y: 7, standing: true };
  const row = (map: TmjMap) => [5, 6, 7].map((x) => shutTiles(map)(x, 7));

  it("shuts it, inside and outdoors", () => {
    expect(row(build({ ...hall, pieces: [bars] }))).toEqual([true, false, true]);
    expect(row(build({ ...hall, pieces: [bars, door] }))).toEqual([true, true, true]);
    expect(row(outdoors([bars, door]))).toEqual([true, true, true]);
  });

  it("leaves it to a spot drawn there, or stands open when people walk through it", () => {
    const cell = { x: 6, y: 7, w: 1, h: 1, name: "cell", claim: true };
    expect(row(build({ ...hall, pieces: [bars, door], areas: [cell] }))[1]).toBe(false);
    expect(row(build({ ...hall, pieces: [bars, { ...door, walk: true }] }))[1]).toBe(false);
  });
});
