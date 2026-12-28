import { createHash } from "node:crypto";
import { pngDimensions } from "./deploy-contract.ts";
import {
  assertReleaseVersionSuccessor,
  parseReleaseBumpClass,
  parseReleaseVersion,
  releaseVersionAtMost,
  ReleaseVersionError,
  type ReleaseBumpClass,
} from "./release-version.ts";
import { currentEntityCollections } from "./spec/validate-inputs.ts";

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BUILD_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const NAMESPACE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SNAPSHOT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface LpcCollectionTexture {
  id: string;
  name: string;
  url: string;
}

export interface LpcCollectionManifest {
  collectionName: string;
  attribution: string;
  textures: LpcCollectionTexture[];
}

export interface WorldReleaseRecordV1 {
  schemaVersion: "world-release@1";
  gitSha: string;
  buildId: string;
  targetNamespace: string;
  target: WorldReleaseTargetV1;
  archive: {
    sha256: string;
    byteLength: number;
  };
  lpcManifest: {
    sha256: string;
    rosterCount: number;
  };
  overlay: {
    snapshotId: string | null;
    affectedRooms: string[];
  };
  chatManifestSha256: string | null;
}

export interface WorldReleasePredecessor {
  releaseVersion: string;
  recordSha256: string;
}

export interface WorldReleaseRecordV2 extends Omit<WorldReleaseRecordV1, "schemaVersion"> {
  schemaVersion: "world-release@2";
  releaseVersion: string;
  bumpClass: ReleaseBumpClass;
  predecessor: WorldReleasePredecessor;
  /**
   * The shared release line's base (the CHANGELOG `[Unreleased] follows`)
   * when it leads the world-record chain: app-only releases advance the line
   * without world records, so `releaseVersion` succeeds THIS base while
   * `predecessor` names the (possibly lagging) last world record. Absent on
   * records from before the split — those validate against the predecessor.
   */
  lineBase?: string;
}

export type WorldReleaseRecord = WorldReleaseRecordV1 | WorldReleaseRecordV2;

export interface WorldReleaseTargetV1 {
  environment: "preview";
  playOrigin: string;
  appOrigin: string;
  mapStorageOrigin: string;
  /** Only in releases made while the game had its Matrix chat server (R253). */
  matrixDomain?: string;
  registry: {
    databaseHost: string;
    databasePort: string;
    databaseName: string;
    worldId: string;
    worldSlug: string;
  };
}

export interface CreateWorldReleaseRecordOptions {
  releaseVersion: string;
  bumpClass: ReleaseBumpClass;
  predecessor: WorldReleasePredecessor;
  lineBase?: string;
  gitSha: string;
  buildId: string;
  targetNamespace: string;
  target: WorldReleaseTargetV1;
  archiveBytes: Uint8Array;
  lpcManifestBytes: Uint8Array;
  overlaySnapshotId: string | null;
  overlayAffectedRooms: readonly string[];
  chatManifestSha256: string | null;
}

export interface VerifyServedWokaRosterOptions {
  manifest: LpcCollectionManifest | unknown;
  servedWokaList: unknown;
  publicMapStorageUrl: string;
  fetchImpl?: typeof fetch;
}

export interface ServedWokaRosterReport {
  rosterCount: number;
  urlsVerified: number;
}

export interface ReleaseEntityCollection {
  url: string;
  type: "file";
}

export class WorldReleaseError extends Error {
  constructor(message: string) {
    super(`World release: ${message}`);
    this.name = "WorldReleaseError";
  }
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Require the canonical collection triple while preserving same-target staff packs. */
export function releaseEntityCollections(
  value: unknown,
  playBaseUrl: string,
  mapStorageUrl: string,
  label: string,
): ReleaseEntityCollection[] {
  const expected = currentEntityCollections(playBaseUrl, mapStorageUrl);
  if (
    !Array.isArray(value) ||
    value.length < expected.length ||
    JSON.stringify(value.slice(0, expected.length)) !== JSON.stringify(expected)
  ) {
    throw new WorldReleaseError(
      `${label} entityCollections must exactly equal the Furniture, Office, then prop ` +
        "triple prefix for the selected public origins",
    );
  }
  const collections: ReleaseEntityCollection[] = [...expected];
  const seen = new Set(expected.map((collection) => collection.url));
  const allowedOrigins = new Set([new URL(playBaseUrl).origin, new URL(mapStorageUrl).origin]);
  for (const [index, candidate] of value.slice(expected.length).entries()) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new WorldReleaseError(`${label} has an invalid custom collection ${index}`);
    }
    const collection = candidate as { url?: unknown; type?: unknown };
    if (typeof collection.url !== "string" || collection.type !== "file") {
      throw new WorldReleaseError(`${label} has an invalid custom collection ${index}`);
    }
    let url: URL;
    try {
      url = new URL(collection.url);
    } catch {
      throw new WorldReleaseError(`${label} has an invalid custom collection URL ${index}`);
    }
    if (
      !allowedOrigins.has(url.origin) ||
      url.username !== "" ||
      url.password !== "" ||
      url.search !== "" ||
      url.hash !== "" ||
      seen.has(url.href)
    ) {
      throw new WorldReleaseError(
        `${label} custom collection ${index} targets an unapproved origin`,
      );
    }
    seen.add(url.href);
    collections.push({ url: url.href, type: "file" });
  }
  return collections;
}

function objectWithExactKeys(
  value: unknown,
  keys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new WorldReleaseError(`${label} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new WorldReleaseError(`${label} has unexpected fields`);
  }
  return record;
}

function nonemptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) {
    throw new WorldReleaseError(`${label} must be a non-empty trimmed string`);
  }
  return value;
}

function boundedPlainString(value: unknown, label: string, maximum: number): string {
  const parsed = nonemptyString(value, label);
  if (parsed.length > maximum || /[\u0000-\u001f\u007f]/.test(parsed)) {
    throw new WorldReleaseError(`${label} contains unsupported characters or is too long`);
  }
  return parsed;
}

function canonicalHttpsOrigin(value: unknown, label: string): string {
  const origin = nonemptyString(value, label);
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new WorldReleaseError(`${label} must be a valid HTTPS origin`);
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.origin !== origin
  ) {
    throw new WorldReleaseError(`${label} must be one normalized HTTPS origin`);
  }
  return origin;
}

function canonicalMatrixDomain(value: unknown): string {
  const domain = boundedPlainString(value, "target matrixDomain", 255);
  let parsed: URL;
  try {
    parsed = new URL(`https://${domain}`);
  } catch {
    throw new WorldReleaseError("target matrixDomain is invalid");
  }
  if (
    parsed.host !== domain ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new WorldReleaseError("target matrixDomain must be one canonical server name");
  }
  return domain;
}

function parseWorldReleaseTarget(value: unknown): WorldReleaseTargetV1 {
  const oldChat = typeof value === "object" && value !== null && "matrixDomain" in value;
  const target = objectWithExactKeys(
    value,
    [
      "environment",
      "playOrigin",
      "appOrigin",
      "mapStorageOrigin",
      "registry",
      ...(oldChat ? ["matrixDomain"] : []),
    ],
    "target",
  );
  if (target.environment !== "preview") {
    throw new WorldReleaseError("target environment must be preview");
  }
  const registry = objectWithExactKeys(
    target.registry,
    ["databaseHost", "databasePort", "databaseName", "worldId", "worldSlug"],
    "target registry",
  );
  const databasePort = boundedPlainString(registry.databasePort, "target databasePort", 5);
  const port = Number(databasePort);
  if (!/^[1-9][0-9]{0,4}$/.test(databasePort) || port > 65535) {
    throw new WorldReleaseError("target databasePort must be a canonical TCP port");
  }
  const worldId = boundedPlainString(registry.worldId, "target worldId", 36);
  if (!UUID_PATTERN.test(worldId)) {
    throw new WorldReleaseError("target worldId must be a canonical lowercase UUID");
  }
  return {
    environment: "preview",
    playOrigin: canonicalHttpsOrigin(target.playOrigin, "target playOrigin"),
    appOrigin: canonicalHttpsOrigin(target.appOrigin, "target appOrigin"),
    mapStorageOrigin: canonicalHttpsOrigin(target.mapStorageOrigin, "target mapStorageOrigin"),
    ...(oldChat ? { matrixDomain: canonicalMatrixDomain(target.matrixDomain) } : {}),
    registry: {
      databaseHost: boundedPlainString(registry.databaseHost, "target databaseHost", 255),
      databasePort,
      databaseName: boundedPlainString(registry.databaseName, "target databaseName", 255),
      worldId,
      worldSlug: boundedPlainString(registry.worldSlug, "target worldSlug", 255),
    },
  };
}

function positiveSafeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new WorldReleaseError(`${label} must be a positive safe integer`);
  }
  return value as number;
}

function sha256(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length !== 64 || !SHA256_PATTERN.test(value)) {
    throw new WorldReleaseError(`${label} must be a lowercase SHA-256 digest`);
  }
  return value;
}

function safeRelativeWokaUrl(value: unknown, label: string): string {
  const url = nonemptyString(value, label);
  if (
    url.startsWith("/") ||
    url.includes("\\") ||
    url.includes("%") ||
    /[\u0000-\u001f\u007f]/.test(url) ||
    url
      .split("?")[0]!
      .split("/")
      .some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new WorldReleaseError(`${label} must be a canonical relative path`);
  }
  let parsed: URL;
  try {
    parsed = new URL(url, "https://maps.invalid/");
  } catch {
    throw new WorldReleaseError(`${label} must be a valid relative URL`);
  }
  if (
    parsed.origin !== "https://maps.invalid" ||
    parsed.hash !== "" ||
    !parsed.pathname.endsWith(".png") ||
    [...parsed.searchParams.keys()].length !== 1 ||
    !SHA256_PATTERN.test(parsed.searchParams.get("v") ?? "")
  ) {
    throw new WorldReleaseError(`${label} must name one digest-versioned PNG`);
  }
  return url;
}

export function parseLpcCollectionManifest(value: unknown): LpcCollectionManifest {
  const manifest = objectWithExactKeys(
    value,
    ["collectionName", "attribution", "textures"],
    "LPC manifest",
  );
  const collectionName = nonemptyString(manifest.collectionName, "LPC collectionName");
  const attribution = nonemptyString(manifest.attribution, "LPC attribution");
  if (!Array.isArray(manifest.textures) || manifest.textures.length === 0) {
    throw new WorldReleaseError("LPC textures must be a non-empty array");
  }

  const ids = new Set<string>();
  const urls = new Set<string>();
  const textures = manifest.textures.map((candidate, index) => {
    const texture = objectWithExactKeys(candidate, ["id", "name", "url"], `LPC texture ${index}`);
    const id = nonemptyString(texture.id, `LPC texture ${index} id`);
    const name = nonemptyString(texture.name, `LPC texture ${index} name`);
    const url = safeRelativeWokaUrl(texture.url, `LPC texture ${index} url`);
    if (ids.has(id) || urls.has(url)) {
      throw new WorldReleaseError(`LPC texture ${index} duplicates an id or URL`);
    }
    ids.add(id);
    urls.add(url);
    return { id, name, url };
  });

  return { collectionName, attribution, textures };
}

export function parseLpcCollectionManifestBytes(bytes: Uint8Array): LpcCollectionManifest {
  try {
    return parseLpcCollectionManifest(JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown);
  } catch (error) {
    if (error instanceof WorldReleaseError) throw error;
    throw new WorldReleaseError(`LPC manifest is not valid JSON: ${(error as Error).message}`);
  }
}

export function canonicalWorldReleaseRoomPath(
  value: unknown,
  targetNamespace: string,
  label: string,
): string {
  const path = nonemptyString(value, label);
  if (
    !path.startsWith(`${targetNamespace}/`) ||
    !path.endsWith(".wam") ||
    path.includes("\\") ||
    path.includes("%") ||
    path.includes("?") ||
    path.includes("#") ||
    /[\u0000-\u001f\u007f]/.test(path) ||
    path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new WorldReleaseError(`${label} must be a canonical WAM path in ${targetNamespace}`);
  }
  return path;
}

function releaseVersionValidation<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof ReleaseVersionError) {
      throw new WorldReleaseError(error.message);
    }
    throw error;
  }
}

export function parseWorldReleaseRecord(value: unknown): WorldReleaseRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new WorldReleaseError("record must be an object");
  }
  const schemaVersion = (value as Record<string, unknown>).schemaVersion;
  if (schemaVersion !== "world-release@1" && schemaVersion !== "world-release@2") {
    throw new WorldReleaseError("record schemaVersion must be world-release@1 or world-release@2");
  }
  const record = objectWithExactKeys(
    value,
    schemaVersion === "world-release@1"
      ? [
          "schemaVersion",
          "gitSha",
          "buildId",
          "targetNamespace",
          "target",
          "archive",
          "lpcManifest",
          "overlay",
          "chatManifestSha256",
        ]
      : [
          "schemaVersion",
          "releaseVersion",
          "bumpClass",
          "predecessor",
          ...("lineBase" in (value as Record<string, unknown>) ? ["lineBase"] : []),
          "gitSha",
          "buildId",
          "targetNamespace",
          "target",
          "archive",
          "lpcManifest",
          "overlay",
          "chatManifestSha256",
        ],
    "record",
  );
  const gitSha = nonemptyString(record.gitSha, "gitSha");
  if (!GIT_SHA_PATTERN.test(gitSha)) {
    throw new WorldReleaseError("gitSha must be a full lowercase Git SHA-1");
  }
  const buildId = boundedPlainString(record.buildId, "buildId", 128);
  if (!BUILD_ID_PATTERN.test(buildId)) {
    throw new WorldReleaseError("buildId is not filename-safe");
  }
  const targetNamespace = nonemptyString(record.targetNamespace, "targetNamespace");
  if (!NAMESPACE_PATTERN.test(targetNamespace) || targetNamespace !== "maps") {
    throw new WorldReleaseError("targetNamespace must be the canonical maps namespace");
  }
  const target = parseWorldReleaseTarget(record.target);

  const archive = objectWithExactKeys(record.archive, ["sha256", "byteLength"], "archive");
  const lpcManifest = objectWithExactKeys(
    record.lpcManifest,
    ["sha256", "rosterCount"],
    "lpcManifest",
  );
  const overlay = objectWithExactKeys(record.overlay, ["snapshotId", "affectedRooms"], "overlay");
  if (
    overlay.snapshotId !== null &&
    (typeof overlay.snapshotId !== "string" || !SNAPSHOT_ID_PATTERN.test(overlay.snapshotId))
  ) {
    throw new WorldReleaseError("overlay snapshotId must be null or filesystem-safe");
  }
  if (!Array.isArray(overlay.affectedRooms)) {
    throw new WorldReleaseError("overlay affectedRooms must be an array");
  }
  const affectedRooms = overlay.affectedRooms.map((path, index) =>
    canonicalWorldReleaseRoomPath(path, targetNamespace, `overlay affectedRooms[${index}]`),
  );
  const sortedRooms = [...new Set(affectedRooms)].sort((left, right) =>
    Buffer.compare(Buffer.from(left), Buffer.from(right)),
  );
  if (
    sortedRooms.length !== affectedRooms.length ||
    affectedRooms.some((path, index) => path !== sortedRooms[index])
  ) {
    throw new WorldReleaseError("overlay affectedRooms must be unique and bytewise sorted");
  }
  const chatManifestSha256 =
    record.chatManifestSha256 === null
      ? null
      : sha256(record.chatManifestSha256, "chatManifestSha256");

  const common = {
    gitSha,
    buildId,
    targetNamespace,
    target,
    archive: {
      sha256: sha256(archive.sha256, "archive sha256"),
      byteLength: positiveSafeInteger(archive.byteLength, "archive byteLength"),
    },
    lpcManifest: {
      sha256: sha256(lpcManifest.sha256, "lpcManifest sha256"),
      rosterCount: positiveSafeInteger(lpcManifest.rosterCount, "lpcManifest rosterCount"),
    },
    overlay: {
      snapshotId: overlay.snapshotId as string | null,
      affectedRooms,
    },
    chatManifestSha256,
  };

  if (schemaVersion === "world-release@1") {
    return { schemaVersion: "world-release@1", ...common };
  }

  const predecessor = objectWithExactKeys(
    record.predecessor,
    ["releaseVersion", "recordSha256"],
    "predecessor",
  );
  const predecessorReleaseVersion = releaseVersionValidation(() =>
    parseReleaseVersion(predecessor.releaseVersion, "predecessor releaseVersion"),
  );
  const predecessorRecordSha256 = sha256(
    predecessor.recordSha256,
    "predecessor recordSha256",
  );
  const bumpClass = releaseVersionValidation(() => parseReleaseBumpClass(record.bumpClass));
  // With a lineBase (post line/chain split), the version succeeds the LINE
  // and the world-record chain may lag it, never lead it. Without one
  // (records from before the split) the predecessor is the base, as ever.
  const lineBase =
    "lineBase" in record
      ? releaseVersionValidation(() => parseReleaseVersion(record.lineBase, "lineBase"))
      : undefined;
  if (lineBase !== undefined && !releaseVersionAtMost(predecessorReleaseVersion, lineBase)) {
    throw new WorldReleaseError(
      `predecessor ${predecessorReleaseVersion} is ahead of lineBase ${lineBase}; ` +
        "the world-record chain cannot lead the release line",
    );
  }
  const releaseVersion = releaseVersionValidation(() =>
    assertReleaseVersionSuccessor(
      record.releaseVersion,
      lineBase ?? predecessorReleaseVersion,
      bumpClass,
    ),
  );
  return {
    schemaVersion: "world-release@2",
    releaseVersion,
    bumpClass,
    predecessor: {
      releaseVersion: predecessorReleaseVersion,
      recordSha256: predecessorRecordSha256,
    },
    ...(lineBase !== undefined ? { lineBase } : {}),
    ...common,
  };
}

export function parseWorldReleaseRecordBytes(bytes: Uint8Array): WorldReleaseRecord {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const record = parseWorldReleaseRecord(JSON.parse(text) as unknown);
    if (record.schemaVersion === "world-release@2") {
      const canonicalBytes = Buffer.from(`${JSON.stringify(record, null, 2)}\n`, "utf8");
      if (!canonicalBytes.equals(Buffer.from(bytes))) {
        throw new WorldReleaseError(
          "world-release@2 record bytes must use the canonical generated JSON encoding",
        );
      }
    }
    return record;
  } catch (error) {
    if (error instanceof WorldReleaseError) throw error;
    throw new WorldReleaseError(`record is not valid JSON: ${(error as Error).message}`);
  }
}

export function createWorldReleaseRecord(
  options: CreateWorldReleaseRecordOptions,
): WorldReleaseRecordV2 {
  const manifest = parseLpcCollectionManifestBytes(options.lpcManifestBytes);
  const affectedRooms = [...new Set(options.overlayAffectedRooms)].sort((left, right) =>
    Buffer.compare(Buffer.from(left), Buffer.from(right)),
  );
  const record = parseWorldReleaseRecord({
    schemaVersion: "world-release@2",
    releaseVersion: options.releaseVersion,
    bumpClass: options.bumpClass,
    predecessor: options.predecessor,
    ...(options.lineBase ? { lineBase: options.lineBase } : {}),
    gitSha: options.gitSha,
    buildId: options.buildId,
    targetNamespace: options.targetNamespace,
    target: options.target,
    archive: {
      sha256: sha256Hex(options.archiveBytes),
      byteLength: options.archiveBytes.byteLength,
    },
    lpcManifest: {
      sha256: sha256Hex(options.lpcManifestBytes),
      rosterCount: manifest.textures.length,
    },
    overlay: {
      snapshotId: options.overlaySnapshotId,
      affectedRooms,
    },
    chatManifestSha256: options.chatManifestSha256,
  });
  if (record.schemaVersion !== "world-release@2") {
    throw new WorldReleaseError("new release creation did not produce world-release@2");
  }
  return record;
}

export function validateWorldReleaseArtifacts(
  recordValue: unknown,
  archiveBytes: Uint8Array,
  lpcManifestBytes: Uint8Array,
): WorldReleaseRecord {
  const record = parseWorldReleaseRecord(recordValue);
  const manifest = parseLpcCollectionManifestBytes(lpcManifestBytes);
  if (archiveBytes.byteLength !== record.archive.byteLength) {
    throw new WorldReleaseError("archive byteLength does not match the record");
  }
  if (sha256Hex(archiveBytes) !== record.archive.sha256) {
    throw new WorldReleaseError("archive SHA-256 does not match the record");
  }
  if (sha256Hex(lpcManifestBytes) !== record.lpcManifest.sha256) {
    throw new WorldReleaseError("LPC manifest SHA-256 does not match the record");
  }
  if (manifest.textures.length !== record.lpcManifest.rosterCount) {
    throw new WorldReleaseError("LPC roster count does not match the record");
  }
  for (const [index, texture] of manifest.textures.entries()) {
    if (!texture.url.startsWith(`${record.targetNamespace}/`)) {
      throw new WorldReleaseError(
        `LPC texture ${index} is outside target namespace ${record.targetNamespace}`,
      );
    }
  }
  return record;
}

function servedSurvivorCollection(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new WorldReleaseError("served WOKA list must be an object");
  }
  const woka = (value as Record<string, unknown>).woka;
  if (!woka || typeof woka !== "object" || Array.isArray(woka)) {
    throw new WorldReleaseError("served WOKA list has no woka part");
  }
  const collections = (woka as Record<string, unknown>).collections;
  if (!Array.isArray(collections) || collections.length === 0) {
    throw new WorldReleaseError("served WOKA list has no collections");
  }
  return objectWithExactKeys(collections[0], ["name", "textures"], "served Survivors collection");
}

function absoluteWokaUrl(relativeUrl: string, publicMapStorageUrl: string): string {
  let base: URL;
  try {
    base = new URL(
      publicMapStorageUrl.endsWith("/") ? publicMapStorageUrl : `${publicMapStorageUrl}/`,
    );
  } catch {
    throw new WorldReleaseError("public map-storage URL is invalid");
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    throw new WorldReleaseError("public map-storage URL must use HTTP(S)");
  }
  return new URL(relativeUrl, base).toString();
}

export async function verifyServedWokaRoster(
  options: VerifyServedWokaRosterOptions,
): Promise<ServedWokaRosterReport> {
  const manifest = parseLpcCollectionManifest(options.manifest);
  const served = servedSurvivorCollection(options.servedWokaList);
  if (served.name !== manifest.collectionName || !Array.isArray(served.textures)) {
    throw new WorldReleaseError("served Survivors collection name or textures do not match");
  }
  const expected = manifest.textures.map((texture) => ({
    id: texture.id,
    name: texture.name,
    url: absoluteWokaUrl(texture.url, options.publicMapStorageUrl),
  }));
  if (served.textures.length !== expected.length) {
    throw new WorldReleaseError("served Survivors roster length does not match");
  }
  for (const [index, expectedTexture] of expected.entries()) {
    const actual = objectWithExactKeys(
      served.textures[index],
      ["id", "name", "url"],
      `served Survivors texture ${index}`,
    );
    if (
      actual.id !== expectedTexture.id ||
      actual.name !== expectedTexture.name ||
      actual.url !== expectedTexture.url
    ) {
      throw new WorldReleaseError(`served Survivors texture ${index} does not match`);
    }
  }

  const doFetch = options.fetchImpl ?? fetch;
  const failures: string[] = [];
  let urlsVerified = 0;
  for (const [index, texture] of expected.entries()) {
    try {
      const response = await doFetch(texture.url, {
        headers: { "Cache-Control": "no-cache" },
        redirect: "error",
      });
      if (!response.ok) {
        failures.push(`${index}: HTTP ${response.status}`);
        continue;
      }
      if (response.redirected || (response.url !== "" && response.url !== texture.url)) {
        failures.push(`${index}: unexpected redirect or final URL`);
        continue;
      }
      const expectedDigest = new URL(texture.url).searchParams.get("v")!;
      const bytes = new Uint8Array(await response.arrayBuffer());
      const actualDigest = sha256Hex(bytes);
      if (actualDigest !== expectedDigest) {
        failures.push(`${index}: content digest mismatch`);
        continue;
      }
      const dimensions = pngDimensions(bytes);
      if (dimensions.width !== 192 || dimensions.height !== 256) {
        failures.push(`${index}: expected 192x256 PNG`);
        continue;
      }
      urlsVerified++;
    } catch (error) {
      failures.push(`${index}: ${(error as Error).message}`);
    }
  }
  if (failures.length > 0) {
    throw new WorldReleaseError(
      `served Survivors URL verification failed (${failures.join(", ")})`,
    );
  }
  return { rosterCount: expected.length, urlsVerified };
}
