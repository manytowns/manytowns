import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  type BigIntStats,
  type Dirent,
} from "node:fs";
import { join, posix, resolve } from "node:path";
import { TextDecoder } from "node:util";

const PROC_SELF_FD = "/proc/self/fd";
const MAX_PATH_BYTES = 4_095;
const MAX_SEGMENT_BYTES = 255;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/u;
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:/u;

const OPEN_DIRECTORY_FLAGS =
  fsConstants.O_RDONLY |
  fsConstants.O_DIRECTORY |
  fsConstants.O_NOFOLLOW |
  fsConstants.O_NONBLOCK;
const OPEN_FILE_FLAGS = fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK;

export class ImmutableFileSnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImmutableFileSnapshotError";
  }
}

export interface CaptureImmutableTreeOptions {
  /**
   * The exact root-relative regular-file inventory expected below `treePath`.
   * Empty directories are not represented. Missing and additional files fail
   * capture closed.
   */
  readonly expectedFiles?: readonly string[];
}

interface DirectoryHandle {
  readonly descriptor: number;
  readonly path: string;
  readonly stats: BigIntStats;
}

interface SnapshotSession {
  readonly realRoot: string;
  readonly directories: Map<string, DirectoryHandle>;
}

type EntryKind = "directory" | "file" | "other" | "symbolic-link";

interface DirectoryEntry {
  readonly kind: EntryKind;
  readonly name: string;
  readonly rawName: Buffer;
}

const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function fail(message: string): never {
  throw new ImmutableFileSnapshotError(message);
}

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function caseFold(value: string): string {
  // The upper-then-lower form also folds common multi-code-point cases (for
  // example, sharp-s versus "ss") that a single toLowerCase() misses.
  return value.toUpperCase().toLowerCase().normalize("NFC");
}

/**
 * Assert the logical-path grammar shared by immutable file and tree capture.
 *
 * Snapshot paths are NFC POSIX paths relative to the supplied root. URL-like,
 * encoded, Windows, whitespace-padded, control-bearing, and overlong paths are
 * intentionally outside this filesystem authority.
 */
export function assertCanonicalSnapshotPath(path: string, label = "snapshot path"): void {
  if (typeof path !== "string" || path.length === 0) {
    fail(`${label} must be a non-empty canonical POSIX-relative path`);
  }
  if (path !== path.normalize("NFC")) {
    fail(`${label} must be NFC-normalized: ${JSON.stringify(path)}`);
  }
  if (
    posix.isAbsolute(path) ||
    path.includes("\\") ||
    WINDOWS_DRIVE_PATH.test(path) ||
    path.includes("%") ||
    path.includes("?") ||
    path.includes("#") ||
    CONTROL_CHARACTER.test(path)
  ) {
    fail(`${label} is not a safe canonical POSIX-relative path: ${JSON.stringify(path)}`);
  }
  if (path.trim() !== path || Buffer.byteLength(path, "utf8") > MAX_PATH_BYTES) {
    fail(`${label} is not a safe canonical POSIX-relative path: ${JSON.stringify(path)}`);
  }

  const segments = path.split("/");
  if (
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === "." ||
        segment === ".." ||
        segment.trim() !== segment ||
        Buffer.byteLength(segment, "utf8") > MAX_SEGMENT_BYTES,
    )
  ) {
    fail(`${label} is not a safe canonical POSIX-relative path: ${JSON.stringify(path)}`);
  }
}

function pathPrefixes(path: string): string[] {
  const prefixes: string[] = [];
  let prefix = "";
  for (const segment of path.split("/")) {
    prefix = prefix.length === 0 ? segment : `${prefix}/${segment}`;
    prefixes.push(prefix);
  }
  return prefixes;
}

function registerPathCollisions(
  path: string,
  foldedPaths: Map<string, string>,
  label: string,
): void {
  for (const prefix of pathPrefixes(path)) {
    const folded = caseFold(prefix);
    const prior = foldedPaths.get(folded);
    if (prior !== undefined && prior !== prefix) {
      fail(
        `${label} paths collide after case folding: ${JSON.stringify(prior)} and ${JSON.stringify(prefix)}`,
      );
    }
    foldedPaths.set(folded, prefix);
  }
}

function validatePathSet(paths: readonly string[], label: string): string[] {
  const exactPaths = new Set<string>();
  const foldedPaths = new Map<string, string>();
  for (const path of paths) {
    assertCanonicalSnapshotPath(path, label);
    if (exactPaths.has(path)) {
      fail(`${label} contains duplicate path ${JSON.stringify(path)}`);
    }
    exactPaths.add(path);
    registerPathCollisions(path, foldedPaths, label);
  }
  return [...exactPaths].sort(compareUtf8);
}

function descriptorProcPath(descriptor: number): string {
  return `${PROC_SELF_FD}/${descriptor}`;
}

function descriptorChildPath(descriptor: number, name: string | Buffer): string | Buffer {
  const prefix = `${descriptorProcPath(descriptor)}/`;
  return typeof name === "string"
    ? `${prefix}${name}`
    : Buffer.concat([Buffer.from(prefix, "utf8"), name]);
}

function expectedAbsolutePath(realRoot: string, path: string): string {
  return join(realRoot, ...path.split("/"));
}

function assertDescriptorPath(
  descriptor: number,
  expectedPath: string,
  label: string,
): void {
  let openedPath: string;
  try {
    openedPath = realpathSync(descriptorProcPath(descriptor));
  } catch (error) {
    fail(
      `${label} descriptor identity could not be resolved through /proc/self/fd` +
        (errnoCode(error) ? ` (${errnoCode(error)})` : ""),
    );
  }
  if (openedPath !== expectedPath) {
    fail(`${label} descriptor resolves outside its exact confined path`);
  }
}

function sameStableStats(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

function openRoot(root: string): SnapshotSession {
  if (process.platform !== "linux") {
    fail(
      "immutable file snapshot capture requires Linux O_NOFOLLOW and /proc/self/fd confinement",
    );
  }
  if (typeof root !== "string" || root.length === 0 || root.includes("\0")) {
    fail("snapshot root must be a non-empty filesystem path");
  }

  const absoluteRoot = resolve(root);
  try {
    if (lstatSync(root).isSymbolicLink()) {
      fail(`snapshot root must not be a symbolic link: ${absoluteRoot}`);
    }
  } catch (error) {
    if (error instanceof ImmutableFileSnapshotError) throw error;
    fail(
      `snapshot root cannot be inspected: ${absoluteRoot}` +
        (errnoCode(error) ? ` (${errnoCode(error)})` : ""),
    );
  }

  let descriptor: number;
  try {
    // Open the caller's path, not its lexical `resolve()` result. If a
    // symlink-plus-".." sequence would make those identities differ, the
    // descriptor identity check below rejects it instead of silently changing
    // the root authority.
    descriptor = openSync(root, OPEN_DIRECTORY_FLAGS);
  } catch (error) {
    fail(
      `snapshot root must be an accessible non-symbolic-link directory: ${absoluteRoot}` +
        (errnoCode(error) ? ` (${errnoCode(error)})` : ""),
    );
  }

  try {
    const stats = fstatSync(descriptor, { bigint: true });
    if (!stats.isDirectory()) {
      fail(`snapshot root must be a directory: ${absoluteRoot}`);
    }
    assertDescriptorPath(descriptor, absoluteRoot, "snapshot root");
    return {
      realRoot: absoluteRoot,
      directories: new Map([
        [
          "",
          {
            descriptor,
            path: "",
            stats,
          },
        ],
      ]),
    };
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
}

function closeSession(session: SnapshotSession): void {
  const handles = [...session.directories.values()].reverse();
  for (const handle of handles) {
    closeSync(handle.descriptor);
  }
}

function directoryLabel(path: string): string {
  return path.length === 0 ? "snapshot root" : `snapshot directory ${JSON.stringify(path)}`;
}

function openDirectoryChild(
  session: SnapshotSession,
  parent: DirectoryHandle,
  path: string,
  rawName?: Buffer,
): DirectoryHandle {
  const label = directoryLabel(path);
  const name = path.slice(path.lastIndexOf("/") + 1);
  let descriptor: number;
  try {
    descriptor = openSync(
      descriptorChildPath(parent.descriptor, rawName ?? name),
      OPEN_DIRECTORY_FLAGS,
    );
  } catch (error) {
    fail(
      `${label} must be an accessible directory and must not be a symbolic link` +
        (errnoCode(error) ? ` (${errnoCode(error)})` : ""),
    );
  }

  try {
    const stats = fstatSync(descriptor, { bigint: true });
    if (!stats.isDirectory()) {
      fail(`${label} must be a directory`);
    }
    assertDescriptorPath(
      descriptor,
      expectedAbsolutePath(session.realRoot, path),
      label,
    );
    const handle = { descriptor, path, stats };
    session.directories.set(path, handle);
    return handle;
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
}

function openDirectory(session: SnapshotSession, path: string): DirectoryHandle {
  if (path.length === 0) {
    return session.directories.get("")!;
  }

  let parent = session.directories.get("")!;
  let prefix = "";
  for (const segment of path.split("/")) {
    prefix = prefix.length === 0 ? segment : `${prefix}/${segment}`;
    const cached = session.directories.get(prefix);
    parent = cached ?? openDirectoryChild(session, parent, prefix);
  }
  return parent;
}

function captureRegularFile(
  session: SnapshotSession,
  parent: DirectoryHandle,
  path: string,
  rawName?: Buffer,
): Buffer {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const label = `snapshot file ${JSON.stringify(path)}`;
  let descriptor: number;
  try {
    descriptor = openSync(
      descriptorChildPath(parent.descriptor, rawName ?? name),
      OPEN_FILE_FLAGS,
    );
  } catch (error) {
    fail(
      `${label} must be an accessible regular file and must not be a symbolic link` +
        (errnoCode(error) ? ` (${errnoCode(error)})` : ""),
    );
  }

  try {
    const before = fstatSync(descriptor, { bigint: true });
    if (!before.isFile()) {
      fail(`${label} must be a regular file`);
    }
    const expectedPath = expectedAbsolutePath(session.realRoot, path);
    assertDescriptorPath(descriptor, expectedPath, label);
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor, { bigint: true });
    assertDescriptorPath(descriptor, expectedPath, label);
    if (
      !after.isFile() ||
      !sameStableStats(before, after) ||
      BigInt(bytes.byteLength) !== before.size
    ) {
      fail(`${label} changed while its immutable bytes were being captured`);
    }
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}

function entryKind(entry: Dirent<Buffer>): EntryKind {
  if (entry.isSymbolicLink()) return "symbolic-link";
  if (entry.isDirectory()) return "directory";
  if (entry.isFile()) return "file";
  return "other";
}

function decodeDirectoryEntryName(rawName: Buffer, directory: DirectoryHandle): string {
  let name: string;
  try {
    name = fatalUtf8Decoder.decode(rawName);
  } catch {
    fail(`${directoryLabel(directory.path)} contains a filename that is not valid UTF-8`);
  }
  if (!Buffer.from(name, "utf8").equals(rawName)) {
    fail(`${directoryLabel(directory.path)} contains a filename that is not canonical UTF-8`);
  }
  return name;
}

function readDirectoryInventory(directory: DirectoryHandle): DirectoryEntry[] {
  let entries: Dirent<Buffer>[];
  try {
    entries = readdirSync(descriptorProcPath(directory.descriptor), {
      encoding: "buffer",
      withFileTypes: true,
    });
  } catch (error) {
    fail(
      `${directoryLabel(directory.path)} cannot be enumerated through its held descriptor` +
        (errnoCode(error) ? ` (${errnoCode(error)})` : ""),
    );
  }
  return entries
    .map((entry) => ({
      kind: entryKind(entry),
      name: decodeDirectoryEntryName(entry.name, directory),
      rawName: Buffer.from(entry.name),
    }))
    .sort((left, right) => compareUtf8(left.name, right.name));
}

function inventoriesEqual(
  left: readonly DirectoryEntry[],
  right: readonly DirectoryEntry[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (entry, index) =>
        entry.name === right[index]?.name &&
        entry.kind === right[index]?.kind &&
        entry.rawName.equals(right[index]!.rawName),
    )
  );
}

function walkTree(
  session: SnapshotSession,
  directory: DirectoryHandle,
  files: Map<string, Buffer>,
  foldedPaths: Map<string, string>,
): void {
  assertDescriptorPath(
    directory.descriptor,
    directory.path.length === 0
      ? session.realRoot
      : expectedAbsolutePath(session.realRoot, directory.path),
    directoryLabel(directory.path),
  );
  const initialInventory = readDirectoryInventory(directory);

  for (const entry of initialInventory) {
    const path = directory.path.length === 0 ? entry.name : `${directory.path}/${entry.name}`;
    assertCanonicalSnapshotPath(path, "snapshot tree entry");
    registerPathCollisions(path, foldedPaths, "snapshot tree");

    if (entry.kind === "symbolic-link") {
      fail(`snapshot tree entry ${JSON.stringify(path)} must not be a symbolic link`);
    }
    if (entry.kind === "other") {
      fail(`snapshot tree entry ${JSON.stringify(path)} must be a regular file or directory`);
    }
    if (entry.kind === "directory") {
      walkTree(
        session,
        openDirectoryChild(session, directory, path, entry.rawName),
        files,
        foldedPaths,
      );
      continue;
    }
    files.set(path, captureRegularFile(session, directory, path, entry.rawName));
  }

  const finalInventory = readDirectoryInventory(directory);
  const finalStats = fstatSync(directory.descriptor, { bigint: true });
  if (!inventoriesEqual(initialInventory, finalInventory) || !sameStableStats(directory.stats, finalStats)) {
    fail(`${directoryLabel(directory.path)} changed while its immutable tree was being captured`);
  }
}

function assertDirectoriesStable(session: SnapshotSession): void {
  for (const handle of session.directories.values()) {
    const expectedPath =
      handle.path.length === 0
        ? session.realRoot
        : expectedAbsolutePath(session.realRoot, handle.path);
    assertDescriptorPath(handle.descriptor, expectedPath, directoryLabel(handle.path));
    const current = fstatSync(handle.descriptor, { bigint: true });
    if (!current.isDirectory() || !sameStableStats(handle.stats, current)) {
      fail(`${directoryLabel(handle.path)} changed while immutable bytes were being captured`);
    }
  }
}

function sortedSnapshot(files: ReadonlyMap<string, Buffer>): Map<string, Buffer> {
  return new Map([...files].sort(([left], [right]) => compareUtf8(left, right)));
}

/**
 * Capture the requested regular files exactly once through confined descriptors.
 * Returned keys are canonical root-relative paths in deterministic UTF-8 byte
 * order.
 */
export function captureImmutableFiles(
  root: string,
  paths: readonly string[],
): Map<string, Buffer> {
  const sortedPaths = validatePathSet(paths, "snapshot file set");
  const session = openRoot(root);
  try {
    const files = new Map<string, Buffer>();
    for (const path of sortedPaths) {
      const separator = path.lastIndexOf("/");
      const parentPath = separator === -1 ? "" : path.slice(0, separator);
      const parent = openDirectory(session, parentPath);
      files.set(path, captureRegularFile(session, parent, path));
    }
    assertDirectoriesStable(session);
    return sortedSnapshot(files);
  } finally {
    closeSession(session);
  }
}

/**
 * Recursively capture one directory tree. Returned and expected file paths are
 * both canonical root-relative paths, including the `treePath` prefix.
 */
export function captureImmutableTree(
  root: string,
  treePath: string,
  options: CaptureImmutableTreeOptions = {},
): Map<string, Buffer> {
  assertCanonicalSnapshotPath(treePath, "snapshot tree path");
  const foldedPaths = new Map<string, string>();
  registerPathCollisions(treePath, foldedPaths, "snapshot tree");

  const expectedFiles =
    options.expectedFiles === undefined
      ? undefined
      : validatePathSet(options.expectedFiles, "expected snapshot file set");
  if (
    expectedFiles?.some(
      (path) => path === treePath || !path.startsWith(`${treePath}/`),
    )
  ) {
    fail(
      `expected snapshot files must be root-relative descendants of ${JSON.stringify(treePath)}`,
    );
  }

  const session = openRoot(root);
  try {
    const directory = openDirectory(session, treePath);
    const files = new Map<string, Buffer>();
    walkTree(session, directory, files, foldedPaths);
    assertDirectoriesStable(session);

    const snapshot = sortedSnapshot(files);
    if (expectedFiles !== undefined) {
      const actualFiles = [...snapshot.keys()];
      const expectedSet = new Set(expectedFiles);
      const actualSet = new Set(actualFiles);
      const missing = expectedFiles.find((path) => !actualSet.has(path));
      const unexpected = actualFiles.find((path) => !expectedSet.has(path));
      if (missing !== undefined || unexpected !== undefined) {
        fail(
          "immutable tree file inventory does not match its exact expected set" +
            (missing === undefined ? "" : `; missing ${JSON.stringify(missing)}`) +
            (unexpected === undefined
              ? ""
              : `; unexpected ${JSON.stringify(unexpected)}`),
        );
      }
    }
    return snapshot;
  } finally {
    closeSession(session);
  }
}
