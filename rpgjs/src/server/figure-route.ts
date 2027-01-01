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

export const lengthOf = (from: Point, route: readonly Point[]): number =>
  route.reduce(
    (length, { x, y }, i) =>
      length + Math.hypot(x - (route[i - 1] ?? from).x, y - (route[i - 1] ?? from).y),
    0,
  );

/** The room with these squares closed, but for the one somebody stands on already. */
export function without(map: RoomMap, taken: Iterable<number>, from: Point): RoomMap {
  const costs = map.costs.slice();
  const own = cellOf(map, from);
  for (const cell of taken)
    if (cell !== own && cell >= 0 && cell < costs.length) costs[cell] = Infinity;
  return { ...map, costs };
}

/** How many steps somebody waits for others to move on, before they give up: ten seconds. */
const LONGEST_WAIT = 50;
/** They look for another way around after this many steps, and again after each `LOOKS_EVERY`. */
const LOOKS_AFTER = 2;
const LOOKS_EVERY = 5;

/**
 * Each short leg is checked again. A shut door never leaves an old route passable. Others in the way
 * are waited for, or walked around: they may move on, and a wall doesn't.
 */
export async function followRoute(
  stage: Stage,
  part: Part,
  from: Point,
  target: Point,
  still: () => boolean,
  moved: (at: Point, facing: Facing) => void,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
  /** The squares others stand on now. */
  taken: (map: RoomMap) => ReadonlySet<number> = () => new Set(),
): Promise<string | null> {
  let at = from;
  let waited = 0;
  /** On a way around others, which they keep to for as long as it is there. */
  let isAround = false;
  /** Only a square they weren't on before counts as getting on, so that nobody walks to and fro for good. */
  const been = new Set<number>();
  const ahead = (route: Point[] | null) =>
    route?.find((point) => Math.hypot(point.x - at.x, point.y - at.y) > 0.5);
  while (still() && Math.hypot(target.x - at.x, target.y - at.y) > 0.5) {
    const map = stage.routeMap?.();
    if (!map) return "There is no clear way to that spot.";
    const own = cellOf(map, at);
    if (!been.has(own)) {
      been.add(own);
      waited = 0;
    }
    const others = taken(map);
    const around = () => ahead(findRoute(without(map, others, at), at, feetAt(target)));
    let next = isAround ? around() : undefined;
    if (!next) {
      isAround = false;
      const route = findRoute(map, at, feetAt(target));
      if (!route) return "There is no clear way to that spot.";
      next = ahead(route);
      if (!next) return null;
      const cell = cellOf(map, next);
      if (cell !== own && others.has(cell)) {
        const aside = waited % LOOKS_EVERY === LOOKS_AFTER ? around() : undefined;
        if (!aside) {
          if (++waited > LONGEST_WAIT) return "Another figure is in the way.";
          await pause(FIGURE_STEP_MS);
          continue;
        }
        isAround = true;
        // Counted, so that the same way around isn't begun for ever.
        waited++;
        next = aside;
      }
    }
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
