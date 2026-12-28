import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { validateBuildingRecord, type BuildingRecord } from "../packs/building-bands.ts";
import {
  CENTRED_DOORS,
  PACK_CABIN_DOORS,
  PACK_CABIN_WINDOWS,
  RAISED_WINDOWS,
  WINDOW_LIFT,
} from "../packs/cabin-fronts.ts";
import { PACK_CABIN_PORCH, PORCH_POST, PORCH_SHADE, cutPorchPosts } from "../packs/cabin-porch.ts";
import { PROPS } from "../packs/prop-prefabs.ts";
import { SHIPPED_PACKS } from "../packs/shipped.ts";
import {
  TIMBER_ROOF_FAMILIES,
  TIMBER_WALL_FAMILIES,
  TIMBER_WING_STEP,
  timberDeck,
  timberGable,
  timberHall,
  timberWindowColumns,
  timberWing,
  trimSteepGableTops,
  warmLogWalls,
} from "../packs/timber-buildings.ts";
import { applyBuildingRecord } from "../src/builder/apply-building-record.ts";
import { RoomBuilder } from "../src/builder.ts";
import type { TilesetPack } from "../src/pack.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import type { TmjTileLayer } from "../src/tmj.ts";
import { bandLayer } from "./layers.ts";

const W = 36;
const H = 30;
const wall = TIMBER_WALL_FAMILIES[0]!;
const roof = TIMBER_ROOF_FAMILIES[0]!;

const sheetDouble = (name: string, columns: number, rows: number): TilesetPack => ({
  ...SYNTHETIC_PACK,
  name,
  image: `tilesets/${name}.png`,
  imageWidth: columns * 32,
  imageHeight: rows * 32,
  columns,
  tileCount: columns * rows,
  collides: [],
  wangSets: [],
});

function makeRoom(): RoomBuilder {
  const room = new RoomBuilder(W, H);
  const packs = new Set([
    "lpct-roofs",
    "lpct-walls",
    "lpcr-buildings",
    "lpcr-terrain",
    "lpct-fence-med",
    "props-cabin-porch",
  ]);
  for (const prefab of [
    PROPS.CHIMNEY_BRICK_BROWN!,
    PROPS.DOOR_BOARD_BROWN!,
    PROPS.WINDOW_LIT_A!,
    CENTRED_DOORS.DOOR_BOARD_BROWN!,
    RAISED_WINDOWS.WINDOW_LIT_A!,
  ]) {
    packs.add(prefab.pack);
  }
  for (const name of packs) room.registerPack(sheetDouble(name, 64, 96));
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  return room;
}

const cabin: BuildingRecord = {
  kind: "timber",
  x: 4,
  y: 14,
  width: 6,
  depth: 3,
  roofRecipe: "steep-gable",
  roofFamily: "plank-brown",
  floors: [{ family: "log" }],
  door: { prefab: "DOOR_BOARD_BROWN", col: 3 },
  windows: { prefab: "WINDOW_LIT_A" },
};
const lodge: BuildingRecord = {
  ...cabin,
  x: 2,
  width: 20,
  roofRecipe: "hall-and-wing",
  door: { prefab: "DOOR_DOUBLE_ARCHED_DARK", col: 5 },
};

const at = (cells: { x: number; y: number }[], x: number, y: number) =>
  cells.filter((c) => c.x === x && c.y === y);

describe("timber art", () => {
  it("draws a mirrored gable at both pitches, with no cell drawn twice on a layer", () => {
    for (const pitch of ["steep", "low"] as const) {
      for (const width of [4, 6, 8, 10, 12]) {
        const art = timberGable({ width, wallRows: 2, pitch, roofDepth: 1, wall, roof });
        const seen = new Set<string>();
        for (const c of art.cells) {
          const id = `${c.part}:${c.x},${c.y}`;
          expect(seen.has(id)).toBe(false);
          seen.add(id);
          expect(c.x >= 0 && c.x < width && c.y >= 0 && c.y < art.rows).toBe(true);
          expect(at(art.cells, width - 1 - c.x, c.y).some((m) => "part" in m)).toBe(true);
        }
        expect(Math.min(...art.cells.map((c) => c.y))).toBe(0);
        // Every column is closed from its roof down to the ground.
        for (let x = 0; x < width; x++) {
          const rows = art.cells.filter((c) => c.x === x).map((c) => c.y);
          for (let y = Math.min(...rows); y < art.rows; y++) expect(rows).toContain(y);
        }
      }
    }
  });

  it("uses the low roof's outer-edge tile only on the outside", () => {
    const art = timberGable({ width: 12, wallRows: 2, pitch: "low", roofDepth: 1, wall, roof });
    const edge = art.cells.filter((c) => c.part === "roof" && [28, 35].includes(c.ref[0]));
    expect(new Set(edge.map((c) => c.x))).toEqual(new Set([0, 11]));
  });

  it("refuses odd and tiny gables", () => {
    for (const width of [2, 5]) {
      expect(() =>
        timberGable({ width, wallRows: 2, pitch: "steep", roofDepth: 1, wall, roof }),
      ).toThrow(/even/);
    }
  });

  it("lays the hall's eave board over the foot of the roof and the top of the wall", () => {
    const art = timberHall({ width: 9, wallRows: 3, hallRows: 5, wall, roof });
    const eave = art.cells.filter((c) => c.part === "roof-detail");
    expect(new Set(eave.map((c) => c.y))).toEqual(new Set([4, 5]));
    expect(eave).toHaveLength(18);
  });

  it("puts windows in mirrored pairs that clear the door", () => {
    expect(timberWindowColumns(6, 1, { col: 2, w: 2 })).toEqual([1, 4]);
    expect(timberWindowColumns(12, 1, { col: 5, w: 2 })).toEqual([1, 3, 8, 10]);
    expect(timberWindowColumns(12, 1, { col: 3, w: 1 })).toEqual([1, 10]);
    expect(timberWindowColumns(4, 1, { col: 1, w: 2 })).toEqual([]);
  });
});

describe("timber decks", () => {
  it("rails a porch on both sides of its doorway", () => {
    const { rail, posts, floor } = timberDeck(8, 2, { col: 3, w: 2 });
    expect(floor).toHaveLength(16);
    expect(posts).toEqual([0, 7]);
    expect(rail.map((c) => c.x)).toEqual([0, 1, 2, 5, 6, 7]);
    expect(rail.every((c) => c.y === 1)).toBe(true);
  });

  it("leaves out a rail that would be one tile long", () => {
    expect(timberDeck(6, 2, { col: 1, w: 1 }).rail.map((c) => c.x)).toEqual([2, 3, 4, 5]);
  });

  it("spaces a pavilion's posts evenly and keeps the middle open", () => {
    expect(timberDeck(6, 3).posts).toEqual([0, 5]);
    expect(timberDeck(8, 3).posts).toEqual([0, 7]);
    expect(timberDeck(12, 3).posts).toEqual([0, 3, 8, 11]);
    for (let width = 6; width <= 24; width += 2) {
      const { posts, rail } = timberDeck(width, 3);
      expect(rail).toEqual([]);
      expect(posts).toEqual(posts.map((col) => width - 1 - col).reverse());
      expect(posts).not.toContain(width / 2);
    }
  });
});

describe("timber records", () => {
  it("accepts a cabin and a lodge", () => {
    expect(validateBuildingRecord(cabin)).toBeNull();
    expect(validateBuildingRecord(lodge)).toBeNull();
  });

  it("takes a pavilion only without a door or windows", () => {
    const { door, windows, ...open } = { ...cabin, roofRecipe: "pavilion" };
    expect(validateBuildingRecord(open)).toBeNull();
    expect(validateBuildingRecord({ ...open, door: door! })).toMatch(/no walls/);
    expect(validateBuildingRecord({ ...open, windows: windows! })).toMatch(/no walls/);
  });

  it("says what is wrong with a bad one", () => {
    const bad = (patch: Partial<BuildingRecord>) => validateBuildingRecord({ ...cabin, ...patch });
    expect(bad({ roofRecipe: "pyramid-hip" })).toMatch(/timber recipe/);
    expect(bad({ width: 7 })).toMatch(/even width/);
    expect(bad({ width: 2 })).toMatch(/width ≥ 4/);
    expect(bad({ roofFamily: "slate-mauve" })).toMatch(/timber roof family/);
    expect(bad({ floors: [{ family: "brick-red" }] })).toMatch(/wall family/);
    expect(bad({ floors: [{ family: "log" }, { family: "log" }] })).toMatch(/one floor/);
    expect(bad({ storefront: "storefront-cream" })).toMatch(/no storefront/);
    expect(
      validateBuildingRecord({ ...lodge, door: { prefab: "DOOR_BOARD_BROWN", col: 12 } }),
    ).toMatch(/west of the wing/);
    expect(validateBuildingRecord({ ...cabin, kind: "banded" })).toMatch(/roof recipe/);
  });
});

describe("timber stamps", () => {
  const built = (record: BuildingRecord): TmjTileLayer => {
    const room = makeRoom();
    applyBuildingRecord(room, record);
    return bandLayer(room.build(), "collisions")!;
  };
  const solid = (layer: TmjTileLayer, x: number, y: number) => Boolean(layer.data[y * W + x]);

  it("makes the front solid and leaves the centred doorway open", () => {
    const layer = built(cabin);
    const base = cabin.y + cabin.depth - 1;
    const row = [4, 5, 6, 7, 8, 9].map((x) => solid(layer, x, base));
    expect(row).toEqual([true, true, false, false, true, true]);
  });

  it("stands the wing south of the hall, both solid", () => {
    const layer = built(lodge);
    const base = lodge.y + lodge.depth - 1;
    const wing = timberWing(lodge.width);
    expect(wing).toEqual({ col: 9, width: 10 });
    expect(solid(layer, lodge.x + 1, base)).toBe(false);
    expect(solid(layer, lodge.x + 1, base - TIMBER_WING_STEP)).toBe(true);
    expect(solid(layer, lodge.x + wing.col, base)).toBe(true);
  });

  it("gives a hall with a wing a porch in the corner west of the wing", () => {
    const layer = built({ ...lodge, roofRecipe: "hall-and-wing-porch" });
    const base = lodge.y + lodge.depth - 1;
    const wing = timberWing(lodge.width);
    const row = (y: number) =>
      Array.from({ length: wing.col }, (_, col) => solid(layer, lodge.x + col, y));
    // The rail, open in front of the hall's double door (columns 5 and 6).
    expect(row(base)).toEqual([true, true, true, true, true, false, false, true, true]);
    expect(row(base - 1)).toEqual(Array.from({ length: wing.col }, () => false));
    expect(row(base - TIMBER_WING_STEP)).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
      false,
      true,
      true,
    ]);
    // The wing is as it was.
    expect(solid(layer, lodge.x + wing.col, base)).toBe(true);
    const plain = built(lodge);
    for (let x = lodge.x + wing.col; x < lodge.x + lodge.width; x++) {
      for (let y = 0; y < H; y++) expect(solid(layer, x, y)).toBe(solid(plain, x, y));
    }
  });

  it("lets people onto a porch through the rail and up to the door", () => {
    const layer = built({ ...cabin, roofRecipe: "steep-porch" });
    const front = cabin.y + cabin.depth - 1;
    const row = (y: number) => [4, 5, 6, 7, 8, 9].map((x) => solid(layer, x, y));
    expect(row(front)).toEqual([true, true, false, false, true, true]);
    expect(row(front - 1)).toEqual([false, false, false, false, false, false]);
    expect(row(front - 2)).toEqual([true, true, false, false, true, true]);
  });

  it("leaves a pavilion's deck open but for the feet of its posts", () => {
    const { door: _door, windows: _windows, ...open } = { ...cabin, roofRecipe: "pavilion" };
    const layer = built(open);
    const front = cabin.y + cabin.depth - 1;
    const row = (y: number) => [4, 5, 6, 7, 8, 9].map((x) => solid(layer, x, y));
    expect(row(front)).toEqual([true, false, false, false, false, true]);
    expect(row(front - 1)).toEqual([false, false, false, false, false, false]);
    expect(row(front - 2)).toEqual([false, false, false, false, false, false]);
    expect(row(front - 3)).toEqual([true, true, true, true, true, true]);
  });

  it("builds every recipe, roof and wall", () => {
    for (const roofFamily of TIMBER_ROOF_FAMILIES) {
      for (const family of TIMBER_WALL_FAMILIES) {
        for (const [roofRecipe, width] of [
          ["steep-gable", 6],
          ["low-gable", 8],
          ["steep-porch", 6],
          ["low-porch", 10],
          ["pavilion", 12],
          ["long-hall", 11],
          ["hall-and-wing", 18],
          ["hall-and-wing-porch", 18],
        ] as const) {
          const { door, windows, ...shell } = cabin;
          const record = {
            ...(roofRecipe === "pavilion" ? shell : { ...shell, door, windows }),
            roofRecipe,
            width,
            roofFamily: roofFamily.id,
            floors: [{ family: family.id }],
          };
          expect(validateBuildingRecord(record)).toBeNull();
          expect(() => built(record)).not.toThrow();
        }
      }
    }
  });
});

describe("art touched up at build time", () => {
  const sheet = (columns: number, rows: number) =>
    new PNG({ width: columns * 32, height: rows * 32 });
  const paint = (png: PNG, x: number, y: number, rgba: number[]) =>
    png.data.set(rgba, (y * png.width + x) * 4);
  const read = (png: PNG, x: number, y: number) => [
    ...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4),
  ];

  it("ships the shifted doors and windows as compiled-only packs", () => {
    expect(SHIPPED_PACKS).toContain(PACK_CABIN_DOORS);
    expect(SHIPPED_PACKS).toContain(PACK_CABIN_WINDOWS);
    for (const [name, twin] of Object.entries({ ...CENTRED_DOORS, ...RAISED_WINDOWS })) {
      expect(PROPS[name]).toMatchObject({ w: 1, h: 2 });
      expect(twin.class).toBe("wall-mount");
    }
  });

  it("moves a door half a tile right and a window up", () => {
    const doors = sheet(PACK_CABIN_DOORS.pack.columns, PACK_CABIN_DOORS.source.rows);
    const door = PROPS.DOOR_BOARD_BROWN!;
    paint(doors, door.x * 32, door.y * 32, [9, 8, 7, 255]);
    PACK_CABIN_DOORS.postProcess!(doors);
    const centred = CENTRED_DOORS.DOOR_BOARD_BROWN!;
    expect(read(doors, centred.x * 32 + 16, centred.y * 32)).toEqual([9, 8, 7, 255]);

    const windows = sheet(PACK_CABIN_WINDOWS.pack.columns, PACK_CABIN_WINDOWS.source.rows);
    const window = PROPS.WINDOW_LIT_A!;
    paint(windows, window.x * 32, window.y * 32 + 63, [9, 8, 7, 255]);
    PACK_CABIN_WINDOWS.postProcess!(windows);
    const raised = RAISED_WINDOWS.WINDOW_LIT_A!;
    expect(read(windows, raised.x * 32, raised.y * 32 + 95 - WINDOW_LIFT)).toEqual([9, 8, 7, 255]);
  });

  it("cuts the porch posts and shade, and leaves nothing else on the sheet", () => {
    expect(SHIPPED_PACKS).toContain(PACK_CABIN_PORCH);
    const png = sheet(PACK_CABIN_PORCH.source.columns, PACK_CABIN_PORCH.source.rows);
    png.data.fill(200);
    cutPorchPosts(png);
    const alpha = ([col, row]: readonly [number, number], x: number, y: number) =>
      read(png, col * 32 + x, row * 32 + y)[3];
    expect(alpha(PORCH_POST.length, 12, 31)).toBe(200);
    expect(alpha(PORCH_POST.length, 11, 31)).toBe(0);
    expect(alpha(PORCH_POST.foot, 12, 24)).toBe(200);
    expect(alpha(PORCH_POST.foot, 12, 25)).toBe(0);
    expect(alpha(PORCH_SHADE.deep, 0, 0)!).toBeGreaterThan(alpha(PORCH_SHADE.fading, 0, 0)!);
    expect(alpha([4, 0], 0, 0)).toBe(0);
    expect(alpha([3, 15], 0, 0)).toBe(0);
  });

  it("trims the stub above the steep slope and nothing below it", () => {
    const png = sheet(64, 60);
    png.data.fill(255);
    trimSteepGableTops(png);
    expect(read(png, 31 * 32, 49 * 32)[3]).toBe(0);
    expect(read(png, 31 * 32 + 31, 49 * 32)[3]).toBe(255);
    expect(read(png, 31 * 32, 49 * 32 + 31)[3]).toBe(255);
    expect(read(png, 0, 0)[3]).toBe(255);
  });

  it("warms the log wall only", () => {
    const png = sheet(64, 90);
    paint(png, 53 * 32, 75 * 32, [71, 41, 41, 255]);
    paint(png, 0, 0, [71, 41, 41, 255]);
    warmLogWalls(png);
    expect(read(png, 53 * 32, 75 * 32)).toEqual([98, 53, 28, 255]);
    expect(read(png, 0, 0)).toEqual([71, 41, 41, 255]);
  });
});
