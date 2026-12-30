import { PNG } from "pngjs";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  assembly,
  blockGroup,
  changePart,
  withFloorOnTop,
  type BlockCell,
} from "../packs/building-assembly.ts";
import {
  ROOF_FAMILIES,
  validateBuildingRecord,
  type BuildingAddition,
  type BuildingRecord,
} from "../packs/building-bands.ts";
import { roofEnds, SLOPED_ROOF_PACKS, slopedSheet, SLOPES } from "../packs/sloped-roofs.ts";
import { applyBuildingRecords } from "../src/builder/apply-building-record.ts";
import { RoomBuilder } from "../src/builder.ts";
import { blankPlan } from "../src/plan/edit.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";

const SIZE = 60;

function build(...records: BuildingRecord[]): ReturnType<RoomBuilder["build"]> {
  const room = new RoomBuilder(SIZE, SIZE);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  applyBuildingRecords(room, records);
  return room.build();
}

type Ground = readonly [x: number, y: number, width: number, depth: number];
/** Buildings that turn corners every way they can. */
const SHAPES: Record<string, readonly Ground[]> = {
  house: [[20, 20, 7, 4]],
  hut: [[20, 20, 3, 2]],
  square: [[20, 20, 6, 6]],
  L: [
    [20, 20, 10, 5],
    [20, 25, 5, 5],
  ],
  "L the other way": [
    [20, 24, 11, 4],
    [27, 18, 4, 6],
  ],
  T: [
    [20, 20, 13, 4],
    [24, 24, 5, 5],
  ],
  U: [
    [20, 20, 16, 4],
    [20, 24, 4, 6],
    [32, 24, 4, 6],
  ],
  "round a yard": [
    [20, 20, 16, 4],
    [20, 24, 4, 6],
    [32, 24, 4, 6],
    [20, 30, 16, 4],
  ],
  cross: [
    [20, 24, 14, 4],
    [25, 18, 4, 16],
  ],
  "with a step": [
    [20, 20, 9, 7],
    [29, 23, 6, 4],
  ],
};
const roofed = (
  shape: readonly Ground[],
  roofRecipe: string | undefined,
  roofFamily: string = roofRecipe ? "cobalt" : "flat-tar",
): BuildingRecord[] =>
  shape.map(([x, y, width, depth]) => ({
    kind: "block",
    x,
    y,
    width,
    depth,
    wallRows: 3,
    ...(roofRecipe ? { roofRecipe } : {}),
    roofFamily,
    floors: [{ family: "brick-red" }],
  }));
/** One building of these blocks, as a map keeps it. */
const joined = ([first, ...rest]: BuildingRecord[]): BuildingRecord => ({
  ...first!,
  parts: rest.map(({ x, y, ...part }): BuildingAddition => ({
    ...part,
    dx: x - first!.x,
    dy: y + part.depth - first!.y - first!.depth,
  })),
});
const keys = (cells: readonly BlockCell[], kind: "roof" | "wall") =>
  new Set(cells.filter((cell) => cell.kind === kind).map(({ x, y }) => `${x},${y}`));

describe("sloped roofs of blocks", () => {
  it("have all their pieces on a sheet for each roof", () => {
    expect(SLOPED_ROOF_PACKS.map(({ pack }) => pack.name)).toEqual(
      ROOF_FAMILIES.map(({ id }) => slopedSheet(id)),
    );
    for (const { source, pack } of SLOPED_ROOF_PACKS) {
      const { width, height } = PNG.sync.read(readFileSync(source.image));
      expect([width, height], pack.name).toEqual([pack.imageWidth, pack.imageHeight]);
    }
  });

  it("cover the same tiles as a flat roof when they slope on every side", () => {
    for (const [name, shape] of Object.entries(SHAPES)) {
      const flat = keys(blockGroup(roofed(shape, undefined)).cells, "roof");
      const { cells } = blockGroup(roofed(shape, "hipped"));
      const sloped = keys(cells, "roof");
      expect(
        [...flat].filter((tile) => !sloped.has(tile)),
        name,
      ).toEqual([]);
      // Only the eaves come lower, over the top of the wall.
      const walls = keys(cells, "wall");
      expect(
        [...sloped].filter((tile) => !flat.has(tile) && !walls.has(tile)),
        name,
      ).toEqual([]);
    }
  });

  it("have a gable at the end of each wing", () => {
    const ends = (name: string) => {
      const tiles = SHAPES[name]!.flatMap(([x, y, width, depth]) =>
        Array.from({ length: width * depth }, (_, i) => ({
          x: x + (i % width),
          y: y + Math.floor(i / width),
        })),
      );
      return roofEnds(tiles)
        .map(({ side, wide }) => `${side} ${wide}`)
        .sort();
    };
    expect(ends("house")).toEqual(["east 4", "west 4"]);
    expect(ends("L")).toEqual(["east 5", "south 5"]);
    expect(ends("T")).toEqual(["east 4", "south 5", "west 4"]);
    expect(ends("U")).toEqual(["south 4", "south 4"]);
    expect(ends("round a yard")).toEqual([]);
    expect(ends("cross")).toEqual(["east 4", "north 4", "south 4", "west 4"]);

    // Wall goes up to the point of the one that is seen from the front.
    const walls = keys(blockGroup(roofed(SHAPES.L!, "gabled")).cells, "wall");
    for (const [column, top] of [
      [20, 26],
      [21, 25],
      [22, 24],
      [23, 25],
      [24, 26],
    ]) {
      expect(walls.has(`${column},${top}`), `${column},${top}`).toBe(true);
      expect(walls.has(`${column},${top! - 1}`), `${column},${top! - 1}`).toBe(false);
    }
  });

  it("are drawn on every shape, at any height, in every color", () => {
    const shapes = Object.values(SHAPES);
    for (const [i, { id }] of ROOF_FAMILIES.entries()) {
      for (const { id: slope } of SLOPES) {
        const blocks = roofed(shapes[i % shapes.length]!, slope, id).map((block) => ({
          ...block,
          wallRows: 2 + i,
        }));
        const record = joined(blocks);
        expect(validateBuildingRecord(record), id).toBeNull();
        const { tilesets } = build(record);
        expect(tilesets.map(({ name }) => name)).toContain(slopedSheet(id));
      }
    }
    expect(
      build(roofed(SHAPES.house!, undefined)[0]!).tilesets.some(({ name }) =>
        name.startsWith("sloped-"),
      ),
    ).toBe(false);
  });

  it("go on round a tower that rises out of them", () => {
    const [house] = roofed([[20, 20, 11, 6]], "gabled");
    const [tower] = roofed([[24, 22, 3, 3]], "hipped");
    const { cells } = blockGroup([house!, { ...tower!, wallRows: 9 }]);
    const roof = cells.filter(({ of, kind }) => of === 0 && kind === "roof");
    const alone = blockGroup([house!]).cells.filter(({ kind }) => kind === "roof");
    const pieceAt = (list: BlockCell[], x: number) =>
      list.filter((cell) => cell.x === x).map(({ y, bent }) => `${y} ${bent}`);
    for (const x of [20, 23, 27, 30]) expect(pieceAt(roof, x)).toEqual(pieceAt(alone, x));
    // The top row of its own wall is there, under its eaves.
    const walls = cells.filter(({ of, kind }) => of === 1 && kind === "wall");
    expect(new Set(walls.map(({ y }) => y))).toContain(24 - 9 + 1);
    expect(() => build(joined([house!, { ...tower!, wallRows: 9 }]))).not.toThrow();
  });

  it("stay one roof when a part of it is changed", () => {
    const record = joined(roofed(SHAPES.U!, undefined));
    const [main] = assembly(record);
    const sloped = changePart(record, 0, { ...main!, roofRecipe: "gabled", roofFamily: "maroon" });
    expect(assembly(sloped).map(({ roofFamily }) => roofFamily)).toEqual(Array(3).fill("maroon"));
    expect(validateBuildingRecord(sloped)).toBeNull();
    const wing = assembly(sloped)[1]!;
    const { roofRecipe: _slope, ...level } = wing;
    const flat = changePart(sloped, 1, { ...level, roofFamily: "flat-tar" });
    expect(assembly(flat).every(({ roofRecipe }) => roofRecipe === undefined)).toBe(true);
    expect(validateBuildingRecord(flat)).toBeNull();
    // Nothing stands on a slope.
    expect(withFloorOnTop(sloped, 0)).toBeNull();
    expect(withFloorOnTop(flat, 0)).not.toBeNull();
  });

  it("need shingles and square corners, and are kept with the map", () => {
    const [house] = roofed(SHAPES.house!, "hipped");
    const why = (change: object) =>
      validateBuildingRecord({ ...house!, ...change } as BuildingRecord);
    expect(why({})).toBeNull();
    expect(why({ roofFamily: "flat-tar" })).toMatch(/unknown sloped roof/u);
    expect(why({ roofRecipe: undefined })).toMatch(/unknown flat roof/u);
    expect(why({ roofRecipe: "side-gable" })).toMatch(/unknown roof shape/u);
    expect(why({ corners: { shape: "cut", size: 1 } })).toMatch(/square corners/u);
    const read = readMapPlan({ ...blankPlan("Trial", SIZE, SIZE), buildings: [house] });
    expect("plan" in read && read.plan.buildings[0]!.roofRecipe).toBe("hipped");
  });
});
