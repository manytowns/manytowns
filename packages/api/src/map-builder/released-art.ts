import { THEMES } from "@manytowns/wa-maps/src/game-props.ts";
import type { ApiConfig } from "../config.ts";
import { fetchBoundedMapStorageBytes, fetchServedWam, mapStorageRoot } from "../served-wam.ts";

/** Every release has this room, and nothing but a release changes it, so it tells which
 * release's art is being served. */
const RELEASED_ROOM = "maps/lobby/module-lobby.wam";

/** Where a site that never had a release keeps its art, and the list there (shared-sheets.ts). */
export const SHARED_SHEETS_FOLDER = "pictures/map-sheets";
export const SHARED_SHEETS_LIST = "sheets.json";
/** Where such a site keeps the list of the engine's sheets once they are newer than those it started with. */
export const ENGINE_SHEETS_FOLDER = "pictures/engine-sheets";
/** Where it keeps the list of its game's own sheets, and of its setting's. The sheets are in a folder for each version,
 * because a map goes on showing those it was built with. */
export const GAME_SHEETS_FOLDER = "pictures/game-sheets";
export const SETTING_SHEETS_FOLDER = "pictures/setting-sheets";
/** The same of the sheets made from the pictures its host dropped in dropped-art. */
export const DROPPED_SHEETS_FOLDER = "pictures/dropped-sheets";
/** Where it keeps the list of the sheets of one of the engine's packs, "themes/offices". */
export const themeSheetsFolder = (theme: string): string =>
  `pictures/${theme.replace("themes/", "theme-")}-sheets`;
/** Where it keeps the list of the props people can place, and their pictures (prop-collection.ts). */
export const PROP_COLLECTION_FOLDER = "pictures/prop-collection";
export const sheetsFolderOf = (list: string, version: string): string => `${list}-${version}`;

export type MapStorageConfig = Pick<
  ApiConfig,
  "internalMapStorageUrl" | "mapStorageAuthenticationToken"
>;

/** Finds where each tileset's finished picture is: with the last release, or else in the folder
 * a new site starts with. */
export async function releasedArt(
  config: MapStorageConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<(tileset: string) => URL> {
  try {
    return await artOfRelease(config, fetchImpl);
  } catch (error) {
    const shared = await sharedArt(config, fetchImpl).catch(() => null);
    if (shared) return shared;
    throw error;
  }
}

/** Whether this site's art came with a world release. */
export const hasRelease = (config: MapStorageConfig, fetchImpl?: typeof fetch): Promise<boolean> =>
  artOfRelease(config, fetchImpl ?? fetch).then(
    () => true,
    () => false,
  );

async function sharedArt(
  config: MapStorageConfig,
  fetchImpl: typeof fetch,
): Promise<(tileset: string) => URL> {
  const folders = [
    ENGINE_SHEETS_FOLDER,
    GAME_SHEETS_FOLDER,
    SETTING_SHEETS_FOLDER,
    DROPPED_SHEETS_FOLDER,
    ...THEMES.map((theme) => themeSheetsFolder(`themes/${theme}`)),
  ];
  // Most games bring no props. The game's own list is always the newest, so it goes first.
  const [first, newer, ...brought] = await Promise.all([
    readSheetsList(config, SHARED_SHEETS_FOLDER, fetchImpl),
    ...folders.map((folder) =>
      readSheetsList(config, folder, fetchImpl).then(
        (list) => ({ ...list, folder: sheetsFolderOf(folder, list.version) }),
        () => null,
      ),
    ),
  ]);
  return (tileset) => {
    const { version, folder } = brought.find((list) => list?.names.has(tileset)) ?? {
      ...(newer ?? { ...first, folder: SHARED_SHEETS_FOLDER }),
    };
    const file = `${encodeURIComponent(tileset)}.${version}.png`;
    return new URL(`${folder}/tilesets/${file}`, mapStorageRoot(config));
  };
}

/** Which sheets one of those lists names, and their version. */
export async function readSheetsList(
  config: MapStorageConfig,
  folder: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ version: string; names: ReadonlySet<string> }> {
  const list = new URL(`${folder}/${SHARED_SHEETS_LIST}`, mapStorageRoot(config));
  const bytes = await readArt(config, list, fetchImpl);
  const { version, sheets } = JSON.parse(bytes.toString("utf8")) as {
    version?: unknown;
    sheets?: unknown;
  };
  if (typeof version !== "string" || !/^[a-f0-9]{16}$/u.test(version)) {
    throw new Error("the shared sheets carry no version");
  }
  return { version, names: new Set(Array.isArray(sheets) ? sheets.map(String) : []) };
}

async function artOfRelease(
  config: MapStorageConfig,
  fetchImpl: typeof fetch,
): Promise<(tileset: string) => URL> {
  const root = mapStorageRoot(config);
  const { mapUrl } = await fetchServedWam(config, RELEASED_ROOM, fetchImpl);
  if (typeof mapUrl !== "string") throw new Error("released room names no map");
  const map = new URL(mapUrl, new URL(RELEASED_ROOM, root));
  if (map.origin !== root.origin) throw new Error("released room names a map elsewhere");
  const bytes = await fetchBoundedMapStorageBytes(
    fetchImpl,
    map,
    config.mapStorageAuthenticationToken,
    "released map",
  );
  const { properties } = JSON.parse(bytes.toString("utf8")) as {
    properties?: { name?: unknown; value?: unknown }[];
  };
  const buildId = properties?.find(({ name }) => name === "buildId")?.value;
  if (typeof buildId !== "string" || !/^[A-Za-z0-9_-]+$/u.test(buildId)) {
    throw new Error("released map carries no build id");
  }
  return (tileset) => new URL(`tilesets/${encodeURIComponent(tileset)}.${buildId}.png`, map);
}

export function readArt(
  config: MapStorageConfig,
  url: URL,
  fetchImpl: typeof fetch = fetch,
): Promise<Buffer> {
  return fetchBoundedMapStorageBytes(
    fetchImpl,
    url,
    config.mapStorageAuthenticationToken,
    "released art",
  );
}

const ART_VERSION_TTL_MS = 60_000;

/** Reads the picture a map page asks for as "<tileset>.png". Null when that can't be one. */
export function createSheetReader(
  config: MapStorageConfig,
): (file: string) => Promise<Buffer | null> {
  let art: { until: number; find: ReturnType<typeof releasedArt> } | undefined;
  return async (file) => {
    const tileset = /^([A-Za-z0-9_-]+)\.png$/u.exec(file)?.[1];
    if (!tileset) return null;
    if (!art || art.until < Date.now()) {
      art = { until: Date.now() + ART_VERSION_TTL_MS, find: releasedArt(config) };
      art.find.catch(() => (art = undefined));
    }
    return readArt(config, (await art.find)(tileset));
  };
}
