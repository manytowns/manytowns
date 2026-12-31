/** Walking shared with the townsfolk, against the room as it stands at each step. */
import {
  findRoute,
  FEET_OFFSET_PX,
  type RoomMap,
} from "../../../packages/spatial-bot/src/room-map.ts";
import type { Point } from "../world/room.ts";
import type { Facing } from "./cast.ts";
import type { Part, Stage } from "./npc-line.ts";

export const FIGURE_STEP_MS = 200;
const PACE = 110;
export const faceToward = (from: Point, to: Point): Facing => {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "RIGHT" : "LEFT") : dy > 0 ? "DOWN" : "UP";
};
export const feetAt = (at: Point): Point => ({ x: at.x, y: at.y + FEET_OFFSET_PX });
export const cellOf = (map: RoomMap, at: Point): number =>
  Math.floor((at.y + FEET_OFFSET_PX) / map.tileHeight) * map.width +
  Math.floor(at.x / map.tileWidth);

/** A target is the figure's middle; findRoute takes its feet as the destination. */
export const routeFor = (stage: Stage, from: Point, to: Point): Point[] | null => {
  const map = stage.routeMap?.();
  return map ? findRoute(map, from, feetAt(to)) : null;
};

/** Each short leg is checked again. A shut door never leaves an old route passable. */
export async function followRoute(
  stage: Stage,
  part: Part,
  from: Point,
  target: Point,
  still: () => boolean,
  moved: (at: Point, facing: Facing) => void,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<string | null> {
  let at = from;
  while (still() && Math.hypot(target.x - at.x, target.y - at.y) > 0.5) {
    const route = routeFor(stage, at, target);
    if (!route) return "There is no clear way to that spot.";
    const next = route.find((point) => Math.hypot(point.x - at.x, point.y - at.y) > 0.5);
    if (!next) return null;
    const distance = Math.hypot(next.x - at.x, next.y - at.y);
    const fraction = Math.min(1, (PACE * FIGURE_STEP_MS) / 1000 / distance);
    const step = { x: at.x + (next.x - at.x) * fraction, y: at.y + (next.y - at.y) * fraction };
    const facing = faceToward(at, step);
    if (!still()) return null;
    part.move(step, facing);
    moved(step, facing);
    at = step;
    await pause(FIGURE_STEP_MS);
  }
  return null;
}
