import { describe, expect, it } from "vitest";
import { resolveCornerTerrain } from "../src/autotile.ts";
import {
  importedColors,
  LPC_IMPORTED_PACKS,
  PACK_LPCT_MOUNTAINS,
  PACK_LPCT_ROOFS,
} from "../packs/lpc-imported.ts";

/** Committed-data smoke: the converter-unlocked packs stay resolvable
 * without assets (regenerating the import can't silently break painting). */

describe("LPC imported packs (converter-unlocked)", () => {
  it("every pack has integer geometry and non-empty 8-slot wangsets", () => {
    for (const p of LPC_IMPORTED_PACKS) {
      expect(Number.isInteger(p.source.rows), p.pack.name).toBe(true);
      expect(p.pack.tileCount).toBe(p.pack.columns * p.source.rows);
      expect(p.pack.wangSets.length, p.pack.name).toBeGreaterThan(0);
      for (const s of p.pack.wangSets) {
        expect(s.tiles.length).toBeGreaterThan(0);
        for (const t of s.tiles) expect(t.wangId).toHaveLength(8);
      }
    }
  });

  it("mountains: an organic cracked-earth cliff blob resolves (with the all-none sentinel)", () => {
    const set = PACK_LPCT_MOUNTAINS.pack.wangSets.find((s) => s.name === "Terrains (legacy)")!;
    const c = importedColors(PACK_LPCT_MOUNTAINS, "Terrains (legacy)")["Cliff_Earth_Cracked"]!;
    const grid = Array.from({ length: 6 }, () => new Array<number>(7).fill(0));
    for (let y = 1; y <= 4; y++)
      for (let x = 1; x <= 5; x++) if (!(y === 1 && x === 1)) grid[y]![x] = c; // notched blob
    const ids = resolveCornerTerrain(grid, set, 6, 5);
    expect(ids.filter((i) => i === -1).length).toBeGreaterThan(0); // outside
    expect(ids.filter((i) => i >= 0).length).toBeGreaterThan(10); // painted
  });

  it("roofs: a Zelda gable family resolves an L-shape", () => {
    const set = PACK_LPCT_ROOFS.pack.wangSets.find((s) => s.name === "Terrains (legacy)")!;
    const c = importedColors(PACK_LPCT_ROOFS, "Terrains (legacy)")["Roof_Zelda_Brown"]!;
    const grid = Array.from({ length: 6 }, () => new Array<number>(8).fill(0));
    for (let x = 1; x <= 6; x++) grid[1]![x] = c;
    for (let x = 1; x <= 6; x++) grid[2]![x] = c;
    for (let x = 1; x <= 3; x++) grid[3]![x] = c;
    for (let x = 1; x <= 3; x++) grid[4]![x] = c;
    expect(() => resolveCornerTerrain(grid, set, 7, 5)).not.toThrow();
  });
});
