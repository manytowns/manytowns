import { describe, expect, it } from "vitest";
import {
  SPEAKER_POINTS,
  WORLD,
  canStand,
  doorOccupied,
  findPath,
  hearSource,
  hearWind,
  moveTowards,
  nearDoor,
  roomSide,
  type Point,
} from "../src/routes/about-voice-world.ts";
const trace = (start: Point, path: Point[], closed: boolean) => {
  let at = start;
  for (const target of path) {
    for (let step = 0; step < 500 && Math.hypot(target.x - at.x, target.y - at.y) > 0.01; step++) {
      const next = moveTowards(at, target, 3, closed);
      expect(canStand(next, closed)).toBe(true);
      expect(Math.hypot(next.x - at.x, next.y - at.y)).toBeGreaterThan(0);
      at = next;
    }
    expect(at.x).toBeCloseTo(target.x);
    expect(at.y).toBeCloseTo(target.y);
  }
  return at;
};
describe("the walkable voice scene", () => {
  it("keeps walls and furniture solid while spawn and both listening positions stay clear", () => {
    for (const at of [WORLD.spawn, WORLD.listenPoints.hall, WORLD.listenPoints.courtyard])
      expect(canStand(at, true)).toBe(true);
    for (const at of [
      { x: 16, y: 160 },
      { x: 328, y: 176 },
      { x: 176, y: 196 },
      { x: 160, y: 246 },
      WORLD.fire.at,
      { x: 570, y: 96 },
      ...Object.values(SPEAKER_POINTS),
    ])
      expect(canStand(at, false)).toBe(false);
    expect(canStand(WORLD.door.at, false)).toBe(true);
    expect(canStand(WORLD.door.at, true)).toBe(false);
    expect(doorOccupied(WORLD.door.at)).toBe(true);
  });
  it("routes around benches, chairs and tables without cutting their corners", () => {
    for (const target of [
      { x: 144, y: 144 },
      { x: 240, y: 224 },
      { x: 288, y: 144 },
    ]) {
      const path = findPath(WORLD.spawn, target, true);
      expect(path.length).toBeGreaterThan(1);
      expect(trace(WORLD.spawn, path, true)).toEqual(target);
    }
  });
  it("takes a cross-room destination to the closed door on the current side", () => {
    const inside = trace(WORLD.spawn, findPath(WORLD.spawn, { x: 400, y: 144 }, true), true);
    expect(inside).toEqual(WORLD.listenPoints.hall);
    expect(nearDoor(inside)).toBe(true);
    const outside = { x: 400, y: 288 };
    expect(trace(outside, findPath(outside, WORLD.spawn, true), true)).toEqual(
      WORLD.listenPoints.courtyard,
    );
  });
  it("crosses only the open passage and cannot tunnel through the closed leaf", () => {
    const target = { x: 400, y: 144 };
    expect(trace(WORLD.spawn, findPath(WORLD.spawn, target, false), false)).toEqual(target);
    const stopped = moveTowards(WORLD.spawn, { x: 400, y: 288 }, 1000, true);
    expect(roomSide(stopped)).toBe("hall");
    expect(canStand(stopped, true)).toBe(true);
    expect(doorOccupied(stopped)).toBe(false);
  });
  it("ends unreachable and furniture-covered destinations on reachable floor", () => {
    for (const target of [
      { x: -100, y: -100 },
      { x: 176, y: 196 },
    ]) {
      const at = trace(WORLD.spawn, findPath(WORLD.spawn, target, false), false);
      expect(canStand(at, false)).toBe(true);
      expect(at).not.toEqual(target);
    }
    expect(findPath(WORLD.spawn, { x: NaN, y: 0 }, false)).toEqual([]);
  });
  it("connects exact destinations and keyboard positions between navigation grid lines", () => {
    for (const closed of [false, true]) {
      for (const target of [
        { x: 205, y: 141 },
        { x: 262, y: 218 },
      ]) {
        expect(trace(WORLD.spawn, findPath(WORLD.spawn, target, closed), closed)).toEqual(target);
      }
    }
    // Between the tree and the friend, where no line of the grid runs.
    const start = { x: 400, y: 288 };
    const gap = moveTowards({ x: 610, y: 186 }, { x: 570, y: 186 }, 40, true);
    expect(gap).toEqual({ x: 570, y: 186 });
    expect(trace(gap, findPath(gap, start, true), true)).toEqual(start);
    expect(trace(start, findPath(start, gap, true), true)).toEqual(gap);
  });
  it("leaves no pocket of open floor that can't be walked to", () => {
    for (let y = 0; y <= WORLD.height; y += 16)
      for (let x = 0; x <= WORLD.width; x += 16) {
        if (!canStand({ x, y }, false)) continue;
        const path = findPath(WORLD.spawn, { x, y }, false);
        if (x !== WORLD.spawn.x || y !== WORLD.spawn.y) expect(path.at(-1)).toEqual({ x, y });
      }
  });
  it("changes direction and distance with the listener's two-dimensional position", () => {
    const speaker = SPEAKER_POINTS.hall;
    expect(hearSource({ x: 96, y: 224 }, speaker, true, false).pan).toBeGreaterThan(0);
    expect(hearSource({ x: 240, y: 224 }, speaker, true, false).pan).toBeLessThan(0);
    expect(hearSource({ x: 144, y: 144 }, speaker, true, false).gain).toBeGreaterThan(
      hearSource({ x: 288, y: 320 }, speaker, true, false).gain,
    );
  });
  it("muffles across a closed door and improves listening without changing same-side voices", () => {
    for (const [listener, other, own] of [
      [WORLD.listenPoints.hall, SPEAKER_POINTS.reader, SPEAKER_POINTS.hall],
      [WORLD.listenPoints.courtyard, SPEAKER_POINTS.hall, SPEAKER_POINTS.reader],
    ] as const) {
      const open = hearSource(listener, other, false, false);
      const closed = hearSource(listener, other, true, false);
      const listening = hearSource(listener, other, true, true);
      expect(open.gain).toBeGreaterThan(listening.gain);
      expect(listening.gain).toBeGreaterThan(closed.gain);
      expect(listening.cutoff).toBeGreaterThan(closed.cutoff);
      expect(hearSource(listener, own, false, false)).toEqual(
        hearSource(listener, own, true, true),
      );
    }
  });
  it("keeps outdoor wind diffuse and holds it back indoors", () => {
    const outside = hearWind({ x: 400, y: 288 }, true, false, 0.04);
    expect(outside).toEqual(hearWind({ x: 600, y: 336 }, true, false, 0.04));
    expect(outside.pan).toBe(0);
    const shut = hearWind(WORLD.listenPoints.hall, true, false, 0.04);
    const open = hearWind(WORLD.listenPoints.hall, false, false, 0.04);
    expect(shut.gain).toBeLessThan(open.gain);
    expect(shut.cutoff).toBeLessThan(open.cutoff);
    expect(open.gain).toBeLessThanOrEqual(outside.gain);
  });
});
