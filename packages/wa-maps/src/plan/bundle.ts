import { posix } from "node:path";
import { PNG } from "pngjs";
import { shippedPacks } from "../../packs/shipped.ts";
import type { GameRooms } from "../game-rooms.ts";
import type { PlacedPropSnapshot } from "../light/placed-props.ts";
import { rewritePackGeometry } from "../pack-geometry.ts";
import { fadingRoofs } from "../roof-fade.ts";
import {
  bakeRoomLight,
  markRoomForScenes,
  composeRoomClientScript,
  hasLightSwitches,
  stampBuildId,
  withBuildFilename,
} from "../room-finish.ts";
import { syntheticPngBytes } from "../synthetic-pack.ts";
import type { TmjMap } from "../tmj.ts";
import { assertRoomValid } from "../validate.ts";
import type { WamEntityCollection, WamFile } from "../wam.ts";
import { compileMap } from "./compile-map.ts";
import { builtDoors, type BuiltDoor } from "./built-doors.ts";
import { builtMapDirectory, roomsDirectory } from "./built-paths.ts";
import { atAddresses, doorFaults } from "./doors.ts";
import { isElsewhere, MAP_SLUG, type MapPlan } from "./map-plan.ts";
import { withoutSpareArt } from "./spare-art.ts";

export {
  BUILT_MAPS_DIRECTORY,
  builtMapDirectory,
  builtMapPath,
  builtPlacePath,
  isBuiltRoomOf,
} from "./built-paths.ts";

/** Where a way out of a built map points to reach the room at this path. */
export const wayOutTo = (roomPath: string): string => `../../${roomPath}`;

/** Why a map cannot be put in the game, in words for the person building it. */
export class MapPlanError extends Error {
  override name = "MapPlanError";
}

export interface BundledRoom {
  /** The room's address in map storage, "built/old-mill/old-mill.wam". */
  path: string;
  name: string;
  description: string;
  wam: WamFile;
}

export interface MapBundle {
  directory: string;
  /** The map itself first, then the rooms behind its doors. */
  rooms: BundledRoom[];
  /** The locked doors in these rooms, for the server alone. */
  doors: BuiltDoor[];
  /** By path within the directory. The rooms' .wam files are left to the caller. */
  files: Map<string, Uint8Array>;
}

export interface Room {
  /** Within the directory, without an ending. */
  path: string;
  tmj: TmjMap;
  wam: WamFile;
}

export interface BundleOptions {
  slug: string;
  plan: MapPlan;
  buildId: string;
  /** The app's `/chat/panel` address, for the in-game panels. */
  chatPanelUrl: string;
  entityCollections: readonly WamEntityCollection[];
  /** Whether the game has this room, by its address in map storage. */
  hasRoom: (path: string) => boolean;
  /** A tileset's finished picture, by the tileset's name. */
  atlas: (tileset: string) => Promise<Uint8Array>;
  /** What the game adds to every room. */
  game: GameRooms;
  /** The game's hand-placed props, which cast shadows too. */
  placedProps?: PlacedPropSnapshot;
}

export async function bundleMapPlan(options: BundleOptions): Promise<MapBundle> {
  const { slug, entityCollections } = options;
  if (!MAP_SLUG.test(slug)) throw new MapPlanError(`"${slug}" cannot be a map's address.`);
  const plan = atAddresses(options.plan);
  const fault = doorFaults(plan)[0];
  if (fault) throw new MapPlanError(fault.text);
  const unfinished = [plan, ...plan.rooms]
    .flatMap((place) => place.areas)
    .find((area) => area.exit && !area.exit.url);
  if (unfinished) throw new MapPlanError(`"${unfinished.name}" does not say where it leads.`);
  // Tilesets are listed at the size and spacing the finished pictures have.
  rewritePackGeometry(shippedPacks());
  const directory = builtMapDirectory(slug);
  const rooms = compileMap(plan, { slug, entityCollections });
  const bundle = await finishBundle({
    ...options,
    directory,
    addresses: roomsDirectory(slug),
    rooms,
    mapName: plan.name,
  });
  const doors = builtDoors(slug, rooms);
  const own = new Set(bundle.rooms.map(({ path }) => path));
  const lost = doors.find(
    ({ targetPath }) => targetPath && !own.has(targetPath) && !options.hasRoom(targetPath),
  );
  if (lost) {
    throw new MapPlanError(`The door "${lost.name}" leads to a map the game does not have.`);
  }
  return { ...bundle, doors };
}

/** Rooms that share a folder, as built, to the files the game serves. */
export async function finishBundle(
  options: Omit<BundleOptions, "slug" | "plan"> & {
    directory: string;
    /** The folder the rooms have their addresses in, when it is another one. */
    addresses?: string;
    rooms: Room[];
    /** For a room without a name of its own. */
    mapName: string;
  },
): Promise<MapBundle> {
  const { directory, addresses = directory, rooms, buildId } = options;
  for (const room of rooms) {
    try {
      assertRoomValid(room.path, room.tmj, room.wam);
    } catch (error) {
      throw new MapPlanError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    }
    assertWaysOut(addresses, room, rooms, options.hasRoom);
    withoutSpareArt(room.tmj);
  }

  const pictures = new Map<string, { bytes: Uint8Array; png: PNG }>();
  for (const room of rooms) {
    for (const { name, imagewidth, imageheight } of room.tmj.tilesets) {
      if (pictures.has(name) || isSynthetic(name)) continue;
      const bytes = await options.atlas(name);
      const png = PNG.sync.read(Buffer.from(bytes));
      if (png.width !== imagewidth || png.height !== imageheight) {
        throw new MapPlanError(
          `The art "${name}" in the game is not the version this page uses. It will match after the next map release.`,
        );
      }
      pictures.set(name, { bytes, png });
    }
  }

  // One copy of the art, in the map's own folder: the rooms behind its doors
  // draw from it too.
  for (const room of rooms) {
    for (const tileset of room.tmj.tilesets) {
      tileset.image = posix.relative(posix.dirname(room.path), tileset.image);
    }
  }
  for (const { path, wam } of addresses === directory ? [] : rooms) {
    const folder = posix.dirname(`${addresses}/${path}`);
    wam.mapUrl = posix.relative(folder, `${directory}/${path}.tmj`);
  }
  stampBuildId(rooms, buildId);
  const files = new Map<string, Uint8Array>();
  for (const room of rooms) {
    const folder = posix.dirname(room.path);
    const place = (file: string) => posix.join(folder, file);
    const properties = (room.tmj.properties ??= []);

    const script = withBuildFilename(`${posix.basename(room.path)}.js`, buildId);
    properties.push({ name: "script", type: "string", value: script });
    files.set(
      place(script),
      Buffer.from(
        composeRoomClientScript(room.path, {
          lobbyDoors: [],
          chatPanelUrl: options.chatPanelUrl,
          game: options.game,
          roofs: fadingRoofs(room.tmj),
          lights: hasLightSwitches(room.tmj),
        }),
      ),
    );

    const shadows = bakeRoomLight(room, (name) => pictures.get(name)?.png, buildId);
    if (shadows) files.set(place(shadows.image), PNG.sync.write(shadows.png));

    const marks = markRoomForScenes(room, buildId);
    files.set(place(marks.image), marks.bytes);

    for (const tileset of room.tmj.tilesets) {
      const bytes = isSynthetic(tileset.name)
        ? syntheticPngBytes()
        : pictures.get(tileset.name)?.bytes;
      if (bytes) files.set(place(tileset.image), bytes);
    }
    files.set(`${room.path}.tmj`, Buffer.from(JSON.stringify(room.tmj)));
  }

  return {
    directory,
    doors: [],
    rooms: rooms.map((room) => ({
      path: `${addresses}/${room.path}.wam`,
      name: room.wam.metadata?.name ?? options.mapName,
      description: room.wam.metadata?.description ?? "",
      wam: room.wam,
    })),
    files,
  };
}

const isSynthetic = (tileset: string): boolean => tileset.startsWith("synthetic");

function assertWaysOut(
  addresses: string,
  room: Room,
  rooms: readonly Room[],
  hasRoom: (path: string) => boolean,
): void {
  const own = new Set(rooms.map(({ path }) => `${addresses}/${path}.wam`));
  for (const area of room.wam.areas) {
    for (const property of area.properties as { type?: string; url?: string }[]) {
      if (property.type !== "exit" || !property.url) continue;
      // Whether that world is one staff opened the way to is asked at the door (crossing.ts).
      if (isElsewhere(property.url)) continue;
      const target = posix.join(addresses, posix.dirname(room.path), property.url);
      if (!own.has(target) && !hasRoom(target)) {
        throw new MapPlanError(`The way out "${area.name}" leads to a map the game does not have.`);
      }
    }
  }
}
