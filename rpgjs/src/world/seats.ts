/** Where people can sit in a room, and how near they have to be. */
import type { Faces, SeatList } from "../../../packages/api/src/seat-list.ts";
import type { Facing } from "./facing.ts";
import { heightOf, roofsOf, zOf } from "./roofs.ts";
import { allLayers, feetOf, GID, type Point, TILE, type TiledMap, type Wam } from "./room.ts";

/** One square that one person can sit on. */
export interface Seat {
  column: number;
  row: number;
  faces: Faces;
  /** How high the roof is that it stands on. */
  level?: number;
}
/** Somebody in a seat: what everybody in the room is told. */
export interface Seated {
  column: number;
  row: number;
  faces: Facing;
  /** We see its back, with them behind it. A stool has none. */
  isBehind: boolean;
  level?: number;
}

/** What people show the room while they have a seat. Only our server says so. */
export const SEATED = "seated";
/** What they show while they sit on the ground. Their own browser says so. */
export const SITS = "sits";

type Square = Pick<Seat, "column" | "row" | "level">;

export const NO_SEATS: SeatList = { props: {}, tiles: {} };
/** From the middle of their feet to the middle of the seat. Less than through a wall. */
export const SEAT_REACH_PX = 1.5 * TILE;

const FLIPPED = 0xf0_00_00_00;

export function seatsOf(map: TiledMap, wam: Wam, list: SeatList): Seat[] {
  const seats = new Map<string, Seat>();
  const add = (column: number, row: number, faces: Faces) => {
    if (column < 0 || row < 0 || column >= map.width || row >= map.height) return;
    const level = roofsOf(map).at(column, row);
    seats.set(`${column},${row}`, { column, row, faces, ...(level && { level }) });
  };
  const sets = map.tilesets.flatMap(({ name, firstgid, tilecount }) => {
    const tiles = list.tiles[name ?? ""];
    return tiles ? [{ firstgid, end: firstgid + tilecount, tiles }] : [];
  });
  if (sets.length) {
    for (const [, { data }, isShown] of allLayers(map.layers)) {
      if (!isShown) continue;
      data?.forEach((raw, i) => {
        // Nothing of ours is turned round, and we couldn't say which way it looks.
        if (!raw || (raw & FLIPPED) !== 0) return;
        const gid = (raw & GID) >>> 0;
        const set = sets.find(({ firstgid, end }) => gid >= firstgid && gid < end);
        const faces = set?.tiles[gid - set.firstgid];
        if (faces) add(i % map.width, Math.floor(i / map.width), faces);
      });
    }
  }
  for (const { x, y, prefabRef } of Object.values(wam.entities ?? {})) {
    const seat = list.props[prefabRef.id];
    if (!seat) continue;
    for (const [along, down] of seat.places)
      add(Math.floor(x / TILE) + along, Math.floor(y / TILE) + down, seat.faces);
  }
  return [...seats.values()];
}

export const isSameSeat = (a: Square, b: Square): boolean =>
  a.column === b.column && a.row === b.row;
export const middleOfSeat = ({ column, row }: Square): Point => ({
  x: (column + 0.5) * TILE,
  y: (row + 0.5) * TILE,
});
/** `at` is a place as RPG-JS counts it. */
export function isNear(at: Point, seat: Square): boolean {
  if (heightOf(at) !== (seat.level ?? 0)) return false;
  const [feet, middle] = [feetOf(at), middleOfSeat(seat)];
  return Math.hypot(middle.x - feet.x, middle.y - feet.y) <= SEAT_REACH_PX;
}

/** Whoever goes to a stool goes on looking that way: over the table behind it, mostly. */
export function wayTo(at: Point, seat: Square): Facing {
  const [feet, middle] = [feetOf(at), middleOfSeat(seat)];
  const [x, y] = [middle.x - feet.x, middle.y - feet.y];
  if (Math.abs(x) > Math.abs(y)) return x < 0 ? "left" : "right";
  return y < 0 ? "up" : "down";
}

/** The nearest of these within reach, whichever way they look. */
export function seatNear<T extends Square>(at: Point, seats: readonly T[]): T | undefined {
  const feet = feetOf(at);
  const far = (seat: T) => Math.hypot(middleOfSeat(seat).x - feet.x, middleOfSeat(seat).y - feet.y);
  return seats.filter((seat) => isNear(at, seat)).sort((a, b) => far(a) - far(b))[0];
}

const WAYS: Record<Facing, Point> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};
/** The nearest of these that they stand at and look at. */
export function seatAhead<T extends Square>(
  at: Point,
  looks: Facing,
  seats: readonly T[],
): T | undefined {
  const feet = feetOf(at);
  const way = WAYS[looks];
  let found: { seat: T; far: number } | undefined;
  for (const seat of seats) {
    if (!isNear(at, seat)) continue;
    const middle = middleOfSeat(seat);
    const [x, y] = [middle.x - feet.x, middle.y - feet.y];
    const far = Math.hypot(x, y);
    // Within an eighth of a turn of straight ahead.
    if (x * way.x + y * way.y < far * Math.SQRT1_2 - 0.01) continue;
    if (!found || far < found.far) found = { seat, far };
  }
  return found?.seat;
}

/** From the middle of the square's foot, so that they are on the seat and not in the air. */
const SITS_AT: Record<Facing, Point> = {
  up: { x: 0, y: 2 },
  down: { x: 0, y: 1 },
  left: { x: -2, y: -2 },
  right: { x: 2, y: -2 },
};
/** Where the foot of a person's picture goes, and what it is in front of. */
export function figureAt({
  column,
  row,
  faces,
  isBehind,
  level = 0,
}: Seated): Point & { depth: number } {
  const [bottom, middle] = [(row + 1) * TILE, (column + 0.5) * TILE];
  const { x, y } = SITS_AT[faces];
  return { x: middle + x, y: bottom + y, depth: bottom + zOf(level) + (isBehind ? -0.5 : 0.5) };
}
