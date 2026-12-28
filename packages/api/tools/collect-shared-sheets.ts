/**
 * Writes the map pictures every site may have to a new folder, with their credits.
 *
 *   pnpm --filter @manytowns/api exec tsx tools/collect-shared-sheets.ts <maps address> <folder>
 *
 * The address is where a site with a world release serves its maps, such as
 * https://maps.example.com. Only what that site shows everybody is read.
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { readArt, releasedArt } from "../src/map-builder/released-art.ts";
import { collectSharedSheets } from "../src/map-builder/shared-sheets.ts";

const [address, folder] = process.argv.slice(2);
if (!address || !folder) throw new Error("Name the maps address and the folder to write.");
// pnpm runs this in packages/api.
const to = resolve(process.env.INIT_CWD ?? process.cwd(), folder);
if (existsSync(to)) throw new Error(`${to} is there already.`);

const site = { internalMapStorageUrl: address, mapStorageAuthenticationToken: "" };
const art = await releasedArt(site);
/** A site whose last release is older than this checkout lacks the newest of them. */
const get = (name: string, url: URL) =>
  readArt(site, url).catch((cause: unknown) => {
    throw new Error(`${address} has no "${name}". Its last release may be too old.`, { cause });
  });
const files = await collectSharedSheets({
  sheet: (name) => get(name, art(name)),
  file: (path) => get(path, new URL(`/maps/${path}`, address)),
});
let size = 0;
for (const [path, bytes] of files) {
  const file = join(to, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, bytes);
  size += bytes.length;
}
console.log(`${files.size} files, ${(size / 1_000_000).toFixed(1)} MB, in ${to}`);
