import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { pngDimensions } from "./deploy-contract.ts";
import { REPO_ROOT } from "./env.ts";
import {
  PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH,
  assertPlotClassificationParity,
  parsePlotClassificationManifestBytes,
  renderPlotClassificationManifest,
  type PlotClassificationManifestV1,
} from "./plot-classification-contract.ts";
import type { ReleaseBumpClass } from "./release-version.ts";
import {
  canonicalWorldReleaseRoomPath,
  createWorldReleaseRecord,
  parseLpcCollectionManifestBytes,
  parseWorldReleaseRecordBytes,
  releaseEntityCollections,
  sha256Hex,
  validateWorldReleaseArtifacts,
  type WorldReleasePredecessor,
  type WorldReleaseRecord,
  type WorldReleaseTargetV1,
} from "./world-release.ts";
import {
  buildWorldReleaseOverlaySnapshot,
  readWorldReleaseOverlaySnapshot,
  writeWorldReleaseOverlaySnapshot,
  type WorldReleaseOverlayPolicy,
  type WorldReleaseOverlaySnapshotV1,
} from "./world-release-overlay.ts";
import { MOST_UNPACKED_BYTES, MOST_UPLOAD_BYTES, unzipFiles } from "./unzip.ts";
import {
  parseV5bHEvidenceBytes,
  verifyV5bHRuntimeInventory,
  V5B_H_EVIDENCE_ARCHIVE_PATH,
} from "./v5b-h-evidence.ts";

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_DIST = join(PKG_ROOT, "dist");
const DEFAULT_RELEASE_ROOT = join(PKG_ROOT, ".world-releases");

export const WORLD_RELEASE_RECORD_NAME = "world-release.json";
export const WORLD_RELEASE_ARCHIVE_NAME = "dist.zip";
export const WORLD_RELEASE_LPC_MANIFEST_NAME = "lpc-collection.json";

export interface OverlayReleaseInput {
  backupFailures: readonly string[];
  policies: ReadonlyMap<string, WorldReleaseOverlayPolicy>;
  servedPaths: readonly string[];
  servedSnapshotBytes: ReadonlyMap<string, Buffer>;
}

export interface PrepareWorldReleaseArchiveOptions {
  releaseVersion: string;
  bumpClass: ReleaseBumpClass;
  predecessor: WorldReleasePredecessor;
  lineBase?: string;
  gitSha: string;
  targetNamespace: string;
  target: WorldReleaseTargetV1;
  overlay: OverlayReleaseInput;
  /** Independent WorldSpec-derived authority; final WAM markers must match it exactly. */
  plotClassificationManifest: PlotClassificationManifestV1;
  distDir?: string;
  releaseRoot?: string;
  /** Exact neutral generated handoff to freeze beside the map archive. */
  lpcManifestPath: string;
  /** Canonical, reviewed V5b-H proof embedded in and bound by the archive. */
  v5bHEvidenceBytes: Uint8Array;
  /**
   * Authored release notes embedded beside the evidence. The archive digest in
   * the signed record binds these bytes to the approved identity, so the
   * world-release@2 record schema stays untouched. Derivation and the
   * empty/stale gate live in tools/release-changelog.ts (outside this closure);
   * this module only writes the exact bytes and proves the entry shipped.
   */
  changelog: { entryName: string; jsonBytes: Uint8Array };
}

export interface PreparedWorldRelease {
  bundleDir: string;
  archivePath: string;
  recordPath: string;
  lpcManifestPath: string;
  record: WorldReleaseRecord;
  /** Exact bytes validated by readPreparedWorldRelease and later sent unchanged. */
  archiveBytes: Buffer;
  /** Frozen enumeration derived from the exact validated archiveBytes. */
  archiveEntries: string[];
  lpcManifestBytes: Buffer;
  /** Exact independent authority parsed back from the digest-bound archive. */
  plotClassificationManifest: PlotClassificationManifestV1;
  overlaySnapshot: WorldReleaseOverlaySnapshotV1;
  overlayRollbackBytes: Map<string, Buffer>;
}

/** BUILD_ID alone is insufficient because build.ts stages PropCollection afterward. */
export function assertCompleteDist(dist: string): void {
  if (!existsSync(join(dist, "BUILD_ID"))) {
    throw new Error(
      `refusing to prepare incomplete map build: ${join(dist, "BUILD_ID")} is missing; run pnpm gen successfully first`,
    );
  }
  const developmentMarker = join(dist, "DO_NOT_UPLOAD");
  if (existsSync(developmentMarker)) {
    const reason = readFileSync(developmentMarker, "utf8").trim();
    throw new Error(`refusing to prepare a development-only map build: ${reason}`);
  }
  const mtCollection = join(dist, "collections", "props", "PropCollection.json");
  if (!existsSync(mtCollection) || readFileSync(mtCollection, "utf8").trim().length === 0) {
    throw new Error(
      `refusing to prepare incomplete map build: ${mtCollection} is missing or empty after BUILD_ID`,
    );
  }
  const runtimeFiles = walkRuntimeFiles(dist);
  const wams = runtimeFiles.filter((path) => path.endsWith(".wam"));
  const tmjs = new Set(runtimeFiles.filter((path) => path.endsWith(".tmj")));
  if (wams.length === 0 || tmjs.size === 0) {
    throw new Error("refusing to prepare incomplete map build: no WAM/TMJ runtime set");
  }
  for (const wam of wams) {
    const tmj = `${wam.slice(0, -4)}.tmj`;
    if (!tmjs.has(tmj)) {
      throw new Error(`refusing to prepare incomplete map build: ${wam} has no matching TMJ`);
    }
  }
  const wamSet = new Set(wams);
  for (const tmj of tmjs) {
    const wam = `${tmj.slice(0, -4)}.wam`;
    if (!wamSet.has(wam)) {
      throw new Error(`refusing to prepare incomplete map build: ${tmj} has no matching WAM`);
    }
  }
}

function walkRuntimeFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (directory: string, prefix: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const segments = relativePath.split("/");
      if (
        relativePath.includes("\\") ||
        relativePath.includes("%") ||
        relativePath.includes("?") ||
        relativePath.includes("#") ||
        relativePath.includes("*") ||
        relativePath.includes("[") ||
        relativePath.includes("]") ||
        relativePath !== relativePath.trim() ||
        relativePath.length > 1024 ||
        segments.some((segment) => segment.length === 0 || segment.length > 255) ||
        /[\u0000-\u001f\u007f]/.test(relativePath)
      ) {
        throw new Error(`refusing to prepare unsafe dist entry: ${relativePath}`);
      }
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path, relativePath);
      else if (entry.isFile()) files.push(relativePath);
      else throw new Error(`refusing to prepare non-regular dist entry: ${relativePath}`);
    }
  };
  walk(root, "");
  return files;
}

/** Canonical releases must not proceed from an incomplete overlay snapshot. */
export function assertOverlayBackupReady(
  targetNamespace: string,
  overlay: OverlayReleaseInput,
): void {
  if (targetNamespace === "maps" && overlay.backupFailures.length > 0) {
    throw new Error(
      `canonical release has ${overlay.backupFailures.length} unreadable overlay backup(s); ` +
        "refusing to freeze an archive that cannot be safely rolled back",
    );
  }
}

/** Capture the source identity only from a completely clean checkout. */
export function cleanReleaseGitSha(repositoryRoot: string = REPO_ROOT): string {
  const dirty = execFileSync("git", ["status", "--porcelain=v1", "--untracked-files=all"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  }).trim();
  if (dirty.length > 0) {
    throw new Error("refusing to prepare a world release from a dirty checkout");
  }
  const sha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  }).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error("world release source is not a full Git SHA-1");
  }
  return sha;
}

/** Freeze post-overlay bytes without mutating source dist/. */
export function prepareWorldReleaseArchive(
  options: PrepareWorldReleaseArchiveOptions,
): PreparedWorldRelease {
  const distDir = resolve(options.distDir ?? DEFAULT_DIST);
  const releaseRoot = resolve(options.releaseRoot ?? DEFAULT_RELEASE_ROOT);
  const lpcManifestSource = resolve(options.lpcManifestPath);

  assertCompleteDist(distDir);
  assertOverlayBackupReady(options.targetNamespace, options.overlay);
  const buildId = readFileSync(join(distDir, "BUILD_ID"), "utf8").trim();
  if (buildId.length > 128 || !/^[A-Za-z0-9_-]+$/.test(buildId)) {
    throw new Error(`refusing to prepare invalid BUILD_ID: ${JSON.stringify(buildId)}`);
  }
  if (!existsSync(lpcManifestSource)) {
    throw new Error(`generated LPC manifest is missing: ${lpcManifestSource}`);
  }
  const lpcManifestBytes = readFileSync(lpcManifestSource);
  const v5bHEvidenceBytes = Buffer.from(options.v5bHEvidenceBytes);
  const v5bHEvidence = parseV5bHEvidenceBytes(v5bHEvidenceBytes);
  if (v5bHEvidence.source.gitCommitSha !== options.gitSha) {
    throw new Error(
      `V5b-H evidence source ${v5bHEvidence.source.gitCommitSha} does not match release source ${options.gitSha}`,
    );
  }

  const bundleDir = join(releaseRoot, buildId);
  if (existsSync(bundleDir)) {
    throw new Error(`world release bundle already exists for build ${buildId}: ${bundleDir}`);
  }
  mkdirSync(releaseRoot, { recursive: true });
  let bundleCreated = false;
  let stagingDir: string | undefined;
  const archivePath = join(bundleDir, WORLD_RELEASE_ARCHIVE_NAME);
  const recordPath = join(bundleDir, WORLD_RELEASE_RECORD_NAME);
  const lpcManifestPath = join(bundleDir, WORLD_RELEASE_LPC_MANIFEST_NAME);

  try {
    mkdirSync(bundleDir);
    bundleCreated = true;
    stagingDir = mkdtempSync(join(releaseRoot, `.prepare-${buildId}-`));
    cpSync(distDir, stagingDir, { recursive: true });
    const evidencePath = join(stagingDir, ...V5B_H_EVIDENCE_ARCHIVE_PATH.split("/"));
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, v5bHEvidenceBytes, { flag: "wx", mode: 0o600 });
    const changelogEntryName = options.changelog.entryName;
    if (
      !/^changelog\/CHANGELOG-\d+\.\d+\.\d+\.json$/.test(changelogEntryName) ||
      changelogEntryName !== `changelog/CHANGELOG-${options.releaseVersion}.json`
    ) {
      throw new Error(`changelog archive entry does not name this release: ${changelogEntryName}`);
    }
    if (options.changelog.jsonBytes.byteLength === 0) {
      throw new Error("changelog bytes are empty; release preparation requires authored notes");
    }
    const changelogPath = join(stagingDir, ...changelogEntryName.split("/"));
    mkdirSync(dirname(changelogPath), { recursive: true });
    writeFileSync(changelogPath, options.changelog.jsonBytes, { flag: "wx", mode: 0o600 });
    const plotClassificationPath = join(
      stagingDir,
      ...PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH.split("/"),
    );
    mkdirSync(dirname(plotClassificationPath), { recursive: true });
    writeFileSync(
      plotClassificationPath,
      renderPlotClassificationManifest(options.plotClassificationManifest),
      { flag: "wx", mode: 0o600 },
    );
    const stagingFiles = walkRuntimeFiles(stagingDir);
    const stagingWamEntries = stagingFiles.filter((path) => path.endsWith(".wam"));
    assertPlotClassificationParity(options.plotClassificationManifest, {
      inventoryPaths: stagingWamEntries.map((entry, index) =>
        canonicalWorldReleaseRoomPath(
          `${options.targetNamespace}/${entry}`,
          options.targetNamespace,
          `staged plot classification WAM ${index}`,
        ),
      ),
      snapshotBytes: new Map(
        stagingWamEntries.map((entry) => [
          `${options.targetNamespace}/${entry}`,
          readFileSync(join(stagingDir!, ...entry.split("/"))),
        ]),
      ),
    });
    verifyV5bHRuntimeInventory({
      evidence: v5bHEvidence,
      lpcManifestBytes,
      expectedGitSha: options.gitSha,
      inventory: {
        filePaths: stagingFiles,
        readFile(path) {
          return readFileSync(join(stagingDir!, ...path.split("/")));
        },
      },
    });
    execFileSync("zip", ["-qr", archivePath, "."], { cwd: stagingDir });

    const archiveBytes = readFileSync(archivePath);
    const archiveWamEntries = walkRuntimeFiles(stagingDir).filter((path) => path.endsWith(".wam"));
    const overlaySnapshot = buildWorldReleaseOverlaySnapshot({
      targetNamespace: options.targetNamespace,
      archiveWamEntries,
      policies: options.overlay.policies,
      servedPaths: options.overlay.servedPaths,
      servedSnapshotBytes: options.overlay.servedSnapshotBytes,
    });
    writeWorldReleaseOverlaySnapshot(bundleDir, overlaySnapshot);
    const record = createWorldReleaseRecord({
      releaseVersion: options.releaseVersion,
      bumpClass: options.bumpClass,
      predecessor: options.predecessor,
      ...(options.lineBase ? { lineBase: options.lineBase } : {}),
      gitSha: options.gitSha,
      buildId,
      targetNamespace: options.targetNamespace,
      target: options.target,
      archiveBytes,
      lpcManifestBytes,
      overlaySnapshotId: overlaySnapshot.snapshotId,
      overlayAffectedRooms: overlaySnapshot.manifest.rooms.map((room) => room.path),
      // The rooms of the old Matrix chat; a release no longer has any (R253).
      chatManifestSha256: null,
    });
    writeFileSync(lpcManifestPath, lpcManifestBytes, { flag: "wx" });
    writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
    const archiveEntries = assertReleaseArchive(record, archiveBytes, lpcManifestBytes);
    const plotClassificationManifest = releaseArchivePlotClassificationManifest(
      archiveBytes,
      archiveEntries,
      options.targetNamespace,
    );
    if (!archiveEntries.includes(changelogEntryName)) {
      throw new Error(`prepared archive is missing its changelog entry: ${changelogEntryName}`);
    }
    const validatedOverlay = readWorldReleaseOverlaySnapshot(
      bundleDir,
      record.overlay.snapshotId,
      record.targetNamespace,
      record.overlay.affectedRooms,
      archiveEntries.filter((entry) => entry.endsWith(".wam")),
    );
    return {
      bundleDir,
      archivePath,
      recordPath,
      lpcManifestPath,
      record,
      archiveBytes,
      archiveEntries,
      lpcManifestBytes,
      plotClassificationManifest,
      overlaySnapshot: validatedOverlay.manifest,
      overlayRollbackBytes: validatedOverlay.rollbackBytes,
    };
  } catch (error) {
    if (bundleCreated) rmSync(bundleDir, { recursive: true, force: true });
    throw error;
  } finally {
    if (stagingDir) rmSync(stagingDir, { recursive: true, force: true });
  }
}

export function worldReleaseArchiveEntries(archivePath: string): string[] {
  const entries = execFileSync("unzip", ["-Z1", archivePath], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  })
    .split("\n")
    .filter(Boolean);
  const seen = new Set<string>();
  for (const entry of entries) {
    const segments = entry.replace(/\/$/, "").split("/");
    if (
      entry.startsWith("/") ||
      entry.includes("\\") ||
      entry.includes("%") ||
      entry.includes("?") ||
      entry.includes("#") ||
      entry.includes("*") ||
      entry.includes("[") ||
      entry.includes("]") ||
      entry !== entry.trim() ||
      entry.length > 1024 ||
      segments.some((segment) => segment.length > 255) ||
      /^[A-Za-z]:/.test(entry) ||
      /[\u0000-\u001f\u007f]/.test(entry) ||
      segments.some((segment) => segment === "" || segment === "." || segment === "..") ||
      seen.has(entry)
    ) {
      throw new Error(`prepared archive has an unsafe or duplicate entry: ${entry}`);
    }
    seen.add(entry);
  }
  return entries;
}

/** Reads one file of an archive that was opened once. */
type ArchiveReader = (entry: string) => Buffer;

/**
 * Opens an archive once, the way map storage does. A release of thousands of files took half an
 * hour to check when each was looked up in the archive by itself.
 */
function releaseArchiveReader(
  archiveBytes: Uint8Array,
  wanted?: (entry: string) => boolean,
): ArchiveReader {
  const { buffer, byteOffset, byteLength } = archiveBytes;
  const files = unzipFiles(Buffer.from(buffer, byteOffset, byteLength), MOST_UNPACKED_BYTES, wanted);
  return (entry) => {
    const bytes = files.get(entry);
    if (!bytes) throw new Error(`prepared archive is missing ${entry}`);
    return bytes;
  };
}

/** Bind record build/roster claims to the files of one archive. */
function assertReleaseArchiveFiles(
  record: WorldReleaseRecord,
  entries: ReadonlySet<string>,
  read: ArchiveReader,
  lpcManifestBytes: Uint8Array,
): string[] {
  if (!entries.has(V5B_H_EVIDENCE_ARCHIVE_PATH)) {
    throw new Error(`prepared archive has no ${V5B_H_EVIDENCE_ARCHIVE_PATH}`);
  }
  const archivedEvidence = parseV5bHEvidenceBytes(read(V5B_H_EVIDENCE_ARCHIVE_PATH));
  const archiveFileEntries = [...entries].filter((entry) => !entry.endsWith("/"));
  verifyV5bHRuntimeInventory({
    evidence: archivedEvidence,
    lpcManifestBytes,
    expectedGitSha: record.gitSha,
    inventory: {
      filePaths: archiveFileEntries,
      readFile: read,
    },
  });
  if (!entries.has("BUILD_ID")) throw new Error("prepared archive has no BUILD_ID");
  const archivedBuildId = read("BUILD_ID").toString("utf8").trim();
  if (archivedBuildId !== record.buildId) {
    throw new Error(
      `prepared archive BUILD_ID ${JSON.stringify(archivedBuildId)} does not match record ${record.buildId}`,
    );
  }

  const wams = [...entries].filter((entry) => entry.endsWith(".wam"));
  const tmjs = new Set([...entries].filter((entry) => entry.endsWith(".tmj")));
  if (wams.length === 0 || tmjs.size === 0) {
    throw new Error("prepared archive has no WAM/TMJ runtime set");
  }
  for (const wam of wams) {
    if (!tmjs.has(`${wam.slice(0, -4)}.tmj`)) {
      throw new Error(`prepared archive WAM has no matching TMJ: ${wam}`);
    }
  }
  readReleaseArchivePlotClassificationFile(
    read,
    [...entries],
    record.targetNamespace,
  );
  const wamSet = new Set(wams);
  for (const tmj of tmjs) {
    if (!wamSet.has(`${tmj.slice(0, -4)}.wam`)) {
      throw new Error(`prepared archive TMJ has no matching WAM: ${tmj}`);
    }
    const bytes = read(tmj);
    let parsed: { properties?: unknown };
    try {
      parsed = JSON.parse(bytes.toString("utf8")) as { properties?: unknown };
    } catch (error) {
      throw new Error(`prepared archive TMJ is invalid JSON (${tmj}): ${(error as Error).message}`);
    }
    if (!Array.isArray(parsed.properties)) {
      throw new Error(`prepared archive TMJ has no buildId properties array: ${tmj}`);
    }
    const buildIds = parsed.properties
      .filter(
        (property): property is { name: string; value: unknown } =>
          !!property && typeof property === "object" && "name" in property && "value" in property,
      )
      .filter((property) => property.name === "buildId")
      .map((property) => property.value);
    if (buildIds.length !== 1 || buildIds[0] !== record.buildId) {
      throw new Error(`prepared archive TMJ buildId does not match record: ${tmj}`);
    }
  }
  if (!entries.has("collections/props/PropCollection.json")) {
    throw new Error("prepared archive has no PropCollection.json");
  }
  const archivedDrCollection = read("collections/props/PropCollection.json");
  if (archivedDrCollection.toString("utf8").trim().length === 0) {
    throw new Error("prepared archive has no non-empty PropCollection.json");
  }

  const manifest = parseLpcCollectionManifestBytes(lpcManifestBytes);
  for (const texture of manifest.textures) {
    const relativeUrl = texture.url.split("?", 1)[0]!;
    const prefix = `${record.targetNamespace}/`;
    if (!relativeUrl.startsWith(prefix)) {
      throw new Error(`LPC texture is outside prepared namespace: ${relativeUrl}`);
    }
    const archiveEntry = relativeUrl.slice(prefix.length);
    if (!entries.has(archiveEntry)) {
      throw new Error(`prepared archive is missing LPC texture ${archiveEntry}`);
    }
    const bytes = read(archiveEntry);
    const expectedDigest = new URL(texture.url, "https://maps.invalid/").searchParams.get("v");
    if (sha256Hex(bytes) !== expectedDigest) {
      throw new Error(`prepared archive LPC texture digest does not match: ${archiveEntry}`);
    }
    const dimensions = pngDimensions(bytes);
    if (dimensions.width !== 192 || dimensions.height !== 256) {
      throw new Error(`prepared archive LPC texture is not 192x256: ${archiveEntry}`);
    }
  }
  for (const archiveEntry of entries) {
    if (!archiveEntry.endsWith(".wam")) continue;
    const room = `${record.targetNamespace}/${archiveEntry}`;
    if (!record.overlay.affectedRooms.includes(room)) {
      throw new Error(`prepared archive WAM is missing from affected overlay rooms: ${archiveEntry}`);
    }
  }
  return [...entries];
}

/** Semantic validation always operates on the exact digest-validated buffer. */
export function assertReleaseArchive(
  record: WorldReleaseRecord,
  archiveBytes: Uint8Array,
  lpcManifestBytes: Uint8Array,
): string[] {
  if (archiveBytes.byteLength > MOST_UPLOAD_BYTES) {
    const megabytes = (bytes: number) => Math.ceil(bytes / 1024 / 1024);
    throw new Error(
      `prepared archive is ${megabytes(archiveBytes.byteLength)} MB; map storage takes ${megabytes(MOST_UPLOAD_BYTES)} MB at most`,
    );
  }
  const entries = withPrivateReleaseArchive(archiveBytes, worldReleaseArchiveEntries);
  return assertReleaseArchiveFiles(
    record,
    new Set(entries),
    releaseArchiveReader(archiveBytes),
    lpcManifestBytes,
  );
}

function withPrivateReleaseArchive<T>(
  archiveBytes: Uint8Array,
  inspect: (privateArchive: string) => T,
): T {
  const privateDirectory = mkdtempSync(join(tmpdir(), "world-release-archive-"));
  const privateArchive = join(privateDirectory, WORLD_RELEASE_ARCHIVE_NAME);
  try {
    writeFileSync(privateArchive, archiveBytes, { flag: "wx", mode: 0o600 });
    return inspect(privateArchive);
  } finally {
    rmSync(privateDirectory, { recursive: true, force: true });
  }
}

function readReleaseArchivePlotClassificationFile(
  read: ArchiveReader,
  archiveEntries: readonly string[],
  targetNamespace: string,
): PlotClassificationManifestV1 {
  if (!archiveEntries.includes(PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH)) {
    throw new Error(
      `prepared archive has no ${PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH}`,
    );
  }
  const manifest = parsePlotClassificationManifestBytes(
    read(PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH),
  );
  const wamEntries = archiveEntries.filter((entry) => entry.endsWith(".wam"));
  const pairs = wamEntries.map((entry, index) => {
    const path = canonicalWorldReleaseRoomPath(
      `${targetNamespace}/${entry}`,
      targetNamespace,
      `prepared archive plot classification WAM ${index}`,
    );
    return [path, read(entry)] as const;
  });
  assertPlotClassificationParity(manifest, {
    inventoryPaths: pairs.map(([path]) => path),
    snapshotBytes: new Map(pairs),
  });
  return manifest;
}

/**
 * Read and revalidate the independent plot authority against the exact archive
 * WAM bytes already covered by the world-release record digest.
 */
export function releaseArchivePlotClassificationManifest(
  archiveBytes: Uint8Array,
  archiveEntries: readonly string[],
  targetNamespace: string,
): PlotClassificationManifestV1 {
  return readReleaseArchivePlotClassificationFile(
    releaseArchiveReader(
      archiveBytes,
      (entry) => entry.endsWith(".wam") || entry === PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH,
    ),
    archiveEntries,
    targetNamespace,
  );
}

/**
 * Extract the exact WAM byte set from an already digest-validated release
 * archive. Registry paths are derived from the archive enumeration, never from
 * dist/, the current checkout, or a second ZIP read at finalization time.
 */
export function releaseArchiveWamSnapshot(
  archiveBytes: Uint8Array,
  archiveEntries: readonly string[],
  targetNamespace: string,
): { inventoryPaths: string[]; snapshotBytes: Map<string, Buffer> } {
  const read = releaseArchiveReader(archiveBytes, (entry) => entry.endsWith(".wam"));
  const entries = archiveEntries.filter((entry) => entry.endsWith(".wam"));
  if (entries.length === 0 || new Set(entries).size !== entries.length) {
    throw new Error("prepared archive requires a unique non-empty WAM set");
  }
  const pairs = entries.map((entry, index) => {
    const path = canonicalWorldReleaseRoomPath(
      `${targetNamespace}/${entry}`,
      targetNamespace,
      `prepared archive WAM ${index}`,
    );
    const bytes = read(entry);
    if (bytes.byteLength === 0) {
      throw new Error(`prepared archive WAM is empty: ${entry}`);
    }
    return [path, bytes] as const;
  });
  pairs.sort(([left], [right]) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  if (new Set(pairs.map(([path]) => path)).size !== pairs.length) {
    throw new Error("prepared archive WAM registry paths are not unique");
  }
  return {
    inventoryPaths: pairs.map(([path]) => path),
    snapshotBytes: new Map(pairs),
  };
}

/** Reject a bundle compiled for different public origins before any upload POST. */
export function assertReleaseArchiveTarget(
  archiveBytes: Uint8Array,
  archiveEntries: readonly string[],
  playBaseUrl: string,
  mapStorageUrl: string,
): void {
  const read = releaseArchiveReader(archiveBytes, (entry) => entry.endsWith(".wam"));
  for (const entry of archiveEntries.filter((path) => path.endsWith(".wam"))) {
    const bytes = read(entry);
    let wam: { entityCollections?: unknown };
    try {
      wam = JSON.parse(bytes.toString("utf8")) as { entityCollections?: unknown };
    } catch (error) {
      throw new Error(
        `prepared archive WAM is invalid JSON (${entry}): ${(error as Error).message}`,
      );
    }
    releaseEntityCollections(
      wam.entityCollections,
      playBaseUrl,
      mapStorageUrl,
      `prepared archive WAM ${entry}`,
    );
  }
}

export function readPreparedWorldRelease(bundleDirValue: string): PreparedWorldRelease {
  const direct = resolve(bundleDirValue);
  const fromRepository = resolve(REPO_ROOT, bundleDirValue);
  if (direct !== fromRepository && existsSync(direct) && existsSync(fromRepository)) {
    throw new Error(`prepared world release path is ambiguous: ${bundleDirValue}`);
  }
  const bundleDir = existsSync(direct) || !existsSync(fromRepository) ? direct : fromRepository;
  const archivePath = join(bundleDir, WORLD_RELEASE_ARCHIVE_NAME);
  const recordPath = join(bundleDir, WORLD_RELEASE_RECORD_NAME);
  const lpcManifestPath = join(bundleDir, WORLD_RELEASE_LPC_MANIFEST_NAME);
  for (const path of [archivePath, recordPath, lpcManifestPath]) {
    if (!existsSync(path)) throw new Error(`prepared world release is missing ${path}`);
  }
  const recordBytes = readFileSync(recordPath);
  const archiveBytes = readFileSync(archivePath);
  const lpcManifestBytes = readFileSync(lpcManifestPath);
  const record = validateWorldReleaseArtifacts(
    parseWorldReleaseRecordBytes(recordBytes),
    archiveBytes,
    lpcManifestBytes,
  );
  const archiveEntries = assertReleaseArchive(record, archiveBytes, lpcManifestBytes);
  const plotClassificationManifest = releaseArchivePlotClassificationManifest(
    archiveBytes,
    archiveEntries,
    record.targetNamespace,
  );
  const overlay = readWorldReleaseOverlaySnapshot(
    bundleDir,
    record.overlay.snapshotId,
    record.targetNamespace,
    record.overlay.affectedRooms,
    archiveEntries.filter((entry) => entry.endsWith(".wam")),
  );
  return {
    bundleDir,
    archivePath,
    recordPath,
    lpcManifestPath,
    record,
    archiveBytes,
    archiveEntries,
    lpcManifestBytes,
    plotClassificationManifest,
    overlaySnapshot: overlay.manifest,
    overlayRollbackBytes: overlay.rollbackBytes,
  };
}
