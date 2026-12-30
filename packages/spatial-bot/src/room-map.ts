import type { WorldPoint } from "./bot-context.js";

/**
 * Where an NPC can walk, read from the same files the game client loads: the WAM,
 * its Tiled map and the collections its placed props come from. The rules follow
 * WorkAdventure's GameMapFrontWrapper and PathfindingManager, so an NPC takes a
 * route a player's own click would.
 */
export interface RoomMap {
  width: number;
  height: number;
  tileWidth: number;
  tileHeight: number;
  /** What a step onto each cell costs, row by row. Infinity is a wall. */
  costs: Float64Array;
  /** Avatar positions a newcomer may start from. Never empty. */
  entryPoints: readonly WorldPoint[];
  /** Where a step also leads: over a ladder, a rope or the like, by the cell it starts from. */
  crossings: ReadonlyMap<number, readonly number[]>;
  /** Every lamp in the room, compiled in or placed in the editor. */
  lamps: readonly Lamp[];
}

export interface Lamp {
  /** Its name in the room's `lightSwitches`. */
  light: string;
  /** The ground it stands on or hangs over, in pixels. */
  ground: WorldPoint;
}

export interface RoomMapSource {
  wamUrl: string;
  /** Map storage as browsers reach it, and as this process does. */
  publicMapStorageUrl: string;
  internalMapStorageUrl: string;
}

export interface LoadRoomMapOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Told about a prop collection that could not be read; its props don't block. */
  onWarning?: (message: string) => void;
}

const FLOOR = 1;
/** The game's own weights: walk round these unless there is no other way. */
export const EXIT = 100;
const AREA = 50;
const DIAGONAL = 1.4;
/** What a crossing costs on top of its length: nobody takes one to save a few steps. */
const CROSSING = 6;
/** An avatar's position is its picture's centre; its feet are this far below. */
export const FEET_OFFSET_PX = 16;
/** Half of the avatar's 16 px hitbox, kept inside the tile it stops on. */
const BODY_MARGIN_PX = 8;
/** Tiled keeps a tile's flips in the top four bits of its id. */
const GID_MASK = 0x0fffffff;

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(record) : []);

export interface RoomFiles {
  wam: Record<string, unknown>;
  tiled: Record<string, unknown>;
  /** The prop collections that could be read, with the address each is known by. */
  collections: readonly { url: string; file: Record<string, unknown> }[];
}

export async function loadRoomMap(
  source: RoomMapSource,
  options: LoadRoomMapOptions = {},
): Promise<RoomMap> {
  const { wam, tiled, collections } = await readRoomFiles(source, options);
  return buildRoomMap(
    wam,
    tiled,
    collections.map(({ file }) => file),
  );
}

export async function readRoomFiles(
  source: RoomMapSource,
  options: LoadRoomMapOptions = {},
): Promise<RoomFiles> {
  const read = async (url: string): Promise<Json> => {
    const response = await (options.fetch ?? fetch)(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
    if (!response.ok) throw new Error(`${new URL(url).pathname} answered HTTP ${response.status}.`);
    return record(await response.json());
  };
  const wam = await read(internalUrl(source.wamUrl, source));
  if (typeof wam.mapUrl !== "string") throw new Error("The room's WAM names no map.");
  // Older rooms still name collections that aren't ours. No room uses a prop of theirs, and asking
  // for them goes out over the internet and back, which can hold a fight up for seconds.
  const collectionUrls = list(wam.entityCollections).flatMap(({ url }) => {
    if (typeof url !== "string" || url.startsWith("/")) return [];
    const { href } = new URL(url, source.wamUrl);
    return isInside(internalUrl(href, source), source) ? [href] : [];
  });
  const [tiled, collections] = await Promise.all([
    read(internalUrl(new URL(wam.mapUrl, source.wamUrl).toString(), source)),
    Promise.all(
      collectionUrls.map(async (url) => {
        try {
          return [{ url, file: await read(internalUrl(url, source)) }];
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          options.onWarning?.(`Prop collection skipped: ${reason}`);
          return [];
        }
      }),
    ),
  ]);
  return { wam, tiled, collections: collections.flat() };
}

const isInside = (url: string, source: Pick<RoomMapSource, "internalMapStorageUrl">): boolean =>
  new URL(url).origin === new URL(source.internalMapStorageUrl).origin;

/** Read map files inside the compose network instead of through the front door. */
function internalUrl(
  url: string,
  source: Pick<RoomMapSource, "publicMapStorageUrl" | "internalMapStorageUrl">,
): string {
  const outside = `${source.publicMapStorageUrl.replace(/\/+$/u, "")}/`;
  return url.startsWith(outside)
    ? `${source.internalMapStorageUrl.replace(/\/+$/u, "")}/${url.slice(outside.length)}`
    : url;
}

export function buildRoomMap(wam: Json, tiled: Json, collections: readonly Json[]): RoomMap {
  const { width, height, tilewidth, tileheight } = tiled;
  for (const size of [width, height, tilewidth, tileheight]) {
    if (!Number.isSafeInteger(size) || (size as number) <= 0) {
      throw new Error("The room's Tiled map has no usable size.");
    }
  }
  const map = {
    width: width as number,
    height: height as number,
    tileWidth: tilewidth as number,
    tileHeight: tileheight as number,
  };
  const costs = new Float64Array(map.width * map.height).fill(FLOOR);
  const paint = (column: number, row: number, cost: number): void => {
    if (column < 0 || row < 0 || column >= map.width || row >= map.height) return;
    const index = row * map.width + column;
    costs[index] = Math.max(costs[index]!, cost);
  };

  const tileCosts = readTileCosts(list(tiled.tilesets));
  const layers = tileLayers(list(tiled.layers));
  for (const layer of layers) {
    const isExit = property(layer, "exitUrl") !== undefined;
    layerTiles(layer, map).forEach((gid, index) => {
      if (gid === 0) return;
      const cost = tileCosts.get(gid) ?? (isExit ? EXIT : FLOOR);
      costs[index] = Math.max(costs[index]!, cost);
    });
  }

  for (const area of list(wam.areas)) {
    const kinds = list(area.properties).map(({ type }) => type);
    const avoided = ["jitsiRoomProperty", "livekitRoomProperty", "personalAreaPropertyData"];
    const isExit = kinds.includes("exit");
    if (!isExit && !kinds.some((kind) => avoided.includes(kind as string))) continue;
    const box = rectangle(area);
    if (!box) continue;
    const right = Math.ceil((box.x + box.width) / map.tileWidth);
    const bottom = Math.ceil((box.y + box.height) / map.tileHeight);
    for (let row = Math.floor(box.y / map.tileHeight); row < bottom; row += 1) {
      for (let column = Math.floor(box.x / map.tileWidth); column < right; column += 1) {
        paint(column, row, isExit ? EXIT : AREA);
      }
    }
  }

  for (const { cells } of propsOn(wam, collections, map)) {
    for (const cell of cells) costs[cell] = Infinity;
  }

  return {
    ...map,
    costs,
    crossings: readCrossings(tiled, map),
    entryPoints: entryPoints(wam, layers, { ...map, costs }),
    lamps: readLamps(wam, tiled, propFootprints(collections), map),
  };
}

/**
 * Where the map's crossings lead (packages/wa-maps/src/crossings.ts). NPCs stay on the ground, so
 * those with an end on a roof are left out.
 */
function readCrossings(tiled: Json, { width }: { width: number }): Map<number, number[]> {
  const ways = new Map<number, number[]>();
  const written = property(tiled, "crossings");
  if (typeof written !== "string") return ways;
  const roofs = property(tiled, "roofs");
  const floors = list(record(typeof roofs === "string" ? JSON.parse(roofs) : {}).roofs).flatMap(
    ({ floor }) => floor as [x: number, y: number, w: number][],
  );
  const isRoof = ([x, y]: readonly number[]) =>
    floors.some(([left, row, w]) => row === y && x! >= left && x! < left + w);
  for (const { from, to, oneWay } of list(JSON.parse(written))) {
    const ends = [from, to] as [number, number][];
    if (ends.some(isRoof)) continue;
    const [start, end] = ends.map(([x, y]) => y * width + x) as [number, number];
    ways.set(start, [...(ways.get(start) ?? []), end]);
    if (!oneWay) ways.set(end, [...(ways.get(end) ?? []), start]);
  }
  return ways;
}

/** The props placed in the editor that block, and the cells each one blocks. */
export function propsOn(
  wam: Json,
  collections: readonly Json[],
  map: Pick<RoomMap, "width" | "height" | "tileWidth" | "tileHeight">,
): { tags: string[]; cells: number[] }[] {
  const footprints = propFootprints(collections);
  const tags = new Map(
    collections.flatMap((collection) =>
      list(collection.collection).map((prop) => [
        String(propId(collection, prop)),
        Array.isArray(prop.tags) ? prop.tags.map(String) : [],
      ]),
    ),
  );
  return Object.values(record(wam.entities)).flatMap((entity) => {
    const { x, y, prefabRef } = record(entity);
    const key = String(record(prefabRef).id);
    const footprint = footprints.get(key);
    if (!footprint || typeof x !== "number" || typeof y !== "number") return [];
    const left = Math.floor(x / map.tileWidth);
    const top = Math.floor(y / map.tileHeight);
    const cells = footprint.flatMap((row, down) =>
      row.flatMap((cell, right) => {
        const [column, line] = [left + right, top + down];
        const isOn = column >= 0 && line >= 0 && column < map.width && line < map.height;
        return cell === 1 && isOn ? [line * map.width + column] : [];
      }),
    );
    return [{ tags: tags.get(key) ?? [], cells }];
  });
}

/** The lamps among the room's lights, as packages/wa-maps/src/light/room-light.ts lists them. */
function readLamps(
  wam: Json,
  tiled: Json,
  footprints: Map<string, number[][]>,
  map: Pick<RoomMap, "tileWidth" | "tileHeight">,
): Lamp[] {
  const value = property(tiled, "roomLight");
  if (typeof value !== "string") return [];
  const { lights, props } = record(JSON.parse(value));
  const compiled = (Array.isArray(lights) ? lights : []).flatMap((entry): Lamp[] => {
    const [x, y, , column, row, kind] = entry as [number, number, number, number, number, string];
    return kind === "lamp" ? [{ light: `${column},${row}`, ground: { x, y } }] : [];
  });
  const kinds = record(props);
  const placed = Object.entries(record(wam.entities)).flatMap(([light, entity]): Lamp[] => {
    const { x, y, prefabRef } = record(entity);
    const { id } = record(prefabRef);
    const name = String(id).slice(String(id).lastIndexOf(":") + 1);
    const known = Object.hasOwn(kinds, name) ? kinds[name] : undefined;
    if (!Array.isArray(known) || known[1] !== "lamp") return [];
    if (typeof x !== "number" || typeof y !== "number") return [];
    const cells = footprints.get(String(id)) ?? [[0]];
    const ground = {
      x: x + (cells[0]!.length * map.tileWidth) / 2,
      y: y + (cells.length - 0.5) * map.tileHeight,
    };
    return [{ light, ground }];
  });
  return [...compiled, ...placed];
}

/** How far from a lamp, in tiles, a keeper may stand to tend it. */
const LAMP_REACH = 4;

/**
 * A round of the room's lamps for an avatar setting out from `from`, always on to
 * the nearest one left, with the open tile to tend each from: just below it where
 * that can be walked to. A lamp nobody can get near comes last, with no tile.
 */
export function lampRound(
  map: RoomMap,
  from: WorldPoint,
): { light: string; stand: WorldPoint | null }[] {
  const reach = LAMP_REACH * map.tileWidth;
  const stands = map.lamps.map(({ light, ground }) => {
    const below = { x: ground.x, y: ground.y + map.tileHeight };
    const stand = [...map.costs.keys()]
      .filter((cell) => map.costs[cell] === FLOOR)
      .map((cell) => {
        const { x, y } = standingOn(map, cell % map.width, Math.floor(cell / map.width));
        return { x, y: y + FEET_OFFSET_PX };
      })
      .filter((point) => distance(point, below) <= reach)
      .sort((left, right) => distance(left, below) - distance(right, below))
      .find((point) => findRoute(map, from, point) !== null);
    return { light, stand: stand ?? null };
  });
  const round: typeof stands = [];
  let left = stands.filter(({ stand }) => stand !== null);
  for (let at = from; left.length > 0; at = round.at(-1)!.stand!) {
    const next = left.reduce((best, lamp) =>
      distance(at, lamp.stand!) < distance(at, best.stand!) ? lamp : best,
    );
    round.push(next);
    left = left.filter((lamp) => lamp !== next);
  }
  return [...round, ...stands.filter(({ stand }) => stand === null)];
}

const distance = (left: WorldPoint, right: WorldPoint): number =>
  Math.hypot(left.x - right.x, left.y - right.y);

/** Tile ids that block, or that lead out of the room. */
function readTileCosts(tilesets: readonly Json[]): Map<number, number> {
  const costs = new Map<number, number>();
  for (const tileset of tilesets) {
    if (typeof tileset.source === "string") {
      throw new Error("The room's Tiled map keeps a tileset in a separate file.");
    }
    const first = tileset.firstgid;
    if (typeof first !== "number") continue;
    for (const tile of list(tileset.tiles)) {
      if (typeof tile.id !== "number") continue;
      if (property(tile, "collides")) costs.set(first + tile.id, Infinity);
      else if (property(tile, "exitUrl") || property(tile, "exitSceneUrl")) {
        costs.set(first + tile.id, EXIT);
      }
    }
  }
  return costs;
}

/** Every layer of tiles that is drawn, whatever group it is in. */
export function tileLayers(layers: readonly Json[]): Json[] {
  return layers.flatMap((layer) => {
    if (layer.visible === false) return [];
    if (layer.type === "group") return tileLayers(list(layer.layers));
    return layer.type === "tilelayer" ? [layer] : [];
  });
}

/** The tile on each cell, without its flips; 0 is none. */
export function layerTiles(layer: Json, map: Pick<RoomMap, "width" | "height">): number[] {
  if (!Array.isArray(layer.data) || layer.data.length !== map.width * map.height) {
    throw new Error(`Map layer ${JSON.stringify(layer.name)} is not a plain list of tiles.`);
  }
  return (layer.data as number[]).map((gid) => gid & GID_MASK);
}

function property(holder: Json, name: string): unknown {
  return list(holder.properties).find((entry) => entry.name === name)?.value;
}

/** Props are found by this alone, so a set of them may change its name. The oldest collection files carry no ids, so they are made here. */
const propId = (collection: Json, { id, name, color, direction }: Json): unknown =>
  id ?? [collection.collectionName, name, color, direction].map(String).join(":");

function propFootprints(collections: readonly Json[]): Map<string, number[][]> {
  const footprints = new Map<string, number[][]>();
  for (const collection of collections) {
    for (const prop of list(collection.collection)) {
      if (!Array.isArray(prop.collisionGrid)) continue;
      footprints.set(String(propId(collection, prop)), prop.collisionGrid as number[][]);
    }
  }
  return footprints;
}

function rectangle(area: Json): { x: number; y: number; width: number; height: number } | null {
  const { x, y, width, height } = area;
  return [x, y, width, height].every((value) => typeof value === "number")
    ? (area as { x: number; y: number; width: number; height: number })
    : null;
}

type Grid = Omit<RoomMap, "entryPoints" | "lamps" | "crossings">;

/** The same order the client looks in: a default start area, then the start layer. */
function entryPoints(wam: Json, layers: readonly Json[], map: Grid): WorldPoint[] {
  const open = (cells: readonly number[]): WorldPoint[] =>
    cells
      .filter((index) => map.costs[index] !== Infinity)
      .map((index) => standingOn(map, index % map.width, Math.floor(index / map.width)));

  const inStartAreas = list(wam.areas)
    .filter((area) =>
      list(area.properties).some(({ type, isDefault }) => type === "start" && isDefault === true),
    )
    .flatMap((area) => {
      const box = rectangle(area);
      if (!box) return [];
      return [...map.costs.keys()].filter((index) => {
        const x = ((index % map.width) + 0.5) * map.tileWidth;
        const y = (Math.floor(index / map.width) + 0.5) * map.tileHeight;
        return x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
      });
    });
  const startLayer = layers.find(
    ({ name }) => typeof name === "string" && /(?:^|\/)start$/u.test(name),
  );
  const onStartLayer = startLayer
    ? layerTiles(startLayer, map).flatMap((gid, index) => (gid === 0 ? [] : [index]))
    : [];
  for (const cells of [inStartAreas, onStartLayer]) {
    const points = open(cells);
    if (points.length > 0) return points;
  }
  throw new Error("The room has no open place to enter by.");
}

/** Where an avatar is drawn when it stands in the middle of a tile. */
function standingOn(map: Grid, column: number, row: number): WorldPoint {
  return {
    x: (column + 0.5) * map.tileWidth,
    y: (row + 0.5) * map.tileHeight - FEET_OFFSET_PX,
  };
}

/**
 * The points an avatar at `from` walks through to put its feet on `target`, or
 * null when no route exists. Diagonal steps never cut the corner of a wall.
 */
export function findRoute(map: RoomMap, from: WorldPoint, target: WorldPoint): WorldPoint[] | null {
  const start = cellAt(map, { x: from.x, y: from.y + FEET_OFFSET_PX });
  const goal = cellAt(map, target);
  if (start === null || goal === null || map.costs[goal] === Infinity) return null;
  const column = (cell: number): number => cell % map.width;
  const row = (cell: number): number => Math.floor(cell / map.width);
  /** By the way a crow would fly from one cell to the other. */
  const between = (one: number, other: number): number => {
    const across = Math.abs(column(one) - column(other));
    const down = Math.abs(row(one) - row(other));
    return Math.max(across, down) + (DIAGONAL - 1) * Math.min(across, down);
  };
  const remaining = (cell: number): number => between(cell, goal);

  const spent = new Map([[start, 0]]);
  const cameFrom = new Map<number, number>();
  const settled = new Set<number>();
  const open = new CellQueue();
  open.push(start, remaining(start));
  for (let cell = open.pop(); cell !== undefined; cell = open.pop()) {
    if (cell === goal) break;
    if (settled.has(cell)) continue;
    settled.add(cell);
    const step = (next: number, cost: number): void => {
      const total = spent.get(cell)! + cost;
      if (total >= (spent.get(next) ?? Infinity)) return;
      spent.set(next, total);
      cameFrom.set(next, cell);
      open.push(next, total + remaining(next));
    };
    for (const next of map.crossings.get(cell) ?? []) {
      if (map.costs[next] !== Infinity) step(next, between(cell, next) + CROSSING);
    }
    for (const [right, down] of STEPS) {
      const nextColumn = column(cell) + right;
      const nextRow = row(cell) + down;
      if (nextColumn < 0 || nextRow < 0 || nextColumn >= map.width || nextRow >= map.height) {
        continue;
      }
      const next = nextRow * map.width + nextColumn;
      if (map.costs[next] === Infinity) continue;
      const diagonal = right !== 0 && down !== 0;
      if (
        diagonal &&
        (map.costs[cell + right] === Infinity || map.costs[cell + down * map.width] === Infinity)
      ) {
        continue;
      }
      step(next, map.costs[next]! * (diagonal ? DIAGONAL : 1));
    }
  }
  if (goal !== start && !cameFrom.has(goal)) return null;

  const cells = [goal];
  while (cells[0] !== start) cells.unshift(cameFrom.get(cells[0]!)!);
  const route = cells.slice(1).map((cell) => standingOn(map, column(cell), row(cell)));
  route.pop();
  // The last point is the exact target, held far enough in to keep the feet on
  // its tile.
  const inside = target.x - column(goal) * map.tileWidth;
  const below = target.y - row(goal) * map.tileHeight;
  route.push({
    x:
      column(goal) * map.tileWidth +
      Math.min(Math.max(inside, BODY_MARGIN_PX), map.tileWidth - BODY_MARGIN_PX),
    y:
      row(goal) * map.tileHeight +
      Math.min(Math.max(below, BODY_MARGIN_PX), map.tileHeight - BODY_MARGIN_PX) -
      FEET_OFFSET_PX,
  });
  return route;
}

const STEPS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
] as const;

function cellAt(map: RoomMap, point: WorldPoint): number | null {
  const column = Math.floor(point.x / map.tileWidth);
  const row = Math.floor(point.y / map.tileHeight);
  return column >= 0 && row >= 0 && column < map.width && row < map.height
    ? row * map.width + column
    : null;
}

/** A binary heap: the cell with the shortest estimated route comes out first. */
class CellQueue {
  private readonly entries: { cell: number; estimate: number }[] = [];

  public push(cell: number, estimate: number): void {
    const { entries } = this;
    let at = entries.push({ cell, estimate }) - 1;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (entries[parent]!.estimate <= entries[at]!.estimate) break;
      [entries[parent], entries[at]] = [entries[at]!, entries[parent]!];
      at = parent;
    }
  }

  public pop(): number | undefined {
    const { entries } = this;
    const first = entries[0];
    const last = entries.pop();
    if (!first || !last) return undefined;
    if (entries.length > 0) {
      entries[0] = last;
      let at = 0;
      for (;;) {
        let least = at;
        for (const child of [at * 2 + 1, at * 2 + 2]) {
          if (child < entries.length && entries[child]!.estimate < entries[least]!.estimate) {
            least = child;
          }
        }
        if (least === at) break;
        [entries[least], entries[at]] = [entries[at]!, entries[least]!];
        at = least;
      }
    }
    return first.cell;
  }
}
