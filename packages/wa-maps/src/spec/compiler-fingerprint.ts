import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { posix, relative, resolve, sep, win32 } from "node:path";
import { TextDecoder } from "node:util";
import { AUTHOR_TILE_PX, WORLD_TILE_PX } from "../tile-size.ts";
import { canonicalJsonSha256, compareUtf8, sha256Hex } from "./canonical-json.ts";

/**
 * Reviewed compiler source closure.
 *
 * Entries are repository-relative POSIX paths. Directory entries are expanded
 * recursively without following symlinks. A missing directory is permitted so
 * a clean older revision can still be fingerprinted; tracked files removed
 * from the working tree are recorded as deletions.
 */
export const COMPILER_SOURCE_CLOSURE_V1 = [
  "packages/wa-maps/src",
  "packages/wa-maps/packs",
  "packages/wa-maps/palette/liberated-lut.json",
  "packages/wa-maps/palette/master-palette.json",
  "packages/wa-maps/schemas",
  "packages/wa-maps/package.json",
  "packages/wa-maps/tsconfig.json",
  "packages/db/src",
  "packages/db/package.json",
  "packages/db/tsconfig.json",
  "packages/api/src/world-registry.ts",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "turbo.json",
] as const;

export interface CompilerFingerprintV1 {
  schemaVersion: "compiler-fingerprint@1";
  packageVersion: string;
  gitCommitSha: string;
  gitState: "clean" | "dirty";
  sourceTreeSha256: string;
  dirtySourceManifestSha256: string | null;
  generatorVersion: string;
  mapSchemaVersion: "map-ir@1";
  worldSchemaVersion: "world-spec@1";
  roomSchemaVersion: "room-spec@1";
  prefabSchemaVersion: "structural-prefab@1";
  canonicalizationVersion: "dystopia-cjson-v1";
  cellMaskVersion: "row-spans-v1";
  prngVersion: "xoshiro256ss-sha256-v1";
  backendVariantHashVersion: "cell-hash-v1";
  workAdventureVersion: "1.32.5";
  authorTilePx: typeof AUTHOR_TILE_PX;
  worldTilePx: typeof WORLD_TILE_PX;
}

export interface CompilerSourceFileV1 {
  path: string;
  executable: boolean;
  byteLength: number;
  sha256: string;
}

export interface CompilerSourceDeletionV1 {
  path: string;
  deleted: true;
}

export type CompilerSourceManifestEntryV1 = CompilerSourceFileV1 | CompilerSourceDeletionV1;

/** Detailed state is useful for diagnostics but is not embedded in release metadata. */
export interface CompilerSourceStateV1 {
  repositoryRoot: string;
  gitCommitSha: string;
  gitState: "clean" | "dirty";
  sourceTreeSha256: string;
  manifest: CompilerSourceManifestEntryV1[];
  /** Sorted closure-local paths whose bytes, mode, presence, or tracking differ from HEAD. */
  dirtyPaths: string[];
}

export interface CaptureCompilerFingerprintOptionsV1 {
  /** Defaults to the Git worktree containing `process.cwd()`. */
  repositoryRoot?: string;
  /** Defaults to COMPILER_SOURCE_CLOSURE_V1; primarily injectable for focused tests. */
  sourceClosure?: readonly string[];
  /** Repository-relative package metadata path. */
  packageJsonPath?: string;
  /** Production rejects any closure-local dirty state. */
  buildMode?: "development" | "production";
  /** Injectable only for hermetic tests/tooling wrappers. */
  gitExecutable?: string;
}

export class CompilerFingerprintError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(`Compiler fingerprint failed: ${message}`, options);
    this.name = "CompilerFingerprintError";
  }
}

interface NormalizedCaptureOptions {
  repositoryRoot: string;
  sourceClosure: string[];
  packageJsonPath: string;
  buildMode: "development" | "production";
  gitExecutable: string;
}

interface HeadFileEntry {
  path: string;
  executable: boolean;
  objectId: string;
}

interface WorkingFileEntry extends CompilerSourceFileV1 {
  gitObjectId: string;
}

const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });
const GIT_SHA1 = /^[0-9a-f]{40}$/;
const PACKAGE_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;

function decodeUtf8(bytes: Uint8Array, context: string): string {
  try {
    return UTF8_FATAL.decode(bytes);
  } catch (error) {
    throw new CompilerFingerprintError(`${context} is not valid UTF-8`, { cause: error });
  }
}

function runGit(gitExecutable: string, repositoryRoot: string, args: readonly string[]): Buffer {
  try {
    return execFileSync(gitExecutable, [...args], {
      cwd: repositoryRoot,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    throw new CompilerFingerprintError(`git ${args[0] ?? "command"} did not complete`, {
      cause: error,
    });
  }
}

function gitText(gitExecutable: string, repositoryRoot: string, args: readonly string[]): string {
  return decodeUtf8(
    runGit(gitExecutable, repositoryRoot, args),
    `git ${args[0] ?? "output"}`,
  ).trim();
}

function normalizeRepoPath(value: string, context: string): string {
  if (
    value.length === 0 ||
    value.includes("\0") ||
    value.includes("\\") ||
    posix.isAbsolute(value) ||
    win32.isAbsolute(value)
  ) {
    throw new CompilerFingerprintError(
      `${context} must be a non-empty repository-relative POSIX path`,
    );
  }
  const normalized = value.normalize("NFC");
  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new CompilerFingerprintError(`${context} contains an empty or dot path segment`);
  }
  return normalized;
}

function pathFromRoot(repositoryRoot: string, absolutePath: string): string {
  const localPath = relative(repositoryRoot, absolutePath);
  if (localPath === "" || localPath === ".." || localPath.startsWith(`..${sep}`)) {
    throw new CompilerFingerprintError("source-closure traversal escaped the repository root");
  }
  const posixPath = localPath.split(sep).join("/").normalize("NFC");
  return normalizeRepoPath(posixPath, "source-closure path");
}

function normalizeOptions(options: CaptureCompilerFingerprintOptionsV1): NormalizedCaptureOptions {
  const gitExecutable = options.gitExecutable ?? "git";
  const candidateRoot = realpathSync(options.repositoryRoot ?? process.cwd());
  const discoveredRoot = realpathSync(
    gitText(gitExecutable, candidateRoot, ["rev-parse", "--show-toplevel"]),
  );
  if (candidateRoot !== discoveredRoot && options.repositoryRoot !== undefined) {
    throw new CompilerFingerprintError(
      `repositoryRoot ${JSON.stringify(candidateRoot)} is not the Git worktree root ${JSON.stringify(discoveredRoot)}`,
    );
  }

  const sourceClosure = Array.from(
    new Set(
      (options.sourceClosure ?? COMPILER_SOURCE_CLOSURE_V1).map((entry, index) =>
        normalizeRepoPath(entry, `sourceClosure[${index}]`),
      ),
    ),
  ).sort(compareUtf8);
  if (sourceClosure.length === 0) {
    throw new CompilerFingerprintError("sourceClosure must contain at least one path");
  }

  return {
    repositoryRoot: discoveredRoot,
    sourceClosure,
    packageJsonPath: normalizeRepoPath(
      options.packageJsonPath ?? "packages/wa-maps/package.json",
      "packageJsonPath",
    ),
    buildMode: options.buildMode ?? "development",
    gitExecutable,
  };
}

function splitNullTerminated(output: Buffer): Buffer[] {
  const records: Buffer[] = [];
  let start = 0;
  for (let index = 0; index < output.length; index += 1) {
    if (output[index] === 0) {
      if (index > start) records.push(output.subarray(start, index));
      start = index + 1;
    }
  }
  if (start !== output.length) {
    throw new CompilerFingerprintError("git ls-tree returned a non-NUL-terminated record");
  }
  return records;
}

function readHeadFiles(
  options: NormalizedCaptureOptions,
  gitCommitSha: string,
): Map<string, HeadFileEntry> {
  const output = runGit(options.gitExecutable, options.repositoryRoot, [
    "--literal-pathspecs",
    "ls-tree",
    "-r",
    "-z",
    "--full-tree",
    gitCommitSha,
    "--",
    ...options.sourceClosure,
  ]);
  const files = new Map<string, HeadFileEntry>();

  for (const record of splitNullTerminated(output)) {
    const tab = record.indexOf(0x09);
    if (tab < 0) {
      throw new CompilerFingerprintError("git ls-tree returned a malformed record");
    }
    const metadata = record.subarray(0, tab).toString("ascii");
    const match = /^(\d{6}) ([a-z]+) ([0-9a-f]+)$/.exec(metadata);
    if (match == null) {
      throw new CompilerFingerprintError("git ls-tree returned malformed metadata");
    }
    const [, mode, type, objectId] = match;
    const path = normalizeRepoPath(
      decodeUtf8(record.subarray(tab + 1), "Git tree path"),
      "Git tree path",
    );
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) {
      throw new CompilerFingerprintError(
        `source closure contains unsupported non-regular HEAD entry ${JSON.stringify(path)} (${mode} ${type})`,
      );
    }
    if (!GIT_SHA1.test(objectId!)) {
      throw new CompilerFingerprintError(`unexpected Git object ID for ${JSON.stringify(path)}`);
    }
    if (files.has(path)) {
      throw new CompilerFingerprintError(
        `Git tree contains paths that collide after NFC normalization: ${JSON.stringify(path)}`,
      );
    }
    files.set(path, { path, executable: mode === "100755", objectId: objectId! });
  }

  return files;
}

function gitBlobSha1(bytes: Uint8Array): string {
  return createHash("sha1")
    .update(`blob ${bytes.byteLength}\0`, "utf8")
    .update(bytes)
    .digest("hex");
}

function sourceFile(repositoryRoot: string, absolutePath: string): WorkingFileEntry {
  const descriptor = openSync(
    absolutePath,
    fsConstants.O_RDONLY | (process.platform === "win32" ? 0 : fsConstants.O_NOFOLLOW),
  );
  let stats: Stats;
  let bytes: Buffer;
  try {
    stats = fstatSync(descriptor);
    if (!stats.isFile()) {
      throw new CompilerFingerprintError(
        `source closure contains a non-regular file ${JSON.stringify(pathFromRoot(repositoryRoot, absolutePath))}`,
      );
    }
    bytes = readFileSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  const path = pathFromRoot(repositoryRoot, absolutePath);
  return {
    path,
    executable: (stats.mode & 0o111) !== 0,
    byteLength: bytes.byteLength,
    sha256: sha256Hex(bytes),
    gitObjectId: gitBlobSha1(bytes),
  };
}

function walkWorkingPath(
  options: NormalizedCaptureOptions,
  absolutePath: string,
  files: Map<string, WorkingFileEntry>,
): void {
  let stats: Stats;
  try {
    stats = lstatSync(absolutePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }

  if (stats.isSymbolicLink()) {
    throw new CompilerFingerprintError(
      `source closure contains symbolic link ${JSON.stringify(pathFromRoot(options.repositoryRoot, absolutePath))}`,
    );
  }
  if (stats.isFile()) {
    const entry = sourceFile(options.repositoryRoot, absolutePath);
    const existing = files.get(entry.path);
    if (existing != null) {
      throw new CompilerFingerprintError(
        `source-closure paths collide after NFC normalization: ${JSON.stringify(entry.path)}`,
      );
    }
    files.set(entry.path, entry);
    return;
  }
  if (!stats.isDirectory()) {
    throw new CompilerFingerprintError(
      `source closure contains unsupported filesystem entry ${JSON.stringify(pathFromRoot(options.repositoryRoot, absolutePath))}`,
    );
  }

  const children = readdirSync(absolutePath, { withFileTypes: true });
  children.sort((left, right) =>
    compareUtf8(left.name.normalize("NFC"), right.name.normalize("NFC")),
  );
  for (const child of children) {
    walkWorkingPath(options, resolve(absolutePath, child.name), files);
  }
}

function resolveClosureRootWithoutSymlinks(
  options: NormalizedCaptureOptions,
  closurePath: string,
): string | null {
  let cursor = options.repositoryRoot;
  const traversed: string[] = [];
  const segments = closurePath.split("/");
  for (const [index, segment] of segments.entries()) {
    traversed.push(segment);
    cursor = resolve(cursor, segment);
    let stats: Stats;
    try {
      stats = lstatSync(cursor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (stats.isSymbolicLink()) {
      throw new CompilerFingerprintError(
        `source closure contains symbolic-link segment ${JSON.stringify(traversed.join("/"))}`,
      );
    }
    if (index < segments.length - 1 && !stats.isDirectory()) {
      throw new CompilerFingerprintError(
        `source-closure parent ${JSON.stringify(traversed.join("/"))} is not a directory`,
      );
    }
  }
  return cursor;
}

function readWorkingFiles(options: NormalizedCaptureOptions): Map<string, WorkingFileEntry> {
  const files = new Map<string, WorkingFileEntry>();
  for (const closurePath of options.sourceClosure) {
    const closureRoot = resolveClosureRootWithoutSymlinks(options, closurePath);
    if (closureRoot !== null) walkWorkingPath(options, closureRoot, files);
  }
  return files;
}

function buildSourceState(options: NormalizedCaptureOptions): CompilerSourceStateV1 {
  const objectFormat = gitText(options.gitExecutable, options.repositoryRoot, [
    "rev-parse",
    "--show-object-format",
  ]);
  if (objectFormat !== "sha1") {
    throw new CompilerFingerprintError(
      `RFC compiler-fingerprint@1 requires a 40-hex SHA-1 Git repository, found ${JSON.stringify(objectFormat)}`,
    );
  }

  const gitCommitSha = gitText(options.gitExecutable, options.repositoryRoot, [
    "rev-parse",
    "HEAD",
  ]);
  if (!GIT_SHA1.test(gitCommitSha)) {
    throw new CompilerFingerprintError("git rev-parse HEAD did not return 40 lowercase hex digits");
  }

  const headFiles = readHeadFiles(options, gitCommitSha);
  const workingFiles = readWorkingFiles(options);
  const manifest: CompilerSourceManifestEntryV1[] = [];
  const dirtyPaths = new Set<string>();

  for (const [path, working] of workingFiles) {
    manifest.push({
      path,
      executable: working.executable,
      byteLength: working.byteLength,
      sha256: working.sha256,
    });
    const head = headFiles.get(path);
    if (
      head == null ||
      head.objectId !== working.gitObjectId ||
      head.executable !== working.executable
    ) {
      dirtyPaths.add(path);
    }
  }

  for (const path of headFiles.keys()) {
    if (!workingFiles.has(path)) {
      manifest.push({ path, deleted: true });
      dirtyPaths.add(path);
    }
  }

  manifest.sort((left, right) => compareUtf8(left.path, right.path));
  const sortedDirtyPaths = [...dirtyPaths].sort(compareUtf8);
  return {
    repositoryRoot: options.repositoryRoot,
    gitCommitSha,
    gitState: sortedDirtyPaths.length === 0 ? "clean" : "dirty",
    sourceTreeSha256: canonicalJsonSha256("dystopia/compiler-source-tree/v1", manifest),
    manifest,
    dirtyPaths: sortedDirtyPaths,
  };
}

/** Capture the exact reviewed source closure without consulting global Git status. */
export function captureCompilerSourceState(
  options: CaptureCompilerFingerprintOptionsV1 = {},
): CompilerSourceStateV1 {
  return buildSourceState(normalizeOptions(options));
}

function readPackageVersion(
  options: NormalizedCaptureOptions,
  state: CompilerSourceStateV1,
): string {
  const packagePath = resolveClosureRootWithoutSymlinks(options, options.packageJsonPath);
  const manifestEntry = state.manifest.find((entry) => entry.path === options.packageJsonPath);
  if (packagePath === null || manifestEntry === undefined || "deleted" in manifestEntry) {
    throw new CompilerFingerprintError(
      `package metadata ${JSON.stringify(options.packageJsonPath)} must be inside the captured source closure`,
    );
  }
  const packageBytes = readFileSync(packagePath);
  if (
    packageBytes.byteLength !== manifestEntry.byteLength ||
    sha256Hex(packageBytes) !== manifestEntry.sha256
  ) {
    throw new CompilerFingerprintError(
      `package metadata ${JSON.stringify(options.packageJsonPath)} changed during source capture`,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(packageBytes.toString("utf8"));
  } catch (error) {
    throw new CompilerFingerprintError(
      `cannot parse package metadata ${JSON.stringify(options.packageJsonPath)}`,
      { cause: error },
    );
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new CompilerFingerprintError("package metadata must be a JSON object");
  }
  const version = (value as Record<string, unknown>).version;
  if (typeof version !== "string" || !PACKAGE_VERSION.test(version)) {
    throw new CompilerFingerprintError("package metadata has no valid version string");
  }
  return version;
}

/** Fail a production release with closure-local paths that must be reconciled. */
export function assertCleanCompilerSource(state: CompilerSourceStateV1): void {
  if (state.gitState === "dirty") {
    const display = state.dirtyPaths
      .slice(0, 12)
      .map((path) => JSON.stringify(path))
      .join(", ");
    const omitted = state.dirtyPaths.length - Math.min(state.dirtyPaths.length, 12);
    throw new CompilerFingerprintError(
      `production requires a clean compiler source closure; changed paths: ${display}${
        omitted > 0 ? ` (and ${omitted} more)` : ""
      }`,
    );
  }
}

/**
 * Construct compiler-fingerprint@1 from package metadata, HEAD, and the exact
 * current closure. Development fingerprints safely identify dirty bytes;
 * production capture rejects them.
 */
export function captureCompilerFingerprint(
  options: CaptureCompilerFingerprintOptionsV1 = {},
): CompilerFingerprintV1 {
  const normalized = normalizeOptions(options);
  const state = buildSourceState(normalized);
  if (normalized.buildMode === "production") assertCleanCompilerSource(state);

  const packageVersion = readPackageVersion(normalized, state);
  const shortCommit = state.gitCommitSha.slice(0, 12);
  const dirtySuffix =
    state.gitState === "dirty" ? `.dirty.${state.sourceTreeSha256.slice(0, 12)}` : "";

  return {
    schemaVersion: "compiler-fingerprint@1",
    packageVersion,
    gitCommitSha: state.gitCommitSha,
    gitState: state.gitState,
    sourceTreeSha256: state.sourceTreeSha256,
    dirtySourceManifestSha256: state.gitState === "dirty" ? state.sourceTreeSha256 : null,
    generatorVersion: `${packageVersion}+git.${shortCommit}${dirtySuffix}`,
    mapSchemaVersion: "map-ir@1",
    worldSchemaVersion: "world-spec@1",
    roomSchemaVersion: "room-spec@1",
    prefabSchemaVersion: "structural-prefab@1",
    canonicalizationVersion: "dystopia-cjson-v1",
    cellMaskVersion: "row-spans-v1",
    prngVersion: "xoshiro256ss-sha256-v1",
    backendVariantHashVersion: "cell-hash-v1",
    workAdventureVersion: "1.32.5",
    authorTilePx: AUTHOR_TILE_PX,
    worldTilePx: WORLD_TILE_PX,
  };
}

/** Validate cross-field identity rules that JSON Schema cannot express. */
export function validateCompilerFingerprint(fingerprint: CompilerFingerprintV1): void {
  if (fingerprint.schemaVersion !== "compiler-fingerprint@1") {
    throw new CompilerFingerprintError("schemaVersion must equal compiler-fingerprint@1");
  }
  if (fingerprint.gitState !== "clean" && fingerprint.gitState !== "dirty") {
    throw new CompilerFingerprintError("gitState must be clean or dirty");
  }
  if (!GIT_SHA1.test(fingerprint.gitCommitSha)) {
    throw new CompilerFingerprintError("gitCommitSha must be 40 lowercase hexadecimal digits");
  }
  if (!PACKAGE_VERSION.test(fingerprint.packageVersion)) {
    throw new CompilerFingerprintError("packageVersion is invalid");
  }
  if (!/^[0-9a-f]{64}$/.test(fingerprint.sourceTreeSha256)) {
    throw new CompilerFingerprintError("sourceTreeSha256 must be lowercase SHA-256");
  }
  const pinned: Array<[string, unknown, unknown]> = [
    ["mapSchemaVersion", fingerprint.mapSchemaVersion, "map-ir@1"],
    ["worldSchemaVersion", fingerprint.worldSchemaVersion, "world-spec@1"],
    ["roomSchemaVersion", fingerprint.roomSchemaVersion, "room-spec@1"],
    ["prefabSchemaVersion", fingerprint.prefabSchemaVersion, "structural-prefab@1"],
    ["canonicalizationVersion", fingerprint.canonicalizationVersion, "dystopia-cjson-v1"],
    ["cellMaskVersion", fingerprint.cellMaskVersion, "row-spans-v1"],
    ["prngVersion", fingerprint.prngVersion, "xoshiro256ss-sha256-v1"],
    ["backendVariantHashVersion", fingerprint.backendVariantHashVersion, "cell-hash-v1"],
    ["workAdventureVersion", fingerprint.workAdventureVersion, "1.32.5"],
    ["authorTilePx", fingerprint.authorTilePx, AUTHOR_TILE_PX],
    ["worldTilePx", fingerprint.worldTilePx, WORLD_TILE_PX],
  ];
  for (const [field, actual, expected] of pinned) {
    if (actual !== expected) {
      throw new CompilerFingerprintError(`${field} must equal ${JSON.stringify(expected)}`);
    }
  }
  const expectedDirtyManifest =
    fingerprint.gitState === "dirty" ? fingerprint.sourceTreeSha256 : null;
  if (fingerprint.dirtySourceManifestSha256 !== expectedDirtyManifest) {
    throw new CompilerFingerprintError(
      "dirtySourceManifestSha256 must equal sourceTreeSha256 exactly for dirty state and null for clean state",
    );
  }
  const expectedGeneratorVersion = `${fingerprint.packageVersion}+git.${fingerprint.gitCommitSha.slice(0, 12)}${
    fingerprint.gitState === "dirty" ? `.dirty.${fingerprint.sourceTreeSha256.slice(0, 12)}` : ""
  }`;
  if (fingerprint.generatorVersion !== expectedGeneratorVersion) {
    throw new CompilerFingerprintError(
      `generatorVersion must equal ${JSON.stringify(expectedGeneratorVersion)}`,
    );
  }
}
