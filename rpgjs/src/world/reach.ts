/**
 * How far somebody can put their hand. The browser asks before it offers a spot, and the server
 * again before anything is put down or picked up there (server/reach.ts).
 */
import { isInSight, NO_DOOR, type SoundMap } from "../shared/sound-paths.ts";
import { type Box, MIDDLE_ABOVE_FEET, type Point, TILE } from "./room.ts";

export const REACH_PX = 120;

export type Reached = "ok" | "far" | "wall";

/** What keeps a voice out keeps a hand out too, but nobody reaches through a shut door. */
export function reached(walls: SoundMap, middle: Point, at: Point): Reached {
  const feet = { x: middle.x, y: middle.y + MIDDLE_ABOVE_FEET };
  if (Math.hypot(at.x - feet.x, at.y - feet.y) > REACH_PX) return "far";
  const cellOf = ({ x, y }: Point) => {
    const [column, row] = [Math.floor(x / TILE), Math.floor(y / TILE)];
    const isOn = column >= 0 && row >= 0 && column < walls.width && row < walls.height;
    return isOn ? row * walls.width + column : -1;
  };
  const [from, to] = [cellOf(feet), cellOf(at)];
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
