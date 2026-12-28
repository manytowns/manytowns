import { readdirSync, readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { allWater, waterFrames } from "../../../rpgjs/src/shared/water.ts";
import { PACK_LPCR_TERRAIN } from "../packs/lpc-revised.ts";

const folder = new URL("../../../assets/map-sheets/tilesets/", import.meta.url);
const name = readdirSync(folder).find((file) => file.startsWith("lpcr-terrain."))!;
const sheet = PNG.sync.read(readFileSync(new URL(name, folder)));
const TILE = 32;
/** Between tiles on the sheet, each one's edge is there twice. */
const STEP = TILE + 2;
const COLUMNS = Math.floor(sheet.width / STEP);

function pixels(tile: number): Uint8Array {
  const [left, top] = [(tile % COLUMNS) * STEP + 1, Math.floor(tile / COLUMNS) * STEP + 1];
  return Uint8Array.from({ length: TILE * TILE * 4 }, (_, i) => {
    const [x, y] = [Math.floor(i / 4) % TILE, Math.floor(i / 4 / TILE)];
    return sheet.data[((top + y) * sheet.width + left + x) * 4 + (i % 4)]!;
  });
}
const apart = (one: Uint8Array, other: Uint8Array) =>
  one.reduce((sum, value, i) => sum + Math.abs(value - other[i]!), 0) / one.length;

describe("moving water", () => {
  it("is on the sheet our maps lay their water from", () => {
    expect(waterFrames(PACK_LPCR_TERRAIN.pack.name, 27 * COLUMNS)).toHaveLength(4);
    expect(waterFrames("lpct-bricks", 27 * COLUMNS)).toBeUndefined();
    expect(waterFrames(PACK_LPCR_TERRAIN.pack.name, 5)).toBeUndefined();
  });

  it("goes round drawings of the same piece of ground", () => {
    expect(allWater.size).toBeGreaterThan(150);
    for (const [tile, frames] of allWater) {
      expect(frames[0]).toBe(tile);
      const first = pixels(tile);
      for (const frame of frames.slice(1)) {
        const other = pixels(frame);
        const label = `${tile} and ${frame}`;
        // No gap in the ground, no still picture, and nothing of another place.
        expect(
          other.every((value, i) => i % 4 !== 3 || value === 255),
          label,
        ).toBe(true);
        expect(apart(first, other), label).toBeGreaterThan(0);
        expect(apart(first, other), label).toBeLessThan(16);
      }
    }
  });
});
