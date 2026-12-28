/**
 * Doors inside one map: which rooms they part, which room is behind a shut one,
 * and which cells somebody on the other side must not see.
 *
 * The arithmetic only. client/indoor-doors.ts draws the result. The room script
 * (packages/wa-maps/client/chat-panel-script.ts) says which doors there are and which
 * stand open, as the server told it.
 */

/** The script hands the doors over as this "layer" property; no map has such a layer. */
export const INDOOR_DOORS_LAYER = "manytowns-indoor-doors";

export interface IndoorDoor {
  readonly id: string;
  /** The area drawn over the doorway. */
  readonly area: string;
  readonly open: boolean;
  /** What it is made of, as far as anybody can hear. */
  readonly sound: "wood" | "creaky" | "metal" | "silent";
}

const SOUNDS: readonly unknown[] = ["wood", "creaky", "metal", "silent"];

/** In map cells, or in pixels: whatever the function says. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type Grid = readonly (readonly number[])[];
/** What the game's collision grid holds for a cell nobody can stand on. */
const WALL = 1;
const NOWHERE = -1;
/** How deep a wall around a dark room is darkened, in cells. */
const WALL_DEPTH = 3;
/** Fewer cells than this with no door of their own are a gap in the furniture. */
const GAP_CELLS = 12;

export function parseIndoorDoors(value: unknown): IndoorDoor[] {
  if (typeof value !== "string") return [];
  try {
    const doors = JSON.parse(value) as unknown;
    if (!Array.isArray(doors)) return [];
    return doors
      .filter(
        (door): door is IndoorDoor =>
          typeof door?.id === "string" &&
          typeof door.area === "string" &&
          typeof door.open === "boolean",
      )
      .map((door) => ({ ...door, sound: SOUNDS.includes(door.sound) ? door.sound : "wood" }));
  } catch {
    return [];
  }
}

/** The part of a drawn area that can be walked through. `area` is in pixels, the answer in cells. */
export function openingIn(grid: Grid, area: Rect, tile: number): Rect | undefined {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  // An area drawn a little off the grid takes only the cells it mostly covers.
  for (let y = Math.round(area.y / tile); y < Math.round((area.y + area.height) / tile); y += 1) {
    for (let x = Math.round(area.x / tile); x < Math.round((area.x + area.width) / tile); x += 1) {
      const cell = grid[y]?.[x];
      if (cell === undefined || cell === WALL) continue;
      [left, top] = [Math.min(left, x), Math.min(top, y)];
      [right, bottom] = [Math.max(right, x), Math.max(bottom, y)];
    }
  }
  if (left > right) return undefined;
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

interface Side {
  readonly region: number;
  /** The first row or column of cells on this side. */
  readonly where: "above" | "below" | "left" | "right";
}

export interface DoorPlan {
  readonly opening: Rect;
  /** Seen from the front, in a wall that runs left to right. */
  readonly facing: boolean;
  /** The two sides. The first is the room behind the door, if it has one. */
  readonly sides: readonly [Side, Side];
  /** False when both sides are the same room, because there is another way round. */
  readonly parts: boolean;
}

export interface FloorPlan {
  readonly width: number;
  readonly height: number;
  /** The room each cell belongs to, numbered; -1 for walls and doorways. */
  readonly regions: Int32Array;
  readonly doors: readonly DoorPlan[];
  /** The largest room that has a door. It is never dark. */
  readonly main: number;
}

const NEIGHBOURS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
const CORNERS = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;

/**
 * Part the floor into rooms, with every doorway counted as wall. `ground` is the same without the
 * props: what stands about in one room is part of it, so a shelf at the wall doesn't make the wall
 * any further from the room.
 */
export function planFloor(grid: Grid, openings: readonly Rect[], ground?: Grid): FloorPlan {
  const height = grid.length;
  const width = grid[0]?.length ?? 0;
  const floor = new Uint8Array(width * height);
  grid.forEach((row, y) =>
    row.forEach((cell, x) => (floor[y * width + x] = cell === WALL ? 0 : 1)),
  );
  for (const { x, y, width: w, height: h } of openings) {
    for (let row = y; row < y + h; row += 1) floor.fill(0, row * width + x, row * width + x + w);
  }

  const regions = new Int32Array(width * height).fill(NOWHERE);
  const sizes: number[] = [];
  for (let start = 0; start < floor.length; start += 1) {
    if (!floor[start] || regions[start] !== NOWHERE) continue;
    const region = sizes.length;
    const queue = [start];
    regions[start] = region;
    for (let at = 0; at < queue.length; at += 1) {
      for (const next of around(queue[at]!, width, height)) {
        if (!floor[next] || regions[next] !== NOWHERE) continue;
        regions[next] = region;
        queue.push(next);
      }
    }
    sizes.push(queue.length);
  }
  if (ground) {
    const isWall = (cell: number) => ground[Math.floor(cell / width)]![cell % width] === WALL;
    const isProp = (cell: number) =>
      !floor[cell] && grid[Math.floor(cell / width)]![cell % width] === WALL && !isWall(cell);
    const atDoors = new Set<number>();
    for (const { x, y, width: w, height: h } of openings) {
      for (let row = y; row < y + h; row += 1) {
        for (let column = x; column < x + w; column += 1) {
          for (const next of around(row * width + column, width, height)) {
            atDoors.add(regions[next]!);
          }
        }
      }
    }
    /** A bit of floor shut in behind a bed. */
    const isNook = (region: number) => sizes[region]! < GAP_CELLS && !atDoors.has(region);
    const partOf = new Map<number, number>();
    const looked = new Set<number>();
    for (let start = 0; start < floor.length; start += 1) {
      if (looked.has(start) || !isProp(start)) continue;
      const group = [start];
      const beside = new Set<number>();
      looked.add(start);
      for (let at = 0; at < group.length; at += 1) {
        for (const next of around(group[at]!, width, height)) {
          if (floor[next]) beside.add(regions[next]!);
          else if (!looked.has(next) && isProp(next)) {
            looked.add(next);
            group.push(next);
          }
        }
      }
      // Between two rooms it is what parts them.
      const rooms = [...beside].filter((region) => !isNook(region));
      if (rooms.length !== 1) continue;
      const room = rooms[0]!;
      for (const cell of group) regions[cell] = room;
      sizes[room]! += group.length;
      for (const region of beside) if (region !== room) partOf.set(region, room);
    }
    if (partOf.size > 0) {
      regions.forEach((region, cell) => (regions[cell] = partOf.get(region) ?? region));
    }
  }

  const sided = openings.map((opening) => ({
    opening,
    ...sidesOf(opening, regions, width, height),
  }));
  const joined = sided.flatMap(({ sides }) => sides.map(({ region }) => region));
  const main = joined.reduce(
    (best, region) => ((sizes[region] ?? 0) > (sizes[best] ?? 0) ? region : best),
    NOWHERE,
  );
  // How many doors stand between each room and the main one.
  const steps = new Map([[main, 0]]);
  for (let changed = true; changed;) {
    changed = false;
    for (const { sides } of sided) {
      for (const [from, to] of [sides, [sides[1], sides[0]]] as const) {
        const far = steps.get(from.region);
        if (far === undefined || to.region === NOWHERE) continue;
        if ((steps.get(to.region) ?? Infinity) <= far + 1) continue;
        steps.set(to.region, far + 1);
        changed = true;
      }
    }
  }
  const depth = ({ region }: Side) => steps.get(region) ?? 0;
  const doors = sided.map(({ opening, facing, sides: [a, b] }): DoorPlan => ({
    opening,
    facing,
    sides: depth(b) > depth(a) ? [b, a] : [a, b],
    parts: depth(a) !== depth(b),
  }));
  return { width, height, regions, doors, main };
}

function* around(cell: number, width: number, height: number, corners = false): Generator<number> {
  const x = cell % width;
  const y = (cell - x) / width;
  for (const [dx, dy] of corners ? [...NEIGHBOURS, ...CORNERS] : NEIGHBOURS) {
    if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
    yield cell + dx + dy * width;
  }
}

function sidesOf(
  { x, y, width: w, height: h }: Rect,
  regions: Int32Array,
  width: number,
  height: number,
): { facing: boolean; sides: [Side, Side] } {
  const side = (where: Side["where"], cells: readonly (readonly [number, number])[]): Side => {
    const seen = cells
      .filter(([cx, cy]) => cx >= 0 && cx < width && cy >= 0 && cy < height)
      .map(([cx, cy]) => regions[cy * width + cx]!)
      .filter((region) => region !== NOWHERE);
    return { where, region: seen[seen.length >> 1] ?? NOWHERE };
  };
  const row = (at: number) => Array.from({ length: w }, (_, i) => [x + i, at] as const);
  const column = (at: number) => Array.from({ length: h }, (_, i) => [at, y + i] as const);
  const upDown: [Side, Side] = [side("above", row(y - 1)), side("below", row(y + h))];
  const across: [Side, Side] = [side("left", column(x - 1)), side("right", column(x + w))];
  const leads = ([a, b]: [Side, Side]) => a.region !== NOWHERE && b.region !== NOWHERE;
  const parts = (pair: [Side, Side]) => leads(pair) && pair[0].region !== pair[1].region;
  // An area drawn too large touches a room on three sides; the way through is the
  // one that goes from one room to another.
  const facing = parts(upDown) || (!parts(across) && (leads(upDown) || !leads(across)));
  return { facing, sides: facing ? upDown : across };
}

export function regionAt(plan: FloorPlan, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= plan.width || y >= plan.height) return NOWHERE;
  return plan.regions[y * plan.width + x]!;
}

/**
 * One byte a cell: 1 where it is dark for somebody standing in `viewer`. They see
 * their own room and the main one, and every room that open doors lead to from
 * those. A room that no door leads to is never dark.
 */
export function darkCells(plan: FloorPlan, open: readonly boolean[], viewer: number): Uint8Array {
  const { width, height, regions, doors, main } = plan;
  const seen = new Set([main, viewer]);
  for (let changed = true; changed;) {
    changed = false;
    doors.forEach(({ sides: [a, b] }, index) => {
      if (!open[index] || seen.has(a.region) === seen.has(b.region)) return;
      seen.add(a.region).add(b.region);
      changed = true;
    });
  }
  const joined = new Set(doors.flatMap(({ sides }) => sides.map(({ region }) => region)));
  const hidden = new Set([...joined].filter((region) => !seen.has(region)));
  hidden.delete(NOWHERE);
  const dark = new Uint8Array(width * height);
  if (hidden.size === 0) return dark;

  // A wall is dark when a dark room is nearer than one that can be seen.
  const sizes = new Map<number, number>();
  for (const region of regions) sizes.set(region, (sizes.get(region) ?? 0) + 1);
  const isFill = (cell: number) => {
    const region = regions[cell]!;
    if (region === NOWHERE) return true;
    return !joined.has(region) && region !== viewer && sizes.get(region)! < GAP_CELLS;
  };
  const isHidden = (cell: number) => hidden.has(regions[cell]!);
  const isSeen = (cell: number) => !isHidden(cell) && !isFill(cell);
  const [toDark, toSeen] = [isHidden, isSeen].map((from) => distances(plan, from, isFill));
  // As far from both over the corners, it belongs to the one that is nearer along the walls.
  const [alongDark, alongSeen] = [isHidden, isSeen].map((from) =>
    distances(plan, from, isFill, false),
  );
  // The front of a wall is seen by whoever stands below it, past a bench or a plant.
  const isFront = (cell: number) => {
    let below = cell;
    for (let step = 0; step <= WALL_DEPTH && isFill(below); step += 1) below += width;
    return below < dark.length && isSeen(below);
  };
  for (let cell = 0; cell < dark.length; cell += 1) {
    if (toDark![cell]! > WALL_DEPTH || toDark![cell]! > toSeen![cell]!) continue;
    const isTie = toDark![cell] === toSeen![cell];
    dark[cell] = isTie && (alongDark![cell]! >= alongSeen![cell]! || isFront(cell)) ? 0 : 1;
  }
  // A doorway shows as long as somebody can stand on one side of it and look.
  for (const { opening, sides } of doors) {
    const unseen = sides.every(({ region }) => hidden.has(region)) ? 1 : 0;
    for (let y = opening.y; y < opening.y + opening.height; y += 1) {
      dark.fill(unseen, y * width + opening.x, y * width + opening.x + opening.width);
    }
  }
  return dark;
}

/** Steps from the nearest starting cell going only through `through`, with or without corners. */
function distances(
  { width, height }: FloorPlan,
  from: (cell: number) => boolean,
  through: (cell: number) => boolean,
  corners = true,
): Float64Array {
  const steps = new Float64Array(width * height).fill(Infinity);
  let edge: number[] = [];
  for (let cell = 0; cell < steps.length; cell += 1) {
    if (!from(cell)) continue;
    steps[cell] = 0;
    edge.push(cell);
  }
  const most = corners ? WALL_DEPTH : 2 * WALL_DEPTH;
  for (let step = 1; step <= most && edge.length > 0; step += 1) {
    const next: number[] = [];
    for (const cell of edge) {
      for (const to of around(cell, width, height, corners)) {
        if (steps[to]! <= step || !through(to)) continue;
        steps[to] = step;
        next.push(to);
      }
    }
    edge = next;
  }
  return steps;
}

/** The box around a room, in cells. */
export function boundsOf({ regions, width }: FloorPlan, region: number): Rect {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  regions.forEach((one, cell) => {
    if (one !== region) return;
    const x = cell % width;
    const y = (cell - x) / width;
    [left, top] = [Math.min(left, x), Math.min(top, y)];
    [right, bottom] = [Math.max(right, x), Math.max(bottom, y)];
  });
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** Where somebody stands to use the door from one side, in pixels. */
export function standingPlace(opening: Rect, where: Side["where"], tile: number): Rect {
  const REACH = 1.5 * tile;
  const x = opening.x * tile;
  const y = opening.y * tile;
  const width = opening.width * tile;
  const height = opening.height * tile;
  if (where === "above") return { x, y: y - REACH, width, height: REACH };
  if (where === "below") return { x, y: y + height, width, height: REACH };
  if (where === "left") return { x: x - REACH, y, width: REACH, height };
  return { x: x + width, y, width: REACH, height };
}
