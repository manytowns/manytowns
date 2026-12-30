/**
 * A game's own finished sheets, for a site that never had a world release. They lie in the game's
 * `map-sheets` folder as the engine's do in `assets/map-sheets`, and the first start puts them in
 * map storage (packages/api/src/map-builder/shared-sheets.ts).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import {
  renderShippedAttributionEntries,
  shippedAttributionEntries,
  shippedCreditFiles,
} from "./attribution.ts";
import { REPO_ROOT } from "./env.ts";
import { finishedPacks, gamePropLayers, gamePropPacks } from "./game-props.ts";
import { rewritePackGeometry } from "./pack-geometry.ts";
import { processAtlases } from "./process-atlases.ts";

type Colors = [number, number, number][];

const palette = <T>(file: string): T =>
  JSON.parse(readFileSync(new URL(`../palette/${file}`, import.meta.url), "utf8")) as T;

/** By path in that folder, for the game whose props are in. */
export function gameMapSheets(): Map<string, Buffer> {
  const packs = finishedPacks(gamePropPacks());
  rewritePackGeometry(packs);
  const pictures = processAtlases(packs, {
    masterPalette: palette<{ colors: Colors }>("master-palette.json").colors,
    liberatedLut: palette<{ source: Colors; target: Colors }>("liberated-lut.json"),
  }).map(({ name, png }) => [name, PNG.sync.write(png)] as const);
  const all = createHash("sha256");
  for (const [name, picture] of pictures) all.update(name).update(picture);
  // Browsers keep a picture for good, so new pictures need new names.
  const version = all.digest("hex").slice(0, 16);
  const own = new Set(gamePropLayers().flatMap(({ catalog }) => catalog.map(({ folder }) => folder)));
  const sources = shippedAttributionEntries().filter(({ folder }) => own.has(folder));
  return new Map<string, Buffer>([
    [
      "sheets.json",
      Buffer.from(
        `${JSON.stringify({ version, sheets: pictures.map(([name]) => name) }, null, 2)}\n`,
      ),
    ],
    ["ATTRIBUTION.md", Buffer.from(renderShippedAttributionEntries(sources))],
    ...shippedCreditFiles(sources).map(
      ({ sourcePath, targetPath }) =>
        [targetPath, readFileSync(join(REPO_ROOT, sourcePath))] as const,
    ),
    ...pictures.map(([name, picture]) => [`tilesets/${name}.${version}.png`, picture] as const),
  ]);
}
