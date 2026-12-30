import { describe, expect, it } from "vitest";
import {
  MANSARD_FAMILIES,
  ROOF_FAMILIES,
  ROOF_RECIPES,
  STOREFRONT_FAMILIES,
  WALL_VICTORIAN,
  blockWindowLayout,
  validateBuildingRecord,
  type BuildingRecord,
} from "../packs/building-bands.ts";
import {
  buildingClash,
  buildingDoorways,
  buildingParts,
  buildingRiseRows,
  facadeFitError,
} from "../packs/building-footprint.ts";
import { PROPS, buildingDoorPrefabs, buildingWindowPrefabs } from "../packs/prop-prefabs.ts";
import {
  TIMBER_RECIPES,
  TIMBER_ROOF_FAMILIES,
  TIMBER_WALL_FAMILIES,
} from "../packs/timber-buildings.ts";
import { applyBuildingRecords } from "../src/builder/apply-building-record.ts";
import { RoomBuilder } from "../src/builder.ts";
import { shutTiles } from "../studio/shut-tiles.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";

const W = 60;
const H = 60;

function build(records: readonly BuildingRecord[]): RoomBuilder {
  const room = new RoomBuilder(W, H);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  applyBuildingRecords(room, records);
  return room;
}

/** Whether the map build refuses the placement (anything else it throws is a
 * failure of the test). */
function buildRefuses(records: readonly BuildingRecord[]): boolean {
  try {
    build(records);
    return false;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/placement conflict|occlusion cycle|identical-depth/.test(message)) return true;
    throw error;
  }
}

const brick = (x: number, y: number, over: Partial<BuildingRecord> = {}): BuildingRecord => ({
  kind: "banded",
  x,
  y,
  width: 5,
  depth: 2,
  roofRecipe: "pyramid-hip",
  roofFamily: ROOF_FAMILIES[0]!.id,
  floors: [{ family: WALL_VICTORIAN.families[0]!.id }],
  ...over,
});
const block = (x: number, y: number, over: Partial<BuildingRecord> = {}): BuildingRecord => ({
  kind: "block",
  x,
  y,
  width: 4,
  depth: 3,
  wallRows: 5,
  roofFamily: "flat-tar",
  floors: [{ family: WALL_VICTORIAN.families[0]!.id }],
  ...over,
});
const timber = (
  x: number,
  y: number,
  roofRecipe: string,
  width: number,
  over: Partial<BuildingRecord> = {},
): BuildingRecord => ({
  kind: "timber",
  x,
  y,
  width,
  depth: 1,
  roofRecipe,
  roofFamily: TIMBER_ROOF_FAMILIES[0]!.id,
  floors: [{ family: TIMBER_WALL_FAMILIES[0]!.id }],
  ...over,
});

/** One of each shape, at a given spot. */
const SHAPES: readonly ((x: number, y: number) => BuildingRecord)[] = [
  (x, y) => brick(x, y),
  (x, y) => brick(x, y, { width: 8, roofRecipe: "long-ridge" }),
  (x, y) => brick(x, y, { roofRecipe: "steep-hip" }),
  (x, y) => brick(x, y, { width: 7, roofRecipe: "steep-hip-dormers" }),
  (x, y) => brick(x, y, { width: 4, roofRecipe: "side-gable" }),
  (x, y) => brick(x, y, { width: 8, roofRecipe: "side-gable-dormers" }),
  (x, y) => brick(x, y, { width: 6, roofRecipe: "flat", roofFamily: "flat-tar" }),
  (x, y) =>
    brick(x, y, {
      floors: [
        { family: WALL_VICTORIAN.families[0]!.id },
        { family: WALL_VICTORIAN.families[1]!.id },
      ],
      storefront: STOREFRONT_FAMILIES[0]!.id,
    }),
  (x, y) => {
    const { roofRecipe: _none, ...rest } = brick(x, y);
    return { ...rest, kind: "mansard", width: 8, roofFamily: MANSARD_FAMILIES[0]!.id };
  },
  (x, y) => block(x, y),
  (x, y) => block(x, y, { width: 9, depth: 6, wallRows: 2, roofFamily: "flat-gravel" }),
  (x, y) => timber(x, y, "steep-gable", 6),
  (x, y) => timber(x, y, "low-gable", 8),
  (x, y) => timber(x, y, "steep-porch", 6),
  (x, y) => timber(x, y, "low-porch", 8),
  (x, y) => timber(x, y, "pavilion", 10),
  (x, y) => timber(x, y, "long-hall", 9),
  (x, y) => timber(x, y, "hall-and-wing", 16),
  (x, y) => timber(x, y, "hall-and-wing-porch", 18),
];

describe("building footprint", () => {
  it("covers every kind and recipe the constructor can place", () => {
    const recipes = SHAPES.map((shape) => shape(0, 0).roofRecipe);
    for (const id of Object.keys(TIMBER_RECIPES)) expect(recipes).toContain(id);
    for (const { id, experimental } of ROOF_RECIPES) {
      if (!experimental) expect(recipes).toContain(id);
    }
    for (const shape of SHAPES) expect(validateBuildingRecord(shape(20, 30))).toBeNull();
  });

  it("rises exactly as high as the art the build draws", () => {
    for (const shape of SHAPES) {
      const record = shape(20, 40);
      const tmj = build([record]).build();
      let top = H;
      const walk = (layers: typeof tmj.layers): void => {
        for (const layer of layers) {
          if (layer.type === "group") walk(layer.layers);
          // A chimney stands over whatever is behind it and claims no room.
          else if (layer.type === "tilelayer" && /(?<!-chimneys)@\d+$/.test(layer.name)) {
            layer.data.forEach((gid, i) => {
              if (gid) top = Math.min(top, Math.floor(i / W));
            });
          }
        }
      };
      walk(tmj.layers);
      // A ridge board pokes a few pixels into the row above and claims no room.
      const recipe = ROOF_RECIPES.find((r) => r.id === record.roofRecipe);
      if (recipe?.rows.some((row) => row.role === "cap")) top += 1;
      expect(buildingRiseRows(record), JSON.stringify(record)).toBe(record.y + record.depth - top);
    }
  });

  it("agrees with the map build about which pairs can stand together", () => {
    let refused = 0;
    let allowed = 0;
    for (const first of SHAPES) {
      const a = first(24, 34);
      for (const second of SHAPES) {
        for (const dx of [-19, -9, -6, -1, 0, 4, 6, 9, 18]) {
          for (const dy of [-12, -8, -5, -2, 0, 1, 3, 6, 10, 14]) {
            const b = second(24 + dx, 34 + dy);
            const clash = buildingClash(a, b);
            expect(buildingClash(b, a)).toBe(clash);
            const refuses = buildRefuses([a, b]);
            // A porch counts as railed right across its front, so the tool may
            // refuse a spot on its steps that the build would take.
            const steps = [a, b].some((r) => r.roofRecipe?.endsWith("-porch"));
            if (clash === null || !steps) {
              expect(refuses, `${JSON.stringify([a, b])} ${clash}`).toBe(clash !== null);
            }
            if (clash) refused++;
            else allowed++;
          }
        }
      }
    }
    expect(refused).toBeGreaterThan(1000);
    expect(allowed).toBeGreaterThan(1000);
  }, 120_000);

  it("lets every door and window it passes be built on every shape", () => {
    const doors = buildingDoorPrefabs();
    const windows = buildingWindowPrefabs();
    for (const shape of SHAPES) {
      const plain = shape(20, 40);
      if (plain.roofRecipe === "pavilion") continue;
      for (const door of doors) {
        const record = { ...plain, door: { prefab: door.name, col: 1 } };
        if (validateBuildingRecord(record) || facadeFitError(record, door)) continue;
        expect(() => build([record]), JSON.stringify(record)).not.toThrow();
      }
      for (const window of windows) {
        const record = { ...plain, windows: { prefab: window.name } };
        if (validateBuildingRecord(record) || facadeFitError(record, undefined, window)) continue;
        expect(() => build([record]), JSON.stringify(record)).not.toThrow();
      }
    }
  }, 120_000);

  it("anchors a hall and its wing on their own rows", () => {
    const rows = buildingParts(timber(4, 20, "hall-and-wing-porch", 18)).map((p) => p.row);
    expect(rows).toEqual([18, 20, 20]);
  });
});

describe("flat blocks", () => {
  it("have the slits of a bunker in one row, and a row more for each four", () => {
    const window = { w: 2, h: 1 };
    const bunker = { width: 9, wallRows: 3, window, door: { col: 3, w: 2, h: 2 } };
    expect(blockWindowLayout(bunker)).toEqual([
      { col: 1, rowsUp: 1 },
      { col: 6, rowsUp: 1 },
    ]);
    const { door: _door, ...shut } = bunker;
    const rows = blockWindowLayout({ ...shut, wallRows: 12 }).map(({ rowsUp }) => rowsUp);
    expect([...new Set(rows)]).toEqual([2, 6, 10]);
  });

  it("keep every window on the wall and off the door", () => {
    for (let width = 3; width <= 14; width++) {
      for (let col = 0; col + 2 <= width; col++) {
        for (const w of [1, 2, 3]) {
          const door = { col, w: 2, h: 2 };
          const at = blockWindowLayout({ width, wallRows: 3, window: { w, h: 1 }, door });
          const taken = [door, ...at.map((one) => ({ ...one, w }))].flatMap((one) =>
            Array.from({ length: one.w }, (_, i) => one.col + i),
          );
          expect(new Set(taken).size, `${width} ${col} ${w}`).toBe(taken.length);
          expect(Math.min(...taken)).toBeGreaterThanOrEqual(0);
          expect(Math.max(...taken)).toBeLessThan(width);
        }
      }
    }
  });

  it("say what they can't be", () => {
    const cases: [Partial<BuildingRecord>, string][] = [
      [{ wallRows: 1 }, "2 to 12 rows"],
      [{ depth: 1 }, "2 to 16 tiles deep"],
      [{ roofFamily: "slate-mauve" }, "unknown flat roof"],
      [{ storefront: STOREFRONT_FAMILIES[0]!.id }, "no storefront"],
      [{ wallRows: 4, fireEscape: { col: 0 } }, "a floor above the street"],
    ];
    for (const [over, why] of cases) {
      expect(validateBuildingRecord(block(0, 0, over))).toContain(why);
    }
    expect(validateBuildingRecord(brick(0, 0, { wallRows: 3 }))).toContain("only a block");
    const low = block(0, 0, {
      wallRows: 2,
      door: { prefab: "X", col: 0 },
      windows: { prefab: "X" },
    });
    expect(facadeFitError(low, { w: 1, h: 3 })).toContain("the wall is 2");
    expect(facadeFitError(low, undefined, { w: 1, h: 3 })).toContain("the wall is 2");
  });
});

describe("buildingDoorways", () => {
  const doorPrefab = "DOOR_BOARD_BROWN";
  const w = PROPS[doorPrefab]!.w;
  const cabins = Object.values(TIMBER_RECIPES)
    .filter((recipe) => recipe.wallRows > 0)
    .map((recipe): BuildingRecord => ({
      kind: "timber",
      x: 20,
      y: 40,
      width: recipe.minWidth,
      depth: 1,
      roofRecipe: recipe.id,
      roofFamily: TIMBER_ROOF_FAMILIES[0]!.id,
      floors: [{ family: TIMBER_WALL_FAMILIES[0]!.id }],
      door: { prefab: doorPrefab, col: 0 },
    }));
  const houses = [
    brick(20, 40, { door: { prefab: doorPrefab, col: 1 } }),
    block(20, 40, {
      roofRecipe: "hipped",
      roofFamily: "cobalt",
      door: { prefab: doorPrefab, col: 1 },
    }),
  ];

  it.each([...cabins, ...houses].map((record) => [record.roofRecipe, record] as const))(
    "finds the open tiles in the front of a %s",
    (_name, record) => {
      const { door: _door, ...shut } = record;
      const room = shutTiles(build([record]).build());
      const walled = shutTiles(build([shut]).build());
      const tiles = buildingDoorways(record, { w, centres: true });
      expect(tiles.length).toBeGreaterThan(0);
      for (const { x, y } of tiles) {
        expect(room(x, y), `${x},${y}`).toBe(false);
        expect(walled(x, y), `${x},${y} walled`).toBe(true);
        // Somewhere to stand when you come out.
        expect(room(x, y + 1), `${x},${y + 1}`).toBe(false);
      }
    },
  );

  it("takes in both tiles of a door hung across the middle of an even cabin", () => {
    const cabin = { ...cabins[0]!, width: 6, door: { prefab: doorPrefab, col: 2 } };
    const [door] = buildingDoorways(cabin, { w, centres: true });
    expect(door).toMatchObject({ x: 22, w: 2 });
    const room = shutTiles(build([cabin]).build());
    const open = Array.from({ length: 6 }, (_, i) => !room(20 + i, door!.y));
    expect(open).toEqual([false, false, true, true, false, false]);
    // Off the middle the door stays on its own tile.
    const [side] = buildingDoorways(
      { ...cabin, door: { prefab: doorPrefab, col: 1 } },
      { w, centres: true },
    );
    expect(side).toMatchObject({ x: 21, w: 1 });
  });
});
