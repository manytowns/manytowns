import { PNG } from "pngjs";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  bentRoof,
  bentTile,
  bentWall,
  CITY_CORNER_PACKS,
  cityCorners,
  cornerColumns,
  isOpenCorner,
  MOST_CORNER,
  type BlockCorners,
} from "../packs/bent-walls.ts";
import { blockFronts, blockGroup } from "../packs/building-assembly.ts";
import {
  FLAT_ROOF_FAMILIES,
  validateBuildingRecord,
  WALL_VICTORIAN,
  type BuildingRecord,
} from "../packs/building-bands.ts";
import { buildingParts, facadeFitError } from "../packs/building-footprint.ts";
import { applyBuildingRecords } from "../src/builder/apply-building-record.ts";
import { RoomBuilder } from "../src/builder.ts";
import { blankPlan } from "../src/plan/edit.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";

const SIZE = 60;
const CORNERS: BlockCorners[] = (["cut", "round"] as const).flatMap((shape) =>
  Array.from({ length: MOST_CORNER[shape] }, (_, i) => ({ shape, size: i + 1 })),
);

function build(...records: BuildingRecord[]): ReturnType<RoomBuilder["build"]> {
  const room = new RoomBuilder(SIZE, SIZE);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  applyBuildingRecords(room, records);
  return room.build();
}

const flat = {
  kind: "block",
  x: 20,
  y: 20,
  width: 8,
  depth: 8,
  wallRows: 3,
  roofFamily: "flat-tar",
  floors: [{ family: "brick-red" }],
} satisfies BuildingRecord;
const keys = (cells: readonly { x: number; y: number }[]) =>
  new Set(cells.map(({ x, y }) => `${x},${y}`));

describe("corners of flat blocks that are cut off or round", () => {
  it("have a piece for all that is seen of them, on a sheet of each brick", () => {
    for (const corners of CORNERS) {
      for (let column = 0; column < corners.size; column++) {
        for (let rows = 1; rows <= 12; rows++) {
          for (const side of ["west", "east"] as const) {
            const ups = bentWall(corners, side, column, rows).map(({ up }) => up);
            // All the way up without a gap.
            expect(ups).toEqual(ups.map((_, i) => ups[0]! + i));
            expect(ups.length).toBeGreaterThanOrEqual(rows);
          }
        }
      }
    }
    for (const { id } of WALL_VICTORIAN.families) {
      const { wall, edge, laid } = cityCorners(id);
      const entry = CITY_CORNER_PACKS.find(({ pack }) => pack.name === wall.pack)!;
      expect(entry, id).toBeDefined();
      const { width, height } = PNG.sync.read(readFileSync(entry.source.image));
      expect([width, height]).toEqual([entry.pack.imageWidth, entry.pack.imageHeight]);
      for (const { piece } of FLAT_ROOF_FAMILIES) {
        expect(laid(piece).row).toBeGreaterThan(edge.row);
        const last = bentRoof({ shape: "round", size: 4 }, ["south", "east"], 3, 0) as number;
        expect(bentTile(laid(piece), last)[1]).toBeLessThan(entry.pack.imageHeight / 32);
      }
    }
  });

  it("are drawn at any height, in every brick and on every roof", () => {
    for (const [i, corners] of CORNERS.entries()) {
      for (const wallRows of [2, 3, 7, 12]) {
        const { id: family } = WALL_VICTORIAN.families[i % WALL_VICTORIAN.families.length]!;
        const roofFamily = FLAT_ROOF_FAMILIES[wallRows % 3]!.id;
        const small = 2 * corners.size;
        for (const [width, depth] of [
          [8, 8],
          [Math.max(3, small), Math.max(2, small)],
        ] as const) {
          const record = {
            ...flat,
            width,
            depth,
            wallRows,
            roofFamily,
            floors: [{ family }],
            corners,
          };
          expect(validateBuildingRecord(record)).toBeNull();
          const { tilesets } = build(record);
          expect(tilesets.map(({ name }) => name)).toContain(cityCorners(family).wall.pack);
        }
      }
    }
    expect(build(flat).tilesets.some(({ name }) => name.startsWith("city-corners"))).toBe(false);
  });

  it("leave the ground before them free to walk on", () => {
    const corners = { shape: "cut", size: 3 } as const;
    const [square] = buildingParts(flat);
    const [part] = buildingParts({ ...flat, corners });
    const [was, is] = [keys(square!.solid), keys(part!.solid)];
    expect(was.has("20,27")).toBe(true);
    expect(is.has("20,27")).toBe(false);
    expect(is.has("27,27")).toBe(false);
    // The outer end of the wall, and its front.
    expect(is.has("20,24")).toBe(true);
    expect(is.has("23,27")).toBe(true);
    expect([...is].every((cell) => was.has(cell))).toBe(true);
    expect(isOpenCorner(corners, 0, 0)).toBe(true);
    expect(isOpenCorner(corners, 2, 2)).toBe(false);
  });

  it("stay square where another part goes on", () => {
    const corners = { shape: "round", size: 2 } as const;
    const wing = { ...flat, x: 28, corners };
    const bentOf = (blocks: BuildingRecord[]) =>
      blockGroup(blocks).cells.filter(({ kind, bent }) => kind === "roof" && bent !== undefined);
    const alone = bentOf([{ ...flat, corners }]).length;
    const both = bentOf([{ ...flat, corners }, wing]);
    // Two of four each.
    expect(both).toHaveLength(alone);
    expect(both.every(({ x }) => x < 22 || x > 33)).toBe(true);
    // One that stands half on another keeps the corners that are all of one height.
    expect(() =>
      build({
        ...flat,
        corners,
        parts: [{ ...flat, corners, wallRows: 6, dx: 4, dy: 4 }].map(
          ({ x: _x, y: _y, ...part }) => part,
        ),
      }),
    ).not.toThrow();
  });

  it("show the roof below where one stands on another", () => {
    const { x: _x, y: _y, ...top } = { ...flat, width: 4, depth: 4, wallRows: 6 };
    const on = (corners?: BlockCorners): BuildingRecord => ({
      ...flat,
      parts: [{ ...top, dx: 2, dy: -2, ...(corners ? { corners } : {}) }],
    });
    for (const corners of CORNERS.filter(({ size }) => size <= 2)) {
      expect(() => build(on(corners))).not.toThrow();
      const blocks = [flat, { ...flat, ...top, x: 22, y: 22, corners }];
      const { cells, ground } = blockGroup(blocks);
      // Nobody walks there: what is open of the upper one is the lower one's.
      expect(ground.flat()).toHaveLength(64);
      const bent = cells.filter(({ of, bent }) => of === 1 && bent !== undefined);
      for (const { x, y, kind } of bent.filter(({ over }) => over !== undefined)) {
        const behind = cells.find((cell) => cell.x === x && cell.y === y)!;
        expect(behind.bent === undefined || kind === "wall").toBe(true);
      }
    }
    expect(buildingParts(on(CORNERS[1]))[0]!.solid.length).toBe(
      buildingParts(on())[0]!.solid.length +
        buildingParts(on())[1]!.solid.length -
        buildingParts(on(CORNERS[1]))[1]!.solid.length,
    );
  });

  it("have no windows in them, and no door", () => {
    const corners = { shape: "round", size: 3 } as const;
    const record = { ...flat, corners };
    const { cells } = blockGroup([record]);
    const [front] = blockFronts(record, 0, cells);
    expect(front).toMatchObject({ col: 3, w: 2 });
    const door = (col: number) =>
      facadeFitError({ ...record, door: { prefab: "DOOR_BOARD_BROWN", col } }, { w: 1, h: 2 });
    expect(cornerColumns(corners)).toBe(2);
    expect(door(1)).toMatch(/straight part/u);
    expect(door(2)).toBeNull();
    expect(door(5)).toBeNull();
    expect(door(6)).toMatch(/straight part/u);
    for (const at of CORNERS) {
      const col = cornerColumns(at);
      const with_ = { ...flat, corners: at, door: { prefab: "DOOR_BOARD_BROWN", col } };
      expect(() => build(with_)).not.toThrow();
      expect(() => build({ ...with_, door: { ...with_.door, col: 7 - col } })).not.toThrow();
    }
  });

  it("are only for flat blocks, and take at most half of each side", () => {
    const why = (change: object) =>
      validateBuildingRecord({ ...flat, ...change } as BuildingRecord);
    expect(why({ corners: { shape: "cut", size: 3 } })).toBeNull();
    expect(why({ corners: { shape: "cut", size: 4 } })).toMatch(/1 to 3/u);
    expect(why({ corners: { shape: "round", size: 0 } })).toMatch(/1 to 3/u);
    expect(why({ corners: { shape: "toString", size: 1 } })).toMatch(/1 to 3/u);
    expect(why({ corners: { shape: "round", size: 4 }, depth: 7 })).toMatch(/half/u);
    const house = { kind: "banded", depth: 2, roofRecipe: "long-ridge", roofFamily: "cobalt" };
    expect(why({ ...house, wallRows: undefined, corners: { shape: "cut", size: 1 } })).toMatch(
      /only a flat block/u,
    );

    const read = (corners: unknown) =>
      readMapPlan({ ...blankPlan("Trial", SIZE, SIZE), buildings: [{ ...flat, corners }] });
    const plan = read({ shape: "round", size: 2, more: 1 });
    expect("plan" in plan && plan.plan.buildings[0]!.corners).toEqual({ shape: "round", size: 2 });
    for (const bad of [
      null,
      "cut",
      { shape: "cut" },
      { shape: "bent", size: 1 },
      { shape: "cut", size: 1.5 },
    ]) {
      expect(read(bad)).toHaveProperty("error");
    }
  });
});
