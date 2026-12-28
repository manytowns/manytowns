/**
 * The way a sound takes through a map: past walls, round corners and through doorways.
 *
 * The arithmetic only, in cells; client/hearing.ts reads the map and spatial-audio.ts
 * turns the answer into volume.
 */

export interface SoundMap {
  readonly width: number;
  readonly height: number;
  /** 1 where a wall keeps sound out. */
  readonly walls: Uint8Array;
  /** The number of the shut door in each cell, or NO_DOOR. */
  readonly doors: Int16Array;
}

export const NO_DOOR = -1;

/** Everywhere a sound at one cell gets to. */
export interface Spread {
  readonly from: number;
  /** The cell a sound came from on its way to each cell; -1 where it never came. */
  readonly parents: Int32Array;
}

export interface SoundPath {
  /** Nothing between the two. */
  readonly direct: boolean;
  /** Length of the way, in cells. */
  readonly distance: number;
  /** The last cell of it that can be seen from where the listener is. */
  readonly from: readonly [number, number];
  /** The shut doors it goes through, the one nearest to the listener first. */
  readonly doors: readonly number[];
}

/** Costs are whole tenths of a cell, so that they can number the lists of cells to go on from. */
const STRAIGHT = 10;
const DIAGONAL = 14;
/** A sound rather goes this much further round than through a shut door. */
const THROUGH_DOOR = 80;
/** No voice carries further than this. */
const LIMIT = 480;

const STEPS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;

const cellAt = ({ width, height }: SoundMap, x: number, y: number): number =>
  x < 0 || y < 0 || x >= width || y >= height ? -1 : y * width + x;

const isWall = (map: SoundMap, x: number, y: number): boolean => {
  const cell = cellAt(map, x, y);
  return cell === -1 || map.walls[cell] === 1;
};

/** Somebody leaning on a wall, or sitting in one, is heard in the room beside it. */
function floorNear(map: SoundMap, x: number, y: number): number {
  if (!isWall(map, x, y)) return cellAt(map, x, y);
  for (const [dx, dy] of STEPS) {
    if (!isWall(map, x + dx, y + dy)) return cellAt(map, x + dx, y + dy);
  }
  return -1;
}

/** Follow a sound from one cell to every cell it reaches, by the cheapest way. */
export function spreadFrom(map: SoundMap, x: number, y: number): Spread {
  const { width, doors } = map;
  const parents = new Int32Array(map.walls.length).fill(-1);
  const from = floorNear(map, x, y);
  if (from === -1) return { from, parents };
  const costs = new Int32Array(map.walls.length).fill(LIMIT + 1);
  // The cells to go on from, by what it cost to get there.
  const waiting: number[][] = [[from]];
  costs[from] = 0;
  parents[from] = from;
  for (let cost = 0; cost <= LIMIT; cost += 1) {
    for (const cell of waiting[cost] ?? []) {
      if (costs[cell] !== cost) continue;
      const cx = cell % width;
      const cy = (cell - cx) / width;
      for (const [dx, dy] of STEPS) {
        const isDiagonal = dx !== 0 && dy !== 0;
        if (isWall(map, cx + dx, cy + dy)) continue;
        // Not between two walls that touch at a corner.
        if (isDiagonal && (isWall(map, cx + dx, cy) || isWall(map, cx, cy + dy))) continue;
        const next = cell + dx + dy * width;
        const entersDoor = doors[next] !== NO_DOOR && doors[next] !== doors[cell];
        const total = cost + (isDiagonal ? DIAGONAL : STRAIGHT) + (entersDoor ? THROUGH_DOOR : 0);
        if (total >= costs[next]!) continue;
        costs[next] = total;
        parents[next] = cell;
        (waiting[total] ??= []).push(next);
      }
    }
  }
  return { from, parents };
}

/** The way from a cell back to where the spread began, or undefined when there is none. */
export function pathTo(map: SoundMap, spread: Spread, x: number, y: number): SoundPath | undefined {
  const to = floorNear(map, x, y);
  if (to === -1 || spread.from === -1 || spread.parents[to] === -1) return undefined;
  const cells = [to];
  while (cells[0] !== spread.from) cells.unshift(spread.parents[cells[0]!]!);

  const { width } = map;
  const placeOf = (cell: number) => [cell % width, Math.floor(cell / width)] as const;
  let distance = 0;
  const corners: number[] = [];
  for (let at = 0; at < cells.length - 1;) {
    // The furthest cell of the way in plain sight; the next one always is.
    let next = cells.length - 1;
    while (next > at + 1 && !isInSight(map, cells[at]!, cells[next]!)) next -= 1;
    const [ax, ay] = placeOf(cells[at]!);
    const [bx, by] = placeOf(cells[next]!);
    distance += Math.hypot(bx - ax, by - ay);
    corners.push(cells[next]!);
    at = next;
  }
  // A door does not muffle its own creak, nor whoever still stands in it.
  const ends = [NO_DOOR, map.doors[to]!, map.doors[spread.from]!];
  const doors = new Set(cells.map((cell) => map.doors[cell]!));
  for (const end of ends) doors.delete(end);
  return {
    direct: corners.length < 2 && doors.size === 0,
    distance,
    from: placeOf(corners[0] ?? to),
    doors: [...doors],
  };
}

/** Whether nothing stands on the line between two cells. A door that one of them is in doesn't count. */
export function isInSight(map: SoundMap, a: number, b: number): boolean {
  const { width, walls, doors } = map;
  const [ax, ay] = [a % width, Math.floor(a / width)];
  const [bx, by] = [b % width, Math.floor(b / width)];
  const steps = 4 * Math.max(Math.abs(bx - ax), Math.abs(by - ay));
  for (let step = 1; step < steps; step += 1) {
    const x = Math.round(ax + ((bx - ax) * step) / steps);
    const y = Math.round(ay + ((by - ay) * step) / steps);
    const cell = y * width + x;
    if (walls[cell] === 1) return false;
    if (doors[cell] !== NO_DOOR && doors[cell] !== doors[a] && doors[cell] !== doors[b])
      return false;
  }
  return true;
}
