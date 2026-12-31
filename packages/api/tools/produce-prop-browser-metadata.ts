/** Write only the optional sanitized metadata for one configured deployment layer. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { REPO_ROOT } from "@manytowns/wa-maps/src/env.ts";
import { gameFolder } from "@manytowns/wa-maps/src/game-props.ts";
import { loadWorldPropManifest } from "../src/asset-registry/prop-manifest.ts";
import { readPreparedArtBaseline } from "../src/asset-registry/prop-browser-metadata-producer.ts";
import {
  producePropBrowserMetadata,
  propBrowserLayerKey,
  serializePropBrowserMetadata,
} from "../src/asset-registry/prop-browser-metadata.ts";

export function main(args: readonly string[]): void {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]!;
    const value = args[index + 1];
    if (
      !["--game", "--input", "--manifest", "--output"].includes(key) ||
      !value ||
      value.startsWith("--") ||
      values.has(key)
    )
      throw new Error("Use --game and --input; optional --manifest and --output.");
    values.set(key, value);
  }
  const game = values.get("--game"),
    input = values.get("--input");
  if (!game || !input) throw new Error("Use --game and --input; optional --manifest and --output.");
  const directory = join(REPO_ROOT, gameFolder(game), "props");
  const manifestPath = values.get("--manifest") ?? join(directory, "manifest.json");
  const inputPath = resolve(input);
  const artifact = producePropBrowserMetadata(JSON.parse(readFileSync(inputPath, "utf8")), {
    layerKey: propBrowserLayerKey(game),
    manifest: existsSync(manifestPath) ? loadWorldPropManifest(manifestPath) : null,
    readPreparation: (selected) => readPreparedArtBaseline(resolve(dirname(inputPath), selected)),
  });
  const output = resolve(values.get("--output") ?? join(directory, "browser-metadata.json"));
  const bytes = serializePropBrowserMetadata(artifact);
  mkdirSync(dirname(output), { recursive: true });
  const temporary = `${output}.${process.pid}.tmp`;
  writeFileSync(temporary, bytes, { mode: 0o600, flag: "wx" });
  renameSync(temporary, output);
  process.stdout.write(
    `Wrote ${artifact.origins.length} authorized origins and ${artifact.preparationCollections.length} preparation collections.\n`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch {
    process.stderr.write(
      "Could not produce authorized prop browser metadata. Check the explicit scope and source baselines.\n",
    );
    process.exitCode = 1;
  }
}
