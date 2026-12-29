/**
 * How to show a part of the map whole, in what the pages and buttons over the game leave free: how
 * far to zoom out, and where the view goes. Used in a fight, for all the squares one can walk to.
 */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** On a small phone smaller squares than this can't be pressed. */
const LEAST_ZOOM = 0.75;
/** Pixels of the art stay about even. */
const STEP = 0.125;

/**
 * Where the middle of the view goes along one axis, all counted on the map. `at` is where it would
 * like to be; it stays on the map, except as far as it must leave it to show `from` to `to`, which
 * belong `before` and `after` the middle.
 */
function keptOn(
  at: number,
  half: number,
  world: number,
  [from, to]: readonly [number, number],
  [before, after]: readonly [number, number],
): number {
  const onMap = world < half * 2 ? world / 2 : Math.min(Math.max(at, half), world - half);
  const [least, most] = [to - after, from - before];
  return least > most ? at : Math.min(Math.max(onMap, least), most);
}

/**
 * `area` is on the map, which is as big as `world`; `free` is the part of the screen nothing lies
 * over. The answer's `middle` is the spot of the map that belongs in the middle of the whole screen.
 */
export function framed(
  area: Box,
  free: Box,
  screen: { width: number; height: number },
  usual: number,
  world: { width: number; height: number } = { width: Infinity, height: Infinity },
): { zoom: number; middle: { x: number; y: number } } {
  const fits = Math.min(free.width / area.width, free.height / area.height);
  const zoom = Math.min(usual, Math.max(LEAST_ZOOM, Math.floor(fits / STEP) * STEP));
  const along = (start: "x" | "y", size: "width" | "height") => {
    const half = screen[size] / 2 / zoom;
    const [before, after] = [free[start] / zoom - half, (free[start] + free[size]) / zoom - half];
    const [from, to] = [area[start], area[start] + area[size]];
    const at = (from + to - before - after) / 2;
    return keptOn(at, half, world[size], [from, to], [before, after]);
  };
  return { zoom, middle: { x: along("x", "width"), y: along("y", "height") } };
}

/**
 * Where the middle of the view goes when it is moved `by` this far on the map. It stops where the
 * map's edge comes to the edge of what is free, as `framed` does for a spot there, so nothing stays
 * under a page. Whatever already lies further out stays, or the map would slip from under a finger.
 */
export function movedBy(
  middle: { x: number; y: number },
  by: { x: number; y: number },
  free: Box,
  screen: { width: number; height: number },
  zoom: number,
  world: { width: number; height: number },
): { x: number; y: number } {
  const along = (start: "x" | "y", size: "width" | "height") => {
    const half = screen[size] / 2 / zoom;
    const first = half - free[start] / zoom;
    const last = world[size] + half - (free[start] + free[size]) / zoom;
    // With room for all of the map there is nothing to look for.
    const rest = Math.min(Math.max(world[size] / 2, last), first);
    const [least, most] = first < last ? [first, last] : [rest, rest];
    const at = middle[start];
    return Math.min(Math.max(at + by[start], Math.min(least, at)), Math.max(most, at));
  };
  return { x: along("x", "width"), y: along("y", "height") };
}

/** What is left of the screen between pages along its top and its bottom. */
export function freeOf(screen: { width: number; height: number }, pages: readonly Box[]): Box {
  let [top, bottom] = [0, screen.height];
  for (const { x, y, width, height } of pages) {
    // One in a corner hides little, and one that fills the screen leaves nothing to keep clear of.
    const isAcross = x < screen.width / 2 && x + width > screen.width / 2;
    if (!isAcross || height < 8 || height > screen.height * 0.75) continue;
    if (y + height / 2 < screen.height / 2) top = Math.max(top, y + height);
    else bottom = Math.min(bottom, y);
  }
  // With no room between them, better behind one of them than off the screen.
  // (A DOMRect can't be spread: its sizes are not its own.)
  const { width, height } = screen;
  if (bottom - top < height / 8) return { x: 0, y: 0, width, height };
  return { x: 0, y: top, width, height: bottom - top };
}

/** What is left of that beside a page that stands along the left. One across it changes nothing here. */
export function rightOf(page: Box, free: Box): Box {
  const by = page.x + page.width - free.x;
  if (page.height < 8 || by <= 0 || by > free.width / 2) return free;
  return { ...free, x: free.x + by, width: free.width - by };
}

/** How far the view has to go for all of `area` to be in the free part, both on the screen. */
export function outBy(area: Box, free: Box): { x: number; y: number } {
  const along = (start: "x" | "y", size: "width" | "height") => {
    const before = area[start] - free[start];
    const after = before + area[size] - free[size];
    // One too big for it shows its beginning.
    return before < 0 || area[size] > free[size] ? before : Math.max(0, after);
  };
  return { x: along("x", "width"), y: along("y", "height") };
}

/** Whether all of `area` is in the free part of the screen, give or take a few pixels. */
export const isInside = (area: Box, free: Box, slack = 4): boolean =>
  area.x >= free.x - slack &&
  area.y >= free.y - slack &&
  area.x + area.width <= free.x + free.width + slack &&
  area.y + area.height <= free.y + free.height + slack;
