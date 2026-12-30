/**
 * The green arrow to a place somebody picked on the Travel tab: round the buildings, through the
 * doors on the way, until they are there or press Stop.
 */
import { type Cell, findWay } from "./paths.ts";
import { type Box, cellOf, type Exit, middleOf, type Point, TILE } from "./room.ts";

/** Where to go in one room. Without a box, being in that room is being there. */
export interface Spot {
  /** A canonical room path under maps/ or built/. */
  room: string;
  box?: Box;
}
export interface Lead {
  id: string;
  /** As it reads after "To": "the Post Office", "your home". */
  called: string;
  /** The room it is in. The others are on the way. */
  room: string;
  spots: Spot[];
}

/** Standing this near the edge of it is being there. */
const THERE_PX = TILE;

/** The source room, including when its address belongs to a visitor's copy. */
export function mapPathOf(url: string): string {
  // Read the raw path so URL normalization cannot turn traversal into a different valid room.
  let path = url.replace(/^[a-z][a-z\d+.-]*:\/\/[^/]+/iu, "").split(/[?#]/u)[0]!;
  if (/%(?:2f|5c)/iu.test(path)) return "";
  try {
    path = decodeURIComponent(path);
  } catch {
    return "";
  }
  if (path.split("/").some((part) => part === "." || part === "..")) return "";
  // Map storage may sit below an address prefix such as /map-storage/.
  const stored = /(?:^|\/)((?:maps|built)\/.+\.wam)$/u.exec(path)?.[1];
  if (!stored) return "";
  path = stored;
  path = path.replace(/^maps\/visits\/[^/]+\/(?=(?:maps|built)\/)/u, "");
  if (!/^(?:maps|built)\/.+\.wam$/u.test(path) || /[\\%\u0000-\u001f\u007f]/u.test(path)) return "";
  if (path.length > 512 || path !== path.trim()) return "";
  if (path.split("/").some((part) => !part || part === "." || part === "..")) return "";
  if ([".wam", "..wam", "...wam"].includes(path.split("/").at(-1)!)) return "";
  return path;
}

const isBox = (one: any): one is Box =>
  ["x", "y", "width", "height"].every((side) => Number.isFinite(one?.[side]));

/** What a page asked for, or null when it makes no sense. */
export function readLead(asked: any): Lead | null {
  const { id, called, room, spots } = asked ?? {};
  if (![id, called, room].every((one) => typeof one === "string" && one)) return null;
  if (!Array.isArray(spots) || !spots.length) return null;
  const isRight = spots.every(
    (one) => typeof one?.room === "string" && (one.box === undefined || isBox(one.box)),
  );
  return isRight ? { id, called: called.slice(0, 60), room, spots } : null;
}

/** How far from the feet to the nearest edge of it. */
export function pxTo({ x, y, width, height }: Box, at: Point): number {
  const past = (from: number, to: number, on: number) => Math.max(from - on, on - to, 0);
  return Math.hypot(past(x, x + width, at.x), past(y, y + height, at.y));
}

/** The nearest box to go to in this room; none when it isn't on the way. */
export function goalIn(
  { spots }: Lead,
  room: string,
  exits: readonly Exit[],
  at: Point,
): Box | undefined {
  const here = spots.flatMap((spot) => (spot.room === room && spot.box ? spot.box : []));
  // From somewhere else in town: out of the door that leads to a room on the way.
  const boxes = here.length
    ? here
    : exits.filter(
        ({ to }) => to.startsWith("/") && spots.some((spot) => spot.room === mapPathOf(to)),
      );
  return [...boxes].sort((a, b) => pxTo(a, at) - pxTo(b, at))[0];
}

export function isThere({ room: goal, spots }: Lead, room: string, at: Point): boolean {
  if (room !== goal) return false;
  const here = spots.filter((spot) => spot.room === room);
  return here.some(({ box }) => !box || pxTo(box, at) <= THERE_PX);
}

/** Whether somebody walks from one to the other without a wall in between. */
function isClear(grid: readonly (readonly number[])[], from: Cell, to: Cell): boolean {
  const [right, down] = [to[0] - from[0], to[1] - from[1]];
  // Twice for each cell, so as not to slip between two corners.
  const steps = Math.max(Math.abs(right), Math.abs(down)) * 2;
  for (let i = 1; i < steps; i++) {
    const [x, y] = [from[0] + (right * i) / steps, from[1] + (down * i) / steps];
    for (const column of [Math.floor(x), Math.ceil(x)]) {
      for (const row of [Math.floor(y), Math.ceil(y)]) if (grid[row]?.[column] !== 0) return false;
    }
  }
  return true;
}

/** Where the arrow points: the next corner on the way, or the goal once nothing is before it. */
export function nextCorner(
  grid: readonly (readonly number[])[],
  at: Point,
  goal: Box,
): { corner: Point; cell: Cell; isLast: boolean } {
  const cell: Cell = [
    Math.floor((goal.x + goal.width / 2) / TILE),
    Math.floor((goal.y + goal.height / 2) / TILE),
  ];
  const from = cellOf(at);
  const way = findWay(grid, from, cell);
  let seen = 0;
  while (seen + 1 < way.length && isClear(grid, from, way[seen + 1]!)) seen++;
  const isLast = seen >= way.length - 1;
  return { corner: middleOf(isLast ? cell : way[seen]!), cell, isLast };
}
