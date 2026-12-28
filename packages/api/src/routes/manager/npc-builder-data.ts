import type { ApiConfig } from "../../config.ts";
import {
  buildRoomMap,
  FEET_OFFSET_PX,
  readRoomFiles,
  type RoomFiles,
  type RoomMap,
} from "../../../../spatial-bot/src/room-map.ts";

/** What the NPC builder draws over a room's tiles, in tiles unless it says pixels. */
export interface RoomGround {
  cols: number;
  rows: number;
  tileWidth: number;
  /** One digit per cell, row by row: 1 where somebody who came in can walk. */
  walk: string;
  start: { x: number; y: number };
  lamps: { x: number; y: number }[];
  /** Props placed in the map editor, back to front, in pixels. */
  props: { src: string; x: number; y: number }[];
}

type GroundConfig = Pick<ApiConfig, "internalMapStorageUrl" | "publicMapStorageUrl">;

/** Null when the room's files cannot be read; the page then lets any tile be picked. */
export async function loadRoomGround(
  config: GroundConfig,
  roomPath: string,
): Promise<RoomGround | null> {
  const slashless = (url: string): string => url.replace(/\/+$/u, "");
  const allowed = new URL(config.internalMapStorageUrl).origin;
  try {
    const files = await readRoomFiles(
      {
        wamUrl: `${slashless(config.publicMapStorageUrl)}/${roomPath}`,
        publicMapStorageUrl: config.publicMapStorageUrl,
        internalMapStorageUrl: config.internalMapStorageUrl,
      },
      {
        timeoutMs: 8_000,
        // A room's files name other files, and staff can edit them: nothing
        // outside the game's own map store is fetched for them.
        fetch: (url, init) =>
          new URL(String(url)).origin === allowed
            ? fetch(url, { ...init, redirect: "error" })
            : Promise.reject(new Error("That address is not one of the game's own.")),
      },
    );
    return describeGround(files);
  } catch {
    return null;
  }
}

export function describeGround(files: RoomFiles): RoomGround {
  const map = buildRoomMap(
    files.wam,
    files.tiled,
    files.collections.map(({ file }) => file),
  );
  const tile = (x: number, y: number) => ({
    x: Math.floor(x / map.tileWidth),
    y: Math.floor(y / map.tileHeight),
  });
  const entrances = map.entryPoints.map(({ x, y }) => tile(x, y + FEET_OFFSET_PX));
  const reached = reachableFrom(map, entrances);
  return {
    cols: map.width,
    rows: map.height,
    tileWidth: map.tileWidth,
    walk: Array.from(reached, Number).join(""),
    start: entrances[Math.floor(entrances.length / 2)]!,
    lamps: map.lamps.map(({ ground }) => tile(ground.x, ground.y)),
    props: placedProps(files, map.tileHeight),
  };
}

function reachableFrom(map: RoomMap, entrances: readonly { x: number; y: number }[]): boolean[] {
  const reached = new Array<boolean>(map.costs.length).fill(false);
  const open = entrances.map(({ x, y }) => y * map.width + x);
  for (let cell = open.pop(); cell !== undefined; cell = open.pop()) {
    if (reached[cell] || map.costs[cell] === Infinity) continue;
    reached[cell] = true;
    const column = cell % map.width;
    if (column > 0) open.push(cell - 1);
    if (column < map.width - 1) open.push(cell + 1);
    if (cell >= map.width) open.push(cell - map.width);
    if (cell < map.costs.length - map.width) open.push(cell + map.width);
  }
  return reached;
}

function placedProps({ wam, collections }: RoomFiles, tileHeight: number): RoomGround["props"] {
  const pictures = new Map<string, { src: string; height: number }>();
  for (const { url, file } of collections) {
    for (const prop of Array.isArray(file.collection) ? file.collection : []) {
      const { id, name, color, direction, imagePath, collisionGrid } = prop ?? {};
      if (typeof imagePath !== "string") continue;
      const known = id ?? [file.collectionName, name, color, direction].join(":");
      const src = new URL(imagePath, url);
      if (src.protocol !== "https:" && src.protocol !== "http:") continue;
      const height = Array.isArray(collisionGrid) ? collisionGrid.length : 1;
      pictures.set(String(known), { src: src.toString(), height });
    }
  }
  return Object.values((wam.entities ?? {}) as Record<string, Record<string, unknown>>)
    .flatMap(({ x, y, prefabRef }) => {
      const { id } = (prefabRef ?? {}) as Record<string, unknown>;
      const picture = pictures.get(String(id));
      return picture && typeof x === "number" && typeof y === "number"
        ? [{ src: picture.src, x, y, foot: y + picture.height * tileHeight }]
        : [];
    })
    .sort((left, right) => left.foot - right.foot)
    .map(({ src, x, y }) => ({ src, x, y }));
}
