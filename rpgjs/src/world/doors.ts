/**
 * The doors inside a room, for the server, which stops people at the shut ones, and for the browser,
 * which draws them. Which doors there are and how they stand is kept by our own server
 * (packages/api/src/doors.ts); where they stand is drawn in the map.
 */
import { type IndoorDoor, openingIn, type Rect } from "../shared/indoor-doors.ts";
import { areaCalled, type Box, FEET, type Point, TILE, type TiledMap, type Wam } from "./room.ts";

export interface Doorway extends IndoorDoor {
  /** The part that can be walked through, in squares. */
  readonly opening: Rect;
}

/** Leaves out a door whose area is gone or has no way through. */
export function doorwaysOf(
  doors: readonly IndoorDoor[],
  { map, wam, grid }: { map: TiledMap; wam: Wam; grid: number[][] },
): Doorway[] {
  return doors.flatMap((door) => {
    const area = areaCalled(door.area, map, wam);
    const opening = area && openingIn(grid, area, TILE);
    if (!opening) console.warn(`The door "${door.area}" has no place or no way through`);
    return opening ? [{ ...door, opening }] : [];
  });
}

export const inPixels = ({ x, y, width, height }: Rect): Box => ({
  x: x * TILE,
  y: y * TILE,
  width: width * TILE,
  height: height * TILE,
});

/** Whether any part of somebody's feet is in there. `at` is as RPG-JS counts it. */
export const feetAreIn = (at: Point, { x, y, width, height }: Box): boolean =>
  at.x < x + width && at.x + FEET.w > x && at.y < y + height && at.y + FEET.h > y;
