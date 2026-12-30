/**
 * Roofs people can walk on. The map file says where they are (packages/wa-maps/src/roofs.ts).
 *
 * A roof is drawn as many rows further up as its wall is high, so somebody up there is on the same
 * part of the picture as somebody behind the building. How high they stand tells the two apart. It
 * is counted in rows here, 0 for the ground, and in pixels as RPG-JS's z.
 */
import type { Cell } from "./paths.ts";
import {
  type Area,
  type Box,
  FEET,
  feetOf,
  type Point,
  property,
  TILE,
  type TiledMap,
} from "./room.ts";

/** Tiles next to each other in a row. */
type Run = [x: number, y: number, w: number];
/** Up a wall, from the row people stand on before it to the row they come out on. */
export interface Ladder {
  x: number;
  foot: number;
  low: number;
  top: number;
  height: number;
}
interface Written {
  roofs: { height: number; floor: Run[]; walls: Run[]; solid: Run[] }[];
  ladders: Ladder[];
  doors: { x: number; y: number; w: number; height: number }[];
}
export interface Roofs {
  /** From the lowest up. */
  heights: number[];
  ladders: Ladder[];
  doors: Written["doors"];
  /** How high somebody stands who is put down on this square: on the highest roof there. */
  at(column: number, row: number): number;
  isFloor(height: number, column: number, row: number): boolean;
  /** A wall is right behind it, and not the edge of the roof. */
  isBeforeWall(height: number, column: number, row: number): boolean;
  /** Something that belongs to the map stands there. */
  isTaken(height: number, column: number, row: number): boolean;
}
/** A box that stops only who is as high as it is. */
export interface HighBox extends Box {
  z?: number;
  zHeight?: number;
}

const read = new WeakMap<TiledMap, Roofs>();
export function roofsOf(map: TiledMap): Roofs {
  const known = read.get(map);
  if (known) return known;
  const text = property(map, "roofs");
  const written: Written =
    typeof text === "string" ? JSON.parse(text) : { roofs: [], ladders: [], doors: [] };
  const squares = (runs: Run[]) =>
    new Set(
      runs.flatMap(([x, y, w]) => Array.from({ length: w }, (_, i) => y * map.width + x + i)),
    );
  const floors = new Map(
    written.roofs
      .sort((a, b) => a.height - b.height)
      .map(({ height, floor, walls, solid }) => [
        height,
        { floor: squares(floor), walls: squares(walls), solid: squares(solid) },
      ]),
  );
  const heights = [...floors.keys()];
  const isFloor = (height: number, column: number, row: number) =>
    column >= 0 && column < map.width && !!floors.get(height)?.floor.has(row * map.width + column);
  const roofs: Roofs = {
    heights,
    ladders: written.ladders,
    doors: written.doors,
    at: (column, row) => heights.findLast((height) => isFloor(height, column, row)) ?? 0,
    isFloor,
    isBeforeWall: (height, column, row) =>
      !!floors.get(height)?.walls.has(row * map.width + column),
    isTaken: (height, column, row) => !!floors.get(height)?.solid.has(row * map.width + column),
  };
  read.set(map, roofs);
  return roofs;
}

/** One more than their height, so whoever stands up there is in front of the roof they stand on. */
export const zOf = (height: number): number => (height ? (height + 1) * TILE : 0);
export const heightOf = ({ z = 0 }: Point): number =>
  z > 0 ? Math.max(0, Math.round(z / TILE) - 1) : 0;
/** The part of the ground they are over. */
export const overGround = <P extends Point>(at: P): P => ({ ...at, y: at.y + heightOf(at) * TILE });

const squareUnder = (at: Point): Cell => {
  const { x, y } = feetOf(at);
  return [Math.floor(x / TILE), Math.floor(y / TILE)];
};
/** Where somebody stands who is put down there. `at` is a place as RPG-JS counts it. */
export function standingAt(map: TiledMap, at: Point): Point & { z: number } {
  const [column, row] = squareUnder(at);
  const height = roofsOf(map).at(column, row);
  return { ...(height ? offEdges(map, at, [column, row], height) : at), z: zOf(height) };
}
/** The same, for whoever says how high they are: only where there is something to stand on. */
export function standingThere(map: TiledMap, at: Point): Point & { z: number } {
  const height = heightOf(at);
  if (height && roofsOf(map).isFloor(height, ...squareUnder(at))) return { ...at, z: zOf(height) };
  return at.z === undefined ? standingAt(map, at) : { ...at, z: 0 };
}

/**
 * How far the edge comes in: the wall round the roof is seen from inside at the back, and its top at
 * the front. Where the roof is one square deep there is room for less of it.
 */
const EDGE = { north: 14, narrow: 1, side: 5, south: 15 };
/** Whoever walks right against an edge gets stuck on it. */
const CLEAR = 1;
function northOf({ isFloor, isBeforeWall }: Roofs, height: number, column: number, row: number) {
  if (isFloor(height, column, row - 1) || isBeforeWall(height, column, row)) return 0;
  return isFloor(height, column, row + 1) ? EDGE.north : EDGE.narrow;
}
/** On this square, with their feet clear of its edges. */
function offEdges(map: TiledMap, { x, y }: Point, [column, row]: Cell, height: number): Point {
  const roofs = roofsOf(map);
  const north = northOf(roofs, height, column, row);
  const south = roofs.isFloor(height, column, row + 1) ? 0 : EDGE.south;
  const within = (at: number, from: number, to: number) => Math.min(Math.max(at, from), to);
  const [left, top] = [column * TILE, row * TILE];
  return {
    x: within(x, left + EDGE.side + CLEAR, left + TILE - EDGE.side - CLEAR - FEET.w),
    y: within(y, top + north + CLEAR, top + TILE - south - CLEAR - FEET.h),
  };
}
/** The middle of a square of a roof, as RPG-JS counts places. */
export function onSquare(map: TiledMap, cell: Cell, height: number): Point & { z: number } {
  const [x, y] = [cell[0] * TILE + (TILE - FEET.w) / 2, cell[1] * TILE + (TILE - FEET.h) / 2];
  return { ...(height ? offEdges(map, { x, y }, cell, height) : { x, y }), z: zOf(height) };
}

/**
 * How high the spot is that somebody at this height means, who presses this square: a roof seen there,
 * or the ground. A wall is neither, and somebody on a roof then goes as near to it as they can.
 */
export function heightPressed(map: TiledMap, [column, row]: Cell, from: number): number {
  const { at, heights, isFloor } = roofsOf(map);
  const isWall = heights.some((height) =>
    Array.from({ length: height }, (_, i) => row - 1 - i).some((over) =>
      isFloor(height, column, over),
    ),
  );
  return at(column, row) || (isWall ? from : 0);
}

/** Only for who is on the ground, in a map with roofs. Elsewhere there is nobody else. */
export const onGroundOnly = <B extends Box>(map: TiledMap, boxes: B[]): (B & HighBox)[] =>
  roofsOf(map).heights.length ? boxes.map((box) => ({ ...box, z: 0, zHeight: 1 })) : boxes;

/** What keeps people on the roofs. */
export function roofEdges(map: TiledMap): HighBox[] {
  const roofs = roofsOf(map);
  const { heights, isFloor } = roofs;
  return heights.flatMap((height) => {
    const boxes: Box[] = [];
    /** `isEdge` along a line of squares, each stretch of it as one box. */
    const stretches = (length: number, isEdge: (at: number) => boolean) => {
      const found: [from: number, count: number][] = [];
      for (let at = 0; at < length; at++) {
        if (!isEdge(at)) continue;
        const last = found.at(-1);
        if (last && last[0] + last[1] === at) last[1]++;
        else found.push([at, 1]);
      }
      return found;
    };
    for (let row = -1; row <= map.height; row++) {
      const isOff = (column: number) => !isFloor(height, column, row);
      const top = row * TILE;
      for (const comesIn of [0, EDGE.narrow, EDGE.north]) {
        const isEdge = (at: number) =>
          isOff(at) &&
          isFloor(height, at, row + 1) &&
          northOf(roofs, height, at, row + 1) === comesIn;
        for (const [x, w] of stretches(map.width, isEdge))
          boxes.push({ x: x * TILE, y: top, width: w * TILE, height: TILE + comesIn });
      }
      for (const [x, w] of stretches(
        map.width,
        (at) => isOff(at) && isFloor(height, at, row - 1),
      )) {
        const y = top - EDGE.south;
        boxes.push({ x: x * TILE, y, width: w * TILE, height: TILE + EDGE.south });
      }
    }
    for (let column = -1; column <= map.width; column++) {
      const isOff = (row: number) => !isFloor(height, column, row);
      const left = column * TILE;
      const width = TILE + EDGE.side;
      for (const [y, h] of stretches(
        map.height,
        (at) => isOff(at) && isFloor(height, column + 1, at),
      ))
        boxes.push({ x: left, y: y * TILE, width, height: h * TILE });
      for (const [y, h] of stretches(
        map.height,
        (at) => isOff(at) && isFloor(height, column - 1, at),
      ))
        boxes.push({ x: left - EDGE.side, y: y * TILE, width, height: h * TILE });
    }
    return boxes.map((box) => ({ ...box, z: zOf(height), zHeight: 1 }));
  });
}

/**
 * How high an area is. One that leads somewhere, or is all on one roof, is only for who is that high.
 * Any other is on the ground, and whoever is on a roof over it is in it too: the block a building is
 * in, for one.
 */
export function levelOfArea(
  map: TiledMap,
  { name, properties, x, y, width, height }: Pick<Area, "name" | "properties" | keyof Box>,
): number | undefined {
  const roofs = roofsOf(map);
  if (!roofs.heights.length) return undefined;
  const [left, top] = [Math.round(x / TILE), Math.round(y / TILE)];
  const [right, bottom] = [Math.round((x + width) / TILE), Math.round((y + height) / TILE)];
  const door = roofs.doors.find(
    (one) => one.y === top && bottom === top + 1 && one.x < right && one.x + one.w > left,
  );
  if (door) return door.height;
  const first = roofs.at(left, top);
  let isWhole = first > 0;
  for (let row = top; isWhole && row < bottom; row++)
    for (let column = left; column < right; column++)
      if (roofs.at(column, row) !== first) isWhole = false;
  if (isWhole) return first;
  const isWay = name.startsWith("door-") || properties.some(({ type }) => type === "exit");
  return isWay ? 0 : undefined;
}

/** Further to the side than this they aren't at the ladder. */
const BESIDE_PX = 12;
export interface Climb {
  ladder: Ladder;
  isUp: boolean;
  /** Where they come out. */
  to: Point & { z: number };
}
/** A browser is a step or two ahead of what our server knows, or behind it. */
export const STEPS_PX = 24;
/**
 * The ladder they stand at, and which way it takes them. `at` is a place as RPG-JS counts it, and may
 * be `off` by this much.
 */
export function climbAt(map: TiledMap, at: Point, off = 0): Climb | undefined {
  const { ladders } = roofsOf(map);
  const [height, feet] = [heightOf(at), feetOf(at)];
  const isBefore = (x: number) => Math.abs(feet.x - (x + 0.5) * TILE) <= BESIDE_PX + off;
  const isOn = (row: number) => feet.y >= row * TILE - off && feet.y < (row + 1) * TILE + off;
  for (const ladder of ladders) {
    if (!isBefore(ladder.x)) continue;
    if (isOn(ladder.foot) && height === ladder.low)
      return { ladder, isUp: true, to: onSquare(map, [ladder.x, ladder.top], ladder.height) };
    if (isOn(ladder.top) && height === ladder.height) {
      const to = onSquare(map, [ladder.x, ladder.foot], ladder.low);
      return { ladder, isUp: false, to };
    }
  }
  return undefined;
}
/** For each row a ladder goes up. */
const CLIMB_MS = 190;
export const climbTakes = ({ height, low }: Ladder): number => (height - low) * CLIMB_MS;
/** Where they are on the way, from 0 to 1. */
export const onWay = (from: Point, to: Point, part: number): Point & { z: number } => {
  const between = (a = 0, b = 0) => a + (b - a) * part;
  return { x: between(from.x, to.x), y: between(from.y, to.y), z: between(from.z, to.z) };
};

/** The ladders from one height to another, one after the other. Undefined when none lead there.
 * `isReached` says whether they can walk from one square to the other at that height. */
export function waysUp(
  map: TiledMap,
  from: { cell: Cell; height: number },
  to: { cell: Cell; height: number },
  isReached: (height: number, from: Cell, to: Cell) => boolean,
): Ladder[] | undefined {
  const { ladders } = roofsOf(map);
  const next: { cell: Cell; height: number; way: Ladder[] }[] = [{ ...from, way: [] }];
  const used = new Set<string>();
  for (const { cell, height, way } of next) {
    if (height === to.height && isReached(height, cell, to.cell)) return way;
    for (const ladder of ladders) {
      const ends = [
        { cell: [ladder.x, ladder.foot] as Cell, height: ladder.low },
        { cell: [ladder.x, ladder.top] as Cell, height: ladder.height },
      ];
      for (const [near, far] of [ends, [...ends].reverse()] as [
        (typeof ends)[0],
        (typeof ends)[0],
      ][]) {
        const key = `${far.cell},${far.height}`;
        if (near.height !== height || used.has(key) || !isReached(height, cell, near.cell))
          continue;
        used.add(key);
        next.push({ ...far, way: [...way, ladder] });
      }
    }
  }
  return undefined;
}
