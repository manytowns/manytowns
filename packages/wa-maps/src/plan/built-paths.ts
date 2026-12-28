import { OUTDOORS, roomPath, townSlug } from "./map-plan.ts";

/**
 * Everything the game needs to serve one built map, as the files of its own
 * folder in map storage. The folder stands apart from the released world
 * (`maps/`): a release neither ships it nor clears it, and it brings its own
 * copy of the art it draws from, so a release that moves the art about cannot
 * spoil it either.
 */
export const BUILT_MAPS_DIRECTORY = "built";

/** Where a map's files are, and the folder its ways out are written from. */
export const builtMapDirectory = (slug: string): string => `${BUILT_MAPS_DIRECTORY}/${slug}`;

/**
 * The folder a map's rooms have their addresses in. The town keeps the ones it had
 * before it was a saved map: homes, doors, characters and links go by them.
 */
export const roomsDirectory = (slug: string): string =>
  slug === townSlug() ? "maps" : builtMapDirectory(slug);

/** The address of a map in the game. */
export const builtMapPath = (slug: string): string => `${roomsDirectory(slug)}/${slug}.wam`;

/** The address of one of its places: the outdoors, or a room by its key. */
export const builtPlacePath = (slug: string, key: string): string =>
  key === OUTDOORS ? builtMapPath(slug) : `${roomsDirectory(slug)}/${roomPath(slug, key)}.wam`;

/** What the addresses of a map's rooms begin with, its own aside. */
export const builtRoomsPrefix = (slug: string): string =>
  `${roomsDirectory(slug)}/${roomPath(slug, "")}`;

/** Whether the room at this address belongs to the map. */
export const isBuiltRoomOf = (slug: string, path: string): boolean =>
  path === builtMapPath(slug) || path.startsWith(builtRoomsPrefix(slug));
