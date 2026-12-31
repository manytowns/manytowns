/** Host-side preparation of the explicit authorized input; no registry or approval writes. */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { PROP_METADATA_SHA256 } from "./prop-preparation.ts";
import {
  preparationSheetKey,
  PropBrowserMetadataError,
  type PreparedSourceBaseline,
} from "./prop-browser-metadata.ts";

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
function readSource(directory: string, file: string, maximum: number): Buffer {
  const path = join(directory, file);
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.size > maximum ||
    !realpathSync(path).startsWith(realpathSync(directory) + sep)
  )
    throw new PropBrowserMetadataError();
  return readFileSync(path);
}

/** Only direct sheet/PNG pairs in one deliberately selected folder are read. */
export function readPreparedArtBaseline(directory: string): PreparedSourceBaseline {
  const definitions = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith(".sheet.json"))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  if (!definitions.length || definitions.length > 2_000) throw new PropBrowserMetadataError();
  const sources: PreparedSourceBaseline["sources"] = [];
  let preparedCount = 0;
  for (const entry of definitions) {
    const raw = readSource(directory, entry.name, 2 * 1024 * 1024);
    const sheet = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    if (
      !sheet ||
      sheet.schemaVersion !== "art-sheet@1" ||
      typeof sheet.id !== "string" ||
      !sheet.id ||
      sheet.id.length > 512 ||
      typeof sheet.picture !== "string" ||
      !PROP_METADATA_SHA256.test(sheet.picture)
    )
      throw new PropBrowserMetadataError();
    const image = readSource(
      directory,
      entry.name.slice(0, -".sheet.json".length) + ".png",
      16 * 1024 * 1024,
    );
    const imageSha256 = sha256(image);
    if (
      !image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      imageSha256 !== sheet.picture
    )
      throw new PropBrowserMetadataError();
    sources.push({
      key: preparationSheetKey(sheet.id),
      definitionSha256: sha256(raw),
      imageSha256,
    });
    for (const field of ["things", "grounds", "joining", "roofs"]) {
      const items = sheet[field] ?? [];
      if (!Array.isArray(items) || items.length > 100_000) throw new PropBrowserMetadataError();
      if (sheet.skip !== true)
        preparedCount += items.filter(
          (item) => item && typeof item === "object" && item.skip !== true,
        ).length;
    }
  }
  if (new Set(sources.map((entry) => entry.key)).size !== sources.length)
    throw new PropBrowserMetadataError();
  return { sources, preparedCount };
}
