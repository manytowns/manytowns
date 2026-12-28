import {
  closeSync,
  chmodSync,
  constants,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { main as buildMaps } from "../src/build.ts";
import type { GameMaps } from "../src/game-maps.ts";
import { gamePropLayers } from "../src/game-props.ts";
import { useGameRooms } from "../src/game-rooms.ts";
import { gamePropFile } from "../src/read-game-props.ts";
import { servedMapListHeaders } from "../src/env.ts";
import {
  explicitWorldReleaseTarget,
  recordTargetForSelection,
  type UploadTarget,
} from "../src/upload.ts";
import {
  cleanReleaseGitSha,
  prepareWorldReleaseArchive,
  type OverlayReleaseInput,
  type PreparedWorldRelease,
} from "../src/world-release-bundle.ts";
import {
  loadCompiledWamView,
  loadReleasePolicySnapshotFromDb,
  preserveStaffOverlays,
  type PreserveStaffOverlaysResult,
  type ReleasePolicySnapshot,
} from "./merge-staff-overlays.ts";
import { assertServedInventory } from "./backup-served-overlays.ts";
import { ensureLpcCollectionManifestBoundary } from "../src/runtime-artifacts.ts";
import { builtPlotClassificationManifest } from "../src/plot-classification.ts";
import {
  assertReleaseVersionSuccessor,
  nextReleaseVersion,
  parseReleaseBumpClass,
  parseReleaseVersion,
  releaseVersionAtMost,
  type ReleaseBumpClass,
} from "../src/release-version.ts";
import type { WorldReleasePredecessor, WorldReleaseRecordV2 } from "../src/world-release.ts";
import { captureImmutableFiles } from "../src/spec/immutable-file-snapshot.ts";
import {
  changelogArchiveEntryName,
  loadReleaseChangelog,
  readChangelogFollows,
} from "./release-changelog.ts";
import {
  V5B_H_EVIDENCE_PATH_ENV,
  verifyV5bHCandidateForRelease,
  verifyV5bHRuntimeOutput,
} from "../src/v5b-h-evidence.ts";

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolve(PKG_ROOT, "..", "..");
const DIST = join(PKG_ROOT, "dist");
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const MT_COLLECTION_RELATIVE_PATH = join("assets", "lpc-composed", "props");
const PROP_ASSET_MANIFEST_RELATIVE_PATH = join(
  "packages",
  "wa-maps",
  "generated",
  "prop-asset-manifest.json",
);
const MT_COLLECTION_EMIT_COMMAND =
  "python3 packages/wa-maps/tools/emit-entity-collection.py assets/lpc-composed/props";
const MT_PREFAB_PROMOTE_COMMAND = "pnpm --filter @manytowns/wa-maps promote:prefabs";
const MT_COLLECTION_LIST_LIMIT = 10;

export const WORLD_RELEASE_VERSION_ENV = "WORLD_RELEASE_VERSION";
export const WORLD_RELEASE_BUMP_CLASS_ENV = "WORLD_RELEASE_BUMP_CLASS";
export const WORLD_RELEASE_PREDECESSOR_VERSION_ENV = "WORLD_RELEASE_PREDECESSOR_VERSION";
export const WORLD_RELEASE_PREDECESSOR_RECORD_SHA256_ENV =
  "WORLD_RELEASE_PREDECESSOR_RECORD_SHA256";
export const WORLD_RELEASE_PREPARATION_RESULT_PATH_ENV = "WORLD_RELEASE_PREPARATION_RESULT_PATH";
export const WORLD_RELEASE_CHANGELOG_PATH_ENV = "WORLD_RELEASE_CHANGELOG_PATH";

export interface WorldReleasePreparationResultV1 {
  schemaVersion: "world-release-preparation-result@1";
  bundlePath: string;
  recordSha256: string;
  releaseVersion: string;
  bumpClass: ReleaseBumpClass;
  predecessor: WorldReleasePredecessor;
  gitSha: string;
  buildId: string;
}

interface ReleasePreparationResultSource {
  bundleDir: string;
  recordPath: string;
  record: Pick<
    WorldReleaseRecordV2,
    "schemaVersion" | "releaseVersion" | "bumpClass" | "predecessor" | "gitSha" | "buildId"
  >;
}

export interface ReleasePreparationVersionInput {
  releaseVersion: string;
  bumpClass: ReleaseBumpClass;
  predecessor: WorldReleasePredecessor;
  /** The changelog line's base — recorded so the release record can prove
   * its version succeeds the LINE while the chain lags it. */
  lineBase: string;
}

interface PropAssetManifestItem {
  manifestKey: string;
  imagePath: string;
  sourceAtlas: {
    path: string;
  };
}

interface PropAssetManifest {
  itemCount: number;
  items: PropAssetManifestItem[];
}

export interface DrCollectionAssetPreflightOptions {
  repositoryRoot?: string;
  manifestPath?: string;
  /** The manifest of the game's own props. Default: that of the game which is put in, if any. */
  gameManifestPaths?: readonly string[] | undefined;
  collectionRoot?: string;
}

export interface DrCollectionAssetPreflightReport {
  itemCount: number;
  sourceAtlasCount: number;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeManifestPath(value: unknown, context: string): string {
  if (typeof value !== "string" || value === "" || value.includes("\\") || isAbsolute(value)) {
    throw new Error(`${context} must be a non-empty POSIX relative path`);
  }
  if (value.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error(`${context} must stay within its release asset root`);
  }
  return value;
}

function loadPropAssetManifest(path: string): PropAssetManifest {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `committed prop asset manifest is unreadable at ${path}: ${errorDetail(error)}`,
    );
  }
  if (!isRecord(value) || !Number.isInteger(value.itemCount) || !Array.isArray(value.items)) {
    throw new Error(`committed prop asset manifest has an invalid shape at ${path}`);
  }
  if (value.itemCount !== value.items.length) {
    throw new Error(
      `committed prop asset manifest itemCount ${String(value.itemCount)} does not match its ` +
        `${value.items.length} items at ${path}`,
    );
  }

  const items = value.items.map((entry, index): PropAssetManifestItem => {
    if (!isRecord(entry) || !isRecord(entry.sourceAtlas)) {
      throw new Error(`committed prop asset manifest items[${index}] has an invalid shape`);
    }
    if (typeof entry.manifestKey !== "string" || entry.manifestKey === "") {
      throw new Error(`committed prop asset manifest items[${index}].manifestKey is invalid`);
    }
    return {
      manifestKey: entry.manifestKey,
      imagePath: safeManifestPath(
        entry.imagePath,
        `committed prop asset manifest items[${index}].imagePath`,
      ),
      sourceAtlas: {
        path: safeManifestPath(
          entry.sourceAtlas.path,
          `committed prop asset manifest items[${index}].sourceAtlas.path`,
        ),
      },
    };
  });
  const manifestKeys = new Set(items.map((item) => item.manifestKey));
  if (manifestKeys.size !== items.length) {
    throw new Error(
      `committed prop asset manifest contains duplicate manifestKey values at ${path}`,
    );
  }
  return { itemCount: value.itemCount as number, items };
}

function resolvesToFileUnder(root: string, relativePath: string): boolean {
  try {
    const realRoot = realpathSync(root);
    const realFile = realpathSync(resolve(root, ...relativePath.split("/")));
    const relativeFile = relative(realRoot, realFile);
    if (
      relativeFile === "" ||
      relativeFile === ".." ||
      relativeFile.startsWith(`..${sep}`) ||
      isAbsolute(relativeFile)
    ) {
      return false;
    }
    return lstatSync(realFile).isFile();
  } catch {
    return false;
  }
}

function summarizeNamedMismatch(label: string, values: readonly string[]): string {
  const names = [...values].sort();
  const displayed = names.slice(0, MT_COLLECTION_LIST_LIMIT).join(", ");
  const remainder =
    names.length > MT_COLLECTION_LIST_LIMIT
      ? `; and ${names.length - MT_COLLECTION_LIST_LIMIT} more`
      : "";
  return `${label}: ${displayed}${remainder} (${names.length} total)`;
}

function collectionRepairGuidance(): string {
  return (
    `Regenerate or promote the source atlases as needed with \`${MT_PREFAB_PROMOTE_COMMAND}\`, ` +
    `then compose the committed manifest with \`${MT_COLLECTION_EMIT_COMMAND}\` (needs PIL + every ` +
    `prop atlas; add \`--game <game>\` for one with props of its own) and sync assets/lpc-composed/props/ to the release host alongside the composed atlases ` +
    `in assets/lpc-composed/.`
  );
}

function absentCollectionError(collectionPath: string): Error {
  return new Error(
    `prop collection not composed at ${collectionPath}. Compose it on a dev machine ` +
      `(\`${MT_COLLECTION_EMIT_COMMAND}\` — needs PIL + every prop atlas; add ` +
      `\`--game <game>\` for one with props of its own) and sync ` +
      `assets/lpc-composed/props/ to the deploy host, alongside the composed atlases in ` +
      `assets/lpc-composed/. If source atlases also need regeneration, run ` +
      `\`${MT_PREFAB_PROMOTE_COMMAND}\` first.`,
  );
}

function staleCollectionError(
  collectionPath: string,
  manifestPath: string,
  issues: readonly string[],
): Error {
  return new Error(
    `prop collection is stale at ${collectionPath}; world release preparation refused. ` +
      `It does not match the committed manifest at ${manifestPath}: ${issues.join(". ")}. ` +
      collectionRepairGuidance(),
  );
}

/** Refuse release preparation unless ignored composed assets exactly match tracked authority. */
export function preflightDrCollectionAssets(
  options: DrCollectionAssetPreflightOptions = {},
): DrCollectionAssetPreflightReport {
  const repositoryRoot = resolve(options.repositoryRoot ?? REPOSITORY_ROOT);
  const manifestPath = resolve(
    options.manifestPath ?? join(repositoryRoot, PROP_ASSET_MANIFEST_RELATIVE_PATH),
  );
  const collectionRoot = resolve(
    options.collectionRoot ?? join(repositoryRoot, MT_COLLECTION_RELATIVE_PATH),
  );
  const collectionPath = join(collectionRoot, "PropCollection.json");
  try {
    if (!lstatSync(collectionPath).isFile()) throw absentCollectionError(collectionPath);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("prop collection not composed at ")) {
      throw error;
    }
    throw absentCollectionError(collectionPath);
  }

  // One that brings only ground has no manifest.
  const layers = options.manifestPath ? [] : gamePropLayers();
  const gameManifestPaths =
    options.gameManifestPaths ??
    layers
      .filter(({ sheets }) => sheets.length > 0)
      .map(({ game }) => join(repositoryRoot, gamePropFile(game, "manifest.json")));
  const manifest = loadPropAssetManifest(manifestPath);
  for (const gameManifestPath of gameManifestPaths) {
    const { items } = loadPropAssetManifest(gameManifestPath);
    manifest.items.push(...items);
    manifest.itemCount += items.length;
  }
  let collectionValue: unknown;
  try {
    collectionValue = JSON.parse(readFileSync(collectionPath, "utf8"));
  } catch (error) {
    throw staleCollectionError(collectionPath, manifestPath, [
      `PropCollection.json does not parse: ${errorDetail(error)}`,
    ]);
  }
  if (!isRecord(collectionValue) || !Array.isArray(collectionValue.collection)) {
    throw staleCollectionError(collectionPath, manifestPath, [
      "PropCollection.json collection must be an array",
    ]);
  }

  const issues: string[] = [];
  const invalidIdIndexes: string[] = [];
  const collectionIds: string[] = [];
  collectionValue.collection.forEach((entry, index) => {
    if (!isRecord(entry) || typeof entry.id !== "string" || entry.id === "") {
      invalidIdIndexes.push(String(index));
      return;
    }
    collectionIds.push(entry.id);
  });
  if (collectionValue.collection.length !== manifest.itemCount) {
    issues.push(
      `composed item count ${collectionValue.collection.length} does not match manifest itemCount ` +
        `${manifest.itemCount}`,
    );
  }
  if (invalidIdIndexes.length > 0) {
    issues.push(summarizeNamedMismatch("collection entries with invalid ids", invalidIdIndexes));
  }

  const expectedIds = new Set(manifest.items.map((item) => item.manifestKey));
  const actualIds = new Set(collectionIds);
  const missingIds = [...expectedIds].filter((id) => !actualIds.has(id));
  const unexpectedIds = [...actualIds].filter((id) => !expectedIds.has(id));
  const idCounts = new Map<string, number>();
  for (const id of collectionIds) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  const duplicateIds = [...idCounts].filter(([, count]) => count > 1).map(([id]) => id);
  if (missingIds.length > 0) {
    issues.push(summarizeNamedMismatch("missing item ids", missingIds));
  }
  if (unexpectedIds.length > 0) {
    issues.push(summarizeNamedMismatch("unexpected item ids", unexpectedIds));
  }
  if (duplicateIds.length > 0) {
    issues.push(summarizeNamedMismatch("duplicate item ids", duplicateIds));
  }

  const missingImagePaths = [
    ...new Set(
      manifest.items
        .filter((item) => !resolvesToFileUnder(collectionRoot, item.imagePath))
        .map((item) => item.imagePath),
    ),
  ];
  if (missingImagePaths.length > 0) {
    issues.push(
      summarizeNamedMismatch("missing or unsafe collection image paths", missingImagePaths),
    );
  }

  const sourceAtlasPaths = [...new Set(manifest.items.map((item) => item.sourceAtlas.path))];
  const missingSourceAtlases = sourceAtlasPaths.filter(
    (path) => !resolvesToFileUnder(repositoryRoot, path),
  );
  if (missingSourceAtlases.length > 0) {
    issues.push(
      summarizeNamedMismatch("missing or unsafe source atlas paths", missingSourceAtlases),
    );
  }

  if (issues.length > 0) throw staleCollectionError(collectionPath, manifestPath, issues);
  return { itemCount: manifest.itemCount, sourceAtlasCount: sourceAtlasPaths.length };
}

function requiredEnvironmentValue(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
): string {
  const value = environment[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is required for release:prepare`);
  }
  return value;
}

function optionalPreparationResultPath(
  environment: Readonly<Record<string, string | undefined>>,
): string | null {
  const value = environment[WORLD_RELEASE_PREPARATION_RESULT_PATH_ENV];
  if (value === undefined || value === "") return null;
  if (!isAbsolute(value) || resolve(value) !== value || basename(value) === ".") {
    throw new Error(
      `${WORLD_RELEASE_PREPARATION_RESULT_PATH_ENV} must be a normalized absolute path`,
    );
  }
  const parent = dirname(value);
  const parentInfo = lstatSync(parent);
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink() || realpathSync(parent) !== parent) {
    throw new Error(`${WORLD_RELEASE_PREPARATION_RESULT_PATH_ENV} parent is unsafe`);
  }
  try {
    lstatSync(value);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return value;
    throw error;
  }
  throw new Error(`${WORLD_RELEASE_PREPARATION_RESULT_PATH_ENV} must name an absent path`);
}

export function writeReleasePreparationResult(
  path: string,
  prepared: ReleasePreparationResultSource,
): WorldReleasePreparationResultV1 {
  if (prepared.record.schemaVersion !== "world-release@2") {
    throw new Error("only world-release@2 can emit a versioned preparation result");
  }
  const recordBytes = readFileSync(prepared.recordPath);
  const result: WorldReleasePreparationResultV1 = {
    schemaVersion: "world-release-preparation-result@1",
    bundlePath: prepared.bundleDir,
    recordSha256: createHash("sha256").update(recordBytes).digest("hex"),
    releaseVersion: prepared.record.releaseVersion,
    bumpClass: prepared.record.bumpClass,
    predecessor: prepared.record.predecessor,
    gitSha: prepared.record.gitSha,
    buildId: prepared.record.buildId,
  };
  const parent = dirname(path);
  const temporaryRoot = mkdtempSync(join(parent, ".world-release-result-"));
  chmodSync(temporaryRoot, 0o700);
  const stagedPath = join(temporaryRoot, "result.json");
  let descriptor: number | null = null;
  let linked = false;
  try {
    descriptor = openSync(
      stagedPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    writeFileSync(descriptor, `${JSON.stringify(result)}\n`, "utf8");
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = null;
    linkSync(stagedPath, path);
    linked = true;
    const parentDescriptor = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      fsyncSync(parentDescriptor);
    } finally {
      closeSync(parentDescriptor);
    }
    unlinkSync(stagedPath);
    rmSync(temporaryRoot, { recursive: true, force: true });
    return result;
  } catch (error) {
    if (descriptor !== null) closeSync(descriptor);
    if (linked) rmSync(path, { force: true });
    rmSync(temporaryRoot, { recursive: true, force: true });
    throw error;
  }
}

/** Resolve the explicit version transition before any hydrated preparation work. */
/**
 * The repo has ONE release line (CHANGELOG.md) shared by app and world
 * releases, but only world releases produce world-release records. Since
 * R100 the two can diverge — app-only releases advance the line without a
 * world record — so this input separates the two roles the predecessor used
 * to conflate:
 *
 * - `versionBase` (the changelog's `[Unreleased] (follows X)`) drives the
 *   semver arithmetic: the new release succeeds the LINE, whatever kind of
 *   release last advanced it.
 * - `WORLD_RELEASE_PREDECESSOR_*` names the last WORLD release record — the
 *   chain link recorded into the new record — and may lag the line, never
 *   lead it.
 */
export function releasePreparationVersionInput(
  environment: Readonly<Record<string, string | undefined>>,
  versionBase: string,
): ReleasePreparationVersionInput {
  const lineBase = parseReleaseVersion(versionBase, "CHANGELOG [Unreleased] follows");
  const predecessorVersion = parseReleaseVersion(
    requiredEnvironmentValue(environment, WORLD_RELEASE_PREDECESSOR_VERSION_ENV),
    WORLD_RELEASE_PREDECESSOR_VERSION_ENV,
  );
  const predecessorRecordSha256 = requiredEnvironmentValue(
    environment,
    WORLD_RELEASE_PREDECESSOR_RECORD_SHA256_ENV,
  );
  if (predecessorRecordSha256.length !== 64 || !SHA256_PATTERN.test(predecessorRecordSha256)) {
    throw new Error(
      `${WORLD_RELEASE_PREDECESSOR_RECORD_SHA256_ENV} must be a lowercase SHA-256 digest`,
    );
  }
  if (!releaseVersionAtMost(predecessorVersion, lineBase)) {
    throw new Error(
      `${WORLD_RELEASE_PREDECESSOR_VERSION_ENV} ${predecessorVersion} is ahead of the ` +
        `changelog line base ${lineBase}; the world-record chain cannot lead the release line`,
    );
  }
  const bumpClass = parseReleaseBumpClass(environment[WORLD_RELEASE_BUMP_CLASS_ENV] ?? "patch");
  const releaseVersion = parseReleaseVersion(
    environment[WORLD_RELEASE_VERSION_ENV] ?? nextReleaseVersion(lineBase, bumpClass),
    WORLD_RELEASE_VERSION_ENV,
  );
  return {
    releaseVersion: assertReleaseVersionSuccessor(releaseVersion, lineBase, bumpClass),
    bumpClass,
    predecessor: {
      releaseVersion: predecessorVersion,
      recordSha256: predecessorRecordSha256,
    },
    lineBase,
  };
}

export interface ReleasePreparationSourceReport {
  mapOrigin: string;
  inventoryCount: number;
  worldSlug: string;
  worldId: string;
  policyCount: number;
  databaseHost: string;
  databasePort: string;
  databaseName: string;
}

export interface PreflightReleaseSourcesOptions {
  target: UploadTarget;
  databaseUrl: string;
  fetchImpl?: typeof fetch;
  loadPolicySnapshot?: (databaseUrl: string) => Promise<ReleasePolicySnapshot>;
}

/** Prove both selected external sources are reachable before deleting dist/. */
export async function preflightReleaseSources(
  options: PreflightReleaseSourcesOptions,
): Promise<ReleasePreparationSourceReport> {
  const doFetch = options.fetchImpl ?? fetch;
  const inventoryUrl = `${options.target.mapStorageUrl}/maps`;
  const [policySnapshot, inventoryResponse] = await Promise.all([
    (options.loadPolicySnapshot ?? loadReleasePolicySnapshotFromDb)(options.databaseUrl),
    doFetch(inventoryUrl, {
      headers: servedMapListHeaders(),
      redirect: "error",
    }),
  ]);
  if (
    inventoryResponse.redirected ||
    (inventoryResponse.url !== "" && inventoryResponse.url !== inventoryUrl)
  ) {
    throw new Error("world release target preflight failed: map-storage inventory redirected");
  }
  if (!inventoryResponse.ok) {
    throw new Error(
      `world release target preflight failed: map-storage inventory HTTP ${inventoryResponse.status}`,
    );
  }
  const inventory: unknown = await inventoryResponse.json();
  assertServedInventory(inventory, "world release target preflight");
  const database = new URL(options.databaseUrl);
  return {
    mapOrigin: options.target.mapStorageUrl,
    inventoryCount: Object.keys(inventory.maps).length,
    worldSlug: policySnapshot.worldSlug,
    worldId: policySnapshot.worldId,
    policyCount: policySnapshot.policies.size,
    databaseHost: database.hostname,
    databasePort: database.port || "5432",
    databaseName: decodeURIComponent(database.pathname.replace(/^\//, "")),
  };
}

export function overlayReleaseInput(result: PreserveStaffOverlaysResult): OverlayReleaseInput {
  return {
    backupFailures: result.backup.failed,
    policies: result.policies,
    servedPaths: result.backup.inventoryPaths,
    servedSnapshotBytes: result.backup.snapshotBytes,
  };
}

function captureV5bHEvidenceCandidate(pathValue: string | undefined): Buffer {
  if (!pathValue || pathValue.trim() !== pathValue) {
    throw new Error(
      `${V5B_H_EVIDENCE_PATH_ENV} must name one explicit reviewed V5b-H evidence file`,
    );
  }
  const path = resolve(pathValue);
  const parent = dirname(path);
  const name = basename(path);
  const bytes = captureImmutableFiles(parent, [name]).get(name);
  if (!bytes) throw new Error("reviewed V5b-H evidence file was not captured");
  return bytes;
}

async function withDatabaseUrl<T>(databaseUrl: string, action: () => Promise<T>): Promise<T> {
  const prior = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  try {
    return await action();
  } finally {
    if (prior === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prior;
  }
}

/**
 * Hydrated, side-effecting local preparation. It reads served overlays but does
 * not POST an upload, run Docker, transfer files, or touch the release host.
 */
export async function prepareWorldRelease(game: GameMaps): Promise<PreparedWorldRelease> {
  useGameRooms(game.inEveryRoom);
  // Changelog gate first: an empty or mis-stamped [Unreleased] section must
  // fail in under a second, before evidence verification or any build work.
  // Its `follows` version is the shared release line's base — app-only
  // releases advance the line without a world record, so the file (not the
  // predecessor record) is what the new version succeeds.
  const changelogPath = requiredEnvironmentValue(process.env, WORLD_RELEASE_CHANGELOG_PATH_ENV);
  if (!isAbsolute(changelogPath)) {
    throw new Error(`${WORLD_RELEASE_CHANGELOG_PATH_ENV} must be an absolute path`);
  }
  const versionBase = readChangelogFollows(changelogPath);
  const versioning = releasePreparationVersionInput(process.env, versionBase);
  const resultPath = optionalPreparationResultPath(process.env);
  const { changelog, jsonBytes: changelogJsonBytes } = loadReleaseChangelog({
    path: changelogPath,
    releaseVersion: versioning.releaseVersion,
    predecessorVersion: versionBase,
  });
  console.log(
    `changelog verified: ${changelog.entries.length} authored ` +
      `${changelog.entries.length === 1 ? "entry" : "entries"} for ${versioning.releaseVersion}`,
  );
  const mtCollection = preflightDrCollectionAssets();
  console.log(
    `prop collection verified: ${mtCollection.itemCount} items across ` +
      `${mtCollection.sourceAtlasCount} source atlases`,
  );
  const gitSha = cleanReleaseGitSha();
  const v5bHEvidenceBytes = captureV5bHEvidenceCandidate(process.env[V5B_H_EVIDENCE_PATH_ENV]);
  const { evidence: v5bHEvidence, snapshot: hydratedSnapshot } = verifyV5bHCandidateForRelease({
    evidenceBytes: v5bHEvidenceBytes,
  });
  if (v5bHEvidence.source.gitCommitSha !== gitSha) {
    throw new Error(
      `reviewed V5b-H evidence source ${v5bHEvidence.source.gitCommitSha} ` +
        `does not match release source ${gitSha}`,
    );
  }
  const selection = explicitWorldReleaseTarget(true);
  const { target, databaseUrl } = selection;
  const sources = await preflightReleaseSources({ target, databaseUrl });
  console.log(
    `release target verified: ${sources.mapOrigin}; ` +
      `db ${sources.databaseHost}:${sources.databasePort}/${sources.databaseName}; ` +
      `world ${sources.worldSlug}; ${sources.policyCount} policies; ` +
      `${sources.inventoryCount} served entries`,
  );

  await withDatabaseUrl(databaseUrl, () =>
    buildMaps(game, {
      hydratedInputs: {
        atlasSourceBytes: hydratedSnapshot.atlasSourceBytes,
        creditSourceBytes: hydratedSnapshot.creditSourceBytes,
        lpcSourceBytes: hydratedSnapshot.lpcSourceBytes,
        mtCollectionSourceBytes: hydratedSnapshot.mtCollectionSourceBytes,
        supportSourceBytes: hydratedSnapshot.supportSourceBytes,
      },
    }),
  );
  const lpcManifestPath = ensureLpcCollectionManifestBoundary();
  const lpcManifestBytes = readFileSync(lpcManifestPath);
  verifyV5bHRuntimeOutput({
    evidence: v5bHEvidence,
    distDir: DIST,
    lpcManifestBytes,
    expectedGitSha: gitSha,
  });

  // Freeze one coherent world identity + policy view after generation; this exact
  // snapshot drives both overlay merging and the reviewed release target record.
  const policySnapshot = await loadReleasePolicySnapshotFromDb(databaseUrl);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const preservation = await preserveStaffOverlays({
    distDir: DIST,
    mapStorageUrl: target.mapStorageUrl,
    directory: target.directory,
    game,
    allowWipe: process.env.WORLD_RELEASE_ALLOW_WIPE === "1",
    backupRoot: process.env.WAM_BACKUP_DIR ?? join(PKG_ROOT, ".wam-backups"),
    timestamp,
    loadPolicies: async () => policySnapshot.policies,
  });
  const overlay = overlayReleaseInput(preservation);
  const preFreezeGitSha = cleanReleaseGitSha();
  if (preFreezeGitSha !== gitSha) {
    throw new Error(`source revision changed during preparation: ${gitSha} -> ${preFreezeGitSha}`);
  }
  const prepared = prepareWorldReleaseArchive({
    ...versioning,
    gitSha,
    targetNamespace: target.directory,
    target: recordTargetForSelection(selection, policySnapshot),
    overlay,
    plotClassificationManifest: builtPlotClassificationManifest(
      loadCompiledWamView(DIST, target.directory),
      game.world,
    ),
    lpcManifestPath,
    v5bHEvidenceBytes,
    changelog: {
      entryName: changelogArchiveEntryName(versioning.releaseVersion),
      jsonBytes: changelogJsonBytes,
    },
  });
  try {
    const finalGitSha = cleanReleaseGitSha();
    if (finalGitSha !== gitSha) {
      throw new Error(`source revision changed during preparation: ${gitSha} -> ${finalGitSha}`);
    }
    if (resultPath) {
      if (prepared.record.schemaVersion !== "world-release@2") {
        throw new Error("versioned release preparation produced a historical record");
      }
      writeReleasePreparationResult(resultPath, {
        bundleDir: prepared.bundleDir,
        recordPath: prepared.recordPath,
        record: prepared.record,
      });
    }
  } catch (error) {
    rmSync(prepared.bundleDir, { recursive: true, force: true });
    throw error;
  }
  console.log(`prepared immutable world release: ${prepared.bundleDir}`);
  console.log(
    `release ${versioning.releaseVersion}; build ${prepared.record.buildId}; upload has NOT run`,
  );
  return prepared;
}
