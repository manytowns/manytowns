import type { WangSetDef } from "./pack.ts";

/**
 * Wang-set resolution — the job Tiled's terrain brush does at paint time.
 * Map files store only final GIDs, so the generator resolves autotiling itself.
 * Wang id order per the TMX spec:
 * [top, top-right, right, bottom-right, bottom, bottom-left, left, top-left].
 */

export class WangLookup {
  private byKey = new Map<string, number[]>();
  constructor(readonly set: WangSetDef) {
    for (const tile of set.tiles) {
      const key = tile.wangId.join(",");
      const list = this.byKey.get(key) ?? [];
      list.push(tile.tileId);
      this.byKey.set(key, list);
    }
  }

  /**
   * Resolve a wangid to a tile id; deterministic among variants via (x,y) hash.
   * `fallback` mirrors Tiled's terrain brush: when no tile carries the exact
   * combination (bluecarrot16's LPC walls annotate straight runs + outer corners
   * but NOT inner corners), pick the annotated tile whose CORNERS best match
   * instead of failing. Off by default — a missing combo in a fully-annotated
   * terrain/building set is a real bug that should still throw.
   */
  resolve(wangId: number[], x: number, y: number, fallback = false): number {
    const candidates = this.byKey.get(wangId.join(","));
    if (candidates && candidates.length)
      return candidates[cellHash(x, y) % candidates.length]!;
    if (!fallback)
      throw new Error(
        `Wang set "${this.set.name}" has no tile for wangid [${wangId.join(",")}] ` +
          `at cell (${x},${y}) — annotate the pack manifest for this combination.`,
      );
    // Closest match: maximize matching corner slots (1,3,5,7 per the TMX order),
    // tie-broken by how many colors are shared, then hashed for determinism.
    const corners = [1, 3, 5, 7];
    let best: number[] = [];
    let bestScore = -1;
    for (const tile of this.set.tiles) {
      let score = 0;
      for (const i of corners) if (tile.wangId[i] === wangId[i]) score += 2;
      // prefer a candidate that at least USES the requested nonzero colors
      const want = new Set(corners.map((i) => wangId[i]!).filter(Boolean));
      for (const i of corners) if (want.has(tile.wangId[i]!)) score += 1;
      if (score > bestScore) {
        bestScore = score;
        best = [tile.tileId];
      } else if (score === bestScore) best.push(tile.tileId);
    }
    if (!best.length)
      throw new Error(
        `Wang set "${this.set.name}" is empty — cannot fall back`,
      );
    return best[cellHash(x, y) % best.length]!;
  }
}

/**
 * Corner-terrain resolution (grass/dirt style transitions).
 * cornerGrid is the DUAL grid: (height+1) rows x (width+1) cols of 1-based
 * color indices. Cell (x,y)'s corners are cornerGrid[y][x] (top-left),
 * [y][x+1] (top-right), [y+1][x+1] (bottom-right), [y+1][x] (bottom-left).
 * Returns a width*height row-major array of LOCAL tile ids; cells whose
 * four corners are all 0/none return -1 (nothing to paint — callers skip),
 * matching resolveEdgePaths' absent-cell sentinel.
 */
export function resolveCornerTerrain(
  cornerGrid: number[][],
  set: WangSetDef,
  width: number,
  height: number,
  fallback = false,
): number[] {
  if (set.type !== "corner")
    throw new Error(`Wang set "${set.name}" is not a corner set`);
  if (cornerGrid.length !== height + 1) {
    throw new Error(
      `cornerGrid must have height+1 (${height + 1}) rows, got ${cornerGrid.length}`,
    );
  }
  const lookup = new WangLookup(set);
  const out = new Array<number>(width * height);
  for (let y = 0; y < height; y++) {
    const top = cornerGrid[y]!;
    const bottom = cornerGrid[y + 1]!;
    if (top.length !== width + 1 || bottom.length !== width + 1) {
      throw new Error(
        `cornerGrid row ${y} must have width+1 (${width + 1}) entries`,
      );
    }
    for (let x = 0; x < width; x++) {
      if (
        top[x] === 0 &&
        top[x + 1] === 0 &&
        bottom[x] === 0 &&
        bottom[x + 1] === 0
      ) {
        out[y * width + x] = -1; // all-none: nothing to paint
        continue;
      }
      const wangId = [
        0,
        top[x + 1]!,
        0,
        bottom[x + 1]!,
        0,
        bottom[x]!,
        0,
        top[x]!,
      ];
      out[y * width + x] = lookup.resolve(wangId, x, y, fallback);
    }
  }
  return out;
}

/**
 * Edge-set resolution (roads/fences/walls). presence is a height x width
 * boolean grid; a cell's edge gets the color when its neighbor in that
 * direction is also present (map borders count as absent). Returns local tile
 * ids for present cells, -1 for absent cells.
 */
export function resolveEdgePaths(
  presence: boolean[][],
  set: WangSetDef,
  width: number,
  height: number,
  color = 1,
): number[] {
  if (set.type !== "edge")
    throw new Error(`Wang set "${set.name}" is not an edge set`);
  const lookup = new WangLookup(set);
  const at = (x: number, y: number) =>
    x >= 0 && x < width && y >= 0 && y < height
      ? (presence[y]![x] ?? false)
      : false;
  const out = new Array<number>(width * height).fill(-1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!at(x, y)) continue;
      const wangId = [
        at(x, y - 1) ? color : 0,
        0,
        at(x + 1, y) ? color : 0,
        0,
        at(x, y + 1) ? color : 0,
        0,
        at(x - 1, y) ? color : 0,
        0,
      ];
      out[y * width + x] = lookup.resolve(wangId, x, y);
    }
  }
  return out;
}

/**
 * Ground that fills whole tiles: each of them looks at its eight neighbors. A diagonal one counts
 * only where the two between are there too, which leaves 47 tiles to draw. Ground at the border of
 * the map goes on beyond it. Returns local tile ids, and -1 where there is none.
 */
export function resolveWholeTiles(
  presence: readonly (readonly boolean[])[],
  set: WangSetDef,
  width: number,
  height: number,
): number[] {
  if (set.type !== "mixed") throw new Error(`Wang set "${set.name}" is not a mixed set`);
  const lookup = new WangLookup(set);
  const within = (at: number, size: number) => Math.max(0, Math.min(size - 1, at));
  const out = new Array<number>(width * height).fill(-1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const has = (dx: number, dy: number) =>
        presence[within(y + dy, height)]![within(x + dx, width)]!;
      if (!has(0, 0)) continue;
      const [top, right, bottom, left] = [has(0, -1), has(1, 0), has(0, 1), has(-1, 0)];
      const around = [
        top,
        top && right && has(1, -1),
        right,
        right && bottom && has(1, 1),
        bottom,
        bottom && left && has(-1, 1),
        left,
        left && top && has(-1, -1),
      ];
      out[y * width + x] = lookup.resolve(around.map(Number), x, y);
    }
  }
  return out;
}

/** Deterministic per-cell hash so variant picks are stable across builds. */
export function cellHash(x: number, y: number): number {
  let h = (x * 0x1f1f1f1f) ^ (y + 0x9e3779b9);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 13), 0x45d9f3b);
  return (h ^ (h >>> 16)) >>> 0;
}
