/**
 * The map pictures any site may have. Maps are drawn from the finished sheets the last world
 * release left in map storage, and a new site never had one. It gets these instead, in a folder
 * that map storage lets us put in whole (released-art.ts looks there when there is no release).
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { catalogEntry, folderForSourcePath } from "@manytowns/wa-maps/packs/catalog.ts";
import type { PackCatalogEntry } from "@manytowns/wa-maps/packs/catalog/schema.ts";
import { MARKUP_SOURCE_FOLDERS, SHIPPED_PACKS } from "@manytowns/wa-maps/packs/shipped.ts";
import type { ProcessedPack } from "@manytowns/wa-maps/packs/types.ts";
import {
  renderShippedAttributionEntries,
  shippedCreditFiles,
} from "@manytowns/wa-maps/src/attribution.ts";
import { REPO_ROOT } from "@manytowns/wa-maps/src/env.ts";
import { gameFolder, type GameProps } from "@manytowns/wa-maps/src/game-props.ts";
import { uploadToMapStorage, type BuildTarget } from "./build-map.ts";
import {
  DROPPED_SHEETS_FOLDER,
  ENGINE_SHEETS_FOLDER,
  GAME_SHEETS_FOLDER,
  readSheetsList,
  SHARED_SHEETS_FOLDER,
  SETTING_SHEETS_FOLDER,
  SHARED_SHEETS_LIST,
  sheetsFolderOf,
  themeSheetsFolder,
} from "./released-art.ts";
import { zipFiles } from "./zip.ts";

/** Sheets drawn for one setting. They go with that game, not with the engine. */
const ONE_SETTING = /^(?:props-wreck-.+|ruined-shops)$/u;

/** Our own sheets, put together from pieces of other people's. */
const COMPOSED = "lpc-composed";

export interface SharedSheets {
  /** By the name maps have for them. */
  sheets: string[];
  /** Where they came from, for the credits. */
  sources: PackCatalogEntry[];
}

/** Which of these sheets go to every site: no setting's own, and only what may be passed on. */
export function sharedSheets(packs: readonly ProcessedPack[] = SHIPPED_PACKS): SharedSheets {
  const sheets: string[] = [];
  const sources = new Map<string, PackCatalogEntry>();
  for (const { pack, source } of packs) {
    if (ONE_SETTING.test(pack.name)) continue;
    const from = catalogEntry(folderForSourcePath(source.image) ?? "");
    if (!from?.shippable || !from.committable) continue;
    sheets.push(pack.name);
    sources.set(from.folder, from);
    if (from.folder !== COMPOSED) continue;
    // The props are cut from these, so their artists are credited too.
    for (const folder of MARKUP_SOURCE_FOLDERS) sources.set(folder, catalogEntry(folder)!);
  }
  const byFolder = [...sources.values()].sort((a, b) => (a.folder < b.folder ? -1 : 1));
  return { sheets, sources: byFolder };
}

/**
 * Collects the sheets and their credits from a site that has them: a sheet by its name, and any
 * other file by its path in that site's last release.
 */
export async function collectSharedSheets(
  read: { sheet(name: string): Promise<Buffer>; file(path: string): Promise<Buffer> },
  { sheets, sources }: SharedSheets = sharedSheets(),
): Promise<Map<string, Buffer>> {
  const pictures: [string, Buffer][] = [];
  const all = createHash("sha256");
  for (const name of sheets) {
    const picture = await read.sheet(name);
    all.update(name).update(picture);
    pictures.push([name, picture]);
  }
  // Browsers keep a picture for good, so new pictures need new names.
  const version = all.digest("hex").slice(0, 16);
  const files = new Map<string, Buffer>([
    [SHARED_SHEETS_LIST, Buffer.from(`${JSON.stringify({ version, sheets }, null, 2)}\n`)],
    ["ATTRIBUTION.md", Buffer.from(renderShippedAttributionEntries(sources))],
  ]);
  for (const { targetPath } of shippedCreditFiles(sources)) {
    files.set(targetPath, await read.file(targetPath));
  }
  for (const [name, picture] of pictures) files.set(`tilesets/${name}.${version}.png`, picture);
  return files;
}

/**
 * Puts the finished sheets of a game's props, of its setting's, of its host's dropped-art and of the
 * engine's packs it turned on in its site's map storage, from the folders that `game:props` made.
 * Says whether they had to be.
 */
export async function installGameSheets(
  target: BuildTarget,
  {
    game,
    setting,
    themes = [],
    dropped,
    ...own
  }: Pick<GameProps, "game" | "setting" | "themes" | "dropped"> &
    Partial<Pick<GameProps, "sheets" | "grounds">>,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  let isNew = false;
  for (const theme of themes) {
    const into = themeSheetsFolder(theme.game);
    isNew = (await installSheetsOf(target, theme.game, into, fetchImpl)) || isNew;
  }
  const under = setting
    ? await installSheetsOf(target, setting.game, SETTING_SHEETS_FOLDER, fetchImpl)
    : false;
  if (dropped) {
    isNew =
      (await installSheetsOf(target, dropped.game, DROPPED_SHEETS_FOLDER, fetchImpl)) || isNew;
  }
  // With only the engine's packs or its host's pictures, it has no sheets of its own.
  const isBare = own.sheets?.length === 0 && !own.grounds;
  if (isBare) return isNew || under;
  return (await installSheetsOf(target, game, GAME_SHEETS_FOLDER, fetchImpl)) || isNew || under;
}

const installSheetsOf = (
  target: BuildTarget,
  game: string,
  into: string,
  fetchImpl: typeof fetch,
): Promise<boolean> =>
  installNewer(target, join(REPO_ROOT, gameFolder(game), "map-sheets"), into, fetchImpl);

/**
 * Puts the engine's finished sheets in the map storage of a site that never had a release: as they
 * are on a new site, and beside the ones it started with when an update brought others. Says
 * whether they had to be.
 */
export async function installEngineSheets(
  target: BuildTarget,
  folder: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const first = await readSheetsList(target, SHARED_SHEETS_FOLDER, fetchImpl).catch(() => null);
  if (!first) {
    await installSharedSheets(target, folder, fetchImpl);
    return true;
  }
  const newer = await readSheetsList(target, ENGINE_SHEETS_FOLDER, fetchImpl).catch(() => null);
  if (!newer && first.version === (await versionIn(folder)).version) return false;
  return installNewer(target, folder, ENGINE_SHEETS_FOLDER, fetchImpl);
}

async function versionIn(folder: string): Promise<{ list: Buffer; version: string }> {
  const list = await readFile(join(folder, SHARED_SHEETS_LIST));
  return { list, version: (JSON.parse(list.toString("utf8")) as { version: string }).version };
}

/** Puts these sheets in a folder of their version, unless the list in `into` names it already. */
async function installNewer(
  target: BuildTarget,
  folder: string,
  into: string,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const { list, version } = await versionIn(folder);
  const there = await readSheetsList(target, into, fetchImpl).catch(() => null);
  if (there?.version === version) return false;
  await installSharedSheets(target, folder, fetchImpl, sheetsFolderOf(into, version));
  // Last, so that nobody is sent to a sheet that is still on its way.
  const zip = zipFiles(new Map([[SHARED_SHEETS_LIST, list]]));
  await uploadToMapStorage(target, into, zip, fetchImpl);
  return true;
}

/** Puts a folder of collected sheets into a site's map storage, in place of any it has. */
export async function installSharedSheets(
  target: BuildTarget,
  folder: string,
  fetchImpl: typeof fetch = fetch,
  into: string = SHARED_SHEETS_FOLDER,
): Promise<void> {
  const files = new Map<string, Buffer>();
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  for (const entry of entries.filter((one) => one.isFile())) {
    const path = join(entry.parentPath, entry.name);
    files.set(relative(folder, path).split(sep).join("/"), await readFile(path));
  }
  if (!files.has(SHARED_SHEETS_LIST)) throw new Error(`There are no map pictures in ${folder}.`);
  await uploadToMapStorage(target, into, zipFiles(files), fetchImpl);
}
