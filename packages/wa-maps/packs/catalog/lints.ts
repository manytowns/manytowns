import { gameFolder, gamePropLayers, gamePropPacks } from "../../src/game-props.ts";
import { PACK_CATALOG } from "./data.ts";
import type { CreditFileRef, PackCatalogEntry } from "./schema.ts";

/**
 * Catalog LINTS (split from catalog.ts): the assets/<->catalog sync, shippable,
 * and utilization guards the build runs. See the catalog.ts barrel for the doc.
 */
const BY_FOLDER = new Map(PACK_CATALOG.map((e) => [e.folder, e]));

/** The folders of art of the setting and the game. */
const broughtEntries = (): readonly PackCatalogEntry[] =>
  gamePropLayers().flatMap(({ catalog }) => catalog);

/** The engine's folders of art, and those the setting and the game bring. */
export const allCatalogEntries = (): readonly PackCatalogEntry[] => [
  ...PACK_CATALOG,
  ...broughtEntries(),
];

export function catalogEntry(folder: string): PackCatalogEntry | undefined {
  return BY_FOLDER.get(folder) ?? broughtEntries().find((entry) => entry.folder === folder);
}

/** Where a folder of art is, from the top of the repository. */
export function assetFolderPath(folder: string): string {
  const owner = BY_FOLDER.has(folder)
    ? undefined
    : gamePropLayers().find(({ catalog }) => catalog.some((entry) => entry.folder === folder));
  return owner ? `${gameFolder(owner.game)}/assets/${folder}` : `assets/${folder}`;
}

/** A game's folders of art have names of their own, and each says whose it is and may be shipped. */
export function assertGameCatalog(): void {
  const seen = new Set<string>();
  for (const { folder, electedLicense, originUrls } of broughtEntries()) {
    if (!isSafeFolderName(folder) || BY_FOLDER.has(folder) || seen.has(folder)) {
      throw new Error(
        `The game cannot call a folder of art "${folder}": the engine, one of its packs, its setting or the game itself has one already.`,
      );
    }
    if (!electedLicense || (electedLicense !== "project-owned" && !originUrls[0])) {
      throw new Error(`Say under which license the game has "${folder}", and where it is from.`);
    }
    seen.add(folder);
  }
  for (const { source } of gamePropPacks()) {
    if (BY_FOLDER.has(folderForSourcePath(source.image) ?? "")) {
      throw new Error(`"${source.image}" is in a folder with the name of one of the engine's.`);
    }
    assertSourceAllowed(source.image);
  }
}

/** Extract the assets/ folder segment from an absolute source-image path. */
export function folderForSourcePath(sourcePath: string): string | undefined {
  const m = /[/\\]assets[/\\]([^/\\]+)[/\\]/.exec(sourcePath + "/");
  return m?.[1];
}

function isSafeRelativePath(path: string): boolean {
  return (
    path.length > 0 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.split("/").some((segment) => !segment || segment === "." || segment === "..")
  );
}

function isSafeFolderName(folder: string): boolean {
  return (
    folder.length > 0 &&
    folder !== "." &&
    folder !== ".." &&
    !folder.includes("/") &&
    !folder.includes("\\")
  );
}

/**
 * Resolve the compatibility `creditsFile` field and the closed multi-file
 * form into one ordered notice list. Validation lives here so the renderer,
 * runtime writer, and catalog tests cannot disagree about path safety.
 */
export function creditFilesForEntry(entry: PackCatalogEntry): CreditFileRef[] {
  const refs: CreditFileRef[] = [
    ...(entry.creditsFile ? [{ folder: entry.folder, path: entry.creditsFile }] : []),
    ...(entry.creditFiles ?? []),
  ];
  const seen = new Set<string>();
  for (const ref of refs) {
    if (!isSafeFolderName(ref.folder)) {
      throw new Error(
        `catalog lint: assets/${entry.folder} has unsafe credit source folder ${JSON.stringify(ref.folder)}`,
      );
    }
    if (!isSafeRelativePath(ref.path)) {
      throw new Error(
        `catalog lint: assets/${entry.folder} has unsafe credit path ${JSON.stringify(ref.path)}`,
      );
    }
    const key = `${ref.folder}\u0000${ref.path}`;
    if (seen.has(key)) {
      throw new Error(
        `catalog lint: assets/${entry.folder} repeats credit file assets/${ref.folder}/${ref.path}`,
      );
    }
    seen.add(key);
  }
  return refs;
}

/**
 * The shippable lint: called for every pack the build registers.
 * THROWS on packs sourced from uncataloged, reference-only, dead-prune,
 * legacy-retire, or non-shippable folders. Legacy sources are inventory and
 * migration inputs only: they are never grandfathered into publication.
 */
export function assertSourceAllowed(
  sourcePath: string,
  _warn: (msg: string) => void = (m) => console.warn(m),
  entryFor: (folder: string) => PackCatalogEntry | undefined = catalogEntry,
): void {
  const folder = folderForSourcePath(sourcePath);
  if (!folder) {
    throw new Error(`catalog lint: source "${sourcePath}" is not under assets/<folder>/`);
  }
  const entry = entryFor(folder);
  if (!entry) {
    throw new Error(
      `catalog lint: assets/${folder} has no PACK_CATALOG entry — every ` +
        `intake needs a catalog row (license, provenance, status) before ` +
        `the build will ship from it`,
    );
  }
  if (!entry.shippable) {
    throw new Error(
      `catalog lint: assets/${folder} is shippable:false — ` +
        `resolve the license question in its catalog entry first`,
    );
  }
  if (entry.status !== "active-lpc") {
    throw new Error(
      `catalog lint: assets/${folder} is status "${entry.status}" — ` +
        `not registrable in the shipped path`,
    );
  }
}

/** The finished sheets a new town starts with. They are made from the packs and have their credits
 * beside them, so they are no pack of their own. */
const FINISHED_SHEETS_FOLDER = "map-sheets";

/**
 * Catalog<->disk sync: entries whose folder vanished are stale (THROW);
 * folders on disk with no entry are intake gaps (THROW). Called by build.ts
 * with the real assets/ listing.
 */
export function assertCatalogSynced(
  diskFolders: string[],
  opts: { perEntry?: boolean } = {},
): void {
  const disk = new Set(diskFolders);
  const errors: string[] = [];
  for (const e of PACK_CATALOG)
    if (!disk.has(e.folder))
      errors.push(
        `entry "${e.folder}" has no folder on disk — remove the entry or restore the folder`,
      );
  for (const f of disk)
    if (f !== FINISHED_SHEETS_FOLDER && !BY_FOLDER.has(f))
      errors.push(
        `assets/${f} is on disk but uncataloged — add a PACK_CATALOG entry (license, provenance, status)`,
      );
  throwLint(errors, opts.perEntry);
}

/**
 * Fail-fast (throw the first) by default; with `perEntry`, collect EVERY
 * offender into one error so a multi-folder intake sees all its gaps at once
 * instead of fix-one-rerun-repeat. gen opts in (build-lib runCatalogLints).
 */
function throwLint(errors: string[], perEntry?: boolean): void {
  if (!errors.length) return;
  if (!perEntry) throw new Error(`catalog lint: ${errors[0]}`);
  throw new Error(`catalog lint (${errors.length} issue(s)):\n  - ${errors.join("\n  - ")}`);
}

/**
 * Utilization lint (the dark-inventory guard). Every entry carries a
 * `utilized` flag; this asserts that flag matches REALITY — the set of
 * folders actually wired into a shipped pack / prop / character pipeline,
 * computed by packs/shipped.ts::utilizedFolders() from the real imports
 * (authoritative, not hand-kept). Two failure modes:
 *
 *   THROW — `entry.utilized` disagrees with the computed set: someone wired a
 *   pack in or out and left the field lying. Also throws when a consumed
 *   folder has no catalog row at all (a markup/character source bypassing
 *   assertSourceAllowed). This is what turns "cataloged but dead" from a
 *   lucky discovery (we found fence_medieval by accident) into a build error.
 *
 *   WARN — an active-lpc folder that is utilized:false: owned + license-
 *   cleared but consumed by nothing. The visible dark-inventory debt counter:
 *   mine it into a pack/prop, or reclassify. Returns the dead-folder list for
 *   callers that want to report.
 */
export function assertCatalogUtilized(
  utilized: Set<string>,
  warn: (msg: string) => void = (m) => console.warn(m),
  opts: { perEntry?: boolean } = {},
): string[] {
  const darkInventory: string[] = [];
  const errors: string[] = [];
  for (const e of allCatalogEntries()) {
    const isUsed = utilized.has(e.folder);
    if (isUsed && !e.shippable)
      errors.push(
        `assets/${e.folder} is consumed but declares shippable:false — runtime publication fails closed`,
      );
    if (isUsed && e.status !== "active-lpc" && e.status !== "character-pipeline")
      errors.push(
        `assets/${e.folder} is consumed but status "${e.status}" is not registrable in a shipped pipeline`,
      );
    if (e.utilized !== isUsed)
      errors.push(
        `assets/${e.folder} declares utilized:${e.utilized} ` +
          `but is ${isUsed ? "wired into a shipped pack/pipeline" : "consumed by nothing"}` +
          ` — fix the entry's utilized field (it must match packs/shipped.ts)`,
      );
    if (e.status === "active-lpc" && !isUsed) {
      darkInventory.push(e.folder);
      warn(
        `DARK INVENTORY: assets/${e.folder} (${e.vendor}) is active-lpc ` +
          `but wired into nothing — mine it into a pack/prop or reclassify`,
      );
    }
  }
  for (const f of utilized)
    if (!catalogEntry(f))
      errors.push(
        `assets/${f} is consumed (shipped pack/pipeline) but ` +
          `has no PACK_CATALOG entry — add a row (license, provenance, status)`,
      );
  throwLint(errors, opts.perEntry);
  return darkInventory;
}
