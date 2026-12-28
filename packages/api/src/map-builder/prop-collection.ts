/**
 * What people can put in a home, for a site that never had a world release: the list the props screen
 * reads, and a picture of each prop, cut from the finished sheets. A release brings its own. Map
 * storage answers with these where the release's would be (map-store/server.ts).
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { REPO_ROOT } from "@manytowns/wa-maps/src/env.ts";
import { gameFolder, type GameProps } from "@manytowns/wa-maps/src/game-props.ts";
import { EXTRUSION } from "@manytowns/wa-maps/src/process-assets.ts";
import sharp from "sharp";
import { withPropsOf } from "../asset-registry/game-props.ts";
import {
  loadWorldPropManifest,
  type WorldPropManifest,
  type WorldPropManifestItem,
} from "../asset-registry/prop-manifest.ts";
import { loadPropPresentationTaxonomy } from "../asset-registry/prop-taxonomy.ts";
import { servedPropCatalogOf } from "../asset-registry/served-prop-catalog.ts";
import { mapStorageRoot } from "../served-wam.ts";
import { uploadToMapStorage, type BuildTarget } from "./build-map.ts";
import { PROP_COLLECTION_FOLDER, readArt, SHARED_SHEETS_LIST } from "./released-art.ts";
import { zipFiles } from "./zip.ts";

const LIST = "PropCollection.json";
const VERSION = "version.json";
/** Raise it when the same props have to be cut again in another way. */
const CUT = 1;
const TILE = 32;
/** From one tile of a finished sheet to the next: each has a border of its own. */
const STEP = TILE + 2 * EXTRUSION;

interface Sheets {
  folder: string;
  version: string;
  names: ReadonlySet<string>;
}

async function sheetsIn(folder: string): Promise<Sheets> {
  const { version, sheets } = JSON.parse(
    await readFile(join(folder, SHARED_SHEETS_LIST), "utf8"),
  ) as { version: string; sheets: string[] };
  return { folder, version, names: new Set(sheets) };
}

/** Puts the list and its pictures in place, unless those there are the same. Says whether it did. */
export async function installPropCollection(
  target: BuildTarget,
  engineSheets: string,
  props?: GameProps,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const engine = loadWorldPropManifest();
  const { manifest } = props
    ? withPropsOf(props, { manifest: engine, taxonomy: loadPropPresentationTaxonomy(engine) })
    : { manifest: engine };
  const files = await propCollection(manifest, engineSheets);
  const there = new URL(`${PROP_COLLECTION_FOLDER}/${VERSION}`, mapStorageRoot(target));
  const before = await readArt(target, there, fetchImpl).catch(() => null);
  if (before?.equals(files.version)) return false;
  const all = new Map(await files.make());
  await uploadToMapStorage(target, PROP_COLLECTION_FOLDER, zipFiles(all), fetchImpl);
  return true;
}

/** The files of the collection, made only when they are asked for. A prop whose sheet isn't here is
 * left out: it would be a hole in the list. */
export async function propCollection(
  manifest: WorldPropManifest,
  engineSheets: string,
): Promise<{ version: Buffer; make(): Promise<[string, Buffer][]> }> {
  const folders = new Map<string, Sheets>();
  const bySheet = new Map<string, WorldPropManifestItem[]>();
  for (const item of manifest.items) {
    const { path, packName } = item.sourceAtlas;
    const game = /^games\/([^/]+)\//u.exec(path)?.[1];
    const folder = game ? join(REPO_ROOT, gameFolder(game), "map-sheets") : engineSheets;
    if (!folders.has(folder)) folders.set(folder, await sheetsIn(folder));
    const { version, names } = folders.get(folder)!;
    if (!names.has(packName)) continue;
    const sheet = join(folder, "tilesets", `${packName}.${version}.png`);
    bySheet.set(sheet, [...(bySheet.get(sheet) ?? []), item]);
  }
  const listed = [...bySheet.values()].flat();
  const list = Buffer.from(
    `${JSON.stringify(servedPropCatalogOf({ ...manifest, items: listed }))}\n`,
  );
  const hash = createHash("sha256").update(`${CUT}\n`).update(list);
  for (const { version } of folders.values()) hash.update(version);
  // A prop can move on its sheet, and nothing else shows it.
  for (const { sourceDigest } of listed) hash.update(sourceDigest);
  const version = Buffer.from(`${JSON.stringify({ version: hash.digest("hex").slice(0, 16) })}\n`);
  return {
    version,
    async make() {
      const files: [string, Buffer][] = [
        [VERSION, version],
        [LIST, list],
      ];
      for (const [sheet, items] of bySheet) files.push(...(await cut(sheet, items)));
      return files;
    },
  };
}

/** Each prop's picture, without the borders between the tiles of a finished sheet. */
async function cut(
  sheet: string,
  items: readonly WorldPropManifestItem[],
): Promise<[string, Buffer][]> {
  const { data, info } = await sharp(sheet)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return Promise.all(
    items.map(async ({ manifestKey, imagePath, geometry, sourceAtlas }) => {
      const { columns, rows } = sourceAtlas;
      if (info.width !== columns * STEP || info.height !== rows * STEP) {
        throw new Error(`${sheet} is not the finished sheet ${manifestKey} is on.`);
      }
      const width = geometry.width * TILE;
      const height = geometry.height * TILE;
      const picture = Buffer.alloc(width * height * 4);
      for (let y = 0; y < height; y++) {
        const top = (geometry.y + Math.floor(y / TILE)) * STEP + EXTRUSION + (y % TILE);
        for (let column = 0; column < geometry.width; column++) {
          const left = (geometry.x + column) * STEP + EXTRUSION;
          const from = (top * info.width + left) * 4;
          data.copy(picture, (y * width + column * TILE) * 4, from, from + TILE * 4);
        }
      }
      const png = await sharp(picture, { raw: { width, height, channels: 4 } })
        .png()
        .toBuffer();
      return [imagePath, png] as [string, Buffer];
    }),
  );
}
