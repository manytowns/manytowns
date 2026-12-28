import { describe, expect, it } from "vitest";
import { resolveCornerTerrain, WangLookup } from "../src/autotile.ts";
import {
  LPCR_TERRAIN_COLOR,
  PACK_LPCR_BUILDINGS,
  PACK_LPCR_TERRAIN,
} from "../packs/lpc-revised.ts";
import { RoomBuilder } from "../src/builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import type { TmjMap, TmjTileLayer } from "../src/tmj.ts";

/**
 * The imported LPC Revised wang data is committed (lpc-revised.generated.ts),
 * so these run WITHOUT assets — the resolver smoke test is the guarantee
 * that re-importing upstream tsx changes can't silently break painting.
 */

describe("LPC Revised imported packs", () => {
  it("terrain pack exposes the seasonal corner set with 12 colors", () => {
    const set = PACK_LPCR_TERRAIN.pack.wangSets.find((s) => s.name === "Summer Terrain")!;
    expect(set.type).toBe("corner");
    expect(set.colors).toHaveLength(12);
    expect(LPCR_TERRAIN_COLOR["Grass"]).toBe(1);
    expect(LPCR_TERRAIN_COLOR["Mountain"]).toBe(10);
  });

  it("buildings pack carries the mixed-set projections", () => {
    const names = PACK_LPCR_BUILDINGS.pack.wangSets.map((s) => s.name);
    expect(names).toContain("Brick Walls");
    expect(names).toContain("Flat Roofs (corners)");
    expect(names).toContain("Flat Roofs (edges)");
  });

  it("resolves a grass blob over dirt through the imported annotations", () => {
    const set = PACK_LPCR_TERRAIN.pack.wangSets.find((s) => s.name === "Summer Terrain")!;
    const g = LPCR_TERRAIN_COLOR["Grass"]!;
    const d = LPCR_TERRAIN_COLOR["Dirt"]!;
    // 4x4 map, 5x5 corner grid: dirt field, 2x2 grass vertex blob (no
    // diagonal contacts — the set ships none, per the LPC convention)
    const grid = Array.from({ length: 5 }, () => new Array<number>(5).fill(d));
    grid[1]![1] = g;
    grid[1]![2] = g;
    grid[2]![1] = g;
    grid[2]![2] = g;
    const ids = resolveCornerTerrain(grid, set, 4, 4);
    expect(ids).toHaveLength(16);
    expect(new Set(ids).size).toBeGreaterThan(4); // rims + fills, not one tile
  });

  it("resolves a representative Mountain interior on a transparent overlay", () => {
    const set = PACK_LPCR_TERRAIN.pack.wangSets.find((s) => s.name === "Summer Terrain")!;
    const mountain = LPCR_TERRAIN_COLOR["Mountain"]!;
    const grid = Array.from({ length: 5 }, () => new Array<number>(5).fill(0));
    for (let y = 1; y <= 3; y += 1) {
      for (let x = 1; x <= 3; x += 1) grid[y]![x] = mountain;
    }

    const ids = resolveCornerTerrain(grid, set, 4, 4);
    const fullMountain = new WangLookup(set).resolve(
      [0, mountain, 0, mountain, 0, mountain, 0, mountain],
      1,
      1,
    );

    expect(ids[1 * 4 + 1]).toBe(fullMountain);
    expect(ids.every((localId) => localId >= 0)).toBe(true);
  });
});

describe("paintCornerTerrain rect option", () => {
  const layerByName = (map: TmjMap, name: string): TmjTileLayer =>
    map.layers.find((l): l is TmjTileLayer => l.type === "tilelayer" && l.name === name)!;

  it("writes only inside the rect", () => {
    const room = new RoomBuilder(8, 8);
    room.registerPack(SYNTHETIC_PACK);
    room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
    const ground = room.layer("ground");
    const grid = Array.from({ length: 9 }, () => new Array<number>(9).fill(2));
    room.paintCornerTerrain(ground, SYNTHETIC_PACK.name, "ground", grid, {
      rect: { x: 2, y: 2, w: 3, h: 3 },
    });
    const map = room.build();
    const g = layerByName(map, "ground");
    expect(g.data[2 * 8 + 2]).not.toBe(0); // inside
    expect(g.data[0]).toBe(0); // outside untouched
    expect(g.data[6 * 8 + 6]).toBe(0); // outside untouched
  });
});
