import { describe, expect, it } from "vitest";
import { reachabilityErrors, spawnOnExitErrors } from "../src/validate.ts";
import { WORLD_TILE_PX } from "../src/tile-size.ts";
import type { TmjMap, TmjTileLayer } from "../src/tmj.ts";
import type { WamArea, WamFile } from "../src/wam.ts";

/**
 * Reachability lint: proves the flood-fill BITES — a validator that never
 * fails is worthless, so the load-bearing cases here are the SEALED ones. Pure
 * fixtures (minimal TmjMap/WamFile) so the collision grid, spawn, and areas are
 * controlled exactly; reachabilityErrors only reads layers[].{name,data} and
 * areas[].{x,y,width,height,properties.type}, so the casts are safe.
 */

const T = WORLD_TILE_PX; // areas are stored in world pixels

function layer(name: string, W: number, H: number, data: number[]): TmjTileLayer {
  return {
    type: "tilelayer",
    name,
    id: name === "collisions" ? 90 : 91,
    x: 0,
    y: 0,
    width: W,
    height: H,
    opacity: 1,
    visible: true,
    data,
  } as unknown as TmjTileLayer;
}

function map(W: number, H: number, opts: { collisions?: number[]; start?: number[] }): TmjMap {
  const layers: TmjTileLayer[] = [];
  if (opts.collisions) layers.push(layer("collisions", W, H, opts.collisions));
  if (opts.start) layers.push(layer("start", W, H, opts.start));
  return { width: W, height: H, layers } as unknown as TmjMap;
}

/** Collision grid: 1 at each (x,y) in `walls`, 0 elsewhere. */
function walls(W: number, H: number, cells: [number, number][]): number[] {
  const g = new Array(W * H).fill(0);
  for (const [x, y] of cells) g[y * W + x] = 1;
  return g;
}

/** Start layer with a single marker at (x,y). */
function spawn(W: number, H: number, x: number, y: number): number[] {
  return spawns(W, H, [[x, y]]);
}

/** Start layer with markers at every listed cell. */
function spawns(W: number, H: number, cells: [number, number][]): number[] {
  const g = new Array(W * H).fill(0);
  for (const [x, y] of cells) g[y * W + x] = 1;
  return g;
}

function area(name: string, tx: number, ty: number, tw: number, th: number, type: string): WamArea {
  return {
    id: name,
    name,
    x: tx * T,
    y: ty * T,
    width: tw * T,
    height: th * T,
    visible: true,
    properties: [{ id: name + type, type }],
  };
}

const wam = (areas: WamArea[]): WamFile => ({ areas }) as unknown as WamFile;

describe("reachability lint", () => {
  it("passes when the exit is reachable on an open floor", () => {
    const m = map(5, 5, {
      collisions: new Array(25).fill(0),
      start: spawn(5, 5, 1, 1),
    });
    const w = wam([area("door", 3, 3, 1, 1, "exit")]);
    expect(reachabilityErrors(m, w)).toEqual([]);
  });

  it("passes with no collisions layer (fully open map)", () => {
    const m = map(5, 5, { start: spawn(5, 5, 0, 0) });
    const w = wam([area("door", 4, 4, 1, 1, "exit")]);
    expect(reachabilityErrors(m, w)).toEqual([]);
  });

  it("BITES when a wall seals the spawn from the exit", () => {
    // 5x3, full collision column at x=2 splits the map; spawn left, exit right.
    const m = map(5, 3, {
      collisions: walls(5, 3, [
        [2, 0],
        [2, 1],
        [2, 2],
      ]),
      start: spawn(5, 3, 0, 1),
    });
    const w = wam([area("east-door", 4, 1, 1, 1, "exit")]);
    const errs = reachabilityErrors(m, w);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/exit area "east-door" is unreachable/);
  });

  it("BITES when only one of multiple start markers can reach the exit", () => {
    // The west start reaches the door, but the full-height wall strands the
    // east start. A union-seeded flood incorrectly passed this arrangement.
    const m = map(5, 3, {
      collisions: walls(5, 3, [
        [2, 0],
        [2, 1],
        [2, 2],
      ]),
      start: spawns(5, 3, [
        [0, 0],
        [4, 0],
      ]),
    });
    const w = wam([area("west-door", 0, 2, 1, 1, "exit")]);

    const errs = reachabilityErrors(m, w);

    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/exit area "west-door" is unreachable/);
    expect(errs[0]).toMatch(/start marker \(4,0\)/);
  });

  it("BITES when only one of multiple WAM start areas can reach the exit", () => {
    const m = map(5, 3, {
      collisions: walls(5, 3, [
        [2, 0],
        [2, 1],
        [2, 2],
      ]),
    });
    const w = wam([
      area("west-spawn", 0, 0, 1, 1, "start"),
      area("east-spawn", 4, 0, 1, 1, "start"),
      area("west-door", 0, 2, 1, 1, "exit"),
    ]);

    const errs = reachabilityErrors(m, w);

    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/exit area "west-door" is unreachable/);
    expect(errs[0]).toMatch(/start area "east-spawn"/);
  });

  it("BITES on an interactive zone walled off from spawn", () => {
    const m = map(5, 3, {
      collisions: walls(5, 3, [
        [2, 0],
        [2, 1],
        [2, 2],
      ]),
      start: spawn(5, 3, 0, 1),
    });
    const w = wam([area("terminal", 4, 1, 1, 1, "openWebsite")]);
    const errs = reachabilityErrors(m, w);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/interactive area "terminal" is unreachable/);
  });

  it("BITES when an exit sits entirely on collision", () => {
    const m = map(5, 5, {
      collisions: walls(5, 5, [[3, 3]]),
      start: spawn(5, 5, 1, 1),
    });
    const w = wam([area("door", 3, 3, 1, 1, "exit")]);
    const errs = reachabilityErrors(m, w);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/entirely on collision/);
  });

  it("BITES when the spawn cell itself is inside collision", () => {
    // marker at (1,1) collided AND its south foot cell (1,2) collided.
    const m = map(5, 5, {
      collisions: walls(5, 5, [
        [1, 1],
        [1, 2],
      ]),
      start: spawn(5, 5, 1, 1),
    });
    const w = wam([area("door", 3, 3, 1, 1, "exit")]);
    const errs = reachabilityErrors(m, w);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/spawns trapped in a wall/);
  });

  it("does NOT flag ambient areas (focusable/silent) that are walled off", () => {
    // a focusable camera zone behind the wall must not fail the build.
    const m = map(5, 3, {
      collisions: walls(5, 3, [
        [2, 0],
        [2, 1],
        [2, 2],
      ]),
      start: spawn(5, 3, 0, 1),
    });
    const w = wam([area("east-door", 4, 1, 1, 1, "exit"), area("vista", 4, 0, 1, 1, "focusable")]);
    const errs = reachabilityErrors(m, w);
    // only the exit fails; the focusable zone is not a walk-to target
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/east-door/);
  });
});

describe("spawn-on-exit guard", () => {
  it("passes when the spawn is clear of every exit", () => {
    const m = map(5, 5, { start: spawn(5, 5, 0, 0) });
    const w = wam([area("door", 4, 4, 1, 1, "exit")]);
    expect(spawnOnExitErrors(m, w)).toEqual([]);
  });

  it("BITES when a start-layer marker sits on an exit", () => {
    const m = map(5, 5, { start: spawn(5, 5, 2, 2) });
    const w = wam([area("trap", 2, 2, 1, 1, "exit")]);
    expect(spawnOnExitErrors(m, w)).toHaveLength(1);
  });

  it("BITES when the avatar's FEET (one south) land on an exit", () => {
    const m = map(5, 5, { start: spawn(5, 5, 2, 1) });
    const w = wam([area("trap", 2, 2, 1, 1, "exit")]);
    const errs = spawnOnExitErrors(m, w);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/feet \(2,2\)/);
  });

  it("BITES on a WAM START AREA over an exit (the coverage gap it closes)", () => {
    // no start tile layer — spawn is a WAM start area; must still be guarded.
    const m = map(5, 5, {});
    const w = wam([area("spawn-zone", 2, 2, 1, 1, "start"), area("trap", 2, 2, 1, 1, "exit")]);
    expect(spawnOnExitErrors(m, w)).toHaveLength(1);
  });
});
