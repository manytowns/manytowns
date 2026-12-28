import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { servedMapListHeaders } from "./env.ts";
import { canonicalWorldReleaseRoomPath, sha256Hex, WorldReleaseError } from "./world-release.ts";

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const OVERLAY_POLICIES = ["regenerate", "merge", "frozen"] as const;

export const WORLD_RELEASE_OVERLAY_MANIFEST_NAME = "overlay-snapshot.json";
export const WORLD_RELEASE_OVERLAY_FILES_DIRECTORY = "overlay-snapshot";

export type WorldReleaseOverlayPolicy = (typeof OVERLAY_POLICIES)[number];

export interface WorldReleaseOverlayPriorBytes {
  sha256: string;
  byteLength: number;
}

export interface WorldReleaseOverlayRoom {
  path: string;
  policy: WorldReleaseOverlayPolicy;
  /** Null means the room was provably absent when preparation began. */
  prior: WorldReleaseOverlayPriorBytes | null;
}

export interface WorldReleaseOverlaySnapshotV1 {
  schemaVersion: "world-release-overlay@1";
  rooms: WorldReleaseOverlayRoom[];
}

export interface BuiltWorldReleaseOverlaySnapshot {
  snapshotId: string;
  manifest: WorldReleaseOverlaySnapshotV1;
  manifestBytes: Buffer;
  rollbackBytes: Map<string, Buffer>;
}

export interface WorldReleasePredecessorWamDigestManifestV1 {
  schemaVersion: "world-predecessor-wam-digests@1";
  wams: Array<{ path: string; sha256: string }>;
}

export interface BuildWorldReleaseOverlaySnapshotOptions {
  targetNamespace: string;
  archiveWamEntries: readonly string[];
  policies: ReadonlyMap<string, WorldReleaseOverlayPolicy>;
  servedPaths: readonly string[];
  servedSnapshotBytes: ReadonlyMap<string, Buffer>;
}

export interface VerifyLiveWorldReleaseOverlayOptions {
  snapshot: WorldReleaseOverlaySnapshotV1;
  rollbackBytes: ReadonlyMap<string, Buffer>;
  mapStorageUrl: string;
  loadPolicies: () => Promise<Map<string, WorldReleaseOverlayPolicy>>;
  fetchImpl?: typeof fetch;
}

export interface VerifyLiveWorldReleaseRecoveryOverlayOptions
  extends VerifyLiveWorldReleaseOverlayOptions {
  /** Exact WAM bytes extracted from the already-validated immutable candidate archive. */
  candidateBytes: ReadonlyMap<string, Buffer>;
}

export interface LiveWorldReleaseOverlayReport {
  policiesVerified: number;
  priorRoomsVerified: number;
  priorBytesVerified: number;
}

export interface LiveWorldReleaseRecoveryOverlayReport extends LiveWorldReleaseOverlayReport {
  candidateBytesVerified: number;
  absentRoomsVerified: number;
}

export interface ReadWorldReleaseOverlaySnapshot {
  manifest: WorldReleaseOverlaySnapshotV1;
  rollbackBytes: Map<string, Buffer>;
}

function exactObject(
  value: unknown,
  keys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new WorldReleaseError(`${label} must be an object`);
  }
  const object = value as Record<string, unknown>;
  const actual = Object.keys(object).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new WorldReleaseError(`${label} has unexpected fields`);
  }
  return object;
}

function bytewiseSortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) =>
    Buffer.compare(Buffer.from(left), Buffer.from(right)),
  );
}

/** Exact complete predecessor WAM inventory sent to map-storage's in-lock CAS. */
export function predecessorWamDigestManifest(
  snapshot: WorldReleaseOverlaySnapshotV1,
): WorldReleasePredecessorWamDigestManifestV1 {
  const wams = snapshot.rooms.flatMap((room) =>
    room.prior ? [{ path: room.path, sha256: room.prior.sha256 }] : [],
  );
  return { schemaVersion: "world-predecessor-wam-digests@1", wams };
}

function snapshotFile(root: string, roomPath: string): string {
  const snapshotRoot = resolve(root);
  const file = resolve(snapshotRoot, roomPath);
  if (file === snapshotRoot || !file.startsWith(`${snapshotRoot}${sep}`)) {
    throw new WorldReleaseError(`overlay snapshot path escapes its root: ${roomPath}`);
  }
  return file;
}

function parsePolicy(value: unknown, label: string): WorldReleaseOverlayPolicy {
  if (!(OVERLAY_POLICIES as readonly unknown[]).includes(value)) {
    throw new WorldReleaseError(`${label} is not a supported overlay policy`);
  }
  return value as WorldReleaseOverlayPolicy;
}

export function parseWorldReleaseOverlaySnapshotBytes(
  bytes: Uint8Array,
  targetNamespace: string,
): WorldReleaseOverlaySnapshotV1 {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
  } catch (error) {
    throw new WorldReleaseError(`overlay snapshot is not valid JSON: ${(error as Error).message}`);
  }
  const root = exactObject(value, ["schemaVersion", "rooms"], "overlay snapshot");
  if (root.schemaVersion !== "world-release-overlay@1" || !Array.isArray(root.rooms)) {
    throw new WorldReleaseError("overlay snapshot schemaVersion or rooms is invalid");
  }
  const rooms = root.rooms.map((candidate, index): WorldReleaseOverlayRoom => {
    const room = exactObject(candidate, ["path", "policy", "prior"], `overlay room ${index}`);
    const path = canonicalWorldReleaseRoomPath(
      room.path,
      targetNamespace,
      `overlay room ${index} path`,
    );
    const policy = parsePolicy(room.policy, `overlay room ${index} policy`);
    let prior: WorldReleaseOverlayPriorBytes | null = null;
    if (room.prior !== null) {
      const parsed = exactObject(
        room.prior,
        ["sha256", "byteLength"],
        `overlay room ${index} prior`,
      );
      if (typeof parsed.sha256 !== "string" || !SHA256_PATTERN.test(parsed.sha256)) {
        throw new WorldReleaseError(`overlay room ${index} prior sha256 is invalid`);
      }
      if (!Number.isSafeInteger(parsed.byteLength) || (parsed.byteLength as number) < 1) {
        throw new WorldReleaseError(`overlay room ${index} prior byteLength is invalid`);
      }
      prior = { sha256: parsed.sha256, byteLength: parsed.byteLength as number };
    }
    return { path, policy, prior };
  });
  const sorted = bytewiseSortedUnique(rooms.map((room) => room.path));
  if (sorted.length !== rooms.length || rooms.some((room, index) => room.path !== sorted[index])) {
    throw new WorldReleaseError("overlay snapshot rooms must be unique and bytewise sorted");
  }
  return { schemaVersion: "world-release-overlay@1", rooms };
}

export function buildWorldReleaseOverlaySnapshot(
  options: BuildWorldReleaseOverlaySnapshotOptions,
): BuiltWorldReleaseOverlaySnapshot {
  const archiveRoomPaths = bytewiseSortedUnique(
    options.archiveWamEntries.map((entry, index) =>
      canonicalWorldReleaseRoomPath(
        `${options.targetNamespace}/${entry}`,
        options.targetNamespace,
        `archive WAM ${index}`,
      ),
    ),
  );
  if (
    archiveRoomPaths.length !== options.archiveWamEntries.length ||
    archiveRoomPaths.length === 0
  ) {
    throw new WorldReleaseError("overlay snapshot requires a unique non-empty archive WAM set");
  }
  const servedPaths = options.servedPaths.map((path, index) =>
    canonicalWorldReleaseRoomPath(path, options.targetNamespace, `served WAM ${index}`),
  );
  const served = new Set(servedPaths);
  if (
    served.size !== servedPaths.length ||
    options.servedSnapshotBytes.size !== served.size ||
    [...options.servedSnapshotBytes.keys()].some((path) => !served.has(path))
  ) {
    throw new WorldReleaseError(
      "overlay snapshot requires one exact byte set for the complete served WAM inventory",
    );
  }
  const archive = new Set(archiveRoomPaths);
  // Include served-only predecessor rooms as well as candidate rooms. This
  // makes the digest-bound snapshot a complete predecessor CAS: an editor
  // claim in a room removed by the candidate cannot appear after preparation
  // and then be silently deleted by publication.
  const roomPaths = bytewiseSortedUnique([...archiveRoomPaths, ...servedPaths]);
  const rollbackBytes = new Map<string, Buffer>();
  const rooms = roomPaths.map((path): WorldReleaseOverlayRoom => {
    const policy = parsePolicy(options.policies.get(path) ?? "regenerate", `policy for ${path}`);
    if (!served.has(path)) {
      if (!archive.has(path)) {
        throw new WorldReleaseError(`overlay snapshot contains an unrelated absent room: ${path}`);
      }
      return { path, policy, prior: null };
    }
    const captured = options.servedSnapshotBytes.get(path);
    if (!captured) throw new WorldReleaseError(`served overlay ${path} has no captured bytes`);
    const bytes = Buffer.from(captured);
    if (bytes.byteLength === 0) {
      throw new WorldReleaseError(`served overlay snapshot is empty: ${path}`);
    }
    rollbackBytes.set(path, bytes);
    return {
      path,
      policy,
      prior: { sha256: sha256Hex(bytes), byteLength: bytes.byteLength },
    };
  });
  const manifest: WorldReleaseOverlaySnapshotV1 = {
    schemaVersion: "world-release-overlay@1",
    rooms,
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  return {
    snapshotId: sha256Hex(manifestBytes),
    manifest,
    manifestBytes,
    rollbackBytes,
  };
}

export function writeWorldReleaseOverlaySnapshot(
  bundleDir: string,
  snapshot: BuiltWorldReleaseOverlaySnapshot,
): void {
  writeFileSync(join(bundleDir, WORLD_RELEASE_OVERLAY_MANIFEST_NAME), snapshot.manifestBytes, {
    flag: "wx",
  });
  const filesRoot = join(bundleDir, WORLD_RELEASE_OVERLAY_FILES_DIRECTORY);
  for (const [roomPath, bytes] of snapshot.rollbackBytes) {
    const file = snapshotFile(filesRoot, roomPath);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, bytes, { flag: "wx" });
  }
}

function walkRegularFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const files: string[] = [];
  const walk = (directory: string, prefix: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path, relativePath);
      else if (entry.isFile()) files.push(relativePath);
      else throw new WorldReleaseError(`overlay snapshot contains non-regular ${relativePath}`);
    }
  };
  walk(root, "");
  return bytewiseSortedUnique(files);
}

export function readWorldReleaseOverlaySnapshot(
  bundleDir: string,
  expectedSnapshotId: string | null,
  targetNamespace: string,
  affectedRooms: readonly string[],
  archiveWamEntries: readonly string[],
): ReadWorldReleaseOverlaySnapshot {
  if (!expectedSnapshotId || !SHA256_PATTERN.test(expectedSnapshotId)) {
    throw new WorldReleaseError("prepared release requires a digest-bound overlay snapshot");
  }
  const manifestPath = join(bundleDir, WORLD_RELEASE_OVERLAY_MANIFEST_NAME);
  if (!existsSync(manifestPath)) {
    throw new WorldReleaseError("prepared release is missing its overlay snapshot manifest");
  }
  const manifestBytes = readFileSync(manifestPath);
  if (sha256Hex(manifestBytes) !== expectedSnapshotId) {
    throw new WorldReleaseError("overlay snapshot digest does not match the record");
  }
  const manifest = parseWorldReleaseOverlaySnapshotBytes(manifestBytes, targetNamespace);
  const archiveRooms = bytewiseSortedUnique(
    archiveWamEntries.map((entry) => `${targetNamespace}/${entry}`),
  );
  const manifestRooms = manifest.rooms.map((room) => room.path);
  if (
    archiveRooms.some((path) => !manifestRooms.includes(path)) ||
    manifest.rooms.some((room) => !archiveRooms.includes(room.path) && room.prior === null) ||
    affectedRooms.length !== manifestRooms.length ||
    affectedRooms.some((path, index) => path !== manifestRooms[index])
  ) {
    throw new WorldReleaseError(
      "overlay snapshot, complete predecessor, affected rooms, and archived WAM set do not match",
    );
  }

  const filesRoot = join(bundleDir, WORLD_RELEASE_OVERLAY_FILES_DIRECTORY);
  const expectedFiles: string[] = [];
  const rollbackBytes = new Map<string, Buffer>();
  for (const room of manifest.rooms) {
    const file = snapshotFile(filesRoot, room.path);
    if (room.prior === null) {
      if (existsSync(file)) {
        throw new WorldReleaseError(`absent overlay baseline unexpectedly has bytes: ${room.path}`);
      }
      continue;
    }
    if (!existsSync(file)) {
      throw new WorldReleaseError(`overlay rollback bytes are missing: ${room.path}`);
    }
    const bytes = readFileSync(file);
    if (bytes.byteLength !== room.prior.byteLength || sha256Hex(bytes) !== room.prior.sha256) {
      throw new WorldReleaseError(`overlay rollback bytes do not match: ${room.path}`);
    }
    rollbackBytes.set(room.path, bytes);
    expectedFiles.push(room.path);
  }
  const actualFiles = walkRegularFiles(filesRoot);
  const sortedExpectedFiles = bytewiseSortedUnique(expectedFiles);
  if (
    actualFiles.length !== sortedExpectedFiles.length ||
    actualFiles.some((path, index) => path !== sortedExpectedFiles[index])
  ) {
    throw new WorldReleaseError("overlay snapshot contains missing or unbound rollback files");
  }
  return { manifest, rollbackBytes };
}

function assertPolicySnapshot(
  snapshot: WorldReleaseOverlaySnapshotV1,
  livePolicies: ReadonlyMap<string, WorldReleaseOverlayPolicy>,
): void {
  for (const room of snapshot.rooms) {
    const live = parsePolicy(
      livePolicies.get(room.path) ?? "regenerate",
      `live policy for ${room.path}`,
    );
    if (live !== room.policy) {
      throw new WorldReleaseError(
        `overlay policy changed during review for ${room.path}: ${room.policy} -> ${live}`,
      );
    }
  }
}

function servedInventory(value: unknown): Record<string, unknown> {
  const maps = (value as { maps?: unknown } | null)?.maps;
  if (
    !value ||
    typeof value !== "object" ||
    !maps ||
    typeof maps !== "object" ||
    Array.isArray(maps)
  ) {
    throw new WorldReleaseError("map-storage inventory has an unexpected shape");
  }
  return maps as Record<string, unknown>;
}

function assertInventoryPresence(
  snapshot: WorldReleaseOverlaySnapshotV1,
  inventory: Readonly<Record<string, unknown>>,
): void {
  for (const room of snapshot.rooms) {
    const isServed = Object.hasOwn(inventory, room.path);
    if (room.prior === null && isServed) {
      throw new WorldReleaseError(`first-deploy room appeared during review: ${room.path}`);
    }
    if (room.prior !== null && !isServed) {
      throw new WorldReleaseError(`served room disappeared during review: ${room.path}`);
    }
  }
  const expected = snapshot.rooms
    .filter((room) => room.prior !== null)
    .map((room) => room.path);
  // map-storage serves every namespace it holds; a release governs exactly one.
  // Foreign namespaces are neither shipped nor pruned here, so comparing against
  // them would make publication impossible whenever unrelated content exists
  // beside the world. The namespace is derived from the snapshot's own canonical
  // paths rather than trusting the caller.
  const namespaces = new Set(snapshot.rooms.map((room) => room.path.split("/")[0]));
  if (namespaces.size !== 1) {
    throw new WorldReleaseError("overlay snapshot must cover exactly one served namespace");
  }
  const prefix = `${[...namespaces][0]}/`;
  const actual = bytewiseSortedUnique(
    Object.keys(inventory).filter((path) => path.startsWith(prefix) && path.endsWith(".wam")),
  );
  if (actual.length !== expected.length || actual.some((path, index) => path !== expected[index])) {
    throw new WorldReleaseError("served WAM inventory for this namespace changed during release review");
  }
}

type RecoveryRoomState =
  | { kind: "absent" }
  | { kind: "prior"; sha256: string; byteLength: number }
  | { kind: "candidate"; sha256: string; byteLength: number };

function assertRecoveryCandidateSet(
  snapshot: WorldReleaseOverlaySnapshotV1,
  candidateBytes: ReadonlyMap<string, Buffer>,
): void {
  const actual = bytewiseSortedUnique([...candidateBytes.keys()]);
  if (
    actual.length === 0 ||
    actual.length !== candidateBytes.size ||
    actual.some((path) => !snapshot.rooms.some((room) => room.path === path)) ||
    snapshot.rooms.some((room) => room.prior === null && !candidateBytes.has(room.path))
  ) {
    throw new WorldReleaseError(
      "recovery candidate WAM set does not match the digest-bound overlay snapshot",
    );
  }
  for (const path of actual) {
    const bytes = candidateBytes.get(path);
    if (!bytes || bytes.byteLength === 0) {
      throw new WorldReleaseError(`recovery candidate bytes are missing or empty: ${path}`);
    }
  }
}

function sameRecoveryStates(
  left: ReadonlyMap<string, RecoveryRoomState>,
  right: ReadonlyMap<string, RecoveryRoomState>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [path, state] of left) {
    if (JSON.stringify(state) !== JSON.stringify(right.get(path))) return false;
  }
  return true;
}

/**
 * Recovery preflight for an interrupted canonical upload. Each affected room
 * must still be exactly at its reviewed predecessor, at the immutable candidate,
 * or absent because deletion committed before replacement. Policies, inventory,
 * and every present byte set are read twice and must remain identical.
 */
export async function verifyLiveWorldReleaseRecoveryOverlay(
  options: VerifyLiveWorldReleaseRecoveryOverlayOptions,
): Promise<LiveWorldReleaseRecoveryOverlayReport> {
  assertRecoveryCandidateSet(options.snapshot, options.candidateBytes);
  const doFetch = options.fetchImpl ?? fetch;
  const base = new URL(
    options.mapStorageUrl.endsWith("/") ? options.mapStorageUrl : `${options.mapStorageUrl}/`,
  );
  if ((base.protocol !== "http:" && base.protocol !== "https:") || base.search || base.hash) {
    throw new WorldReleaseError("map-storage URL for recovery verification is invalid");
  }

  const readInventory = async (): Promise<Record<string, unknown>> => {
    const url = new URL("maps", base);
    const response = await doFetch(url, {
      headers: servedMapListHeaders(),
      redirect: "error",
    });
    if (response.redirected || (response.url !== "" && response.url !== url.toString())) {
      throw new WorldReleaseError("map-storage inventory redirected during recovery");
    }
    if (!response.ok) {
      throw new WorldReleaseError(
        `cannot recheck map-storage inventory during recovery: HTTP ${response.status}`,
      );
    }
    return servedInventory(await response.json());
  };

  const readState = async (): Promise<Map<string, RecoveryRoomState>> => {
    const inventory = await readInventory();
    const states = new Map<string, RecoveryRoomState>();
    for (const room of options.snapshot.rooms) {
      if (!Object.hasOwn(inventory, room.path)) {
        states.set(room.path, { kind: "absent" });
        continue;
      }
      const url = new URL(room.path, base);
      const response = await doFetch(url, {
        headers: servedMapListHeaders(),
        redirect: "error",
      });
      if (response.redirected || (response.url !== "" && response.url !== url.toString())) {
        throw new WorldReleaseError(`served room redirected during recovery: ${room.path}`);
      }
      if (!response.ok) {
        throw new WorldReleaseError(
          `cannot recheck served recovery room ${room.path}: HTTP ${response.status}`,
        );
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      const digest = sha256Hex(bytes);
      const candidate = options.candidateBytes.get(room.path);
      if (candidate && bytes.equals(candidate)) {
        states.set(room.path, {
          kind: "candidate",
          sha256: digest,
          byteLength: bytes.byteLength,
        });
        continue;
      }
      const prior = options.rollbackBytes.get(room.path);
      if (room.prior && prior && bytes.equals(prior)) {
        states.set(room.path, { kind: "prior", sha256: digest, byteLength: bytes.byteLength });
        continue;
      }
      throw new WorldReleaseError(`served room has unapproved recovery bytes: ${room.path}`);
    }
    return states;
  };

  assertPolicySnapshot(options.snapshot, await options.loadPolicies());
  const before = await readState();
  assertPolicySnapshot(options.snapshot, await options.loadPolicies());
  const after = await readState();
  if (!sameRecoveryStates(before, after)) {
    throw new WorldReleaseError("served recovery state changed across the verification bracket");
  }

  let priorBytesVerified = 0;
  let candidateBytesVerified = 0;
  let absentRoomsVerified = 0;
  for (const state of after.values()) {
    if (state.kind === "prior") priorBytesVerified++;
    else if (state.kind === "candidate") candidateBytesVerified++;
    else absentRoomsVerified++;
  }
  return {
    policiesVerified: options.snapshot.rooms.length,
    priorRoomsVerified: options.snapshot.rooms.length,
    priorBytesVerified,
    candidateBytesVerified,
    absentRoomsVerified,
  };
}

/** Fail before POST if any policy, prior byte, or explicit absence drifted during review. */
export async function verifyLiveWorldReleaseOverlay(
  options: VerifyLiveWorldReleaseOverlayOptions,
): Promise<LiveWorldReleaseOverlayReport> {
  const doFetch = options.fetchImpl ?? fetch;
  const base = new URL(
    options.mapStorageUrl.endsWith("/") ? options.mapStorageUrl : `${options.mapStorageUrl}/`,
  );
  if ((base.protocol !== "http:" && base.protocol !== "https:") || base.search || base.hash) {
    throw new WorldReleaseError("map-storage URL for overlay verification is invalid");
  }

  assertPolicySnapshot(options.snapshot, await options.loadPolicies());
  const readInventory = async (): Promise<Record<string, unknown>> => {
    const response = await doFetch(new URL("maps", base), {
      headers: servedMapListHeaders(),
      redirect: "error",
    });
    const expectedUrl = new URL("maps", base).toString();
    if (response.redirected || (response.url !== "" && response.url !== expectedUrl)) {
      throw new WorldReleaseError("map-storage inventory redirected before publish");
    }
    if (!response.ok) {
      throw new WorldReleaseError(
        `cannot recheck map-storage inventory before publish: HTTP ${response.status}`,
      );
    }
    return servedInventory(await response.json());
  };
  const inventory = await readInventory();
  assertInventoryPresence(options.snapshot, inventory);
  let priorBytesVerified = 0;
  for (const room of options.snapshot.rooms) {
    if (room.prior === null) continue;
    const url = new URL(room.path, base);
    const response = await doFetch(url, {
      headers: servedMapListHeaders(),
      redirect: "error",
    });
    if (!response.ok) {
      throw new WorldReleaseError(
        `cannot recheck served room ${room.path}: HTTP ${response.status}`,
      );
    }
    if (response.redirected || (response.url !== "" && response.url !== url.toString())) {
      throw new WorldReleaseError(`served room redirected during review: ${room.path}`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const expectedBytes = options.rollbackBytes.get(room.path);
    if (!expectedBytes || !bytes.equals(expectedBytes)) {
      throw new WorldReleaseError(`served room changed during review: ${room.path}`);
    }
    priorBytesVerified++;
  }
  // Close the bracket after byte reads with a second policy and inventory view.
  assertPolicySnapshot(options.snapshot, await options.loadPolicies());
  assertInventoryPresence(options.snapshot, await readInventory());
  return {
    policiesVerified: options.snapshot.rooms.length,
    priorRoomsVerified: options.snapshot.rooms.length,
    priorBytesVerified,
  };
}
