/**
 * Regenerate the interior-curation outputs from the repo-owned reviewed
 * source, curation/interior-curation.json.
 *
 * curation/README.md is the review log of that source.
 *
 * Outputs, both deterministic (rows sorted by key, stable serialization):
 *  - packs/interior-curation.generated.ts (the production module; header
 *    records the source's SHA-256)
 *  - curation/interior-curation.md (the readable review table)
 *
 *   pnpm --filter @manytowns/wa-maps exec tsx tools/generate-interior-curation.ts
 *   pnpm --filter @manytowns/wa-maps exec tsx tools/generate-interior-curation.ts --check
 *
 * --check regenerates in memory and exits non-zero if either committed
 * output differs byte-for-byte from what the reviewed source produces.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
export const CURATION_SOURCE_PATH = join(PKG, "curation/interior-curation.json");
export const CURATION_TARGET_PATH = join(PKG, "packs/interior-curation.generated.ts");
export const CURATION_TABLE_PATH = join(PKG, "curation/interior-curation.md");

interface CurationRowShape {
  sheet: string;
  size: string;
  footprint_rows: number;
  wall_projection_rows?: number;
  front_attachment_host_keys?: string[];
  class: string;
  functional_groups: string[];
  anchor: string;
  facing: string;
  support: string;
  confidence: string;
  exclusions: string;
}

/** Emit the generated module text for the given reviewed-source bytes. */
export function emitInteriorCurationModule(raw: Buffer): string {
  const sha256 = createHash("sha256").update(raw).digest("hex");
  const rows = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
  const keys = Object.keys(rows).sort();
  const lines: string[] = [
    "// GENERATED FILE — DO NOT EDIT.",
    "// Source: curation/interior-curation.json (the repo-owned reviewed overlay;",
    `// see curation/README.md). Source SHA-256: ${sha256}`,
    "// Regenerate: pnpm --filter @manytowns/wa-maps exec tsx tools/generate-interior-curation.ts",
    'import type { InteriorCurationRow } from "./interior-curation.ts";',
    "",
    `export const INTERIOR_CURATION_SOURCE_SHA256 = ${JSON.stringify(sha256)};`,
    "",
    "export const INTERIOR_CURATION_ROWS: Record<string, InteriorCurationRow> = {",
    ...keys.map((key) => `  ${JSON.stringify(key)}: ${JSON.stringify(rows[key])},`),
    "};",
    "",
  ];
  return lines.join("\n");
}

/** Emit the readable review table for the given reviewed-source bytes. */
export function emitInteriorCurationTable(raw: Buffer): string {
  const rows = JSON.parse(raw.toString("utf8")) as Record<string, CurationRowShape>;
  const keys = Object.keys(rows).sort();
  const lines: string[] = [
    "# Interior prop curation overlay (reviewed) — 122 rows",
    "",
    "Generated from curation/interior-curation.json — edit the JSON, then run",
    "`pnpm --filter @manytowns/wa-maps exec tsx tools/generate-interior-curation.ts`.",
    "Review lineage in curation/README.md.",
    "",
    "| key | groups | anchor | wall projection | front attachment hosts | facing | support | conf | exclusions / notes |",
    "|---|---|---|---:|---|---|---|---|---|",
    ...keys.map((key) => {
      const row = rows[key]!;
      return (
        `| \`${key}\` | ${row.functional_groups.join("/")} | ${row.anchor} ` +
        `| ${row.wall_projection_rows ?? "—"} ` +
        `| ${row.front_attachment_host_keys?.map((host) => `\`${host}\``).join(", ") ?? "—"} ` +
        `| ${row.facing} ` +
        `| ${row.support} | ${row.confidence} | ${row.exclusions || "—"} |`
      );
    }),
    "",
  ];
  return lines.join("\n");
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === (await import("node:path")).resolve(process.argv[1]);

if (invokedDirectly) {
  const raw = readFileSync(CURATION_SOURCE_PATH);
  const emittedModule = emitInteriorCurationModule(raw);
  const emittedTable = emitInteriorCurationTable(raw);
  if (process.argv.includes("--check")) {
    let failed = false;
    for (const [path, emitted] of [
      [CURATION_TARGET_PATH, emittedModule],
      [CURATION_TABLE_PATH, emittedTable],
    ] as const) {
      if (readFileSync(path, "utf8") !== emitted) {
        console.error(`${path} drifted from the reviewed source — regenerate and review the diff`);
        failed = true;
      }
    }
    if (failed) process.exit(1);
    console.log("interior-curation outputs match the reviewed source byte-for-byte");
  } else {
    writeFileSync(CURATION_TARGET_PATH, emittedModule);
    writeFileSync(CURATION_TABLE_PATH, emittedTable);
    console.log(`wrote ${CURATION_TARGET_PATH} and ${CURATION_TABLE_PATH}`);
  }
}
