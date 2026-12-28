import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { pngDimensions } from "./deploy-contract.ts";
import { REPO_ROOT } from "./env.ts";
import { LPC_ROSTER_AUTHORITY, LPC_ROSTER_AUTHORITY_VERSION } from "./woka-roster-authority.ts";

/**
 * WOKA collections. The player roster is LPC-native.
 *
 * PNGs deploy with the maps (dist/wokas/ -> served by map-storage); the
 * manifest JSON is emitted through the repository's neutral runtime-data
 * boundary (metadata only). The api merges it into the "woka" list once
 * "api/woka/list" is advertised; urls are RELATIVE to the map-storage public
 * root and absolutized at serve time.
 */

export interface WokaCollectionEntry {
  id: string;
  name: string;
  /** Relative to the map-storage public root, e.g. "maps/wokas/lpc/scav-male-light.png". */
  url: string;
}

/**
 * Production generation is a hydrated publication build and therefore needs
 * the complete generated roster. Hermetic tests may deliberately omit the
 * ignored/licensed roster inputs, but must opt into that weaker mode.
 */
export type LpcCollectionBuildMode = "production-hydrated" | "hermetic-test";

export interface BuildLpcCollectionOptions {
  mode: LpcCollectionBuildMode;
  sourceDir?: string;
  /** Immutable, root-relative `.lpc-wokas/` snapshot for release preparation. */
  sourceBytes?: ReadonlyMap<string, Uint8Array>;
}

export interface LpcRosterEntry {
  id: string;
  name: string;
  file: string;
  provenance: string;
  license: string;
}

const ROSTER_IDENTITY_FIELDS = ["id", "name", "file", "provenance", "license"] as const;
const LPC_WOKA_WIDTH = 64 * 3;
const LPC_WOKA_HEIGHT = 64 * 4;

/** Reject a truncated, reordered, renamed, or relicensed hydrated roster. */
export function assertProductionLpcRoster(entries: readonly LpcRosterEntry[]): void {
  if (entries.length !== LPC_ROSTER_AUTHORITY.length) {
    throw new Error(
      `production LPC collection must match ${LPC_ROSTER_AUTHORITY_VERSION}: ` +
        `expected ${LPC_ROSTER_AUTHORITY.length} entries, received ${entries.length}`,
    );
  }
  for (const [index, expected] of LPC_ROSTER_AUTHORITY.entries()) {
    const actual = entries[index];
    if (
      actual === undefined ||
      ROSTER_IDENTITY_FIELDS.some((field) => actual[field] !== expected[field])
    ) {
      throw new Error(
        `production LPC collection must match ${LPC_ROSTER_AUTHORITY_VERSION} ` +
          `at entry ${index}`,
      );
    }
  }
}

const PUBLIC_PROVENANCE_KEYS = new Set([
  "schemaVersion",
  "artifact",
  "licenseClass",
  "shareAlike",
  "artifactLicense",
  "electedLicenses",
  "changeStatement",
  "attributions",
]);
const PUBLIC_ATTRIBUTION_KEYS = new Set(["authors", "licenses", "urls", "electedLicense", "notes"]);
const REQUIRED_ATTRIBUTION_KEYS = new Set(["authors", "licenses", "urls", "electedLicense"]);
const ATTRIBUTION_ONLY_LICENSES = new Set([
  "CC0",
  "CC-BY 4.0",
  "CC-BY 3.0+",
  "CC-BY 3.0",
  "CC-BY",
  "OGA-BY 4.0",
  "OGA-BY 3.0+",
  "OGA-BY 3.0",
]);
const SHARE_ALIKE_LICENSES = new Set([
  "CC-BY-SA 4.0",
  "CC-BY-SA 3.0",
  "OGA-SA 3.0",
  "GPL 3.0+",
  "GPL 3.0",
  "GPL 2.0",
]);
const KNOWN_LICENSES = new Set([...ATTRIBUTION_ONLY_LICENSES, ...SHARE_ALIKE_LICENSES]);

function hasExactKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(value);
  return keys.length === allowed.size && keys.every((key) => allowed.has(key));
}

function isNonemptyStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === "string" && item.trim().length > 0)
  );
}

function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.host.length > 0;
  } catch {
    return false;
  }
}

function readPublicProvenance(
  provenanceBytes: Uint8Array,
  artifactName: string,
  artifactBytes: Buffer,
  manifestLicense: string,
): Record<string, unknown> {
  const parsed = JSON.parse(Buffer.from(provenanceBytes).toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`WOKA provenance is not an object for ${artifactName}`);
  }
  const provenance = parsed as Record<string, unknown>;
  const artifact = provenance.artifact;
  const attributions = provenance.attributions;
  const digest = createHash("sha256").update(artifactBytes).digest("hex");
  if (
    !hasExactKeys(provenance, PUBLIC_PROVENANCE_KEYS) ||
    provenance.schemaVersion !== 2 ||
    !artifact ||
    typeof artifact !== "object" ||
    Array.isArray(artifact) ||
    !hasExactKeys(artifact as Record<string, unknown>, new Set(["file", "sha256"])) ||
    (artifact as Record<string, unknown>).file !== artifactName ||
    typeof (artifact as Record<string, unknown>).sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test((artifact as Record<string, unknown>).sha256 as string) ||
    (artifact as Record<string, unknown>).sha256 !== digest ||
    (provenance.licenseClass !== "attribution-only" && provenance.licenseClass !== "share-alike") ||
    typeof provenance.shareAlike !== "boolean" ||
    typeof provenance.artifactLicense !== "string" ||
    provenance.artifactLicense !== manifestLicense ||
    typeof provenance.changeStatement !== "string" ||
    provenance.changeStatement.trim().length === 0 ||
    !isNonemptyStringArray(provenance.electedLicenses) ||
    !provenance.electedLicenses.every((license) => KNOWN_LICENSES.has(license)) ||
    !Array.isArray(attributions) ||
    attributions.length === 0
  ) {
    throw new Error(`WOKA provenance does not bind ${artifactName} as a public sidecar`);
  }
  const attributedElections: string[] = [];
  for (const candidate of attributions) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new Error(`WOKA provenance does not bind ${artifactName} as a public sidecar`);
    }
    const attribution = candidate as Record<string, unknown>;
    const keys = new Set(Object.keys(attribution));
    if (
      ![...REQUIRED_ATTRIBUTION_KEYS].every((key) => keys.has(key)) ||
      ![...keys].every((key) => PUBLIC_ATTRIBUTION_KEYS.has(key)) ||
      !isNonemptyStringArray(attribution.authors) ||
      !isNonemptyStringArray(attribution.licenses) ||
      !attribution.licenses.every((license) => KNOWN_LICENSES.has(license)) ||
      !isNonemptyStringArray(attribution.urls) ||
      !attribution.urls.every(isAbsoluteHttpUrl) ||
      typeof attribution.electedLicense !== "string" ||
      !attribution.licenses.includes(attribution.electedLicense) ||
      ("notes" in attribution &&
        (typeof attribution.notes !== "string" || attribution.notes.trim().length === 0))
    ) {
      throw new Error(`WOKA provenance does not bind ${artifactName} as a public sidecar`);
    }
    attributedElections.push(attribution.electedLicense);
  }
  const electedLicenses = provenance.electedLicenses as string[];
  const expectedElections = [...new Set(attributedElections)].sort();
  const copyleft = electedLicenses.filter((license) => SHARE_ALIKE_LICENSES.has(license));
  const electionsMatch =
    electedLicenses.length === expectedElections.length &&
    electedLicenses.every((license, index) => license === expectedElections[index]);
  const fieldsAreConsistent = provenance.shareAlike
    ? provenance.licenseClass === "share-alike" &&
      copyleft.length === 1 &&
      provenance.artifactLicense === copyleft[0]
    : provenance.licenseClass === "attribution-only" &&
      copyleft.length === 0 &&
      provenance.artifactLicense === "attribution-only";
  if (!electionsMatch || !fieldsAreConsistent) {
    throw new Error(`WOKA provenance does not bind ${artifactName} as a public sidecar`);
  }
  return provenance;
}

function readRosterEntries(bytes: Uint8Array): LpcRosterEntry[] {
  const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
  if (!Array.isArray(parsed)) throw new Error("LPC roster manifest must be an array");
  const seenIds = new Set<string>();
  const seenFiles = new Set<string>();
  const seenProvenance = new Set<string>();
  return parsed.map((candidate, index) => {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate) ||
      !hasExactKeys(
        candidate as Record<string, unknown>,
        new Set(["id", "name", "file", "provenance", "license"]),
      )
    ) {
      throw new Error(`LPC roster manifest entry ${index} has unexpected fields`);
    }
    const entry = candidate as Record<string, unknown>;
    if (
      !["id", "name", "file", "provenance", "license"].every(
        (field) => typeof entry[field] === "string" && (entry[field] as string).trim().length > 0,
      )
    ) {
      throw new Error(`LPC roster manifest entry ${index} has invalid scalar fields`);
    }
    const typed = entry as unknown as LpcRosterEntry;
    if (!/^[a-zA-Z0-9._-]+\.png$/.test(typed.file)) {
      throw new Error(`invalid WOKA artifact name: ${typed.file}`);
    }
    if (
      !/^[a-zA-Z0-9._-]+\.provenance\.json$/.test(typed.provenance) ||
      typed.provenance !== `${typed.file.slice(0, -4)}.provenance.json`
    ) {
      throw new Error(`invalid WOKA provenance name: ${typed.provenance}`);
    }
    if (
      seenIds.has(typed.id) ||
      seenFiles.has(typed.file) ||
      seenProvenance.has(typed.provenance)
    ) {
      throw new Error(`duplicate LPC roster identity at entry ${index}`);
    }
    seenIds.add(typed.id);
    seenFiles.add(typed.file);
    seenProvenance.add(typed.provenance);
    return typed;
  });
}

/**
 * LPC survivor collection: sheets are GENERATED by tools/lpc2woka.py
 * into .lpc-wokas/ (gitignored — derived from assets/universal-lpc-generator,
 * selected items only). CREDITS.md and one digest-bound public provenance
 * sidecar ship alongside every sheet.
 */
export function buildLpcCollection(
  distDir: string,
  opts: BuildLpcCollectionOptions,
): WokaCollectionEntry[] {
  const source = opts.sourceDir ?? join(REPO_ROOT, "packages", "wa-maps", ".lpc-wokas");
  const immutableSources = opts.sourceBytes;
  const hasSource = (relativePath: string): boolean =>
    immutableSources ? immutableSources.has(relativePath) : existsSync(join(source, relativePath));
  const readSource = (relativePath: string): Buffer => {
    if (!immutableSources) return readFileSync(join(source, relativePath));
    const bytes = immutableSources.get(relativePath);
    if (bytes === undefined) {
      throw new Error(`immutable LPC roster snapshot is missing ${relativePath}`);
    }
    return Buffer.from(bytes);
  };
  if (!hasSource("manifest.json")) {
    if (opts.mode === "production-hydrated") {
      throw new Error(
        "production LPC collection requires a hydrated .lpc-wokas/manifest.json; " +
          "run tools/lpc2woka.py before generating publishable maps",
      );
    }
    console.warn("WARN: hermetic build omits the hydrated .lpc-wokas roster");
    return [];
  }
  const entries = readRosterEntries(readSource("manifest.json"));
  if (entries.length === 0) {
    if (opts.mode === "production-hydrated") {
      throw new Error("production LPC collection requires at least one hydrated roster PNG");
    }
    return [];
  }
  if (opts.mode === "production-hydrated") {
    assertProductionLpcRoster(entries);
  }
  if (immutableSources) {
    const expected = new Set([
      "manifest.json",
      "CREDITS.md",
      ...entries.flatMap((entry) => [entry.file, entry.provenance]),
    ]);
    const actual = new Set(immutableSources.keys());
    if (
      expected.size !== actual.size ||
      [...expected].some((relativePath) => !actual.has(relativePath))
    ) {
      throw new Error("immutable LPC roster snapshot does not match the public roster closure");
    }
  }
  const outDir = join(distDir, "wokas", "lpc");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "CREDITS.md"), readSource("CREDITS.md"));
  return entries.map((e) => {
    const png = readSource(e.file);
    const provenance = readSource(e.provenance);
    readPublicProvenance(provenance, e.file, png, e.license);
    const dimensions = pngDimensions(png);
    if (dimensions.width !== LPC_WOKA_WIDTH || dimensions.height !== LPC_WOKA_HEIGHT) {
      throw new Error(
        `production LPC WOKA ${e.file} is ${dimensions.width}x${dimensions.height}; ` +
          `expected ${LPC_WOKA_WIDTH}x${LPC_WOKA_HEIGHT}`,
      );
    }
    writeFileSync(join(outDir, e.file), png);
    writeFileSync(join(outDir, e.provenance), provenance);
    const digest = createHash("sha256").update(png).digest("hex");
    return { id: e.id, name: e.name, url: `maps/wokas/lpc/${e.file}?v=${digest}` };
  });
}

/**
 * Clear generated runtime metadata before validating/copying a new roster. This
 * is intentionally idempotent: a missing or rejected hydrated roster must never
 * leave an ignored manifest from an older successful build in place.
 */
export function removeCollectionManifest(manifestPath: string): void {
  assertCollectionManifestTargetSafe(manifestPath);
  rmSync(manifestPath, { force: true });
}

function assertCollectionManifestTargetSafe(manifestPath: string): void {
  const manifestDir = resolve(dirname(manifestPath));
  const directoryEntry = lstatSync(manifestDir);
  if (
    !directoryEntry.isDirectory() ||
    directoryEntry.isSymbolicLink() ||
    realpathSync(manifestDir) !== manifestDir
  ) {
    throw new Error(`LPC collection manifest directory is unsafe: ${manifestDir}`);
  }
  try {
    const manifestEntry = lstatSync(manifestPath);
    if (!manifestEntry.isFile() || manifestEntry.isSymbolicLink()) {
      throw new Error(`LPC collection manifest target is unsafe: ${manifestPath}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function writeCollectionManifest(
  entries: WokaCollectionEntry[],
  manifestPath: string,
): void {
  if (entries.length === 0) {
    throw new Error("refusing to write an empty survivor collection manifest; remove it instead");
  }
  assertCollectionManifestTargetSafe(manifestPath);
  writeFileSync(manifestPath, renderCollectionManifest(entries));
  console.log(`wrote survivor collection manifest (${entries.length} textures)`);
}

/** Exact neutral runtime manifest bytes, shared with hydrated evidence capture. */
export function renderCollectionManifest(entries: readonly WokaCollectionEntry[]): string {
  if (entries.length === 0) {
    throw new Error("refusing to render an empty survivor collection manifest");
  }
  return (
    JSON.stringify(
      {
        collectionName: "Ready-made",
        attribution:
          "Adult survivors: Universal LPC Spritesheet Generator; see wokas/lpc/CREDITS.md and each PNG's digest-bound provenance sidecar for elected licenses.",
        textures: entries,
      },
      null,
      2,
    ) + "\n"
  );
}
