/** The public example's floor and sound paths, in native picture pixels. */
import { findWay, type Cell } from "../../../../rpgjs/src/world/paths.ts";
import {
  NO_DOOR,
  pathTo,
  spreadFrom,
  type SoundMap,
} from "../../../../rpgjs/src/shared/sound-paths.ts";
import {
  hear,
  listenedAt,
  WOODEN_DOOR,
  CLEAR_CUTOFF_HZ,
  type MuffledMix,
  type SpatialMixConfig,
} from "../../../../rpgjs/src/shared/spatial-audio.ts";

export interface Point {
  x: number;
  y: number;
}
export interface Rect extends Point {
  width: number;
  height: number;
}
export const WORLD = {
  width: 640,
  height: 384,
  spawn: { x: 128, y: 288 },
  door: { at: { x: 328, y: 288 }, opening: { x: 323, y: 240, width: 11, height: 80 } },
  listenPoints: { hall: { x: 304, y: 288 }, courtyard: { x: 352, y: 288 } },
  fire: { at: { x: 64, y: 120 } },
} as const;
const CELL = 16,
  RADIUS = 10;
const FLOORS: readonly Rect[] = [
  { x: 32, y: 96, width: 288, height: 256 },
  { x: 320, y: 256, width: 32, height: 64 },
  { x: 352, y: 32, width: 288, height: 320 },
];
/** Tall objects use visible bounds because they are baked into the picture. */
export const OBSTACLES: readonly Rect[] = [
  { x: 48, y: 96, width: 32, height: 32 },
  { x: 128, y: 172, width: 64, height: 36 },
  { x: 101, y: 160, width: 22, height: 32 },
  { x: 213, y: 160, width: 22, height: 32 },
  { x: 128, y: 228, width: 64, height: 28 },
  { x: 448, y: 228, width: 64, height: 28 },
  { x: 461, y: 4, width: 165, height: 188 },
  { x: 579, y: 264, width: 25, height: 56 },
  ...[
    { x: 160, y: 137 },
    { x: 96, y: 207 },
    { x: 224, y: 207 },
    { x: 480, y: 188 },
    { x: 528, y: 222 },
  ].map(({ x, y }) => ({ x: x - 12, y: y - 10, width: 24, height: 16 })),
];
const inRect = (p: Point, r: Rect) =>
  p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const rectDistance = (p: Point, r: Rect) =>
  Math.hypot(
    Math.max(r.x - p.x, 0, p.x - r.x - r.width),
    Math.max(r.y - p.y, 0, p.y - r.y - r.height),
  );
const touches = (p: Point, r: Rect) => rectDistance(p, r) < RADIUS;
export const roomSide = (p: Point): "hall" | "courtyard" =>
  p.x < WORLD.door.at.x ? "hall" : "courtyard";
export const doorOccupied = (p: Point): boolean => touches(p, WORLD.door.opening);
export const nearDoor = (p: Point): boolean =>
  !doorOccupied(p) && Math.abs(p.x - WORLD.door.at.x) <= 48 && p.y >= 256 && p.y <= 320;
const FOOT = [
  [-RADIUS, -RADIUS],
  [RADIUS, -RADIUS],
  [-RADIUS, RADIUS],
  [RADIUS, RADIUS],
  [0, 0],
] as const;
export function canStand(p: Point, doorClosed: boolean): boolean {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  for (const [dx, dy] of FOOT) {
    if (!FLOORS.some((r) => inRect({ x: p.x + dx, y: p.y + dy }, r))) return false;
  }
  return !OBSTACLES.some((r) => touches(p, r)) && (!doorClosed || !doorOccupied(p));
}

const grids = new Map<boolean, number[][]>();
const gridFor = (closed: boolean) => {
  let grid = grids.get(closed);
  if (!grid) {
    grid = Array.from({ length: WORLD.height / CELL + 1 }, (_, y) =>
      Array.from({ length: WORLD.width / CELL + 1 }, (_, x) =>
        canStand({ x: x * CELL, y: y * CELL }, closed) ? 0 : 1,
      ),
    );
    grids.set(closed, grid);
  }
  return grid;
};
/** The interval of a segment inside an axis-aligned rectangle, including its edges. */
function insideInterval(from: Point, to: Point, rect: Rect): [number, number] | undefined {
  let low = 0,
    high = 1;
  for (const [axis, size] of [
    ["x", "width"],
    ["y", "height"],
  ] as const) {
    const delta = to[axis] - from[axis],
      min = rect[axis],
      max = min + rect[size];
    if (Math.abs(delta) < 1e-12) {
      if (from[axis] < min || from[axis] > max) return;
    } else {
      const a = (min - from[axis]) / delta,
        b = (max - from[axis]) / delta;
      low = Math.max(low, Math.min(a, b));
      high = Math.min(high, Math.max(a, b));
      if (low > high) return;
    }
  }
  return [low, high];
}
function segmentDistance(point: Point, from: Point, to: Point): number {
  const dx = to.x - from.x,
    dy = to.y - from.y,
    length = dx * dx + dy * dy;
  const t = length
    ? Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / length))
    : 0;
  return distance(point, { x: from.x + t * dx, y: from.y + t * dy });
}
function straightWay(from: Point, to: Point, closed: boolean): boolean {
  // Cover every part of each footprint corner's segment with floor. Sampling can
  // miss a brief collision on a rounded furniture corner beside a tangent target.
  for (const [dx, dy] of FOOT) {
    const a = { x: from.x + dx, y: from.y + dy },
      b = { x: to.x + dx, y: to.y + dy };
    const intervals = FLOORS.map((r) => insideInterval(a, b, r))
      .filter((r): r is [number, number] => !!r)
      .sort((a, b) => a[0] - b[0]);
    let covered = 0;
    for (const [low, high] of intervals) {
      if (low > covered + 1e-10) break;
      covered = Math.max(covered, high);
    }
    if (covered < 1 - 1e-10) return false;
  }
  for (const rect of closed ? [...OBSTACLES, WORLD.door.opening] : OBSTACLES) {
    if (insideInterval(from, to, rect)) return false;
    let nearest = Math.min(rectDistance(from, rect), rectDistance(to, rect));
    for (const x of [rect.x, rect.x + rect.width])
      for (const y of [rect.y, rect.y + rect.height])
        nearest = Math.min(nearest, segmentDistance({ x, y }, from, to));
    if (nearest < RADIUS - 1e-9) return false;
  }
  return true;
}
function connectToGrid(
  at: Point,
  grid: number[][],
  closed: boolean,
): { cell: Cell; approach: Point[] } | undefined {
  const starts: { cell: Cell; point: Point; distance: number }[] = [];
  grid.forEach((row, y) =>
    row.forEach((value, x) => {
      if (value === 0) {
        const point = { x: x * CELL, y: y * CELL };
        starts.push({ cell: [x, y], point, distance: distance(at, point) });
      }
    }),
  );
  starts.sort((a, b) => a.distance - b.distance);
  const direct = starts.find(({ point }) => straightWay(at, point, closed));
  if (direct) return { cell: direct.cell, approach: direct.distance > 0.01 ? [direct.point] : [] };
  // Keyboard movement can enter a thin gap between grid lines. Walk locally out
  // before joining the coarse route, keeping the exact starting position.
  const queue = [{ point: at, before: -1, dx: 0, dy: 0 }],
    seen = new Set(["0:0"]);
  for (let index = 0; index < queue.length; index++) {
    const here = queue[index]!;
    const join = starts.find(
      ({ point }) =>
        distance(here.point, point) <= CELL * 2 && straightWay(here.point, point, closed),
    );
    if (join) {
      const approach = [join.point];
      for (let cursor = index; cursor > 0; cursor = queue[cursor]!.before)
        approach.unshift(queue[cursor]!.point);
      return { cell: join.cell, approach };
    }
    for (const [dx, dy] of [
      [4, 0],
      [-4, 0],
      [0, 4],
      [0, -4],
    ] as const) {
      const x = here.dx + dx,
        y = here.dy + dy,
        key = `${x}:${y}`;
      if (Math.abs(x) > 64 || Math.abs(y) > 64 || seen.has(key)) continue;
      seen.add(key);
      const point = { x: at.x + x, y: at.y + y };
      if (straightWay(here.point, point, closed))
        queue.push({ point, before: index, dx: x, dy: y });
    }
  }
  return undefined;
}
export function findPath(from: Point, target: Point, doorClosed: boolean): Point[] {
  if (!canStand(from, doorClosed) || !Number.isFinite(target.x) || !Number.isFinite(target.y))
    return [];
  const to =
    doorClosed && roomSide(from) !== roomSide(target) ? WORLD.listenPoints[roomSide(from)] : target;
  if (canStand(to, doorClosed) && straightWay(from, to, doorClosed))
    return distance(from, to) > 0.01 ? [{ ...to }] : [];
  const grid = gridFor(doorClosed),
    start = connectToGrid(from, grid, doorClosed);
  if (!start) return [];
  const goal = canStand(to, doorClosed) ? connectToGrid(to, grid, doorClosed) : undefined;
  const cell: Cell = goal?.cell ?? [
    Math.max(0, Math.min(WORLD.width / CELL, Math.round(to.x / CELL))),
    Math.max(0, Math.min(WORLD.height / CELL, Math.round(to.y / CELL))),
  ];
  const path = findWay(grid, start.cell, cell).map(([x, y]) => ({ x: x * CELL, y: y * CELL }));
  path.unshift(...start.approach);
  const last = path.at(-1) ?? from;
  if (goal && distance(last, { x: cell[0] * CELL, y: cell[1] * CELL }) < 0.01)
    path.push(...goal.approach.slice(0, -1).reverse(), { ...to });
  return path;
}
export function moveTowards(
  from: Point,
  to: Point,
  maxDistance: number,
  doorClosed: boolean,
): Point {
  const length = distance(from, to);
  if (
    !canStand(from, doorClosed) ||
    !Number.isFinite(length) ||
    length < 0.001 ||
    !Number.isFinite(maxDistance) ||
    maxDistance <= 0
  )
    return { ...from };
  const amount = Math.min(length, maxDistance),
    steps = Math.ceil(amount / 4);
  const dx = (((to.x - from.x) / length) * amount) / steps,
    dy = (((to.y - from.y) / length) * amount) / steps;
  let at = { ...from };
  for (let step = 0; step < steps; step++) {
    const next = { x: at.x + dx, y: at.y + dy };
    if (canStand(next, doorClosed)) at = next;
    else {
      if (canStand({ x: at.x + dx, y: at.y }, doorClosed)) at.x += dx;
      if (canStand({ x: at.x, y: at.y + dy }, doorClosed)) at.y += dy;
    }
  }
  return at;
}

const soundMaps = new Map<boolean, SoundMap>();
const soundMap = (closed: boolean): SoundMap => {
  let map = soundMaps.get(closed);
  if (!map) {
    const width = WORLD.width / CELL,
      height = WORLD.height / CELL;
    const walls = new Uint8Array(width * height),
      doors = new Int16Array(width * height).fill(NO_DOOR);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const at = { x: (x + 0.5) * CELL, y: (y + 0.5) * CELL },
          index = y * width + x;
        if (!FLOORS.some((r) => inRect(at, r))) walls[index] = 1;
        else if (closed && inRect(at, WORLD.door.opening)) doors[index] = 0;
      }
    map = { width, height, walls, doors };
    soundMaps.set(closed, map);
  }
  return map;
};
const spreads = new Map<string, ReturnType<typeof spreadFrom>>();
const soundPaths = new Map<string, ReturnType<typeof pathTo>>();
const VOICE_RANGE = { baseVolume: 0.7, nearRadius: 96, farRadius: 512 };
/** Furniture blocks feet; the shared sound map counts walls, corners and the door. */
export function hearSource(
  listener: Point,
  source: Point,
  doorClosed: boolean,
  listening: boolean,
  config: SpatialMixConfig = VOICE_RANGE,
): MuffledMix {
  const map = soundMap(doorClosed),
    sx = Math.floor(source.x / CELL),
    sy = Math.floor(source.y / CELL);
  const spreadKey = `${doorClosed}:${sx}:${sy}`;
  let spread = spreads.get(spreadKey);
  if (!spread) {
    spread = spreadFrom(map, sx, sy);
    spreads.set(spreadKey, spread);
  }
  const lx = Math.floor(listener.x / CELL),
    ly = Math.floor(listener.y / CELL);
  const key = `${spreadKey}:${lx}:${ly}`;
  if (!soundPaths.has(key)) soundPaths.set(key, pathTo(map, spread, lx, ly));
  const path = soundPaths.get(key);
  return hear(
    listener,
    source,
    path
      ? {
          direct: path.direct,
          distance: Math.max(distance(listener, source), path.distance * CELL),
          from: { x: (path.from[0] + 0.5) * CELL, y: (path.from[1] + 0.5) * CELL },
          doors: path.doors.map(() =>
            listening && nearDoor(listener) ? listenedAt(WOODEN_DOOR) : WOODEN_DOOR,
          ),
        }
      : undefined,
    config,
  );
}
/** Wind is diffuse outdoors; indoors it is held back by the room and door. */
export function hearWind(
  listener: Point,
  doorClosed: boolean,
  listening: boolean,
  volume: number,
): MuffledMix {
  if (roomSide(listener) === "courtyard") return { gain: volume, pan: 0, cutoff: CLEAR_CUTOFF_HZ };
  return {
    ...hearSource(listener, { x: 368, y: 288 }, doorClosed, listening, {
      baseVolume: volume,
      nearRadius: 96,
      farRadius: 512,
    }),
    pan: 0,
  };
}
