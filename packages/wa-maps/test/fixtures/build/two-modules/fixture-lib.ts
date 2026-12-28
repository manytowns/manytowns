import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { format } from "prettier";
import {
  PACK_CATALOG,
  creditFilesForEntry,
  folderForSourcePath,
} from "../../../../packs/catalog.ts";
import type { PackCatalogEntry } from "../../../../packs/catalog/schema.ts";
import {
  LPCU_PROP_PREFABS,
  PACK_LPCT_BRICKS,
  PACK_LPCT_FLOORS,
} from "../../../../packs/lpc-imported.ts";
import { PACK_LPCR_TERRAIN } from "../../../../packs/lpc-revised.ts";
import { PROPS } from "../../../../packs/prop-prefabs.ts";
import { CHARACTER_SOURCE_FOLDERS, SHIPPED_PACKS } from "../../../../packs/shipped.ts";
import {
  renderShippedAttributionEntries,
  shippedCreditFiles,
} from "../../../../src/attribution.ts";
import {
  processAtlases,
  rewritePackGeometry,
  writeMapRuntimeArtifacts,
  type RoomOut,
} from "../../../../src/build-lib.ts";
import { REPO_ROOT } from "../../../../src/env.ts";
import { emitLobbyScript } from "../../../../client/lobby-script.ts";
import { slugToDistPath } from "../../../../src/paths.ts";
import { buildAntechamber } from "../../../../src/rooms/antechamber.ts";
import { buildModuleLobby } from "../../../../src/rooms/module-lobby.ts";
import {
  canonicalJsonString,
  canonicalJsonSha256,
  compareUtf8,
  sha256Hex,
} from "../../../../src/spec/canonical-json.ts";
import {
  inputSnapshotHash,
  normalizeBuildInputs,
  validateBuildInputs,
  verifyBuildInputFiles,
  verifyGoldenArtifact,
  type BuildInputsV1,
  type CatalogInputRefV1,
} from "../../../../src/spec/build-inputs.ts";
import { captureCompilerFingerprint } from "../../../../src/spec/compiler-fingerprint.ts";
import {
  createCheckedModuleFixtureInput,
  type ExternalModuleSnapshotV1,
} from "../../../../src/spec/rollout-flags.ts";
import { currentEntityCollections } from "../../../../src/spec/validate-inputs.ts";
import type { OrderedJsonValueV1 } from "../../../../src/spec/schema-types.ts";
import { GID_MASK, type TmjMap, type TmjTileLayer } from "../../../../src/tmj.ts";
import { WORLD_TILE_PX } from "../../../../src/tile-size.ts";
import {
  assertExitsResolve,
  lintTmj,
  roundTripErrors,
  spawnOnExitErrors,
  validateWam,
} from "../../../../src/validate.ts";
import { buildWam, type WamArea, type WamFile } from "../../../../src/wam.ts";

export const FIXTURE_ROOT = dirname(fileURLToPath(import.meta.url));
export const INPUT_ROOT = join(FIXTURE_ROOT, "inputs");

export const FIXTURE_MODULES: ExternalModuleSnapshotV1[] = [
  {
    schemaVersion: "external-module@1",
    moduleId: "11111111-1111-4111-8111-111111111111",
    eventId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    name: "Wave 1: The Listening Station",
    description: "Static answers back.",
    wave: 1,
    capacity: 8,
    waRoomSlug: "maps/modules/wave1-listening-station.wam",
    moduleLaunchUrl: null,
  },
  {
    schemaVersion: "external-module@1",
    moduleId: "22222222-2222-4222-8222-222222222222",
    eventId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    name: "Wave 2: Grave Silence",
    description: null,
    wave: 2,
    capacity: 6,
    waRoomSlug: "maps/modules/wave2-grave-silence.wam",
    moduleLaunchUrl: null,
  },
];

/** Every pack an authored interior registers, in order; the module rooms are the same. */
export const LOBBY_PACK_ORDER = [
  "lpct-bricks",
  "lpct-floors",
  "lpct-walls",
  "lpct-deco-med",
  "props-trees",
  "props-doors",
  "props-windows",
  "props-containers",
  "props-cars",
  "props-beach-desert",
  "props-rocks",
  "props-signposts",
  "props-authored-colonial",
  "props-authored-domestic-furnishings",
  "props-authored-drawn-ruins",
  "props-authored-drawn-home",
  "props-authored-drawn-home-worn",
  "props-authored-drawn-rooms",
  "props-authored-drawn-shelter",
  "props-authored-lpcu-domestic",
  "props-authored-revised-seats-lights",
  "props-authored-revised-work-yards",
  "props-authored-victorian-accessories",
  "props-authored-victorian-mansion",
  "props-authored-victorian-tenement",
  "props-reviewed-city-inside",
  "props-reviewed-city-outside",
  "props-reviewed-conifers",
  "props-reviewed-home-objects",
  "props-reviewed-interior",
  "props-reviewed-medieval",
  "props-reviewed-modern-sign-poles",
  "props-reviewed-modern-tires",
  "props-reviewed-modern-traffic-cones",
  "props-reviewed-modern-trash-bins",
  "props-reviewed-plants-wood",
  "props-reviewed-ruins",
  "synthetic-test",
] as const;

const FIXTURE_PLAY_BASE_URL = "https://play.two-module-fixture.invalid";
const FIXTURE_MAPS_BASE_URL = "https://maps.two-module-fixture.invalid";
const FIXTURE_VIEWER_URL = `${FIXTURE_PLAY_BASE_URL}/characters`;
const FIXTURE_ENTITY_COLLECTIONS = currentEntityCollections(
  FIXTURE_PLAY_BASE_URL,
  FIXTURE_MAPS_BASE_URL,
);
const SCRIPT_GENERATOR_ID = "legacy.module-lobby-door-script-v1";
/** The fixture has no town, so its lobby leads back into itself. */
const FIXTURE_TOWN_URL = "./module-lobby.wam";
const FIXTURE_HARNESS_ID = "two-module-compatibility-harness-v1";
const SYNTHETIC_ATLAS_GENERATOR_ID = "two-module-project-owned-sparse-atlas-v1";
const CREDIT_PROXY_GENERATOR_ID = "two-module-catalog-credit-proxy-v1";
const RUNTIME_TARGET_TYPES = new Set([
  "exit",
  "jitsiRoomProperty",
  "openWebsite",
  "speakerMegaphone",
  "listenerMegaphone",
]);

const DEPENDENCY_CATALOG_FOLDER_EXTRAS: Record<string, string[]> = {
  "lpcw-doors": ["lpc-windows-doors"],
  "lpcu-props": ["lpc-revised-upstream"],
  "props-trees": ["lpc-trees"],
  "props-doors": ["lpc-windows-doors"],
  "props-windows": ["lpc-windows-doors"],
  "props-containers": ["lpc-containers"],
  "props-cars": ["minzinn-vehicles"],
  "props-beach-desert": ["lpc-beach-desert"],
  "props-rocks": ["lpc-rocks"],
  "props-signposts": ["lpc-signposts-graves"],
};
const EXPLICIT_PIPELINE_DEPENDENCIES = [
  {
    id: "pipeline.character-undead-marker-preprocessing",
    folder: "undead lpc pack",
    outputMode: "preprocessed-into-character-woka-source",
  },
  {
    id: "pipeline.character-woka",
    folder: "universal-lpc-generator",
    outputMode: "excluded-from-map-runtime-writer",
  },
] as const;

function assertExplicitPipelineDependencies(): void {
  const ids = EXPLICIT_PIPELINE_DEPENDENCIES.map((entry) => entry.id);
  const folders = EXPLICIT_PIPELINE_DEPENDENCIES.map((entry) => entry.folder);
  const outputModes = EXPLICIT_PIPELINE_DEPENDENCIES.map((entry) => entry.outputMode);
  if (
    new Set(ids).size !== ids.length ||
    new Set(folders).size !== folders.length ||
    new Set(outputModes).size !== outputModes.length
  ) {
    throw new Error(
      "explicit pipeline dependencies require unique IDs, catalog folders, and output modes",
    );
  }
  const expectedCharacterFolders = [...CHARACTER_SOURCE_FOLDERS].sort(compareUtf8);
  const declaredCharacterFolders = [...folders].sort(compareUtf8);
  if (
    expectedCharacterFolders.length !== declaredCharacterFolders.length ||
    expectedCharacterFolders.some((folder, index) => folder !== declaredCharacterFolders[index])
  ) {
    throw new Error(
      `explicit character pipeline dependencies differ: expected ${JSON.stringify(
        expectedCharacterFolders,
      )}, received ${JSON.stringify(declaredCharacterFolders)}`,
    );
  }
}

function dependencyCatalogFolders(packName: string): string[] {
  if (packName === "synthetic-test") return [];
  const pack = SHIPPED_PACKS.find((entry) => entry.pack.name === packName);
  if (!pack) throw new Error(`unknown shipped dependency pack ${packName}`);
  const primary = folderForSourcePath(pack.source.image);
  if (!primary) throw new Error(`shipped dependency ${packName} has no assets/<folder> identity`);
  return closeCatalogFolders([primary, ...(DEPENDENCY_CATALOG_FOLDER_EXTRAS[packName] ?? [])]);
}

/**
 * Resolve the transitive physical notice authority for a catalog selection.
 * This is deliberately driven by creditFilesForEntry rather than the legacy
 * owner-folder assumption: composed records can point at notices in another
 * cataloged folder, and those source-folder records provide the proxy metadata.
 */
function closeCatalogFolders(seedFolders: readonly string[]): string[] {
  const folders = new Set(seedFolders);
  const pending = [...folders];
  for (let index = 0; index < pending.length; index++) {
    const folder = pending[index]!;
    const entry = selectedCatalogRecord(folder);
    for (const ref of creditFilesForEntry(entry)) {
      if (folders.has(ref.folder)) continue;
      selectedCatalogRecord(ref.folder);
      folders.add(ref.folder);
      pending.push(ref.folder);
    }
  }
  return [...folders].sort(compareUtf8);
}

function allDependencyCatalogFolders(): string[] {
  return closeCatalogFolders([
    ...SHIPPED_PACKS.flatMap((entry) => dependencyCatalogFolders(entry.pack.name)),
    ...EXPLICIT_PIPELINE_DEPENDENCIES.map((entry) => entry.folder),
  ]);
}

function assetCatalogSelectionId(folder: string): string {
  if (/^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$/.test(folder)) return folder;
  const id = folder
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!/^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$/.test(id)) {
    throw new Error(`catalog folder ${JSON.stringify(folder)} has no safe semantic selection ID`);
  }
  return id;
}

function assetCatalogSelectionIds(folders: readonly string[]): string[] {
  const ids = folders.map(assetCatalogSelectionId);
  if (new Set(ids).size !== ids.length) {
    throw new Error(
      `catalog folder semantic selection IDs collide: ${JSON.stringify(
        folders.map((folder, index) => ({ folder, id: ids[index] })),
      )}`,
    );
  }
  return ids.sort(compareUtf8);
}

function currentFixtureRuntimeToolchain() {
  if (process.platform !== "linux") {
    throw new Error("V5b runtime-toolchain capture requires Linux or the release container");
  }
  const zlibVersion = process.versions.zlib;
  if (!zlibVersion) throw new Error("V5b requires Node to report process.versions.zlib");
  return {
    platform: process.platform,
    architecture: process.arch,
    nodeVersion: process.version,
    zlibVersion,
    pngEncoder: "pngjs-sync-write-lockfile-pinned",
  };
}

export interface ArtifactDigest {
  path: string;
  role:
    | "tmj"
    | "wam"
    | "tileset"
    | "script"
    | "attribution"
    | "input-snapshot"
    | "validation-report"
    | "metadata";
  sha256: string;
  byteLength: number;
}

export interface CollisionMaskOracle {
  schemaVersion: "collision-mask-oracle@1";
  roomId: "room.lobby.module-lobby";
  width: number;
  height: number;
  blockedSpans: { y: number; xStart: number; xEnd: number }[];
  maskSha256: string;
}

export interface RuntimeSourceManifest {
  schemaVersion: "runtime-source-manifest@2";
  processedAtlasSources: {
    packName: string;
    productionSourcePath: string;
    fixtureSubstitute: {
      kind: "project-owned-deterministic-synthetic-png";
      generatorId: typeof SYNTHETIC_ATLAS_GENERATOR_ID;
      geometry: {
        tileSize: number;
        columns: number;
        rows: number;
        margin: number;
        spacing: number;
        width: number;
        height: number;
      };
    };
    sha256: string;
    byteLength: number;
  }[];
  creditSources: {
    folder: string;
    productionSourcePath: string;
    targetPath: string;
    fixtureSubstitute: {
      kind: "catalog-metadata-credit-proxy";
      generatorId: typeof CREDIT_PROXY_GENERATOR_ID;
      catalogMetadata: {
        title: string;
        vendor: string;
        originUrls: string[];
        licenses: string[];
        electedLicense: string;
        licenseEvidence: string;
        authors: string[];
      };
      catalogMetadataSha256: string;
    };
    sha256: string;
    byteLength: number;
  }[];
}

interface VerifiedRuntimeSourceSnapshot {
  processedAtlasBytes: ReadonlyMap<string, Buffer>;
  creditSourceBytes: ReadonlyMap<string, Buffer>;
}

interface FixtureInputSnapshot {
  files: ReadonlyMap<string, Buffer>;
}

export interface CapturedAssetCatalog {
  schemaVersion: "asset-catalog-fixture@1";
  records: PackCatalogEntry[];
}

interface BuiltRoom extends RoomOut {
  tmj: TmjMap;
  wam: WamFile;
}

interface ValidationCheck {
  id: string;
  checkId: string;
  stage: "input" | "semantic" | "lowering" | "tmj" | "wam" | "world" | "artifact";
  severity: "error" | "warning" | "info";
  status: "pass" | "fail" | "exempt";
  scopeId: string;
  entityId: string | null;
  location: { roomId: string | null; x: number | null; y: number | null; path: string | null };
  message: string;
  evidence: unknown;
  exemptionId: string | null;
}

interface DependencyRecord {
  id: string;
  kind: "asset-pack" | "pipeline-asset" | "generated-script";
  version: string;
  outputMode?: string;
  contentSha256: string;
  catalogEntryIds: string[];
  sourceInputKind:
    | "deterministic-fixture-atlas"
    | "project-owned-generated-atlas"
    | "captured-catalog-pipeline"
    | "project-source";
  sourceInputSha256: string[];
  emittedArtifactPaths: string[];
  electedLicenseIds: string[];
  attributionPaths: string[];
  registeredPackName: string;
  catalogRecords: ReturnType<typeof catalogRecordForManifest>[];
}

export interface FixtureExecution {
  artifactDigests: Record<string, unknown>;
  artifactDigestsBytes: string;
  validationReport: Record<string, unknown>;
  validationReportBytes: string;
  buildManifest: Record<string, unknown>;
  buildManifestBytes: string;
}

export async function serializeFixtureJson(value: unknown): Promise<string> {
  return format(JSON.stringify(value), { parser: "json", printWidth: 100 });
}

function digestBytes(
  path: string,
  bytes: Uint8Array,
  role: ArtifactDigest["role"],
): ArtifactDigest {
  return {
    path,
    role,
    sha256: sha256Hex(bytes),
    byteLength: bytes.byteLength,
  };
}

function digestFile(root: string, path: string, role: ArtifactDigest["role"]): ArtifactDigest {
  return digestBytes(path, readFileSync(join(root, ...path.split("/"))), role);
}

function artifactRef(path: string) {
  const bytes = readConfinedRegularFile(
    REPO_ROOT,
    `${repoRelativePath(FIXTURE_ROOT)}/${path}`,
    `fixture artifact ${path}`,
  );
  return { path, sha256: sha256Hex(bytes), byteLength: bytes.byteLength };
}

function repoRelativePath(path: string): string {
  return relative(REPO_ROOT, path).split(sep).join("/");
}

function safeRelativeSegments(path: string, label: string): string[] {
  const segments = path.split("/");
  if (
    path.length === 0 ||
    posix.isAbsolute(path) ||
    path.includes("\\") ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new Error(`${label} must be a safe relative path: ${JSON.stringify(path)}`);
  }
  return segments;
}

function assertConfinedDirectory(root: string, path: string, label: string): string {
  if (lstatSync(root).isSymbolicLink()) {
    throw new Error(`${label} root must not be a symbolic link: ${root}`);
  }
  const realRoot = realpathSync(root);
  const segments = safeRelativeSegments(path, label);
  let cursor = realRoot;
  for (const segment of segments) {
    cursor = join(cursor, segment);
    const stats = lstatSync(cursor);
    if (stats.isSymbolicLink()) {
      throw new Error(`${label} contains symbolic-link segment ${segment}`);
    }
    if (!stats.isDirectory()) {
      throw new Error(`${label} segment ${segment} must be a directory`);
    }
  }
  return cursor;
}

/**
 * Read one regular file from a lexical root without following symlinks. The
 * descriptor is opened with O_NOFOLLOW, checked with fstat, resolved through
 * /proc/self/fd to prove real-root confinement, and then read exactly once.
 */
export function readConfinedRegularFile(root: string, path: string, label = "file"): Buffer {
  if (process.platform !== "linux") {
    throw new Error(
      `${label} immutable descriptor capture requires Linux ` +
        `(O_NOFOLLOW and /proc/self/fd); run V5b on Linux or in the release container`,
    );
  }
  if (lstatSync(root).isSymbolicLink()) {
    throw new Error(`${label} root must not be a symbolic link: ${root}`);
  }
  const realRoot = realpathSync(root);
  const segments = safeRelativeSegments(path, label);
  let cursor = realRoot;
  for (const [index, segment] of segments.entries()) {
    cursor = join(cursor, segment);
    const stats = lstatSync(cursor);
    if (stats.isSymbolicLink()) {
      throw new Error(`${label} contains symbolic-link segment ${segment}`);
    }
    if (index < segments.length - 1 && !stats.isDirectory()) {
      throw new Error(`${label} intermediate segment ${segment} must be a directory`);
    }
  }

  const fd = openSync(cursor, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${label} must resolve to a regular file`);
    const openedPath = realpathSync(`/proc/self/fd/${fd}`);
    if (openedPath !== cursor || !openedPath.startsWith(`${realRoot}${sep}`)) {
      throw new Error(`${label} descriptor resolves outside its exact confined path`);
    }
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function assertSafeSourcePath(path: string, prefix: "assets/" | "credits/", label: string): void {
  safeRelativeSegments(path, label);
  if (!path.startsWith(prefix)) {
    throw new Error(`${label} must be a safe ${prefix} relative path: ${JSON.stringify(path)}`);
  }
}

function atlasSourceIdentity(packName: string, path: string): string {
  return `${packName}\u0000${path}`;
}

type ShippedPackEntry = (typeof SHIPPED_PACKS)[number];
type CreditCatalogEntry = PackCatalogEntry;

function atlasSourceGeometry(entry: ShippedPackEntry) {
  const source = entry.source;
  return {
    tileSize: source.tileSize,
    columns: source.columns,
    rows: source.rows,
    margin: source.margin,
    spacing: source.spacing,
    width:
      source.margin * 2 + source.columns * source.tileSize + (source.columns - 1) * source.spacing,
    height: source.margin * 2 + source.rows * source.tileSize + (source.rows - 1) * source.spacing,
  };
}

function syntheticAtlasDescriptor(entry: ShippedPackEntry) {
  return {
    kind: "project-owned-deterministic-synthetic-png" as const,
    generatorId: SYNTHETIC_ATLAS_GENERATOR_ID as typeof SYNTHETIC_ATLAS_GENERATOR_ID,
    geometry: atlasSourceGeometry(entry),
  };
}

/**
 * A sparse, low-entropy, project-owned image that exercises every declared
 * source tile without reproducing or reading production artwork.
 */
function syntheticAtlasBytes(entry: ShippedPackEntry): Buffer {
  const productionSourcePath = repoRelativePath(entry.source.image);
  const descriptor = syntheticAtlasDescriptor(entry);
  const seed = Buffer.from(
    sha256Hex(
      Buffer.from(
        canonicalJsonString({
          generatorId: SYNTHETIC_ATLAS_GENERATOR_ID,
          packName: entry.pack.name,
          productionSourcePath,
          geometry: descriptor.geometry,
        }),
        "utf8",
      ),
    ),
    "hex",
  );
  const png = new PNG({ width: descriptor.geometry.width, height: descriptor.geometry.height });
  const setPixel = (x: number, y: number, offset: number, tileIndex: number) => {
    const index = (y * png.width + x) << 2;
    png.data[index] = (seed[(offset + 0) % seed.length]! + tileIndex * 17) & 0xff;
    png.data[index + 1] = (seed[(offset + 11) % seed.length]! + tileIndex * 29) & 0xff;
    png.data[index + 2] = (seed[(offset + 23) % seed.length]! + tileIndex * 43) & 0xff;
    png.data[index + 3] = 0xff;
  };
  for (let row = 0; row < entry.source.rows; row++) {
    for (let column = 0; column < entry.source.columns; column++) {
      const tileIndex = row * entry.source.columns + column;
      const x = entry.source.margin + column * (entry.source.tileSize + entry.source.spacing);
      const y = entry.source.margin + row * (entry.source.tileSize + entry.source.spacing);
      setPixel(x, y, tileIndex, tileIndex);
      setPixel(x + 1, y, tileIndex + 7, tileIndex);
      setPixel(x, y + 1, tileIndex + 19, tileIndex);
    }
  }
  return PNG.sync.write(png);
}

function capturedCreditMetadata(entry: CreditCatalogEntry) {
  if (!entry.electedLicense) {
    throw new Error(`credit proxy source ${entry.folder} has no elected license`);
  }
  return {
    title: entry.title,
    vendor: entry.vendor,
    originUrls: [...entry.originUrls],
    licenses: [...entry.license],
    electedLicense: entry.electedLicense,
    licenseEvidence: entry.licenseEvidence,
    authors: [...entry.authors],
  };
}

function creditProxyDescriptor(entry: CreditCatalogEntry) {
  const catalogMetadata = capturedCreditMetadata(entry);
  return {
    kind: "catalog-metadata-credit-proxy" as const,
    generatorId: CREDIT_PROXY_GENERATOR_ID as typeof CREDIT_PROXY_GENERATOR_ID,
    catalogMetadata,
    catalogMetadataSha256: canonicalJsonSha256(
      "dystopia/two-module-credit-proxy-metadata/v1",
      catalogMetadata,
    ),
  };
}

function creditProxyBytes(entry: RuntimeSourceManifest["creditSources"][number]): Buffer {
  return Buffer.from(
    `${canonicalJsonString({
      schemaVersion: "two-module-credit-proxy@1",
      notice:
        "Project-owned generated compatibility fixture proxy; not production credit-file text.",
      generatorId: CREDIT_PROXY_GENERATOR_ID,
      folder: entry.folder,
      productionSourcePath: entry.productionSourcePath,
      targetPath: entry.targetPath,
      catalogMetadata: entry.fixtureSubstitute.catalogMetadata,
    })}\n`,
    "utf8",
  );
}

/**
 * Capture every production consumer identity while substituting deterministic,
 * project-owned fixture bytes. No file below assets/ is opened here.
 */
export function createRuntimeSourceManifest(): RuntimeSourceManifest {
  const processedAtlasSources = SHIPPED_PACKS.map((entry) => {
    const productionSourcePath = repoRelativePath(entry.source.image);
    const bytes = syntheticAtlasBytes(entry);
    return {
      packName: entry.pack.name,
      productionSourcePath,
      fixtureSubstitute: syntheticAtlasDescriptor(entry),
      sha256: sha256Hex(bytes),
      byteLength: bytes.byteLength,
    };
  }).sort(
    (left, right) =>
      compareUtf8(left.packName, right.packName) ||
      compareUtf8(left.productionSourcePath, right.productionSourcePath),
  );
  const catalogRecords = allDependencyCatalogFolders().map(selectedCatalogRecord);
  const creditSources = shippedCreditFiles(catalogRecords).map((creditFile) => {
    const physicalSourceRecord = selectedCatalogRecord(creditFile.folder);
    const candidate: RuntimeSourceManifest["creditSources"][number] = {
      folder: creditFile.folder,
      productionSourcePath: creditFile.sourcePath,
      targetPath: creditFile.targetPath,
      fixtureSubstitute: creditProxyDescriptor(physicalSourceRecord),
      sha256: "",
      byteLength: 0,
    };
    assertSafeSourcePath(candidate.productionSourcePath, "assets/", "runtime credit source");
    assertSafeSourcePath(candidate.targetPath, "credits/", "runtime credit target");
    const bytes = creditProxyBytes(candidate);
    candidate.sha256 = sha256Hex(bytes);
    candidate.byteLength = bytes.byteLength;
    return candidate;
  });
  return {
    schemaVersion: "runtime-source-manifest@2",
    processedAtlasSources,
    creditSources,
  };
}

function assertRuntimeSourceEntry(
  value: unknown,
  kind: "processed atlas" | "credit",
  index: number,
): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`runtime source manifest ${kind} entry ${index} must be an object`);
  }
  const entry = value as Record<string, unknown>;
  if (
    typeof entry.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(entry.sha256) ||
    !Number.isSafeInteger(entry.byteLength) ||
    (entry.byteLength as number) < 0
  ) {
    throw new Error(`runtime source manifest ${kind} entry ${index} has invalid digest evidence`);
  }
}

function assertExactOrderedKeys(kind: string, actual: string[], expected: string[]): void {
  if (
    actual.length !== expected.length ||
    actual.some((value, index) => value !== expected[index])
  ) {
    throw new Error(
      `runtime source manifest ${kind} set is incomplete, unexpected, or out of order; ` +
        `expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`,
    );
  }
}

/**
 * Prove completeness against the exact current production consumers before
 * checking bytes. Set equality prevents an attacker from making a manifest
 * self-consistent by simply omitting a source that production still reads.
 */
function assertRuntimeSourceManifestIdentities(
  manifest: RuntimeSourceManifest,
  catalog: CapturedAssetCatalog,
): void {
  if (manifest?.schemaVersion !== "runtime-source-manifest@2") {
    throw new Error("runtime source manifest has an unsupported schemaVersion");
  }
  if (!Array.isArray(manifest.processedAtlasSources) || !Array.isArray(manifest.creditSources)) {
    throw new Error("runtime source manifest source collections must be arrays");
  }

  const expectedAtlasKeys = SHIPPED_PACKS.map((entry) => {
    const path = repoRelativePath(entry.source.image);
    assertSafeSourcePath(path, "assets/", `atlas ${entry.pack.name}`);
    return atlasSourceIdentity(entry.pack.name, path);
  }).sort(compareUtf8);
  const actualAtlasKeys = manifest.processedAtlasSources.map((entry, index) => {
    assertRuntimeSourceEntry(entry, "processed atlas", index);
    if (typeof entry.packName !== "string" || typeof entry.productionSourcePath !== "string") {
      throw new Error(
        `runtime source manifest processed atlas entry ${index} has invalid identity`,
      );
    }
    assertSafeSourcePath(entry.productionSourcePath, "assets/", `atlas ${entry.packName}`);
    return atlasSourceIdentity(entry.packName, entry.productionSourcePath);
  });
  assertExactOrderedKeys("processed atlas", actualAtlasKeys, expectedAtlasKeys);
  const expectedAtlasDescriptors = new Map(
    SHIPPED_PACKS.map((entry) => [
      atlasSourceIdentity(entry.pack.name, repoRelativePath(entry.source.image)),
      syntheticAtlasDescriptor(entry),
    ]),
  );
  for (const entry of manifest.processedAtlasSources) {
    const expected = expectedAtlasDescriptors.get(
      atlasSourceIdentity(entry.packName, entry.productionSourcePath),
    );
    if (
      !expected ||
      canonicalJsonString(entry.fixtureSubstitute) !== canonicalJsonString(expected)
    ) {
      throw new Error(`runtime source manifest atlas substitute differs for ${entry.packName}`);
    }
  }

  const expectedCreditEntries = shippedCreditFiles(catalog.records).map((creditFile) => ({
    key: `${creditFile.folder}\u0000${creditFile.sourcePath}` + `\u0000${creditFile.targetPath}`,
    descriptor: creditProxyDescriptor(capturedCatalogRecord(catalog, creditFile.folder)),
  }));
  const expectedCreditKeys = expectedCreditEntries.map((entry) => entry.key);
  const actualCreditKeys = manifest.creditSources.map((entry, index) => {
    assertRuntimeSourceEntry(entry, "credit", index);
    if (
      typeof entry.folder !== "string" ||
      typeof entry.productionSourcePath !== "string" ||
      typeof entry.targetPath !== "string"
    ) {
      throw new Error(`runtime source manifest credit entry ${index} has invalid identity`);
    }
    assertSafeSourcePath(entry.productionSourcePath, "assets/", `credit ${entry.folder}`);
    assertSafeSourcePath(entry.targetPath, "credits/", `credit ${entry.folder} target`);
    return `${entry.folder}\u0000${entry.productionSourcePath}\u0000${entry.targetPath}`;
  });
  assertExactOrderedKeys("credit source", actualCreditKeys, expectedCreditKeys);
  const expectedCreditDescriptors = new Map(
    expectedCreditEntries.map((entry) => [entry.key, entry.descriptor]),
  );
  for (const entry of manifest.creditSources) {
    const key = `${entry.folder}\u0000${entry.productionSourcePath}\u0000${entry.targetPath}`;
    const expected = expectedCreditDescriptors.get(key);
    if (
      !expected ||
      canonicalJsonString(entry.fixtureSubstitute) !== canonicalJsonString(expected)
    ) {
      throw new Error(`runtime source manifest credit substitute differs for ${entry.targetPath}`);
    }
  }
}

function captureVerifiedRuntimeSourceSnapshot(
  manifest: RuntimeSourceManifest,
  catalog: CapturedAssetCatalog,
): VerifiedRuntimeSourceSnapshot {
  assertRuntimeSourceManifestIdentities(manifest, catalog);
  const processedAtlasBytes = new Map<string, Buffer>();
  const creditSourceBytes = new Map<string, Buffer>();
  for (const entry of manifest.processedAtlasSources) {
    const source = SHIPPED_PACKS.find(
      (candidate) =>
        candidate.pack.name === entry.packName &&
        repoRelativePath(candidate.source.image) === entry.productionSourcePath,
    );
    if (!source)
      throw new Error(`runtime source manifest atlas source vanished: ${entry.packName}`);
    const bytes = syntheticAtlasBytes(source);
    if (bytes.byteLength !== entry.byteLength) {
      throw new Error(
        `runtime source manifest atlas byte length mismatch for ${entry.packName}: ` +
          `expected ${entry.byteLength}, read ${bytes.byteLength}`,
      );
    }
    const actualSha256 = sha256Hex(bytes);
    if (actualSha256 !== entry.sha256) {
      throw new Error(
        `runtime source manifest atlas digest mismatch for ${entry.packName}: ` +
          `expected ${entry.sha256}, read ${actualSha256}`,
      );
    }
    processedAtlasBytes.set(atlasSourceIdentity(entry.packName, entry.productionSourcePath), bytes);
  }
  for (const entry of manifest.creditSources) {
    const bytes = creditProxyBytes(entry);
    if (bytes.byteLength !== entry.byteLength) {
      throw new Error(
        `runtime source manifest credit byte length mismatch for ${entry.targetPath}: ` +
          `expected ${entry.byteLength}, read ${bytes.byteLength}`,
      );
    }
    const actualSha256 = sha256Hex(bytes);
    if (actualSha256 !== entry.sha256) {
      throw new Error(
        `runtime source manifest credit digest mismatch for ${entry.targetPath}: ` +
          `expected ${entry.sha256}, read ${actualSha256}`,
      );
    }
    creditSourceBytes.set(entry.productionSourcePath, bytes);
  }
  return { processedAtlasBytes, creditSourceBytes };
}

/** Verify every consumer identity and regenerate/check each bounded substitute. */
export function verifyRuntimeSourceManifest(
  manifest: RuntimeSourceManifest,
  catalog: CapturedAssetCatalog,
): void {
  captureVerifiedRuntimeSourceSnapshot(manifest, catalog);
}

function recursiveFiles(root: string, prefix = ""): string[] {
  const current = join(root, ...prefix.split("/").filter(Boolean));
  const paths: string[] = [];
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) paths.push(...recursiveFiles(root, path));
    else if (entry.isFile()) paths.push(path);
    else throw new Error(`fixture inventory rejects non-file path ${path}`);
  }
  return paths.sort(compareUtf8);
}

function captureFixtureInputSnapshot(): FixtureInputSnapshot {
  const files = new Map<string, Buffer>();
  const inputRootPath = repoRelativePath(INPUT_ROOT);
  assertConfinedDirectory(REPO_ROOT, inputRootPath, "fixture input root");
  const inventory = recursiveFiles(INPUT_ROOT);
  for (const relativePath of inventory) {
    const path = `inputs/${relativePath}`;
    files.set(
      path,
      readConfinedRegularFile(
        REPO_ROOT,
        `${inputRootPath}/${relativePath}`,
        `fixture input ${path}`,
      ),
    );
  }
  assertConfinedDirectory(REPO_ROOT, inputRootPath, "fixture input root");
  const finalInventory = recursiveFiles(INPUT_ROOT);
  if (
    inventory.length !== finalInventory.length ||
    inventory.some((path, index) => path !== finalInventory[index])
  ) {
    throw new Error("fixture input inventory changed while capturing its immutable snapshot");
  }
  return { files };
}

function fixtureInputBytes(snapshot: FixtureInputSnapshot, path: string): Buffer {
  const bytes = snapshot.files.get(path);
  if (!bytes) throw new Error(`immutable fixture input snapshot is missing ${path}`);
  return bytes;
}

function fixtureInputJson<T>(snapshot: FixtureInputSnapshot, path: string): T {
  return JSON.parse(fixtureInputBytes(snapshot, path).toString("utf8")) as T;
}

function verifySourceFileRefs(
  refs: readonly { path: string; sha256: string; byteLength: number }[],
  label: string,
): void {
  for (const ref of refs) {
    const bytes = readConfinedRegularFile(REPO_ROOT, ref.path, `${label} ${ref.path}`);
    if (bytes.byteLength !== ref.byteLength || sha256Hex(bytes) !== ref.sha256) {
      throw new Error(`${label} source identity mismatch for ${ref.path}`);
    }
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, await serializeFixtureJson(value));
}

function sourceFileRef(path: string) {
  const bytes = readConfinedRegularFile(REPO_ROOT, path, `source file ${path}`);
  return { path, sha256: sha256Hex(bytes), byteLength: bytes.byteLength };
}

function selectedCatalogRecord(folder: string) {
  const entry = PACK_CATALOG.find((candidate) => candidate.folder === folder);
  if (!entry) throw new Error(`missing catalog record for ${folder}`);
  return entry;
}

function capturedCatalogRecord(catalog: CapturedAssetCatalog, folder: string): PackCatalogEntry {
  const matches = catalog.records.filter((entry) => entry.folder === folder);
  if (matches.length !== 1) {
    throw new Error(`captured asset catalog must contain exactly one ${folder} record`);
  }
  return matches[0]!;
}

function assertCapturedAssetCatalog(input: BuildInputsV1, catalog: CapturedAssetCatalog): void {
  if (catalog.schemaVersion !== "asset-catalog-fixture@1") {
    throw new Error("captured asset catalog has an unsupported schemaVersion");
  }
  const expectedFolders = allDependencyCatalogFolders();
  const expectedSelectionIds = assetCatalogSelectionIds(expectedFolders);
  const declaredSelectionIds = input.catalogs.assetCatalog.selectedEntryIds;
  const actualFolders = catalog.records.map((entry) => entry.folder);
  assertExactOrderedKeys(
    "captured asset catalog declaration",
    declaredSelectionIds,
    expectedSelectionIds,
  );
  assertExactOrderedKeys("captured asset catalog records", actualFolders, expectedFolders);
}

/** Refresh immutable source snapshots consumed by build-inputs.json. */
export async function writeFixtureInputs(): Promise<void> {
  // What the room registry once answered is an input like any other, but nothing here makes it.
  const compatibility = join(INPUT_ROOT, "compatibility");
  const recorded = [
    "registry.json",
    "api-world-registry-oracle.json",
    ...readdirSync(join(compatibility, "same-world")).map((file) => `same-world/${file}`),
  ].map((file) => ({ file, bytes: readFileSync(join(compatibility, file)) }));
  rmSync(INPUT_ROOT, { recursive: true, force: true });
  mkdirSync(join(compatibility, "same-world"), { recursive: true });
  for (const { file, bytes } of recorded) writeFileSync(join(compatibility, file), bytes);
  const runtimeSourceManifest = createRuntimeSourceManifest();
  await writeJson(join(INPUT_ROOT, "runtime-source-manifest.json"), runtimeSourceManifest);

  const selectedFolders = allDependencyCatalogFolders();
  await writeJson(join(INPUT_ROOT, "asset-catalog.json"), {
    schemaVersion: "asset-catalog-fixture@1",
    records: selectedFolders.map(selectedCatalogRecord),
  });

  await writeJson(join(INPUT_ROOT, "material-bindings.json"), {
    schemaVersion: "material-bindings-fixture@1",
    packs: [PACK_LPCR_TERRAIN, PACK_LPCT_BRICKS, PACK_LPCT_FLOORS]
      .map((entry) => {
        const productionSourcePath = repoRelativePath(entry.source.image);
        const fixtureSource = runtimeSourceManifest.processedAtlasSources.find(
          (source) =>
            source.packName === entry.pack.name &&
            source.productionSourcePath === productionSourcePath,
        );
        if (!fixtureSource) {
          throw new Error(`material binding ${entry.pack.name} has no fixture substitute`);
        }
        return {
          id: entry.pack.name,
          pack: entry.pack,
          source: {
            ...entry.source,
            image: productionSourcePath,
            imageRole: "production-consumer-identity-only",
            fixtureSubstitute: {
              ...fixtureSource.fixtureSubstitute,
              sha256: fixtureSource.sha256,
              byteLength: fixtureSource.byteLength,
            },
          },
        };
      })
      .sort((left, right) => compareUtf8(left.id, right.id)),
  });

  const spritePrefabs = {
    "props/cast-iron-stove": PROPS.CAST_IRON_STOVE,
    "props/door-rustic-brown": PROPS.DOOR_RUSTIC_BROWN,
    "props/iron-wall-lantern-lit": PROPS.IRON_WALL_LANTERN_LIT,
    "props/plank-chair-n": PROPS.PLANK_CHAIR_N,
    "props/plank-chair-s": PROPS.PLANK_CHAIR_S,
    "props/sofa-brown-n": PROPS.SOFA_BROWN_N,
    "props/sofa-brown-s": PROPS.SOFA_BROWN_S,
    "props/window-boarded": PROPS.WINDOW_BOARDED,
    "props/wood-bench": PROPS.WOOD_BENCH,
    "props/wood-bench-down": PROPS.WOOD_BENCH_DOWN,
  };
  await writeJson(join(INPUT_ROOT, "sprite-prefabs.json"), {
    schemaVersion: "sprite-prefabs-fixture@1",
    prefabs: Object.entries(spritePrefabs)
      .map(([id, prefab]) => ({ id, prefab }))
      .sort((left, right) => compareUtf8(left.id, right.id)),
  });

  await writeJson(join(INPUT_ROOT, "structural-prefabs.json"), {
    schemaVersion: "structural-prefabs-fixture@1",
    prefabs: [
      {
        id: "legacy.module-lobby",
        implementation: "packages/wa-maps/src/rooms/module-lobby.ts#buildModuleLobby",
        widthRule: "2 + max(6, moduleCount) * 3",
        heightTiles: 13,
        registeredPackOrder: LOBBY_PACK_ORDER,
        script: {
          path: "lobby/module-lobby.js",
          generator: SCRIPT_GENERATOR_ID,
        },
        sourceFiles: [
          sourceFileRef("packages/wa-maps/src/rooms/module-lobby.ts"),
          sourceFileRef("packages/wa-maps/src/rooms/furnish.ts"),
          sourceFileRef("packages/wa-maps/src/plan/compile-room.ts"),
          sourceFileRef("packages/wa-maps/client/lobby-script.ts"),
        ],
      },
      {
        id: "legacy.module-antechamber",
        implementation: "packages/wa-maps/src/rooms/antechamber.ts#buildAntechamber",
        widthTiles: 17,
        heightTiles: 14,
        registeredPackOrder: LOBBY_PACK_ORDER,
        sourceFiles: [
          sourceFileRef("packages/wa-maps/src/rooms/antechamber.ts"),
          sourceFileRef("packages/wa-maps/src/rooms/furnish.ts"),
          sourceFileRef("packages/wa-maps/src/plan/compile-room.ts"),
        ],
      },
    ].sort((left, right) => compareUtf8(left.id, right.id)),
  });

  await writeJson(join(INPUT_ROOT, "modules.json"), {
    schemaVersion: "external-module-fixture@1",
    modules: FIXTURE_MODULES,
  });
  const collisionLobby = buildModuleLobby(
    FIXTURE_MODULES.map((module) => ({
      name: module.name,
      description: module.description,
      slug: module.waRoomSlug,
    })),
    {
      townUrl: FIXTURE_TOWN_URL,
      entityCollections: FIXTURE_ENTITY_COLLECTIONS,
    },
  );
  await writeJson(
    join(INPUT_ROOT, "compatibility/module-lobby-collision.json"),
    collisionOracleFromMap(collisionLobby.tmj),
  );
  await writeJson(
    join(INPUT_ROOT, "master-palette.json"),
    JSON.parse(
      readFileSync(join(REPO_ROOT, "packages/wa-maps/palette/master-palette.json"), "utf8"),
    ),
  );
  await writeJson(
    join(INPUT_ROOT, "liberated-lut.json"),
    JSON.parse(
      readFileSync(join(REPO_ROOT, "packages/wa-maps/palette/liberated-lut.json"), "utf8"),
    ),
  );
  const wamProfileGolden = buildWam({
    mapUrl: "./wam-profile.tmj",
    name: "WAM ordering profile fixture",
    entityCollections: FIXTURE_ENTITY_COLLECTIONS,
    areas: [],
    vendor: { manytowns: { voiceMode: "roomSpatial" } },
  });
  writeFileSync(
    join(INPUT_ROOT, "compatibility/wam-golden.wam"),
    JSON.stringify(wamProfileGolden, null, 1),
  );
  await writeJson(join(INPUT_ROOT, "compatibility/wam-profile.json"), {
    schemaVersion: "wam-compatibility-profile@1",
    topLevelKeyOrder: [
      "version",
      "mapUrl",
      "entities",
      "entityCollections",
      "areas",
      "vendor",
      "metadata",
    ],
    entityCollections: FIXTURE_ENTITY_COLLECTIONS,
    vendorBeforeMetadata: true,
    goldenSourcePath: "inputs/compatibility/wam-golden.wam",
  });
}

function inputBlob(path: string, mediaType: "application/json" | "image/png" | "text/plain") {
  const artifact = artifactRef(path);
  return { path, mediaType, sha256: artifact.sha256, byteLength: artifact.byteLength };
}

function catalogInput(
  path: string,
  catalogId: CatalogInputRefV1["catalogId"],
  selectedEntryIds: string[],
): CatalogInputRefV1 {
  return {
    ...inputBlob(path, "application/json"),
    catalogId,
    schemaVersion: `${catalogId}@1`,
    catalogVersion: "live-workspace-fixture-v1",
    selectedEntryIds: Array.from(new Set(selectedEntryIds)).sort(compareUtf8),
  };
}

function orderedRequest(args: Record<string, OrderedJsonValueV1>) {
  return {
    members: Object.entries(args).map(([key, value]) => ({ key, value })),
  };
}

/** Construct and write a fully digested BuildInputsV1 document. */
export async function writeBuildInputs(): Promise<BuildInputsV1> {
  const modulesArtifact = artifactRef("inputs/modules.json");
  const moduleInput = createCheckedModuleFixtureInput({
    fixturePath: "inputs/modules.json",
    fixtureSha256: modulesArtifact.sha256,
    modules: FIXTURE_MODULES,
  });
  const compiler = captureCompilerFingerprint({
    repositoryRoot: REPO_ROOT,
    buildMode: "development",
  });
  const apiOracle = JSON.parse(
    readFileSync(join(INPUT_ROOT, "compatibility/api-world-registry-oracle.json"), "utf8"),
  ) as {
    sourceCompiler: BuildInputsV1["compatibilityOracle"]["compiler"];
    sameWorldCases: { id: string; request: Record<string, OrderedJsonValueV1> }[];
  };
  const sameWorldCases = apiOracle.sameWorldCases
    .map((entry) => ({
      id: entry.id,
      request: orderedRequest(entry.request),
      response: artifactRef(`inputs/compatibility/same-world/${entry.id}.json`),
    }))
    .sort((left, right) => compareUtf8(left.id, right.id));
  const checkedWamProfile = JSON.parse(
    readFileSync(join(INPUT_ROOT, "compatibility/wam-profile.json"), "utf8"),
  ) as {
    topLevelKeyOrder: BuildInputsV1["compatibilityOracle"]["wamProfile"]["topLevelKeyOrder"];
    entityCollections: BuildInputsV1["compatibilityOracle"]["wamProfile"]["entityCollections"];
    vendorBeforeMetadata: true;
    goldenSourcePath: string;
  };
  const wamGoldenArtifact = artifactRef(checkedWamProfile.goldenSourcePath);

  const buildInputs: BuildInputsV1 = {
    schemaVersion: "build-inputs@1",
    seed: "two-module-compatibility-v1",
    world: {
      schemaVersion: "world-spec@1",
      id: "world.compatibility.two-modules",
      displayName: "Two-module compatibility fixture",
      entry: { roomId: "room.lobby.module-lobby", endpointId: "start.default" },
      rooms: [
        {
          id: "room.lobby.module-lobby",
          mapStoragePath: "maps/lobby/module-lobby.wam",
          provider: { kind: "legacy-builder", builderId: "legacy.module-lobby" },
        },
        {
          id: "room.module.wave1-listening-station",
          mapStoragePath: "maps/modules/wave1-listening-station.wam",
          provider: { kind: "db-module-expansion-v1", moduleId: FIXTURE_MODULES[0]!.moduleId },
        },
        {
          id: "room.module.wave2-grave-silence",
          mapStoragePath: "maps/modules/wave2-grave-silence.wam",
          provider: { kind: "db-module-expansion-v1", moduleId: FIXTURE_MODULES[1]!.moduleId },
        },
      ],
    },
    roomSpecs: [
      {
        schemaVersion: "room-spec@1",
        id: "room.lobby.module-lobby",
        implementation: "legacy.module-lobby",
      },
      {
        schemaVersion: "room-template-spec@1",
        id: "room-template.module-antechamber",
        implementation: "legacy.module-antechamber",
      },
    ].sort((left, right) => compareUtf8(left.id, right.id)),
    catalogs: {
      schemaVersion: "catalog-input-set@1",
      assetCatalog: catalogInput(
        "inputs/asset-catalog.json",
        "asset-catalog",
        assetCatalogSelectionIds(allDependencyCatalogFolders()),
      ),
      materialBindings: catalogInput("inputs/material-bindings.json", "material-bindings", [
        "lpcr-terrain",
        "lpct-bricks",
        "lpct-floors",
      ]),
      spritePrefabs: catalogInput("inputs/sprite-prefabs.json", "sprite-prefabs", [
        "lpcu-props/chair-n",
        "lpcu-props/chair-s",
        "lpcu-props/table-round",
        "props/chest-darkoak-d",
        "props/chest-darkoak-f",
        "props/door-rustic-brown",
        "props/door-rustic-red",
        "props/pot-clay",
        "props/pot-copper-a",
        "props/window-black-c",
        "props/window-lit-d",
      ]),
      structuralPrefabs: catalogInput("inputs/structural-prefabs.json", "structural-prefabs", [
        "legacy.module-antechamber",
        "legacy.module-lobby",
      ]),
      masterPalette: inputBlob("inputs/master-palette.json", "application/json"),
      liberatedPaletteLut: inputBlob("inputs/liberated-lut.json", "application/json"),
    },
    external: {
      schemaVersion: "external-inputs@1",
      moduleInput,
      publicRuntime: {
        playBaseUrl: FIXTURE_PLAY_BASE_URL,
        viewerCharactersUrl: FIXTURE_VIEWER_URL,
        mapsBaseUrl: FIXTURE_MAPS_BASE_URL,
        entityCollections: FIXTURE_ENTITY_COLLECTIONS.map((entry) => ({ ...entry })) as [
          { url: string; type: "file" },
          { url: string; type: "file" },
          { url: string; type: "file" },
        ],
      },
      developmentBlockout: null,
    },
    policies: {
      schemaVersion: "build-policies@1",
      planner: {
        schemaVersion: "planner-policy@1",
        maxCandidatesPerRequest: 4096,
        maxDecisionNodes: 100000,
        maxBacktracks: 25000,
        maxAStarExpansionsPerRoute: 100000,
        maxTotalAStarExpansions: 1000000,
        maxDecorationCandidatesPerRule: 10000,
        portCompatibility: [],
      },
      validation: {
        schemaVersion: "validation-policy@1",
        requireIndependentSpawnProofs: true,
        requireExactArtifactDigests: true,
        requireAttributionClosure: true,
      },
      externalInputs: {
        productionFailureMode: "fail-closed",
        developmentOfflineMode: "require-checked-fixture",
      },
      fixtureHarness: {
        id: FIXTURE_HARNESS_ID,
        collisionOracle: inputBlob(
          "inputs/compatibility/module-lobby-collision.json",
          "application/json",
        ),
        runtimeSourceManifest: inputBlob("inputs/runtime-source-manifest.json", "application/json"),
        runtimeToolchain: currentFixtureRuntimeToolchain(),
        sourceFiles: [
          sourceFileRef("packages/wa-maps/test/fixtures/build/two-modules/fixture-lib.ts"),
          sourceFileRef("packages/wa-maps/test/fixtures/build/two-modules/generate-current.ts"),
        ],
      },
    },
    rollout: {
      schemaVersion: "rollout-flags@1",
      includeLegacyRooms: false,
      includeDevelopmentBlockout: false,
      shelterProvider: "semantic-primary",
      registryAuthority: "legacy-build-all-rooms",
      publicationStrategy: "legacy-direct-upload",
    },
    compatibilityOracle: {
      schemaVersion: "live-compatibility-oracle@1",
      compiler: apiOracle.sourceCompiler,
      registry: artifactRef("inputs/compatibility/registry.json"),
      sameWorldCases,
      wamProfile: {
        schemaVersion: "wam-compatibility-profile@1",
        topLevelKeyOrder: checkedWamProfile.topLevelKeyOrder,
        entityCollections: checkedWamProfile.entityCollections,
        vendorBeforeMetadata: checkedWamProfile.vendorBeforeMetadata,
        goldenSource: wamGoldenArtifact,
      },
    },
    compiler,
  };

  const normalizedBuildInputs = validateBuildInputs(buildInputs, { executionMode: "test" });
  await writeJson(join(FIXTURE_ROOT, "build-inputs.json"), normalizedBuildInputs);
  verifyBuildInputFiles(normalizedBuildInputs, FIXTURE_ROOT);
  return normalizedBuildInputs;
}

function roleForRuntimePath(path: string): ArtifactDigest["role"] {
  if (path.endsWith(".tmj")) return "tmj";
  if (path.endsWith(".wam")) return "wam";
  if (path.endsWith(".png")) return "tileset";
  if (path.endsWith(".js")) return "script";
  return "attribution";
}

function roomIdForPath(path: string): string {
  if (path === "lobby/module-lobby") return "room.lobby.module-lobby";
  return `room.module.${path.split("/").at(-1)}`;
}

function stableWamPath(path: string): string {
  return `maps/${path}.wam`;
}

function buildRooms(input: BuildInputsV1): {
  rooms: BuiltRoom[];
  lobby: ReturnType<typeof buildModuleLobby>;
} {
  rewritePackGeometry(SHIPPED_PACKS);
  const modules = input.external.moduleInput.modules.map((module) => ({
    name: module.name,
    description: module.description,
    slug: module.waRoomSlug,
  }));
  const lobby = buildModuleLobby(modules, {
    townUrl: FIXTURE_TOWN_URL,
    entityCollections: input.external.publicRuntime.entityCollections,
  });
  const rooms: BuiltRoom[] = [{ path: "lobby/module-lobby", tmj: lobby.tmj, wam: lobby.wam }];
  for (const module of modules) {
    const path = slugToDistPath(module.slug);
    const generated = buildAntechamber(module, {
      lobbyUrl: "../lobby/module-lobby.wam",
      entityCollections: input.external.publicRuntime.entityCollections,
    });
    rooms.push({ path, tmj: generated.tmj, wam: generated.wam });
  }
  for (const room of rooms) {
    const tmjErrors = lintTmj(room.tmj);
    const wamErrors = validateWam(room.wam);
    if (tmjErrors.length || wamErrors.length) {
      throw new Error(
        `${room.path} failed fixture validation: ${[...tmjErrors, ...wamErrors].join("; ")}`,
      );
    }
  }
  assertExitsResolve(rooms);
  const graphErrors = roundTripErrors(rooms, "lobby/module-lobby");
  if (graphErrors.length) throw new Error(`fixture round-trip failure: ${graphErrors.join("; ")}`);
  return { rooms, lobby };
}

function stageAtlasSourceSnapshot(snapshot: VerifiedRuntimeSourceSnapshot, stagedRoot: string) {
  return SHIPPED_PACKS.map((entry, index) => {
    const originalPath = repoRelativePath(entry.source.image);
    const identity = atlasSourceIdentity(entry.pack.name, originalPath);
    const bytes = snapshot.processedAtlasBytes.get(identity);
    if (!bytes) throw new Error(`immutable atlas source snapshot is missing ${identity}`);
    const stagedPath = join(stagedRoot, `${String(index).padStart(3, "0")}.png`);
    writeFileSync(stagedPath, bytes);
    return {
      ...entry,
      pack: { ...entry.pack },
      source: { ...entry.source, image: stagedPath },
    };
  });
}

/** Runtime room order after the same normalization consumed by executeFixture. */
export function fixtureRuntimeRoomPaths(input: BuildInputsV1): string[] {
  const normalized = normalizeBuildInputs(input, { executionMode: "test" });
  return [
    "lobby/module-lobby",
    ...normalized.external.moduleInput.modules.map((module) => slugToDistPath(module.waRoomSlug)),
  ];
}

function fixtureHarnessPolicy(input: BuildInputsV1) {
  return (
    input.policies as {
      fixtureHarness: {
        id: string;
        collisionOracle: {
          path: string;
          sha256: string;
          byteLength: number;
        };
        runtimeSourceManifest: {
          path: string;
          sha256: string;
          byteLength: number;
        };
        runtimeToolchain: {
          platform: string;
          architecture: string;
          nodeVersion: string;
          zlibVersion: string;
          pngEncoder: string;
        };
        sourceFiles: { path: string; sha256: string; byteLength: number }[];
      };
    }
  ).fixtureHarness;
}

function verifyFixtureInputSnapshot(
  input: BuildInputsV1,
  harnessPolicy: ReturnType<typeof fixtureHarnessPolicy>,
  snapshot: FixtureInputSnapshot,
): void {
  if (harnessPolicy.id !== FIXTURE_HARNESS_ID) {
    throw new Error(`unsupported fixture harness ${JSON.stringify(harnessPolicy.id)}`);
  }
  if (
    canonicalJsonString(harnessPolicy.runtimeToolchain) !==
    canonicalJsonString(currentFixtureRuntimeToolchain())
  ) {
    throw new Error(
      `fixture runtime toolchain differs: expected ${canonicalJsonString(
        harnessPolicy.runtimeToolchain,
      )}, running ${canonicalJsonString(currentFixtureRuntimeToolchain())}`,
    );
  }
  const stagedRoot = mkdtempSync(join(tmpdir(), "manytowns-two-module-inputs-"));
  try {
    for (const [path, bytes] of snapshot.files) {
      const target = join(stagedRoot, ...path.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
    verifyBuildInputFiles(input, stagedRoot);
    verifyGoldenArtifact(stagedRoot, harnessPolicy.collisionOracle);
    verifyGoldenArtifact(stagedRoot, harnessPolicy.runtimeSourceManifest);
  } finally {
    rmSync(stagedRoot, { recursive: true, force: true });
  }
}

interface StartCandidate {
  id: string;
  x: number;
  y: number;
  cells: [number, number][];
}

function flatTileLayers(map: TmjMap): TmjTileLayer[] {
  return map.layers.flatMap((layer) =>
    layer.type === "tilelayer"
      ? [layer]
      : layer.type === "group"
        ? layer.layers.filter((child): child is TmjTileLayer => child.type === "tilelayer")
        : [],
  );
}

function collisionSpans(map: TmjMap): CollisionMaskOracle["blockedSpans"] {
  const collisionLayers = flatTileLayers(map).filter((layer) => layer.name === "collisions");
  if (collisionLayers.length !== 1) {
    throw new Error(
      `module lobby must have exactly one collisions tile layer; found ${collisionLayers.length}`,
    );
  }
  const collision = collisionLayers[0]!;
  const spans: CollisionMaskOracle["blockedSpans"] = [];
  for (let y = 0; y < map.height; y++) {
    let x = 0;
    while (x < map.width) {
      if ((collision.data[y * map.width + x]! & GID_MASK) === 0) {
        x += 1;
        continue;
      }
      const xStart = x;
      while (x < map.width && (collision.data[y * map.width + x]! & GID_MASK) !== 0) {
        x += 1;
      }
      spans.push({ y, xStart, xEnd: x });
    }
  }
  return spans;
}

export function collisionMaskSha256(
  value: Pick<CollisionMaskOracle, "width" | "height" | "blockedSpans">,
): string {
  return canonicalJsonSha256("dystopia/collision-mask/v1", {
    width: value.width,
    height: value.height,
    blockedSpans: value.blockedSpans,
  });
}

function collisionOracleFromMap(map: TmjMap): CollisionMaskOracle {
  const oracle: CollisionMaskOracle = {
    schemaVersion: "collision-mask-oracle@1",
    roomId: "room.lobby.module-lobby",
    width: map.width,
    height: map.height,
    blockedSpans: collisionSpans(map),
    maskSha256: "",
  };
  oracle.maskSha256 = collisionMaskSha256(oracle);
  return oracle;
}

export function compareLobbyCollisionOracle(map: TmjMap, oracle: CollisionMaskOracle) {
  const actual = collisionOracleFromMap(map);
  const oracleSelfDigest = collisionMaskSha256(oracle);
  return {
    matches:
      oracle.schemaVersion === "collision-mask-oracle@1" &&
      oracle.roomId === "room.lobby.module-lobby" &&
      oracle.maskSha256 === oracleSelfDigest &&
      actual.width === oracle.width &&
      actual.height === oracle.height &&
      actual.maskSha256 === oracle.maskSha256,
    expectedMaskSha256: oracle.maskSha256,
    oracleSelfDigest,
    actualMaskSha256: actual.maskSha256,
    expectedBlockedSpanCount: oracle.blockedSpans.length,
    actualBlockedSpanCount: actual.blockedSpans.length,
  };
}

export function evaluateFixtureLobbyCollision(input: BuildInputsV1, oracle: CollisionMaskOracle) {
  const normalized = normalizeBuildInputs(input, { executionMode: "test" });
  rewritePackGeometry(SHIPPED_PACKS);
  const lobby = buildModuleLobby(
    normalized.external.moduleInput.modules.map((module) => ({
      name: module.name,
      description: module.description,
      slug: module.waRoomSlug,
    })),
    {
      townUrl: FIXTURE_TOWN_URL,
      entityCollections: normalized.external.publicRuntime.entityCollections,
    },
  );
  return compareLobbyCollisionOracle(lobby.tmj, oracle);
}

function safeMapRelativeScriptPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.includes("\\")) return false;
  if (posix.isAbsolute(value)) return false;
  const segments = value.split("/");
  return (
    value.endsWith(".js") &&
    segments.every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

export function evaluateLobbyScriptBinding(args: {
  tmj: TmjMap;
  scriptBytes: string;
  scriptArtifact: ArtifactDigest | undefined;
  lobbyDoors: ReturnType<typeof buildModuleLobby>["doors"];
}) {
  const scriptProperties = (args.tmj.properties ?? []).filter(
    (property) => property.name === "script",
  );
  const property = scriptProperties[0];
  const propertyValid =
    scriptProperties.length === 1 &&
    property?.type === "string" &&
    property.value === "module-lobby.js" &&
    safeMapRelativeScriptPath(property.value);
  const resolvedPath = propertyValid
    ? posix.join(posix.dirname("lobby/module-lobby.tmj"), property.value as string)
    : null;
  const scriptSha256 = sha256Hex(args.scriptBytes);
  const artifactBound =
    resolvedPath !== null &&
    args.scriptArtifact?.path === resolvedPath &&
    args.scriptArtifact.sha256 === scriptSha256 &&
    args.scriptArtifact.byteLength === Buffer.byteLength(args.scriptBytes);
  const contentSafe =
    !args.scriptBytes.match(/^\s*import /m) &&
    args.lobbyDoors.every((door) => args.scriptBytes.includes(door.sensor));
  return {
    matches: propertyValid && artifactBound && contentSafe,
    propertyCount: scriptProperties.length,
    property: property ? { name: property.name, type: property.type, value: property.value } : null,
    propertyValid,
    resolvedPath,
    artifactBound,
    contentSafe,
    emittedArtifact: args.scriptArtifact ?? null,
    scriptSha256,
    scriptByteLength: Buffer.byteLength(args.scriptBytes),
    doorCount: args.lobbyDoors.length,
  };
}

export function fixtureLobbyScriptCandidate(input: BuildInputsV1) {
  const normalized = normalizeBuildInputs(input, { executionMode: "test" });
  rewritePackGeometry(SHIPPED_PACKS);
  const lobby = buildModuleLobby(
    normalized.external.moduleInput.modules.map((module) => ({
      name: module.name,
      description: module.description,
      slug: module.waRoomSlug,
    })),
    {
      townUrl: FIXTURE_TOWN_URL,
      entityCollections: normalized.external.publicRuntime.entityCollections,
    },
  );
  const scriptBytes = emitLobbyScript(lobby.doors);
  return {
    tmj: lobby.tmj,
    scriptBytes,
    scriptArtifact: digestBytes(
      "lobby/module-lobby.js",
      Buffer.from(scriptBytes, "utf8"),
      "script",
    ),
    lobbyDoors: lobby.doors,
  };
}

function startCandidates(map: TmjMap): StartCandidate[] {
  const start = flatTileLayers(map).find((layer) => layer.name === "start");
  if (!start) return [];
  return start.data.flatMap((gid, index) => {
    if ((gid & GID_MASK) === 0) return [];
    const x = index % map.width;
    const y = Math.floor(index / map.width);
    return [
      {
        id: `start-marker-${x}-${y}`,
        x,
        y,
        cells: [
          [x, y],
          [x, y + 1],
        ],
      },
    ];
  });
}

function areaCells(map: TmjMap, area: WamArea): [number, number][] {
  const cells: [number, number][] = [];
  for (
    let y = Math.floor(area.y / WORLD_TILE_PX);
    y < Math.ceil((area.y + area.height) / WORLD_TILE_PX);
    y++
  )
    for (
      let x = Math.floor(area.x / WORLD_TILE_PX);
      x < Math.ceil((area.x + area.width) / WORLD_TILE_PX);
      x++
    )
      if (x >= 0 && y >= 0 && x < map.width && y < map.height) cells.push([x, y]);
  return cells;
}

function reachabilityMatrix(room: BuiltRoom) {
  const collision = flatTileLayers(room.tmj).find((layer) => layer.name === "collisions");
  const walkable = (x: number, y: number) =>
    x >= 0 &&
    y >= 0 &&
    x < room.tmj.width &&
    y < room.tmj.height &&
    (!collision || (collision.data[y * room.tmj.width + x]! & GID_MASK) === 0);
  const targets = room.wam.areas.filter((area) =>
    area.properties.some((property) => RUNTIME_TARGET_TYPES.has(property.type)),
  );
  return startCandidates(room.tmj).flatMap((start) => {
    const reached = new Uint8Array(room.tmj.width * room.tmj.height);
    const queue: number[] = [];
    for (const [x, y] of start.cells.filter(([x, y]) => walkable(x, y))) {
      const key = y * room.tmj.width + x;
      if (!reached[key]) {
        reached[key] = 1;
        queue.push(key);
      }
    }
    for (let index = 0; index < queue.length; index++) {
      const key = queue[index]!;
      const x = key % room.tmj.width;
      const y = Math.floor(key / room.tmj.width);
      for (const [dx, dy] of [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ] as const) {
        const nextX = x + dx;
        const nextY = y + dy;
        if (!walkable(nextX, nextY)) continue;
        const nextKey = nextY * room.tmj.width + nextX;
        if (!reached[nextKey]) {
          reached[nextKey] = 1;
          queue.push(nextKey);
        }
      }
    }
    return targets.map((target) => {
      const walkableTargetCells = areaCells(room.tmj, target).filter(([x, y]) => walkable(x, y));
      return {
        start,
        target,
        reached: walkableTargetCells.some(([x, y]) => reached[y * room.tmj.width + x] === 1),
        walkableTargetCellCount: walkableTargetCells.length,
        traversedCellCount: reached.reduce((total, value) => total + value, 0),
      };
    });
  });
}

function catalogRecordForManifest(folder: string, catalog: CapturedAssetCatalog) {
  const entry = capturedCatalogRecord(catalog, folder);
  return {
    folder: entry.folder,
    title: entry.title,
    vendor: entry.vendor,
    originUrls: entry.originUrls,
    electedLicense: entry.electedLicense!,
    licenseEvidence: entry.licenseEvidence,
    authors: entry.authors,
    creditsFile: entry.creditsFile ?? null,
    creditFiles: creditFilesForEntry(entry).map((ref) => ({ ...ref })),
    sourceMode: "catalog-proxy" as const,
  };
}

function attributionPathsForCatalogRecords(
  records: readonly ReturnType<typeof catalogRecordForManifest>[],
): string[] {
  return Array.from(
    new Set([
      "ATTRIBUTION.md",
      ...records.flatMap((record) =>
        record.creditFiles.map((ref) => `credits/${ref.folder}/${ref.path}`),
      ),
    ]),
  ).sort(compareUtf8);
}

function dependencyRecords(
  runtimeArtifacts: ArtifactDigest[],
  runtimeSourceManifest: RuntimeSourceManifest,
  scriptSource: { path: string; sha256: string; byteLength: number },
  catalog: CapturedAssetCatalog,
) {
  const runtimePaths = new Set(runtimeArtifacts.map((artifact) => artifact.path));
  const distributedPackNames = [...SHIPPED_PACKS.map((entry) => entry.pack.name), "synthetic-test"];
  const records: DependencyRecord[] = distributedPackNames.map((packName) => {
    const catalogFolders = dependencyCatalogFolders(packName);
    const catalogRecords = catalogFolders.map((folder) =>
      catalogRecordForManifest(folder, catalog),
    );
    const emittedArtifactPaths = runtimeArtifacts
      .filter((artifact) =>
        artifact.path.endsWith(
          `/tilesets/${packName === "synthetic-test" ? "synthetic" : packName}.png`,
        ),
      )
      .map((artifact) => artifact.path)
      .sort(compareUtf8);
    const source = SHIPPED_PACKS.find((entry) => entry.pack.name === packName);
    const capturedSource = source
      ? runtimeSourceManifest.processedAtlasSources.find(
          (entry) =>
            entry.packName === packName &&
            entry.productionSourcePath === repoRelativePath(source.source.image),
        )
      : undefined;
    if (source && !capturedSource) {
      throw new Error(`dependency ${packName} has no deterministic fixture atlas substitute`);
    }
    const sourceInputKind = source
      ? ("deterministic-fixture-atlas" as const)
      : ("project-owned-generated-atlas" as const);
    const sourceInputSha256 = capturedSource ? [capturedSource.sha256] : [];
    const electedLicenseIds = Array.from(
      new Set(catalogRecords.map((record) => record.electedLicense)),
    ).sort(compareUtf8);
    if (packName === "synthetic-test") electedLicenseIds.push("project-owned");
    const attributionPaths = attributionPathsForCatalogRecords(catalogRecords);
    for (const path of [...emittedArtifactPaths, ...attributionPaths]) {
      if (!runtimePaths.has(path))
        throw new Error(`dependency ${packName} misses artifact ${path}`);
    }
    const pack = source?.pack;
    const contentSha256 = canonicalJsonSha256("dystopia/dependency-record/v1", {
      id: `pack.${packName}`,
      pack: pack
        ? {
            name: pack.name,
            columns: pack.columns,
            tileCount: pack.tileCount,
            tileWidth: pack.tileWidth,
            tileHeight: pack.tileHeight,
            margin: pack.margin,
            spacing: pack.spacing,
          }
        : { name: "synthetic-test", generator: "synthetic-pack-v1" },
      sourceInputKind,
      sourceInputSha256,
      catalogRecords,
    });
    return {
      id: `pack.${packName}`,
      kind: "asset-pack",
      version: "compatibility-fixture-pack-v1",
      contentSha256,
      catalogEntryIds: catalogFolders,
      sourceInputKind,
      sourceInputSha256,
      emittedArtifactPaths,
      electedLicenseIds,
      attributionPaths,
      registeredPackName: packName,
      catalogRecords,
    };
  });
  // A room's own light is worked out from its map, so no pack owns it.
  const roomLight = /^(.+)\/tilesets\/([^/]+)-light\.png$/;
  const isRoomLight = (path: string) => {
    const [, folder, room] = roomLight.exec(path) ?? [];
    return room !== undefined && runtimePaths.has(`${folder}/${room}.tmj`);
  };
  const distributedAtlasPaths = runtimeArtifacts
    .map((artifact) => artifact.path)
    .filter((path) => /\/tilesets\/[^/]+\.png$/.test(path) && !isRoomLight(path))
    .sort(compareUtf8);
  const dependencyAtlasPaths = records
    .flatMap((record) => record.emittedArtifactPaths)
    .sort(compareUtf8);
  if (
    distributedAtlasPaths.length !== dependencyAtlasPaths.length ||
    distributedAtlasPaths.some((path, index) => path !== dependencyAtlasPaths[index])
  ) {
    throw new Error(
      "distributed atlas artifacts do not have exact one-to-one dependency ownership",
    );
  }
  assertExplicitPipelineDependencies();
  for (const pipeline of EXPLICIT_PIPELINE_DEPENDENCIES) {
    const catalogRecords = [catalogRecordForManifest(pipeline.folder, catalog)];
    const attributionPaths = attributionPathsForCatalogRecords(catalogRecords);
    for (const path of attributionPaths) {
      if (!runtimePaths.has(path)) {
        throw new Error(`pipeline ${pipeline.id} misses artifact ${path}`);
      }
    }
    const sourceInputSha256 = [
      canonicalJsonSha256("dystopia/captured-pipeline-catalog-record/v1", catalogRecords[0]),
    ];
    records.push({
      id: pipeline.id,
      kind: "pipeline-asset",
      version: "excluded-output-attribution-v1",
      outputMode: pipeline.outputMode,
      contentSha256: canonicalJsonSha256("dystopia/dependency-record/v1", {
        id: pipeline.id,
        outputMode: pipeline.outputMode,
        sourceInputSha256,
        catalogRecords,
      }),
      catalogEntryIds: [pipeline.folder],
      sourceInputKind: "captured-catalog-pipeline",
      sourceInputSha256,
      emittedArtifactPaths: [],
      electedLicenseIds: catalogRecords.map((record) => record.electedLicense),
      attributionPaths,
      registeredPackName: pipeline.id,
      catalogRecords,
    });
  }
  const attributedFolders = new Set(records.flatMap((record) => record.catalogEntryIds));
  const orphanAttributionFolders = catalog.records
    .map((entry) => entry.folder)
    .filter((folder) => !attributedFolders.has(folder));
  if (orphanAttributionFolders.length) {
    throw new Error(
      `shipped attribution rows have no distributed/pipeline dependency: ${orphanAttributionFolders.join(", ")}`,
    );
  }
  const scriptPath = "lobby/module-lobby.js";
  const scriptArtifact = runtimeArtifacts.find((artifact) => artifact.path === scriptPath)!;
  records.push({
    id: `script.${SCRIPT_GENERATOR_ID}`,
    kind: "generated-script",
    version: SCRIPT_GENERATOR_ID,
    contentSha256: canonicalJsonSha256("dystopia/dependency-record/v1", {
      generator: SCRIPT_GENERATOR_ID,
      sourceSha256: scriptSource.sha256,
      outputSha256: scriptArtifact.sha256,
    }),
    catalogEntryIds: [],
    sourceInputKind: "project-source",
    sourceInputSha256: [scriptSource.sha256],
    emittedArtifactPaths: [scriptPath],
    electedLicenseIds: ["project-owned"],
    attributionPaths: ["ATTRIBUTION.md"],
    registeredPackName: "generated-script",
    catalogRecords: [],
  });
  return records.sort((left, right) => compareUtf8(left.id, right.id));
}

function buildValidationChecks(args: {
  rooms: BuiltRoom[];
  script: string;
  lobbyDoors: ReturnType<typeof buildModuleLobby>["doors"];
  runtimeArtifacts: ArtifactDigest[];
  metadataArtifacts: ArtifactDigest[];
  dependencies: ReturnType<typeof dependencyRecords>;
  wamProfile: BuildInputsV1["compatibilityOracle"]["wamProfile"];
  wamGolden: Record<string, unknown>;
  collisionOracle: CollisionMaskOracle;
}): ValidationCheck[] {
  const checks: ValidationCheck[] = [];
  const add = (
    checkId: string,
    stage: ValidationCheck["stage"],
    scopeId: string,
    entityId: string | null,
    status: "pass" | "fail",
    message: string,
    evidence: unknown,
    location: ValidationCheck["location"] = { roomId: null, x: null, y: null, path: null },
  ) => {
    checks.push({
      id: `validation.${String(checks.length + 1).padStart(4, "0")}`,
      checkId,
      stage,
      severity: "error",
      status,
      scopeId,
      entityId,
      location,
      message,
      evidence,
      exemptionId: null,
    });
  };

  for (const room of args.rooms) {
    const roomId = roomIdForPath(room.path);
    const tmjErrors = lintTmj(room.tmj);
    add(
      "room.tmj.schema-and-gids",
      "tmj",
      roomId,
      null,
      tmjErrors.length ? "fail" : "pass",
      tmjErrors.length ? "TMJ validation failed" : "TMJ schema, IDs, and GIDs are valid",
      { errors: tmjErrors },
      { roomId, x: null, y: null, path: `${room.path}.tmj` },
    );
    const wamErrors = validateWam(room.wam);
    add(
      "room.wam.schema",
      "wam",
      roomId,
      null,
      wamErrors.length ? "fail" : "pass",
      wamErrors.length ? "WAM validation failed" : "WAM schema is valid",
      { errors: wamErrors },
      { roomId, x: null, y: null, path: `${room.path}.wam` },
    );
    const spawnErrors = spawnOnExitErrors(room.tmj, room.wam);
    for (const start of startCandidates(room.tmj)) {
      add(
        "room.spawn-on-exit",
        "semantic",
        roomId,
        start.id,
        spawnErrors.length ? "fail" : "pass",
        spawnErrors.length ? "Spawn overlaps an exit" : "Spawn and foot cell are clear of exits",
        { errors: spawnErrors, seedCells: start.cells },
        { roomId, x: start.x, y: start.y, path: null },
      );
    }
    for (const proof of reachabilityMatrix(room)) {
      add(
        "room.reachability",
        "semantic",
        roomId,
        `${proof.start.id}/${proof.target.name}`,
        proof.reached ? "pass" : "fail",
        proof.reached
          ? "Spawn candidate reaches mandatory destination"
          : "Spawn candidate cannot reach mandatory destination",
        {
          startCandidateId: proof.start.id,
          targetArea: proof.target.name,
          walkableTargetCellCount: proof.walkableTargetCellCount,
          traversedCellCount: proof.traversedCellCount,
        },
        { roomId, x: proof.start.x, y: proof.start.y, path: null },
      );
    }
  }

  const lobby = args.rooms.find((room) => room.path === "lobby/module-lobby")!;
  const collisionEvidence = compareLobbyCollisionOracle(lobby.tmj, args.collisionOracle);
  add(
    "room.collision.semantic-equal",
    "semantic",
    "room.lobby.module-lobby",
    null,
    collisionEvidence.matches ? "pass" : "fail",
    collisionEvidence.matches
      ? "Legacy lobby collision mask matches the independent checked oracle"
      : "Legacy lobby collision mask differs from the independent checked oracle",
    collisionEvidence,
    { roomId: "room.lobby.module-lobby", x: null, y: null, path: "lobby/module-lobby.tmj" },
  );

  const scriptEvidence = evaluateLobbyScriptBinding({
    tmj: lobby.tmj,
    scriptBytes: args.script,
    scriptArtifact: args.runtimeArtifacts.find(
      (artifact) => artifact.path === "lobby/module-lobby.js",
    ),
    lobbyDoors: args.lobbyDoors,
  });
  add(
    "room.script.safe-path",
    "artifact",
    "room.lobby.module-lobby",
    SCRIPT_GENERATOR_ID,
    scriptEvidence.matches ? "pass" : "fail",
    scriptEvidence.matches
      ? "TMJ script property safely resolves to the exact emitted lobby script"
      : "TMJ script property does not safely bind to the emitted lobby script",
    { generator: SCRIPT_GENERATOR_ID, ...scriptEvidence },
    { roomId: "room.lobby.module-lobby", x: null, y: null, path: "lobby/module-lobby.js" },
  );

  const expectedCollections = args.wamProfile.entityCollections;
  const collectionParity =
    JSON.stringify(lobby.wam.entityCollections) === JSON.stringify(expectedCollections);
  add(
    "room.entity-collections.parity",
    "wam",
    "room.lobby.module-lobby",
    null,
    collectionParity ? "pass" : "fail",
    collectionParity
      ? "Absolute Furniture, Office, then prop collection URLs match the captured runtime oracle"
      : "Entity collections differ from the live oracle",
    { expected: expectedCollections, actual: lobby.wam.entityCollections },
    { roomId: "room.lobby.module-lobby", x: null, y: null, path: "lobby/module-lobby.wam" },
  );
  const observedWamKeyOrder = Object.keys(lobby.wam);
  const goldenWamKeyOrder = Object.keys(args.wamGolden);
  const profiledGoldenKeyOrder = args.wamProfile.topLevelKeyOrder.filter((key) =>
    Object.hasOwn(args.wamGolden, key),
  );
  const profiledPresentKeyOrder = args.wamProfile.topLevelKeyOrder.filter((key) =>
    Object.hasOwn(lobby.wam, key),
  );
  const wamOrderParity =
    JSON.stringify(observedWamKeyOrder) === JSON.stringify(profiledPresentKeyOrder) &&
    JSON.stringify(goldenWamKeyOrder) === JSON.stringify(profiledGoldenKeyOrder);
  add(
    "room.wam.ordering-profile",
    "wam",
    "room.lobby.module-lobby",
    null,
    wamOrderParity ? "pass" : "fail",
    wamOrderParity
      ? "Lobby WAM top-level insertion order matches the live compatibility profile"
      : "Lobby WAM top-level insertion order differs from the live compatibility profile",
    {
      goldenSource: args.wamProfile.goldenSource,
      fullProfileKeyOrder: args.wamProfile.topLevelKeyOrder,
      goldenWamKeyOrder,
      profiledGoldenKeyOrder,
      profiledPresentKeyOrder,
      observed: observedWamKeyOrder,
    },
    { roomId: "room.lobby.module-lobby", x: null, y: null, path: "lobby/module-lobby.wam" },
  );

  let exitError: string | null = null;
  try {
    assertExitsResolve(args.rooms);
  } catch (error) {
    exitError = error instanceof Error ? error.message : String(error);
  }
  add(
    "world.exit.resolve",
    "world",
    "world.compatibility.two-modules",
    null,
    exitError ? "fail" : "pass",
    exitError ?? "Every emitted exit resolves to an emitted room",
    { error: exitError, roomCount: args.rooms.length },
  );
  const roundTrips = roundTripErrors(args.rooms, "lobby/module-lobby");
  add(
    "world.round-trip.current-root",
    "world",
    "world.compatibility.two-modules",
    null,
    roundTrips.length ? "fail" : "pass",
    roundTrips.length
      ? "Round-trip validation failed"
      : "Every root-reachable room returns to the lobby",
    { errors: roundTrips, root: "lobby/module-lobby" },
  );

  for (const artifact of [...args.runtimeArtifacts, ...args.metadataArtifacts].sort((left, right) =>
    compareUtf8(left.path, right.path),
  )) {
    add(
      "artifact.digest",
      "artifact",
      "fixture.two-modules",
      null,
      "pass",
      "Artifact length and SHA-256 were computed from exact bytes",
      { role: artifact.role, sha256: artifact.sha256, byteLength: artifact.byteLength },
      { roomId: null, x: null, y: null, path: artifact.path },
    );
  }
  const runtimePaths = new Set(args.runtimeArtifacts.map((artifact) => artifact.path));
  for (const dependency of args.dependencies.filter(
    (entry) => entry.kind === "asset-pack" || entry.kind === "pipeline-asset",
  )) {
    const missing = [...dependency.emittedArtifactPaths, ...dependency.attributionPaths].filter(
      (path) => !runtimePaths.has(path),
    );
    add(
      "attribution.proxy-target-closure",
      "artifact",
      dependency.id,
      null,
      missing.length ? "fail" : "pass",
      missing.length
        ? "Dependency is missing runtime or catalog-proxy target artifacts"
        : "Dependency has exact runtime and catalog-proxy target closure",
      {
        registeredPackName: dependency.registeredPackName,
        catalogEntryIds: dependency.catalogEntryIds,
        sourceModes: dependency.catalogRecords.map((record) => record.sourceMode),
        electedLicenseIds: dependency.electedLicenseIds,
        emittedArtifactPaths: dependency.emittedArtifactPaths,
        attributionPaths: dependency.attributionPaths,
        missing,
      },
    );
  }
  const compareNullableText = (left: string | null, right: string | null) =>
    left === right ? 0 : left === null ? -1 : right === null ? 1 : compareUtf8(left, right);
  const compareNullableNumber = (left: number | null, right: number | null) =>
    left === right ? 0 : left === null ? -1 : right === null ? 1 : left - right;
  checks.sort(
    (left, right) =>
      compareUtf8(left.stage, right.stage) ||
      compareUtf8(left.checkId, right.checkId) ||
      compareUtf8(left.scopeId, right.scopeId) ||
      compareNullableText(left.entityId, right.entityId) ||
      compareNullableNumber(left.location.y, right.location.y) ||
      compareNullableNumber(left.location.x, right.location.x) ||
      compareUtf8(left.id, right.id),
  );
  return checks.map((check, index) => ({
    ...check,
    id: `validation.${String(index + 1).padStart(4, "0")}`,
  }));
}

function directedPortals(rooms: BuiltRoom[]) {
  const byPath = new Map(rooms.map((room) => [room.path, roomIdForPath(room.path)]));
  const portals: {
    id: string;
    from: { roomId: string; endpointId: string };
    to: { roomId: string; endpointId: string };
  }[] = [];
  for (const room of rooms) {
    const directory = room.path.split("/").slice(0, -1);
    for (const area of room.wam.areas) {
      for (const property of area.properties as { type: string; url?: string }[]) {
        if (property.type !== "exit" || !property.url || /^[a-z]+:\/\//i.test(property.url))
          continue;
        const segments = [...directory, ...property.url.replace(/\.wam$/, "").split("/")];
        const normalized: string[] = [];
        for (const segment of segments) {
          if (segment === "." || segment === "") continue;
          if (segment === "..") normalized.pop();
          else normalized.push(segment);
        }
        const targetPath = normalized.join("/");
        const targetId = byPath.get(targetPath);
        if (!targetId) throw new Error(`portal target ${targetPath} is not emitted`);
        portals.push({
          id: `portal.${String(portals.length + 1).padStart(3, "0")}`,
          from: { roomId: roomIdForPath(room.path), endpointId: area.name },
          to: { roomId: targetId, endpointId: "start.default" },
        });
      }
    }
  }
  return portals;
}

/** Execute the compatibility build in an OS temporary directory and return exact evidence. */
export async function executeFixture(
  buildInputs: BuildInputsV1,
  buildInputsBytes: string,
): Promise<FixtureExecution> {
  let parsedBuildInputs: BuildInputsV1;
  try {
    parsedBuildInputs = JSON.parse(buildInputsBytes) as BuildInputsV1;
  } catch (error) {
    throw new Error(
      `build-inputs.json is not valid JSON: ${error instanceof Error ? error.message : "parse failure"}`,
    );
  }
  const normalizedInputs = normalizeBuildInputs(parsedBuildInputs, { executionMode: "test" });
  const normalizedArgument = normalizeBuildInputs(buildInputs, { executionMode: "test" });
  if (canonicalJsonString(normalizedInputs) !== canonicalJsonString(normalizedArgument)) {
    throw new Error("build-inputs.json bytes and the supplied BuildInputs object differ");
  }
  const harnessPolicy = fixtureHarnessPolicy(normalizedInputs);
  verifySourceFileRefs(harnessPolicy.sourceFiles, "fixture harness");
  const fixtureInputs = captureFixtureInputSnapshot();
  verifyFixtureInputSnapshot(normalizedInputs, harnessPolicy, fixtureInputs);
  const assetCatalog = fixtureInputJson<CapturedAssetCatalog>(
    fixtureInputs,
    normalizedInputs.catalogs.assetCatalog.path,
  );
  assertCapturedAssetCatalog(normalizedInputs, assetCatalog);
  const runtimeSourceManifest = fixtureInputJson<RuntimeSourceManifest>(
    fixtureInputs,
    harnessPolicy.runtimeSourceManifest.path,
  );
  const runtimeSources = captureVerifiedRuntimeSourceSnapshot(runtimeSourceManifest, assetCatalog);
  const inputHash = inputSnapshotHash(normalizedInputs);
  const { rooms, lobby } = buildRooms(normalizedInputs);
  const palette = fixtureInputJson<{
    colors: [number, number, number][];
  }>(fixtureInputs, normalizedInputs.catalogs.masterPalette.path);
  const liberatedLut = fixtureInputJson<{
    source: [number, number, number][];
    target: [number, number, number][];
  }>(fixtureInputs, normalizedInputs.catalogs.liberatedPaletteLut.path);
  const collisionOracle = fixtureInputJson<CollisionMaskOracle>(
    fixtureInputs,
    harnessPolicy.collisionOracle.path,
  );
  const wamGolden = fixtureInputJson<Record<string, unknown>>(
    fixtureInputs,
    normalizedInputs.compatibilityOracle.wamProfile.goldenSource.path,
  );
  const structuralPrefabs = fixtureInputJson<{
    prefabs: { sourceFiles: { path: string; sha256: string; byteLength: number }[] }[];
  }>(fixtureInputs, normalizedInputs.catalogs.structuralPrefabs.path);
  const scriptSource = structuralPrefabs.prefabs
    .flatMap((prefab) => prefab.sourceFiles)
    .find((source) => source.path === "packages/wa-maps/client/lobby-script.ts");
  if (!scriptSource) {
    throw new Error("immutable structural-prefab snapshot omits the lobby script source");
  }
  verifySourceFileRefs(
    structuralPrefabs.prefabs.flatMap((prefab) => prefab.sourceFiles),
    "structural prefab",
  );
  const atlasSourceRoot = mkdtempSync(join(tmpdir(), "manytowns-two-module-atlases-"));
  const outputRoot = mkdtempSync(join(tmpdir(), "manytowns-two-module-fixture-"));
  try {
    const stagedPacks = stageAtlasSourceSnapshot(runtimeSources, atlasSourceRoot);
    const processed = processAtlases(stagedPacks, {
      masterPalette: palette.colors,
      liberatedLut,
    });
    writeMapRuntimeArtifacts({
      root: outputRoot,
      rooms,
      lobbyDoors: lobby.doors,
      processed,
      mainAttributionBytes: Buffer.from(
        renderShippedAttributionEntries(assetCatalog.records),
        "utf8",
      ),
      creditEntries: assetCatalog.records,
      creditSourceBytes: runtimeSources.creditSourceBytes,
      log: () => {},
    });
    const runtimeArtifacts = recursiveFiles(outputRoot)
      .map((path) => digestFile(outputRoot, path, roleForRuntimePath(path)))
      .sort((left, right) => compareUtf8(left.path, right.path));
    const inputArtifacts = [...fixtureInputs.files]
      .map(([path, bytes]) => digestBytes(path, bytes, "input-snapshot"))
      .sort((left, right) => compareUtf8(left.path, right.path));
    const buildInputsArtifact = digestBytes(
      "build-inputs.json",
      Buffer.from(buildInputsBytes, "utf8"),
      "input-snapshot",
    );
    const metadataBase = [...inputArtifacts, buildInputsArtifact].sort((left, right) =>
      compareUtf8(left.path, right.path),
    );
    const dependencies = dependencyRecords(
      runtimeArtifacts,
      runtimeSourceManifest,
      scriptSource,
      assetCatalog,
    );
    const portals = directedPortals(rooms);
    const graph = {
      entryPath: "maps/lobby/module-lobby.wam",
      rooms: rooms.map((room) => ({
        roomId: roomIdForPath(room.path),
        stableWamPath: stableWamPath(room.path),
      })),
      directedPortals: portals,
    };
    const graphSha256 = canonicalJsonSha256("dystopia/world-graph/v1", graph);
    const dependencyClosureSha256 = canonicalJsonSha256(
      "dystopia/dependency-closure/v1",
      dependencies,
    );
    const contentHash = canonicalJsonSha256("dystopia/runtime-content/v1", {
      schemaVersion: "content-descriptor@1",
      inputSnapshotHash: inputHash,
      generator: normalizedInputs.compiler,
      worldGraphSha256: graphSha256,
      dependencyClosureSha256,
      runtimeArtifacts,
    });

    const artifactDigests = {
      schemaVersion: "artifact-digests@1",
      fixtureId: "build.two-modules",
      fixtureHarness: {
        id: harnessPolicy.id,
        runtimeToolchain: harnessPolicy.runtimeToolchain,
        sourceFiles: harnessPolicy.sourceFiles,
      },
      inputSnapshotHash: inputHash,
      contentHash,
      runtimeArtifacts,
      metadataArtifacts: metadataBase,
      selfReferenceExclusions: [
        "artifact-digests.json",
        "build-manifest.json",
        "validation-report.json",
      ],
    };
    const artifactDigestsBytes = await serializeFixtureJson(artifactDigests);
    const artifactDigestsArtifact = digestBytes(
      "artifact-digests.json",
      Buffer.from(artifactDigestsBytes, "utf8"),
      "metadata",
    );
    const script = readFileSync(join(outputRoot, "lobby/module-lobby.js"), "utf8");
    const checks = buildValidationChecks({
      rooms,
      script,
      lobbyDoors: lobby.doors,
      runtimeArtifacts,
      metadataArtifacts: [...metadataBase, artifactDigestsArtifact],
      dependencies,
      wamProfile: normalizedInputs.compatibilityOracle.wamProfile,
      wamGolden,
      collisionOracle,
    });
    const failed = checks.filter((check) => check.status === "fail");
    if (failed.length) {
      throw new Error(`fixture validation failed: ${failed.map((check) => check.id).join(", ")}`);
    }
    const validationReport = {
      schemaVersion: "validation-report@1",
      status: "pass",
      inputSnapshotHash: inputHash,
      contentHash,
      generatorVersion: normalizedInputs.compiler.generatorVersion,
      workAdventureVersion: normalizedInputs.compiler.workAdventureVersion,
      summary: {
        passed: checks.length,
        failed: 0,
        warnings: 0,
        exemptedWarnings: 0,
      },
      checks,
      selfReferenceExclusions: ["validation-report.json", "build-manifest.json"],
    };
    const validationReportBytes = await serializeFixtureJson(validationReport);
    const validationReportArtifact = digestBytes(
      "validation-report.json",
      Buffer.from(validationReportBytes, "utf8"),
      "validation-report",
    );
    const lobbyTmj = lobby.tmj;
    const physicalLobbyTilesets = runtimeArtifacts
      .filter((artifact) => artifact.path.startsWith("lobby/tilesets/"))
      .map((artifact) => artifact.path);
    const proxyCreditFiles = runtimeArtifacts.filter((artifact) =>
      artifact.path.startsWith("credits/"),
    );
    const buildManifest = {
      schemaVersion: "build-manifest@1",
      fixtureProfile: "hermetic-substitute",
      publishable: false,
      contentHash,
      inputSnapshotHash: inputHash,
      generator: normalizedInputs.compiler,
      buildInputs: buildInputsArtifact,
      validationReport: validationReportArtifact,
      compatibilityProfile: {
        oracleSha256: canonicalJsonSha256(
          "dystopia/live-compatibility-oracle/v1",
          normalizedInputs.compatibilityOracle,
        ),
        wamProfileSha256: canonicalJsonSha256(
          "dystopia/wam-compatibility-profile/v1",
          normalizedInputs.compatibilityOracle.wamProfile,
        ),
      },
      migrationRecords: [],
      world: {
        worldId: "world.compatibility.two-modules",
        entryPath: "maps/lobby/module-lobby.wam",
        graphSha256,
        rooms: rooms.map((room) => ({
          roomId: roomIdForPath(room.path),
          providerKind:
            room.path === "lobby/module-lobby" ? "legacy-builder" : "db-module-expansion-v1",
          stableWamPath: stableWamPath(room.path),
          tmjPath: `${room.path}.tmj`,
          wamPath: `${room.path}.wam`,
          mapIrSha256: null,
          semanticDependencyIds: room.tmj.tilesets
            .map((tileset) => `pack.${tileset.name}`)
            .concat(room.path === "lobby/module-lobby" ? [`script.${SCRIPT_GENERATOR_ID}`] : [])
            .sort(compareUtf8),
        })),
        directedPortals: portals,
      },
      runtimeArtifacts,
      metadataArtifacts: [...metadataBase, artifactDigestsArtifact, validationReportArtifact].sort(
        (left, right) => compareUtf8(left.path, right.path),
      ),
      dependencies,
      attribution: {
        mainPath: "ATTRIBUTION.md",
        capturedCatalogPath: normalizedInputs.catalogs.assetCatalog.path,
        mainSourceMode: "captured-catalog-render",
        mainSha256: runtimeArtifacts.find((artifact) => artifact.path === "ATTRIBUTION.md")!.sha256,
        creditSourceMode: "catalog-proxy",
        literalElectedCreditFileByteParity: "open",
        proxyCreditFiles,
      },
      compatibilityEvidence: {
        lobby: {
          registeredSemanticRenderDependencies: LOBBY_PACK_ORDER.map((name) => `pack.${name}`),
          registeredPackOrder: lobbyTmj.tilesets.map((tileset) => tileset.name),
          script: {
            path: "lobby/module-lobby.js",
            generator: SCRIPT_GENERATOR_ID,
            sha256: runtimeArtifacts.find((artifact) => artifact.path === "lobby/module-lobby.js")!
              .sha256,
          },
          entityCollections: lobby.wam.entityCollections,
          wamOrderingProfile: "exact-checked-in-live-profile-v1",
          wamOrderingProfileSource: normalizedInputs.compatibilityOracle.wamProfile.goldenSource,
          fullWamTopLevelKeyOrder: normalizedInputs.compatibilityOracle.wamProfile.topLevelKeyOrder,
          goldenWamTopLevelKeyOrder: Object.keys(wamGolden),
          presentWamTopLevelKeyOrder:
            normalizedInputs.compatibilityOracle.wamProfile.topLevelKeyOrder.filter((key) =>
              Object.hasOwn(lobby.wam, key),
            ),
          observedWamTopLevelKeyOrder: Object.keys(lobby.wam),
          physicallyEmittedTilesetArtifacts: physicalLobbyTilesets,
          mainAttributionArtifact: "ATTRIBUTION.md",
          emittedProxyCreditArtifacts: proxyCreditFiles.map((file) => file.path),
        },
        writerBoundary: {
          harness: {
            id: harnessPolicy.id,
            runtimeToolchain: harnessPolicy.runtimeToolchain,
            sourceFiles: harnessPolicy.sourceFiles,
          },
          implementation: "production side-effect-bounded map runtime writer",
          productionSeam: "packages/wa-maps/src/build-lib.ts#writeMapRuntimeArtifacts",
          excludedSideEffects: [
            "deployment-only BUILD_ID",
            "local WOKA collection and neutral runtime manifest mutation",
            "production dist writes",
            "upload and deploy",
          ],
        },
      },
    };
    const buildManifestBytes = await serializeFixtureJson(buildManifest);
    return {
      artifactDigests,
      artifactDigestsBytes,
      validationReport,
      validationReportBytes,
      buildManifest,
      buildManifestBytes,
    };
  } finally {
    rmSync(outputRoot, { recursive: true, force: true });
    rmSync(atlasSourceRoot, { recursive: true, force: true });
  }
}

/** Full deliberate regeneration entrypoint used by generate-current.ts. */
export async function regenerateFixture(): Promise<FixtureExecution> {
  await writeFixtureInputs();
  const buildInputs = await writeBuildInputs();
  const buildInputsBytes = readFileSync(join(FIXTURE_ROOT, "build-inputs.json"), "utf8");
  const execution = await executeFixture(buildInputs, buildInputsBytes);
  writeFileSync(join(FIXTURE_ROOT, "artifact-digests.json"), execution.artifactDigestsBytes);
  writeFileSync(join(FIXTURE_ROOT, "validation-report.json"), execution.validationReportBytes);
  writeFileSync(join(FIXTURE_ROOT, "build-manifest.json"), execution.buildManifestBytes);
  return execution;
}
