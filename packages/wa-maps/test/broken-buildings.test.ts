import { PNG } from "pngjs";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  brokenRoof,
  brokenTile,
  brickDamage,
  HOLES,
  MOST_FALLS,
  PACK_CITY_DAMAGE,
  type Damage,
  type Fall,
} from "../packs/broken-walls.ts";
import { assembled, assembly, blockGroup, changePart } from "../packs/building-assembly.ts";
import {
  validateBuildingRecord,
  WALL_VICTORIAN,
  type BuildingRecord,
} from "../packs/building-bands.ts";
import { buildingParts, facadeFitError } from "../packs/building-footprint.ts";
import { applyBuildingRecords } from "../src/builder/apply-building-record.ts";
import { RoomBuilder } from "../src/builder.ts";
import { blankPlan } from "../src/plan/edit.ts";
import { readShape, shapeOf } from "../src/plan/building-shapes.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import {
  aroundOf,
  canFall,
  FALLEN,
  fallenPlace,
  fallSize,
  HOLE_NAMES,
  holeSizes,
  isPropped,
  mostFallen,
  mostHoles,
  refitted,
  withCracks,
  withFallen,
  withHoles,
  type FallenPlace,
} from "../studio/damage.ts";

const SIZE = 60;
const PLACES = Object.keys(FALLEN).filter(Boolean) as FallenPlace[];
const NONE: ReadonlySet<string> = new Set();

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
  depth: 6,
  wallRows: 5,
  roofFamily: "flat-tar",
  floors: [{ family: "brick-red" }],
} satisfies BuildingRecord;
const down = (fall: Partial<Fall> = {}): Damage => ({
  falls: [{ col: 5, w: 3, depth: 3, rows: 0, ...fall }],
});
const cellsOf = (...blocks: BuildingRecord[]) => blockGroup(blocks).cells;
const shapes = (record: BuildingRecord) =>
  cellsOf(record).map(({ x, y, broken }) => `${x},${y} ${JSON.stringify(broken)}`);

describe("damaged flat blocks", () => {
  it("have every piece they are drawn from on a sheet", () => {
    const { width, height } = PNG.sync.read(readFileSync(PACK_CITY_DAMAGE.source.image));
    const { pack } = PACK_CITY_DAMAGE;
    expect([width, height]).toEqual([pack.imageWidth, pack.imageHeight]);
    const seen = new Set<string>();
    for (const place of PLACES) {
      for (const wallRows of [2, 3, 5, 9, 12]) {
        for (let w = 1; w < 8; w++) {
          for (const rows of new Set([0, 1, wallRows - 1])) {
            const size = { w, depth: (w % 5) + 1, down: wallRows - rows };
            const record = withFallen({ ...flat, wallRows }, place, size);
            expect(validateBuildingRecord(record)).toBeNull();
            for (const { broken = [], crack } of cellsOf(withCracks(record, true))) {
              for (const piece of [...broken, ...(crack ? [crack] : [])]) {
                const { row } = brokenTile(piece, brickDamage("brick-soot"));
                expect(row).toBeLessThan(height / 32);
                seen.add(piece.join(" "));
              }
            }
          }
        }
      }
    }
    expect(seen.size).toBeGreaterThan(80);
    const rows = WALL_VICTORIAN.families.map(({ id }) => brickDamage(id).row);
    expect(new Set(rows).size).toBe(rows.length);
  });

  it("can be built in every shape", () => {
    for (const [i, place] of PLACES.entries()) {
      for (const wallRows of [2, 6, 12]) {
        const family = WALL_VICTORIAN.families[i + wallRows - 2]?.id ?? "brick-soot";
        const whole = { ...flat, wallRows, floors: [{ family }], width: 12, depth: 9 };
        const record = withCracks(withHoles(withFallen(whole, place), 2, 1, NONE), true);
        expect(record.damage?.holes).toHaveLength(2);
        expect(build(record).tilesets.map(({ name }) => name)).toContain("city-damage");
      }
    }
    expect(build(flat).tilesets.map(({ name }) => name)).not.toContain("city-damage");
  });

  it("have only cracks under a sloped roof, and hold on one", () => {
    const sloped = { ...flat, roofRecipe: "hipped", roofFamily: "cobalt" };
    expect(validateBuildingRecord({ ...sloped, damage: down() })).toContain("only cracks");
    const cracked = withCracks(sloped, true);
    expect(validateBuildingRecord(cracked)).toBeNull();
    expect(cellsOf(cracked).some(({ crack }) => crack)).toBe(true);
    // A part that gets a sloped roof with the others keeps its cracks.
    const wing = { ...withCracks({ ...flat, damage: down() }, true), y: 26 };
    const [main, shared] = assembly(changePart(assembled([flat, wing]), 0, sloped));
    expect([main!.roofRecipe, shared!.roofRecipe]).toEqual(["hipped", "hipped"]);
    expect(shared!.damage).toEqual({ cracked: true });

    const tower = { ...flat, x: 22, y: 21, width: 4, depth: 3, wallRows: 8 };
    const broken = { ...tower, damage: down({ col: 2, w: 2, depth: 1 }) };
    expect(shapes(sloped)).not.toHaveLength(0);
    expect(cellsOf(sloped, broken)).toEqual(cellsOf(sloped, tower));
    expect(aroundOf([sloped, broken], 1).isOnSlope).toBe(true);
    expect(aroundOf([flat, broken], 1).isOnSlope).toBe(false);
  });

  it("stand on the same ground, and nobody walks into them", () => {
    const [was] = buildingParts(flat);
    const solid = (depth: number) => buildingParts({ ...flat, damage: down({ depth }) })[0]!.solid;
    expect(solid(1)).toEqual(was!.solid);
    // A wall seen inside that is higher than what is behind it: nobody stands behind it either.
    const more = solid(3).slice(was!.solid.length);
    expect(solid(3)).toEqual([...was!.solid, ...more]);
    expect(more).toHaveLength(6);
    expect(more.every(({ x, y }) => x >= 25 && y < 20)).toBe(true);
  });

  it("are lower where they have come down, and nowhere else", () => {
    const record = { ...flat, damage: down() };
    const [was, is] = [cellsOf(flat), cellsOf(record)];
    const inside = (x: number) => x >= 25 && x <= 27;
    const others = (cells: typeof was) =>
      cells
        .filter(({ x, broken }) => !inside(x) && !broken)
        .map(({ x, y, kind, around }) => `${x},${y} ${kind} ${around}`);
    // Only what is beside it has a torn edge now.
    const torn = is.filter(({ x, broken }) => !inside(x) && broken);
    expect(torn.every(({ x, kind }) => x === 24 && kind === "roof")).toBe(true);
    expect(torn).toHaveLength(3);
    expect(others(was)).toEqual(expect.arrayContaining(others(is)));
    expect(others(is)).toHaveLength(others(was).length - torn.length);
    // The rubble lies on the ground, on what fell.
    const at = is.filter(({ broken }) => broken?.[0]?.[1].startsWith("rubble"));
    const ground = new Set(brokenRoof(record).map(({ x, y }) => `${x},${y}`));
    expect(at.every(({ x, y }) => ground.has(`${x},${y}`))).toBe(true);
    // What is left of the front hides some of it.
    const front = is.filter(
      ({ x, y, kind, gone }) => inside(x) && y > 22 && kind === "wall" && !gone,
    );
    expect(new Set([...at, ...front].map(({ x, y }) => `${x},${y}`))).toEqual(ground);
    // Nothing is drawn where nothing was.
    const before = new Set(was.map(({ x, y }) => `${x},${y}`));
    expect(is.every(({ x, y }) => before.has(`${x},${y}`))).toBe(true);
  });

  it("have the pieces of each wall, one over the other", () => {
    const floors = [
      { family: "brick-slate", rows: 2 },
      { family: "brick-tan", rows: 3 },
      { family: "brick-red" },
    ];
    for (const place of PLACES) {
      const block = { ...flat, wallRows: 9, floors, ledges: true as const };
      const record = withCracks(withFallen(block, place), true);
      expect(validateBuildingRecord(record)).toBeNull();
      expect(() => build(record)).not.toThrow();
      const front = cellsOf(record).filter(({ kind, gone }) => kind === "wall" && gone);
      expect(new Set(front.map(({ floor }) => floor))).toEqual(new Set([0, 1, 2]));
      expect(cellsOf(record).some(({ ledge, crack }) => ledge && crack)).toBe(false);
    }
  });

  it("have holes only in a roof that is whole there", () => {
    for (const [w, d] of HOLES) {
      const cells = cellsOf({ ...flat, damage: { holes: [{ col: 1, row: 1, w, d }] } });
      expect(cells.filter(({ broken }) => broken)).toHaveLength(w * d);
    }
    const holes = [{ col: 5, row: 2, w: 2, d: 2 }];
    expect(shapes({ ...flat, damage: { ...down(), holes } })).toEqual(
      shapes({ ...flat, damage: down() }),
    );
  });

  it("hold where another part stands on them or before them", () => {
    const whole = shapes(flat);
    const damaged = { ...flat, damage: down() };
    const top = { ...flat, x: 24, y: 21, width: 4, depth: 4, wallRows: 8 };
    const before = { ...flat, x: 22, y: 26, depth: 2, wallRows: 3 };
    for (const other of [top, before]) {
      expect(cellsOf(damaged, other)).toEqual(cellsOf(flat, other));
      expect(isPropped(damaged, aroundOf([damaged, other], 0))).toBe(true);
    }
    expect(isPropped(damaged, aroundOf([damaged], 0))).toBe(false);
    expect(shapes(damaged)).not.toEqual(whole);
    // One that stands on a roof comes down to that.
    const fallen = { ...top, damage: down({ col: 0, w: 2, depth: 2 }) };
    const { cells } = blockGroup([flat, fallen]);
    const rubble = cells.filter(({ broken }) => broken?.[0]?.[1].startsWith("rubble"));
    expect(Math.max(...rubble.map(({ y }) => y))).toBe(24 - 5);
    expect(isPropped(fallen, aroundOf([flat, fallen], 1))).toBe(false);
    expect(aroundOf([flat, fallen], 1).foot).toBe(5);
  });

  it("keep the windows and the door that still have a wall", () => {
    const windows = { prefab: "WINDOW_LIT_A" };
    const count = (record: BuildingRecord) =>
      build(record)
        .layers.flatMap((layer) => ("data" in layer ? (layer.data as number[]) : []))
        .filter(Boolean).length;
    const holed = { ...flat, windows, damage: down({ col: 0, w: 7 }) };
    expect(count(holed)).toBe(count({ ...flat, damage: down({ col: 0, w: 7 }) }));
    expect(count({ ...flat, windows, damage: down() })).toBeGreaterThan(
      count({ ...flat, damage: down() }),
    );
    const door = (col: number, damage = down()) =>
      facadeFitError(
        { ...flat, damage, door: { prefab: "DOOR_BOARD_BROWN", col } },
        { w: 1, h: 2 },
      );
    expect(door(4)).toBeNull();
    expect(door(5)).toMatch(/still stands/u);
    expect(door(5, down({ rows: 2 }))).toBeNull();
  });

  it("say why some damage can't be", () => {
    const why = (damage: unknown, change: object = {}) =>
      validateBuildingRecord({ ...flat, ...change, damage } as BuildingRecord);
    expect(why({})).toBeNull();
    expect(why(down({ w: 8, col: 0 }))).toMatch(/always stands/u);
    expect(why(down({ w: 4 }))).toMatch(/wider than its front/u);
    expect(why(down({ depth: 6 }))).toMatch(/last row/u);
    expect(why(down({ rows: 5 }))).toMatch(/lower than the wall/u);
    expect(why(down({ col: 3, w: 1 }))).toMatch(/at least 2/u);
    expect(why(down({ col: 1.5 }))).toMatch(/whole tiles/u);
    const [fall] = down().falls!;
    expect(why({ falls: [fall, { ...fall, col: 3, w: 2 }] })).toMatch(/between two/u);
    expect(why({ falls: Array(MOST_FALLS + 1).fill(fall) })).toMatch(/at most/u);
    expect(why({ holes: [{ col: 1, row: 1, w: 3, d: 3 }] })).toMatch(/2 by 1, 2 by 2/u);
    expect(why({ holes: [{ col: 0, row: 1, w: 2, d: 1 }] })).toMatch(/inside its edge/u);
    const house = { kind: "banded", depth: 2, roofRecipe: "long-ridge", roofFamily: "cobalt" };
    expect(why(down({ depth: 1 }), { ...house, wallRows: undefined })).toMatch(/only a flat/u);
  });

  it("are read from a map file", () => {
    const read = (damage: unknown) =>
      readMapPlan({ ...blankPlan("Trial", SIZE, SIZE), buildings: [{ ...flat, damage }] });
    const damage = { ...down(), holes: [{ col: 1, row: 1, w: 2, d: 1 }], cracked: true };
    const plan = read({ ...damage, more: 1 });
    expect("plan" in plan && plan.plan.buildings[0]!.damage).toEqual(damage);
    for (const bad of [
      null,
      "all",
      { falls: 1 },
      { falls: [null] },
      down({ rows: -1 }),
      down({ w: 9 }),
    ]) {
      expect(read(bad)).toHaveProperty("error");
    }
  });
});

it("stays on a building that is kept as a shape", () => {
  const part = { ...flat, wallRows: 8, width: 4, depth: 3, damage: { cracked: true as const } };
  const { x: _x, y: _y, ...top } = part;
  const record = { ...flat, damage: down(), parts: [{ ...top, dx: 1, dy: -2 }] };
  const shape = shapeOf({ ...blankPlan("Trial", SIZE, SIZE), buildings: [record] }, 0);
  const read = readShape(JSON.parse(JSON.stringify(shape.building)), []);
  if ("error" in read) throw new Error(read.error);
  expect(read.building.damage).toEqual(record.damage);
  expect(read.building.parts![0]!.damage).toEqual({ cracked: true });
});

describe("damage in the map maker", () => {
  it("is as asked for, at every size of block", () => {
    for (let width = 3; width <= 9; width++) {
      for (const depth of [2, 5]) {
        for (const wallRows of [2, 5]) {
          const record = { ...flat, width, depth, wallRows };
          for (const place of PLACES) {
            if (!canFall(record, place)) continue;
            const most = mostFallen(record, place);
            const all = withFallen(record, place, most);
            expect(validateBuildingRecord(all), `${place} ${width}`).toBeNull();
            expect(fallenPlace(all)).toBe(place);
            expect(fallSize(all)).toEqual(most);
            expect(withFallen(all, "")).toEqual(record);
          }
          expect(canFall(record, "left")).toBe(true);
          expect(canFall(record, "middle")).toBe(width >= 4);
        }
      }
    }
  });

  it("offers as many holes as the roof has room for", () => {
    expect(HOLE_NAMES).toHaveLength(HOLES.length);
    const wide = { ...flat, width: 14, depth: 8 };
    expect(mostHoles(wide, NONE)).toBe(3);
    expect(mostHoles({ ...flat, width: 3 }, NONE)).toBe(0);
    expect(mostHoles({ ...flat, depth: 2 }, NONE)).toBe(0);
    for (const count of [1, 2, 3]) {
      for (const size of holeSizes(wide, count, NONE)) {
        const record = withHoles(wide, count, size, NONE, 5);
        expect(record.damage!.holes).toHaveLength(count);
        expect(validateBuildingRecord(record)).toBeNull();
        expect(withHoles(wide, count, size, NONE, 5)).toEqual(record);
      }
    }
    // None under what stands on it, and none where the roof has come down.
    const on = { ...wide, x: 21, y: 21, width: 12, depth: 6, wallRows: 8 };
    expect(mostHoles(wide, aroundOf([wide, on], 0).covered)).toBe(0);
    expect(mostHoles(on, aroundOf([wide, on], 1).covered)).toBe(3);
    const less = withFallen(withHoles(wide, 3, 0, NONE), "left", { w: 12, depth: 7, down: 5 });
    expect(less.damage!.holes).toBeUndefined();
  });

  it("fits again after a change of size", () => {
    const range = { min: 0, max: 7 };
    const door = { prefab: "DOOR_BOARD_BROWN", col: 2 };
    const record = withFallen({ ...flat, door }, "right", { w: 3, depth: 4, down: 5 });
    const higher = refitted({ ...record, wallRows: 9 }, record, { w: 1, h: 2 }, range);
    expect(higher.damage!.falls![0]!.rows).toBe(0);
    const flatter = refitted({ ...record, depth: 2 }, record, { w: 1, h: 2 }, range);
    expect(flatter.damage!.falls![0]!.depth).toBe(1);
    const narrow = { ...record, width: 3 };
    const { damage, door: moved } = refitted(narrow, record, { w: 1, h: 2 }, { min: 0, max: 2 });
    expect(damage!.falls).toEqual([{ col: 1, w: 2, depth: 4, rows: 0 }]);
    expect(moved!.col).toBe(0);
    // A door too wide for what stands goes.
    expect(refitted(narrow, record, { w: 2, h: 2 }, { min: 0, max: 1 })).not.toHaveProperty("door");
    expect(withCracks(withCracks(flat, true), false)).toEqual(flat);
  });

  it("goes along when the part under it gets higher or lower", () => {
    const { x: _x, y: _y, ...top } = { ...flat, width: 4, depth: 4, wallRows: 9 };
    const part = { ...top, dx: 2, dy: -2, damage: down({ col: 0, w: 2, depth: 2, rows: 6 }) };
    const next = changePart({ ...flat, parts: [part] }, 0, { ...flat, wallRows: 2 });
    expect(validateBuildingRecord({ ...flat, ...next.parts![0]!, x: 1, y: 1 })).toBeNull();
  });
});
