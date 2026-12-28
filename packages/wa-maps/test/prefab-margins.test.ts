import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { PROP_PREFAB_SHEETS } from "../packs/prop-prefabs.generated.ts";
import { REPO_ROOT } from "../src/env.ts";

/**
 * Extent lint (L1, made mechanical after the hub-v2 visual review): a prefab
 * rect whose edge rows/columns are transparent produces invisible collision
 * walls and phantom occlusion. Every prefab on the composed prop atlases must
 * have opaque content touching all four edge TILES of its rect. A failure on
 * the real atlases means the PNGs and the generated geometry drifted apart.
 *
 * The real-atlas pass SKIPS when assets/ is absent (CI runs asset-free) — so a
 * synthetic in-memory atlas below exercises the SAME check unconditionally
 * (the lint was vacuous in CI without a committed asset).
 */

const T = 32;

/** Opaque-pixel fraction of tile (p.x+tx, p.y+ty) on the atlas. */
function tileFrac(png: PNG, p: { x: number; y: number }, tx: number, ty: number): number {
  let hit = 0;
  for (let y = 0; y < T; y++)
    for (let x = 0; x < T; x++) {
      const idx = (((p.y + ty) * T + y) * png.width + (p.x + tx) * T + x) << 2;
      if (png.data[idx + 3]! > 30) hit++;
    }
  return hit / (T * T);
}

/** Prefabs whose rect does NOT have opaque content on all four edge tiles. */
function edgeOffenders(
  png: PNG,
  prefabs: Record<string, { x: number; y: number; w: number; h: number }>,
): string[] {
  const offenders: string[] = [];
  for (const [name, p] of Object.entries(prefabs)) {
    const cols = Array.from({ length: p.w }, (_, i) => i);
    const rows = Array.from({ length: p.h }, (_, i) => i);
    const edges = [
      rows.some((ty) => tileFrac(png, p, 0, ty) > 0), // left column
      rows.some((ty) => tileFrac(png, p, p.w - 1, ty) > 0), // right column
      cols.some((tx) => tileFrac(png, p, tx, 0) > 0), // top row
      cols.some((tx) => tileFrac(png, p, tx, p.h - 1) > 0), // bottom row
    ];
    if (!edges.every(Boolean)) offenders.push(name);
  }
  return offenders;
}

/**
 * A repair that takes a second thing out of a cut may leave the tiles above the first one empty,
 * as the block keeps its size. That is harmless where those tiles stop nobody.
 */
const REPAIRED = new Set(
  Object.keys(
    JSON.parse(readFileSync(new URL("../markup/prop-repairs.json", import.meta.url), "utf8"))
      .repairs,
  ),
);

type Placed = { x: number; y: number; w: number; h: number; footprintRows: number };

function withoutEmptyTop(png: PNG, name: string, p: Placed): Placed {
  if (!REPAIRED.has(name)) return p;
  const isEmpty = (ty: number) =>
    Array.from({ length: p.w }, (_, tx) => tileFrac(png, p, tx, ty)).every((frac) => frac === 0);
  let empty = 0;
  while (empty < p.h - p.footprintRows && isEmpty(empty)) empty += 1;
  return { ...p, y: p.y + empty, h: p.h - empty };
}

describe("prop prefab margins (composed atlases)", () => {
  for (const [sheet, data] of Object.entries(PROP_PREFAB_SHEETS)) {
    const image = join(REPO_ROOT, "assets", data.image);
    it(`${sheet}: every prefab touches its rect edges`, () => {
      if (!existsSync(image)) return; // asset-free environment
      const png = PNG.sync.read(readFileSync(image));
      const prefabs = Object.fromEntries(
        Object.entries(data.prefabs).map(([name, p]) => [name, withoutEmptyTop(png, name, p)]),
      );
      expect(edgeOffenders(png, prefabs)).toEqual([]);
    });
  }
});

describe("prop prefab margin check (synthetic — always runs)", () => {
  // 3 tiles wide: col 0 fully opaque, col 1 transparent, col 2 opaque.
  const atlas = new PNG({ width: 3 * T, height: T });
  for (let y = 0; y < T; y++)
    for (let x = 0; x < 3 * T; x++) {
      const i = (y * atlas.width + x) << 2;
      const tileCol = Math.floor(x / T);
      const opaque = tileCol !== 1; // col 1 is the transparent one
      atlas.data[i] = 120;
      atlas.data[i + 1] = 120;
      atlas.data[i + 2] = 120;
      atlas.data[i + 3] = opaque ? 255 : 0;
    }

  it("passes a prefab whose every edge tile has opaque content", () => {
    expect(edgeOffenders(atlas, { GOOD: { x: 0, y: 0, w: 1, h: 1 } })).toEqual([]);
  });

  it("flags a prefab with a fully transparent edge column", () => {
    // BAD spans tile cols 1(transparent)+2(opaque): its LEFT edge is empty
    expect(edgeOffenders(atlas, { BAD: { x: 1, y: 0, w: 2, h: 1 } })).toEqual(["BAD"]);
  });
});
