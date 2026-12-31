/**
 * What a room is made of, read from two files: the Tiled map (.tmj) and
 * the map storage's notes on it (.wam). Pure arithmetic, used by the server and by the browser, which
 * have to agree on where the walls are.
 */
import type { Cell } from "./paths.ts";
import {
  heightOf,
  type HighBox,
  levelOfArea,
  onGroundOnly,
  overGround,
  roofEdges,
  roofsOf,
  zOf,
} from "./roofs.ts";
import { stageFloor } from "./stage.ts";

export const TILE = 32;
/** The part of a figure that bumps into things: its feet. */
export const FEET = { w: 20, h: 14 };
/** The game's scripts give a figure's place as its middle, this far above its feet. */
export const MIDDLE_ABOVE_FEET = 16;
/** A tile's number, without how it is turned. */
export const GID = 0x0f_ff_ff_ff;

export interface Point {
  x: number;
  y: number;
  /** How high they are, as RPG-JS counts it: 0 on the ground (roofs.ts). */
  z?: number;
}
export interface Box extends Point {
  width: number;
  height: number;
}
export interface Property {
  name: string;
  type?: string;
  value: unknown;
}
export interface TiledObject extends Box {
  name: string;
  type?: string;
  class?: string;
  properties?: Property[];
}
export interface Layer {
  type: string;
  name: string;
  visible?: boolean;
  opacity?: number;
  offsety?: number;
  data?: number[];
  layers?: Layer[];
  objects?: TiledObject[];
  properties?: Property[];
}
export interface Tileset {
  name?: string;
  firstgid: number;
  image: string;
  columns: number;
  tilecount: number;
  imagewidth: number;
  imageheight: number;
  margin?: number;
  spacing?: number;
  tiles?: {
    id: number;
    animation?: { tileid: number; duration: number }[];
    properties?: Property[];
  }[];
}
export interface TiledMap {
  width: number;
  height: number;
  layers: Layer[];
  tilesets: Tileset[];
  properties?: Property[];
}
interface AreaProperty {
  type: string;
  url?: string;
  areaName?: string;
  isDefault?: boolean;
  /** Whose home it is. */
  ownerId?: string | null;
}
export interface Area extends Box {
  id: string;
  name: string;
  properties: AreaProperty[];
  /** The only height it is for, in rows. Without one, it is for everybody over that ground. */
  level?: number;
}
export type Entity = Point & { prefabRef: { collectionName: string; id: string } };
export interface Wam {
  mapUrl: string;
  entities: Record<string, Entity>;
  entityCollections: { url: string }[];
  areas: Area[];
}
export interface Prop {
  id: string;
  imagePath: string;
  depthOffset?: number;
  collisionGrid?: number[][];
}
export type Props = ReadonlyMap<string, Prop>;
/** What became of the props of a room: where they stand now, or nothing for the ones taken away. */
export interface PropChange {
  room: string;
  props: Record<string, Entity | null>;
  collections: Wam["entityCollections"];
}
/** Pictures players drew are in a list of our own server, not in the room's. */
export const isAddedArt = (prefab: string): boolean => prefab.startsWith("art:");

export interface Exit extends Box {
  /** The room it leads to, as a path on this site, with the place to arrive at after a #. */
  to: string;
  /** Whoever stands at it goes in only when they walk at it, not along the street past it. */
  isFront: boolean;
  level?: number;
}

export const property = (from: { properties?: Property[] }, name: string): unknown =>
  from.properties?.find((one) => one.name === name)?.value;

/** Marks the areas of a map with roofs with how high they are. */
export function markLevels(map: TiledMap, wam: Wam): void {
  if (!roofsOf(map).heights.length) return;
  for (const area of wam.areas) area.level = levelOfArea(map, area);
}

/** Every layer that isn't a folder, with its folders' names in front: "above/roof". */
export function* allLayers(
  layers: Layer[],
  inside = "",
  shown = true,
): Generator<[string, Layer, boolean]> {
  for (const layer of layers) {
    const visible = shown && layer.visible !== false;
    if (layer.type === "group")
      yield* allLayers(layer.layers ?? [], `${inside}${layer.name}/`, visible);
    else yield [`${inside}${layer.name}`, layer, visible];
  }
}

/** Drawn by staff in the map editor or on the Maps page, or else in the map file. */
export function areaCalled(name: string, map: TiledMap, wam: Wam): Box | undefined {
  return (
    wam.areas.find((area) => area.name === name) ??
    [...allLayers(map.layers)]
      .flatMap(([, { objects }]) => objects ?? [])
      .find((one) => one.name === name && one.width && one.height)
  );
}

/** Where a map file says another file is. */
export const beside = (file: string, name: string): string => new URL(name, file).toString();

export const feetOf = ({ x, y }: Point): Point => ({ x: x + FEET.w / 2, y: y + FEET.h / 2 });
/** RPG-JS counts from the top left of the feet, the game's scripts from the figure's middle. */
export const toMiddle = (at: Point): Point => ({
  ...at,
  x: feetOf(at).x,
  y: feetOf(at).y - MIDDLE_ABOVE_FEET,
});
export const fromMiddle = ({ x, y, ...high }: Point): Point => ({
  ...high,
  x: x - FEET.w / 2,
  y: y + MIDDLE_ABOVE_FEET - FEET.h / 2,
});

/** Where a figure's middle is while they stand in the middle of this. */
export const middleOfBox = ({ x, y, width, height }: Box): Point => ({
  x: x + width / 2,
  y: y + height / 2 - MIDDLE_ABOVE_FEET,
});

/** The square somebody stands on, by their figure's middle, and that middle on a square. */
export const cellOf = ({ x, y }: Point): Cell => [
  Math.floor(x / TILE),
  Math.floor((y + MIDDLE_ABOVE_FEET) / TILE),
];
export const middleOf = ([column, row]: Cell): Point => ({
  x: (column + 0.5) * TILE,
  y: row * TILE,
});
export const standsIn = (
  at: Point,
  { x, y, width, height, level }: Box & { level?: number },
): boolean => {
  if (level !== undefined && heightOf(at) !== level) return false;
  const feet = feetOf(level === undefined ? overGround(at) : at);
  return feet.x >= x && feet.x < x + width && feet.y >= y && feet.y < y + height;
};

function solidTiles(map: TiledMap): Set<number> {
  const solid = new Set<number>();
  for (const { firstgid, tiles = [] } of map.tilesets) {
    for (const tile of tiles)
      if (property(tile, "collides") === true) solid.add(firstgid + tile.id);
  }
  return solid;
}

/** Which squares of the map itself stop people: solid tiles, and layers that are solid all over. */
function solidGround(map: TiledMap): boolean[] {
  const squares = new Array<boolean>(map.width * map.height).fill(false);
  const solid = solidTiles(map);
  for (const [, layer] of allLayers(map.layers)) {
    const all = layer.name === "collisions" || property(layer, "collides") === true;
    layer.data?.forEach((raw, i) => {
      if (raw && (all || solid.has((raw & GID) >>> 0))) squares[i] = true;
    });
  }
  return squares;
}

/** How far in front of a front door somebody still stands at it: their feet nearly touch it. */
const AT_DOOR_PX = 14;
/**
 * The doors drawn in the front of a house, seen from the street. Nobody can stand in one: they stop
 * in front of it, and go in from there. A way out, at the foot of a room, is an open doorway.
 */
export function frontDoors(map: TiledMap, wam: Wam, ground = solidGround(map)): Area[] {
  const isWall = (column: number, row: number) => ground[row * map.width + column] !== false;
  const { doors } = roofsOf(map);
  return wam.areas.filter(({ name, properties, x, y, width, height, level }) => {
    if (level)
      return doors.some((door) => door.y === Math.round(y / TILE) && door.height === level);
    if (!name.startsWith("door-") && !properties.some(({ type }) => type === "exit")) return false;
    const [left, top] = [Math.round(x / TILE), Math.round(y / TILE)];
    const [right, bottom] = [left + Math.round(width / TILE), top + Math.round(height / TILE)];
    const across = Array.from({ length: right - left }, (_, i) => left + i);
    return (
      bottom - top === 1 &&
      isWall(left - 1, top) &&
      isWall(right, top) &&
      across.every((at) => isWall(at, top - 1) && !isWall(at, top) && !isWall(at, bottom))
    );
  });
}
/** Where somebody stands who is at that door, or in that area. */
export const reachOf = (area: Box, fronts: readonly Box[]): Box =>
  fronts.includes(area) ? { ...area, height: area.height + AT_DOOR_PX } : area;

/** Which squares props and front doors stop people on, who are this high. */
function standingOn(map: TiledMap, wam: Wam, props: Props, level = 0): boolean[] {
  const squares = new Array<boolean>(map.width * map.height).fill(false);
  const roofs = roofsOf(map);
  const isFloor = stageFloor(map, wam);
  for (const { x, y, prefabRef } of Object.values(wam.entities ?? {})) {
    if (isFloor({ x, y }, props.get(prefabRef.id))) continue;
    props.get(prefabRef.id)?.collisionGrid?.forEach((line, down) =>
      line.forEach((blocked, along) => {
        const column = Math.floor(x / TILE) + along;
        const row = Math.floor(y / TILE) + down;
        const isOnMap = column >= 0 && column < map.width && row >= 0 && row < map.height;
        if (blocked && isOnMap && roofs.at(column, row) === level) {
          squares[row * map.width + column] = true;
        }
      }),
    );
  }
  // The edge of the roof is before a door up there.
  for (const { x, y, width } of level ? [] : frontDoors(map, wam).filter((one) => !one.level)) {
    const from = Math.round(y / TILE) * map.width + Math.round(x / TILE);
    squares.fill(true, from, from + Math.round(width / TILE));
  }
  return squares;
}

function solidSquares(map: TiledMap, wam: Wam, props: Props, level = 0): boolean[] {
  const covered = standingOn(map, wam, props, level);
  const roofs = roofsOf(map);
  const own = level
    ? covered.map((_, i) => {
        const [column, row] = [i % map.width, Math.floor(i / map.width)];
        return !roofs.isFloor(level, column, row) || roofs.isTaken(level, column, row);
      })
    : solidGround(map);
  return own.map((isSolid, i) => isSolid || covered[i]!);
}

/** The same, a line for each row: 1 where nobody can stand, or nobody on a roof this high. */
export function gridOf(map: TiledMap, wam: Wam, props: Props, level = 0): number[][] {
  const squares = solidSquares(map, wam, props, level);
  return Array.from({ length: map.height }, (_, row) =>
    squares.slice(row * map.width, (row + 1) * map.width).map(Number),
  );
}

/** As few boxes as easily found: runs along a row, and equal runs stacked. */
function boxes(squares: boolean[], columns: number, rows: number): Box[] {
  const done: Box[] = [];
  let open = new Map<string, Box>();
  for (let row = 0; row <= rows; row++) {
    const next = new Map<string, Box>();
    for (let column = 0; row < rows && column < columns; column++) {
      if (!squares[row * columns + column]) continue;
      const from = column;
      while (column < columns && squares[row * columns + column]) column++;
      const run = `${from}-${column}`;
      const box = open.get(run) ?? {
        x: from * TILE,
        y: row * TILE,
        width: (column - from) * TILE,
        height: 0,
      };
      box.height += TILE;
      open.delete(run);
      next.set(run, box);
    }
    done.push(...open.values());
    open = next;
  }
  return done;
}

export const wallsOf = (map: TiledMap): (HighBox & { id: string })[] =>
  [
    ...onGroundOnly(map, boxes(solidGround(map), map.width, map.height)),
    ...roofEdges(map),
    ...roofsOf(map).heights.flatMap((height) => {
      const taken = Array.from({ length: map.width * map.height }, (_, i) =>
        roofsOf(map).isTaken(height, i % map.width, Math.floor(i / map.width)),
      );
      return raised(boxes(taken, map.width, map.height), height);
    }),
  ].map((box, i) => ({ id: `wall-${i}`, ...box }));
const raised = (all: Box[], height: number): HighBox[] =>
  all.map((box) => ({ ...box, z: zOf(height), zHeight: 1 }));
/** Apart from the walls, because staff move props while people are in the room. */
export const propWallsOf = (map: TiledMap, wam: Wam, props: Props): HighBox[] => [
  ...onGroundOnly(map, boxes(standingOn(map, wam, props), map.width, map.height)),
  ...roofsOf(map).heights.flatMap((height) =>
    raised(boxes(standingOn(map, wam, props, height), map.width, map.height), height),
  ),
];

/**
 * Where whoever something solid was put down on goes: the nearest square they could have walked to
 * before, so nobody comes out behind a wall.
 */
export function squareAside(before: number[][], now: number[][], from: Cell): Cell | undefined {
  const seen = new Set([String(from)]);
  const next = [from];
  for (const [x, y] of next) {
    if (now[y]![x] === 0) return [x, y];
    for (const to of [
      [x, y + 1],
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
    ] as Cell[]) {
      if (before[to[1]]?.[to[0]] !== 0 || seen.has(String(to))) continue;
      seen.add(String(to));
      next.push(to);
    }
  }
  return undefined;
}

/** Only what is drawn as a building keeps sound out. A fence, a tree or a table doesn't. */
const KEEPS_SOUND = /^(?:structures|walls)/u;
export function soundMapOf(map: TiledMap, wam: Wam, props: Props) {
  const { width, height } = map;
  const solid = solidSquares(map, wam, props);
  const walls = new Uint8Array(width * height);
  for (const [, { name, data }] of allLayers(map.layers)) {
    if (KEEPS_SOUND.test(name)) data?.forEach((tile, i) => tile && solid[i] && (walls[i] = 1));
  }
  return { width, height, walls, doors: new Int16Array(width * height).fill(-1) };
}

/** Where somebody arrives: the named place, or else wherever the room's own start is. */
export function arrivalsAt(map: TiledMap, wam: Wam, name: string): Box[] {
  const starts = wam.areas.filter(({ properties }) =>
    properties.some(({ type }) => type === "start"),
  );
  const named = starts.filter((area) => name && area.name === name);
  if (named.length) return named;
  const squares: Box[] = [];
  for (const [, layer] of allLayers(map.layers)) {
    if (layer.name !== (name || "start")) continue;
    layer.data?.forEach((raw, i) => {
      if (raw) {
        squares.push({
          x: (i % map.width) * TILE,
          y: Math.floor(i / map.width) * TILE,
          width: TILE,
          height: TILE,
        });
      }
    });
  }
  if (squares.length) return squares;
  if (name) return arrivalsAt(map, wam, "");
  const usual = starts.filter(({ properties }) => properties.some(({ isDefault }) => isDefault));
  if (usual.length) return usual;
  return [{ x: (map.width * TILE) / 2, y: (map.height * TILE) / 2, width: TILE, height: TILE }];
}

/** A spot in one of them, whole feet inside it. */
export function spotIn(places: Box[], random = Math.random): Point {
  const { x, y, width, height } = places[Math.floor(random() * places.length)]!;
  return {
    x: x + random() * Math.max(0, width - FEET.w),
    y: y + random() * Math.max(0, height - FEET.h),
  };
}

/** The doors of a room. `room` is the room's own address on this site. */
export function exitsOf(wam: Wam, room: string, fronts: readonly Box[] = []): Exit[] {
  const here = new URL(room, "http://room");
  return wam.areas.flatMap((area) =>
    area.properties
      .filter(({ type, url }) => type === "exit" && url)
      .map(({ url, areaName }) => {
        const to = new URL(url!, here);
        if (areaName) to.hash = areaName;
        const { x, y, width, height } = reachOf(area, fronts);
        const isFront = fronts.includes(area);
        const high = area.level === undefined ? {} : { level: area.level };
        // Another world keeps its whole address: the server is asked whether that way is open.
        const isHere = to.origin === here.origin;
        return {
          x,
          y,
          width,
          height,
          isFront,
          ...high,
          to: isHere ? to.pathname + to.hash : to.href,
        };
      }),
  );
}

/** A room's name inside RPG-JS, which takes letters, digits, - and _ only. */
export const roomId = (path: string): string =>
  path
    .replace(/\.wam$/u, "")
    .replace(/[^\w-]|_/gu, (sign) => `_${sign.codePointAt(0)!.toString(16)}_`);
