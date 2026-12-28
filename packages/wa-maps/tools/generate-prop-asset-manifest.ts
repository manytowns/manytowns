import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildWorldPropAssetManifest } from "../src/asset-library/prop-asset-manifest.ts";
import { REPO_ROOT } from "../src/env.ts";

export const WORLD_PROP_MANIFEST_OUTPUT = join(
  REPO_ROOT,
  "packages",
  "wa-maps",
  "generated",
  "prop-asset-manifest.json",
);

export function renderWorldPropAssetManifest(): string {
  return `${JSON.stringify(buildWorldPropAssetManifest(), null, 2)}\n`;
}

export function generateWorldPropAssetManifest(checkOnly: boolean): void {
  const expected = renderWorldPropAssetManifest();
  if (checkOnly) {
    let current: string;
    try {
      current = readFileSync(WORLD_PROP_MANIFEST_OUTPUT, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        throw new Error(
          `World prop manifest is missing at ${WORLD_PROP_MANIFEST_OUTPUT}; run pnpm gen:prop-manifest.`,
        );
      }
      throw error;
    }
    if (current !== expected) {
      throw new Error(
        "World prop manifest is stale; run pnpm --filter @manytowns/wa-maps gen:prop-manifest and review the source-spine diff.",
      );
    }
    return;
  }

  mkdirSync(dirname(WORLD_PROP_MANIFEST_OUTPUT), { recursive: true });
  writeFileSync(WORLD_PROP_MANIFEST_OUTPUT, expected, "utf8");
}

function main(args = process.argv.slice(2)): void {
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    throw new Error("usage: generate-prop-asset-manifest.ts [--check]");
  }
  const checkOnly = args[0] === "--check";
  generateWorldPropAssetManifest(checkOnly);
  console.log(
    checkOnly ? "World prop manifest is current." : `Wrote ${WORLD_PROP_MANIFEST_OUTPUT}`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
