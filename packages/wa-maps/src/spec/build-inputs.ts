import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import {
  canonicalJsonSha256,
  canonicalJsonString,
  compareUtf8,
  sha256Hex,
  type CanonicalJsonValueV1,
} from "./canonical-json.ts";
import {
  captureCompilerFingerprint,
  validateCompilerFingerprint,
  type CompilerFingerprintV1,
} from "./compiler-fingerprint.ts";
import { assertSemanticSchema } from "./json-schema.ts";
import {
  assertDevelopmentBlockoutCapture,
  assertRolloutPolicy,
  externalModuleRowsSha256,
  normalizeExternalModuleInput,
  normalizeExternalModules,
  normalizeRolloutFlags,
  type BuildExecutionModeV1,
  type CheckedModuleFixtureSnapshotV1,
  type ExternalModuleInputV1,
  type RolloutFlagsV1,
  type RolloutGateStatusV1,
} from "./rollout-flags.ts";
import type {
  InputBlobRefV1,
  JsonGoldenArtifactV1,
  LiveCompatibilityOracleV1,
  PublicRuntimeSnapshotV1,
  WamCompatibilityProfileV1,
} from "./schema-types.ts";
import {
  ContractValidationError,
  assertNfc,
  assertSafeInteger,
  assertSafeRelativePath,
  assertSha256Hex,
  assertSortedUniqueStrings,
  currentPublicRuntimeSnapshot,
  validateCompatibilityOracle,
} from "./validate-inputs.ts";

export interface CatalogInputRefV1 extends InputBlobRefV1 {
  catalogId: "asset-catalog" | "material-bindings" | "sprite-prefabs" | "structural-prefabs";
  schemaVersion: string;
  catalogVersion: string;
  selectedEntryIds: string[];
}

export interface CatalogInputSetV1 {
  schemaVersion: "catalog-input-set@1";
  assetCatalog: CatalogInputRefV1;
  materialBindings: CatalogInputRefV1;
  spritePrefabs: CatalogInputRefV1;
  structuralPrefabs: CatalogInputRefV1;
  masterPalette: InputBlobRefV1;
  liberatedPaletteLut: InputBlobRefV1;
}

export interface ExternalInputSnapshotV1 {
  schemaVersion: "external-inputs@1";
  moduleInput: ExternalModuleInputV1;
  publicRuntime: PublicRuntimeSnapshotV1;
  developmentBlockout: InputBlobRefV1 | null;
}

/**
 * This deliberately treats WorldSpec, RoomSpec, and policy documents as closed
 * canonical JSON until their later implementation slices add executable
 * planners. This still gives BuildInputs one immutable identity root today.
 */
export interface BuildInputsV1 {
  schemaVersion: "build-inputs@1";
  seed: string;
  world: CanonicalJsonValueV1;
  roomSpecs: CanonicalJsonValueV1[];
  catalogs: CatalogInputSetV1;
  external: ExternalInputSnapshotV1;
  policies: CanonicalJsonValueV1;
  rollout: RolloutFlagsV1;
  compatibilityOracle: LiveCompatibilityOracleV1<CompilerFingerprintV1>;
  compiler: CompilerFingerprintV1;
}

export type InputSnapshotProjectionV1 = Omit<BuildInputsV1, "compiler">;

const FORBIDDEN_HOST_METADATA_FIELDS = new Set([
  "cijobid",
  "deployedat",
  "deploymentid",
  "generatedat",
  "hostname",
  "pid",
  "timestamp",
]);

function forbiddenBuildInputField(key: string): boolean {
  const normalized = key.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
  return (
    FORBIDDEN_HOST_METADATA_FIELDS.has(normalized) ||
    normalized.endsWith("timestamp") ||
    normalized.endsWith("token") ||
    normalized.endsWith("secret") ||
    normalized.endsWith("password") ||
    normalized.endsWith("credential") ||
    normalized.endsWith("credentials") ||
    normalized.endsWith("databaseurl") ||
    normalized.endsWith("apikey") ||
    normalized.endsWith("privatekey")
  );
}

function assertNoForbiddenBuildInputFields(value: unknown, path = "buildInputs"): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenBuildInputFields(item, `${path}[${index}]`));
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (forbiddenBuildInputField(key)) {
      throw new ContractValidationError(
        `${path}.${key}`,
        "credentials, deployment metadata, host state, and timestamps are forbidden",
      );
    }
    assertNoForbiddenBuildInputFields(child, `${path}.${key}`);
  }
}

function validateBlob(blob: InputBlobRefV1, path: string): void {
  assertSafeRelativePath(blob.path, `${path}.path`);
  if (!blob.path.startsWith("inputs/")) {
    throw new ContractValidationError(`${path}.path`, "input blobs must live beneath inputs/");
  }
  assertSha256Hex(blob.sha256, `${path}.sha256`);
  assertSafeInteger(blob.byteLength, `${path}.byteLength`);
  if (blob.byteLength < 0) {
    throw new ContractValidationError(`${path}.byteLength`, "must not be negative");
  }
}

function materializeCanonicalJson<T extends CanonicalJsonValueV1>(value: T): T {
  return JSON.parse(canonicalJsonString(value)) as T;
}

function readVerifiedFile(root: string, path: string): Buffer {
  assertSafeRelativePath(path, "artifact.path");
  const realRoot = realpathSync(root);
  let cursor = realRoot;
  for (const segment of path.split("/")) {
    cursor = resolve(cursor, segment);
    const stats = lstatSync(cursor);
    if (stats.isSymbolicLink()) {
      throw new ContractValidationError(
        "artifact.path",
        `contains symbolic-link segment ${segment}`,
      );
    }
  }
  const realFile = realpathSync(cursor);
  if (!realFile.startsWith(`${realRoot}${sep}`)) {
    throw new ContractValidationError("artifact.path", "resolves outside the captured input root");
  }
  if (!lstatSync(realFile).isFile()) {
    throw new ContractValidationError("artifact.path", "must resolve to a regular file");
  }
  return readFileSync(realFile);
}

export function captureVerifiedGoldenArtifact(
  root: string,
  artifact: JsonGoldenArtifactV1,
): Buffer {
  assertSafeRelativePath(artifact.path, "artifact.path");
  assertSha256Hex(artifact.sha256, "artifact.sha256");
  assertSafeInteger(artifact.byteLength, "artifact.byteLength");
  const bytes = readVerifiedFile(root, artifact.path);
  if (bytes.byteLength !== artifact.byteLength) {
    throw new ContractValidationError(
      "artifact.byteLength",
      `expected ${artifact.byteLength}, read ${bytes.byteLength}`,
    );
  }
  const digest = sha256Hex(bytes);
  if (digest !== artifact.sha256) {
    throw new ContractValidationError(
      "artifact.sha256",
      `expected ${artifact.sha256}, read ${digest}`,
    );
  }
  return Buffer.from(bytes);
}

export function verifyGoldenArtifact(root: string, artifact: JsonGoldenArtifactV1): void {
  captureVerifiedGoldenArtifact(root, artifact);
}

/** Bind a declared enumerable WAM profile to the exact checked source bytes. */
export function verifyWamCompatibilityGolden(
  root: string,
  profile: WamCompatibilityProfileV1,
): Buffer {
  const goldenBytes = captureVerifiedGoldenArtifact(root, profile.goldenSource);
  let parsed: unknown;
  try {
    parsed = JSON.parse(goldenBytes.toString("utf8"));
  } catch (error) {
    throw new ContractValidationError(
      "wamProfile.goldenSource",
      `must contain valid JSON (${error instanceof Error ? error.message : "parse failure"})`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ContractValidationError("wamProfile.goldenSource", "must contain a WAM object");
  }
  const wam = parsed as Record<string, unknown>;
  const actualKeys = Object.keys(wam);
  if (
    actualKeys.length !== profile.topLevelKeyOrder.length ||
    actualKeys.some((key, index) => key !== profile.topLevelKeyOrder[index])
  ) {
    throw new ContractValidationError(
      "wamProfile.topLevelKeyOrder",
      `does not match golden Object.keys(): ${JSON.stringify(actualKeys)}`,
    );
  }
  if (JSON.stringify(wam.entityCollections) !== JSON.stringify(profile.entityCollections)) {
    throw new ContractValidationError(
      "wamProfile.entityCollections",
      "does not match the checked WAM golden",
    );
  }
  return goldenBytes;
}

function validateCatalogs(catalogs: CatalogInputSetV1): void {
  if (catalogs.schemaVersion !== "catalog-input-set@1") {
    throw new ContractValidationError("catalogs.schemaVersion", "unsupported version");
  }
  const catalogEntries = [
    ["assetCatalog", "asset-catalog", catalogs.assetCatalog],
    ["materialBindings", "material-bindings", catalogs.materialBindings],
    ["spritePrefabs", "sprite-prefabs", catalogs.spritePrefabs],
    ["structuralPrefabs", "structural-prefabs", catalogs.structuralPrefabs],
  ] as const;
  for (const [name, expectedId, catalog] of catalogEntries) {
    validateBlob(catalog, `catalogs.${name}`);
    if (catalog.catalogId !== expectedId) {
      throw new ContractValidationError(`catalogs.${name}.catalogId`, `must equal ${expectedId}`);
    }
    assertNfc(catalog.schemaVersion, `catalogs.${name}.schemaVersion`);
    assertNfc(catalog.catalogVersion, `catalogs.${name}.catalogVersion`);
    assertSortedUniqueStrings(catalog.selectedEntryIds, `catalogs.${name}.selectedEntryIds`);
  }
  validateBlob(catalogs.masterPalette, "catalogs.masterPalette");
  validateBlob(catalogs.liberatedPaletteLut, "catalogs.liberatedPaletteLut");
}

function normalizePublicRuntime(runtime: PublicRuntimeSnapshotV1): PublicRuntimeSnapshotV1 {
  const normalized = currentPublicRuntimeSnapshot(
    runtime.playBaseUrl,
    runtime.viewerCharactersUrl,
    runtime.mapsBaseUrl,
  );
  if (
    runtime.entityCollections.length !== normalized.entityCollections.length ||
    runtime.entityCollections.some(
      (entry, index) =>
        entry.url !== normalized.entityCollections[index]!.url ||
        entry.type !== normalized.entityCollections[index]!.type,
    )
  ) {
    throw new ContractValidationError(
      "external.publicRuntime.entityCollections",
      "must equal the exact absolute Furniture, Office (from playBaseUrl) then props (from mapsBaseUrl) URLs",
    );
  }
  return normalized;
}

/**
 * Validate and materialize the normalized BuildInputs root used by hashing.
 *
 * Callers may supply module rows in any source order, but every downstream
 * consumer receives the one canonical `(waRoomSlug,moduleId)` order. No
 * validator is allowed to compute a normalized value and then discard it.
 */
export function normalizeBuildInputs(
  input: BuildInputsV1,
  options: {
    executionMode?: BuildExecutionModeV1;
    gates?: Partial<RolloutGateStatusV1>;
  } = {},
): BuildInputsV1 {
  assertSemanticSchema("build-inputs", input);
  assertNoForbiddenBuildInputFields(input);
  if (input.schemaVersion !== "build-inputs@1") {
    throw new ContractValidationError("buildInputs.schemaVersion", "unsupported version");
  }
  assertNfc(input.seed, "buildInputs.seed");
  const seedBytes = Buffer.byteLength(input.seed, "utf8");
  if (seedBytes < 1 || seedBytes > 256) {
    throw new ContractValidationError("buildInputs.seed", "must contain 1..256 UTF-8 bytes");
  }
  validateCatalogs(input.catalogs);
  if (input.external.schemaVersion !== "external-inputs@1") {
    throw new ContractValidationError("external.schemaVersion", "unsupported version");
  }
  const moduleInput = normalizeExternalModuleInput(input.external.moduleInput);
  const publicRuntime = normalizePublicRuntime(input.external.publicRuntime);
  if (input.external.developmentBlockout) {
    validateBlob(input.external.developmentBlockout, "external.developmentBlockout");
  }
  const rollout = normalizeRolloutFlags(input.rollout);
  assertDevelopmentBlockoutCapture(rollout, input.external.developmentBlockout !== null);
  validateCompatibilityOracle(
    input.compatibilityOracle,
    publicRuntime.playBaseUrl,
    publicRuntime.mapsBaseUrl,
  );
  validateCompilerFingerprint(input.compatibilityOracle.compiler);
  validateCompilerFingerprint(input.compiler);
  const world = materializeCanonicalJson(input.world);
  const roomSpecs = materializeCanonicalJson(input.roomSpecs);
  const policies = materializeCanonicalJson(input.policies);
  if (options.executionMode) {
    assertRolloutPolicy({
      executionMode: options.executionMode,
      rollout,
      moduleInput,
      gates: options.gates,
    });
    if (options.executionMode === "production" && input.compiler.gitState !== "clean") {
      throw new ContractValidationError(
        "buildInputs.compiler.gitState",
        "production requires a clean compiler source closure",
      );
    }
    if (options.executionMode === "production") {
      const liveCompiler = captureCompilerFingerprint({ buildMode: "production" });
      if (canonicalJsonString(liveCompiler) !== canonicalJsonString(input.compiler)) {
        throw new ContractValidationError(
          "buildInputs.compiler",
          "must exactly equal the live production compiler source closure",
        );
      }
    }
  }

  return {
    ...input,
    world,
    roomSpecs,
    policies,
    external: {
      ...input.external,
      moduleInput,
      publicRuntime,
    },
    rollout,
  };
}

export function validateBuildInputs(
  input: BuildInputsV1,
  options: {
    executionMode?: BuildExecutionModeV1;
    gates?: Partial<RolloutGateStatusV1>;
  } = {},
): BuildInputsV1 {
  return normalizeBuildInputs(input, options);
}

export function inputSnapshotProjection(input: BuildInputsV1): InputSnapshotProjectionV1 {
  const { compiler: _compiler, ...projection } = normalizeBuildInputs(input);
  return projection;
}

export function inputSnapshotHash(input: BuildInputsV1): string {
  const normalized = normalizeBuildInputs(input);
  const { compiler: _compiler, ...projection } = normalized;
  return canonicalJsonSha256("dystopia/input-snapshot/v1", projection);
}

/** Verify that checked fixture bytes and embedded normalized rows are one authority. */
export function verifyCheckedModuleFixture(
  capturedRoot: string,
  moduleInput: CheckedModuleFixtureSnapshotV1,
): Buffer {
  const fixturePath = moduleInput.fixturePath;
  const fixtureBytes = readVerifiedFile(capturedRoot, fixturePath);
  const fixtureDigest = sha256Hex(fixtureBytes);
  if (fixtureDigest !== moduleInput.fixtureSha256) {
    throw new ContractValidationError(
      "external.moduleInput.fixtureSha256",
      `expected ${moduleInput.fixtureSha256}, read ${fixtureDigest}`,
    );
  }
  let fixture: unknown;
  try {
    fixture = JSON.parse(fixtureBytes.toString("utf8"));
  } catch (error) {
    throw new ContractValidationError(
      "external.moduleInput.fixturePath",
      `must contain valid JSON (${error instanceof Error ? error.message : "parse failure"})`,
    );
  }
  if (fixture === null || typeof fixture !== "object" || Array.isArray(fixture)) {
    throw new ContractValidationError(
      "external.moduleInput.fixturePath",
      "must contain an external-module-fixture@1 object",
    );
  }
  const record = fixture as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (
    keys.length !== 2 ||
    keys[0] !== "modules" ||
    keys[1] !== "schemaVersion" ||
    record.schemaVersion !== "external-module-fixture@1"
  ) {
    throw new ContractValidationError(
      "external.moduleInput.fixturePath",
      "must contain exactly schemaVersion=external-module-fixture@1 and modules",
    );
  }
  const fixtureModules = normalizeExternalModules(record.modules);
  const fixtureRowsSha256 = externalModuleRowsSha256(fixtureModules);
  if (fixtureRowsSha256 !== moduleInput.rowsSha256) {
    throw new ContractValidationError(
      "external.moduleInput.rowsSha256",
      `checked fixture rows do not match embedded modules (fixture ${fixtureRowsSha256})`,
    );
  }
  if (canonicalJsonString(fixtureModules) !== canonicalJsonString(moduleInput.modules)) {
    throw new ContractValidationError(
      "external.moduleInput.modules",
      "checked fixture rows do not exactly match embedded normalized modules",
    );
  }
  return Buffer.from(fixtureBytes);
}

export interface VerifiedBuildInputFilesV1 {
  readonly paths: readonly string[];
  /** Returns a fresh copy so callers cannot mutate the captured snapshot. */
  read(path: string): Buffer;
}

/** Capture and verify every typed path/digest in the immutable BuildInputs file closure. */
export function verifyBuildInputFiles(
  input: BuildInputsV1,
  capturedRoot: string,
): VerifiedBuildInputFilesV1 {
  const normalized = normalizeBuildInputs(input);
  const captured = new Map<string, Buffer>();
  const record = (path: string, bytes: Buffer): void => {
    const existing = captured.get(path);
    if (existing && !existing.equals(bytes)) {
      throw new ContractValidationError(path, "was captured with conflicting bytes");
    }
    captured.set(path, Buffer.from(bytes));
  };
  const captureArtifact = (artifact: JsonGoldenArtifactV1): void => {
    record(artifact.path, captureVerifiedGoldenArtifact(capturedRoot, artifact));
  };
  for (const blob of [
    normalized.catalogs.assetCatalog,
    normalized.catalogs.materialBindings,
    normalized.catalogs.spritePrefabs,
    normalized.catalogs.structuralPrefabs,
    normalized.catalogs.masterPalette,
    normalized.catalogs.liberatedPaletteLut,
  ]) {
    captureArtifact(blob);
  }
  if (normalized.external.developmentBlockout) {
    captureArtifact(normalized.external.developmentBlockout);
  }
  if (normalized.external.moduleInput.mode === "checked-fixture") {
    record(
      normalized.external.moduleInput.fixturePath,
      verifyCheckedModuleFixture(capturedRoot, normalized.external.moduleInput),
    );
  }
  captureArtifact(normalized.compatibilityOracle.registry);
  for (const sameWorld of normalized.compatibilityOracle.sameWorldCases) {
    captureArtifact(sameWorld.response);
  }
  record(
    normalized.compatibilityOracle.wamProfile.goldenSource.path,
    verifyWamCompatibilityGolden(capturedRoot, normalized.compatibilityOracle.wamProfile),
  );

  const paths = Object.freeze([...captured.keys()].sort(compareUtf8));
  return Object.freeze({
    paths,
    read(path: string): Buffer {
      const bytes = captured.get(path);
      if (!bytes) throw new ContractValidationError(path, "is not in the verified input snapshot");
      return Buffer.from(bytes);
    },
  });
}
