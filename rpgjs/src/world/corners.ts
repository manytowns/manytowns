/**
 * A doorway is one square wide and feet are more than half of that, so whoever comes a little beside its
 * middle is held by the corner. Here they are eased round it: they still push the way they did, and a
 * little to the side as well. It only turns their step. What stops people stops this step like any other.
 */
import { FEET, type Point, TILE } from "./room.ts";

/** No further to the side than this, in pixels: beyond it they walk at a wall, not past a corner. */
const FURTHEST_PX = 12;
/** What is this near to their feet holds them. */
const AHEAD_PX = 4;
/** With less than this on the corner they get past it by themselves. */
const PAST_PX = 0.5;
/** So much to the side, for each step straight on, is still straight on: about 20 degrees. */
const STRAIGHT = 0.36;
/** How far they go to the side, for each step on. Less than 1, or others would see them turn. */
const ASIDE = 0.75;

/**
 * The way to go instead, or nothing when they should walk as they do. `at` is the top left of their feet,
 * and `isSolid` says whether a square stops them now, a shut door as much as a wall.
 */
export function roundCorner(
  at: Point,
  way: Point,
  isSolid: (column: number, row: number) => boolean,
): Point | undefined {
  const isUpright = Math.abs(way.y) > Math.abs(way.x);
  const [on, aside] = isUpright ? [way.y, way.x] : [way.x, way.y];
  if (!on || Math.abs(aside) > Math.abs(on) * STRAIGHT) return undefined;
  // Along the way they push, and across it.
  const [along, across] = isUpright ? [at.y, at.x] : [at.x, at.y];
  const [long, wide] = isUpright ? [FEET.h, FEET.w] : [FEET.w, FEET.h];
  const square = (px: number) => Math.floor(px / TILE);
  const stops = (forward: number, side: number) =>
    isUpright ? isSolid(side, forward) : isSolid(forward, side);

  const front = square(on > 0 ? along + long + AHEAD_PX : along - AHEAD_PX);
  const [first, last] = [square(across), square(across + wide)];
  if (first === last || stops(front, first) === stops(front, last)) return undefined;
  const corner = last * TILE;
  const side = stops(front, first) ? 1 : -1;
  const far = side > 0 ? corner - across : across + wide - corner;
  // They have a foot on that side already, so nothing solid is there.
  if (far <= PAST_PX || far > FURTHEST_PX) return undefined;
  const [x, y] = [Math.sign(on), side * ASIDE];
  return isUpright ? { x: y, y: x } : { x, y };
}
