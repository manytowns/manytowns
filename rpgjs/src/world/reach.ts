/**
 * How far somebody can put their hand. The browser asks before it offers a spot, and the server
 * again before anything is put down or picked up there (server/reach.ts).
 */
import { isInSight, NO_DOOR, type SoundMap } from "../shared/sound-paths.ts";
import { heightOf, roofsOf } from "./roofs.ts";
import { type Box, MIDDLE_ABOVE_FEET, type Point, TILE, type TiledMap } from "./room.ts";

export const REACH_PX = 120;

export type Reached = "ok" | "far" | "wall";

const feetUnder = ({ x, y }: Point): Point => ({ x, y: y + MIDDLE_ABOVE_FEET });
/** The number of the square this is on, or -1 off the map. */
function cellAt({ width, height }: SoundMap, { x, y }: Point): number {
  const [column, row] = [Math.floor(x / TILE), Math.floor(y / TILE)];
  const isOn = column >= 0 && row >= 0 && column < width && row < height;
  return isOn ? row * width + column : -1;
}

/**
 * Whether two people standing there could see each other: no wall and no shut door between their
 * feet. Tables, fences and trees are no walls. Both are the middle of a figure.
 */
export function canSee(walls: SoundMap, one: Point, other: Point): boolean {
  // From a roof they look down on the street, and into the distance.
  if (heightOf(one) || heightOf(other)) return true;
  const cells = [one, other].map((at) => cellAt(walls, feetUnder(at)));
  // Always asked in the same order, or a line that just grazes a corner would work one way only.
  const [from, to] = cells.sort((a, b) => a - b) as [number, number];
  return from !== -1 && isInSight(walls, from, to);
}

/** What keeps a voice out keeps a hand out too, but nobody reaches through a shut door. */
export function reached(walls: SoundMap, middle: Point, at: Point, map?: TiledMap): Reached {
  const feet = feetUnder(middle);
  if (Math.hypot(at.x - feet.x, at.y - feet.y) > REACH_PX) return "far";
  const height = heightOf(middle);
  const there = map ? roofsOf(map).at(Math.floor(at.x / TILE), Math.floor(at.y / TILE)) : 0;
  if (height !== there) return "far";
  if (height) return "ok";
  const [from, to] = [cellAt(walls, feet), cellAt(walls, at)];
  if (from === -1 || to === -1 || walls.walls[to] || walls.doors[to] !== NO_DOOR) return "wall";
  return isInSight(walls, from, to) ? "ok" : "wall";
}

/** The same map with these doors shut in it. */
export function withShut(walls: SoundMap, shut: readonly Box[]): SoundMap {
  const doors = Int16Array.from(walls.doors);
  shut.forEach((box, number) => {
    for (let y = box.y; y < box.y + box.height; y += TILE)
      for (let x = box.x; x < box.x + box.width; x += TILE)
        doors[Math.floor(y / TILE) * walls.width + Math.floor(x / TILE)] = number;
  });
  return { ...walls, doors };
}
