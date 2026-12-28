import { posix, win32 } from "node:path";
import { slugToDistPath } from "../paths.ts";
import { canonicalJsonSha256, compareUtf8 } from "./canonical-json.ts";

/**
 * The complete set of migration switches captured in BuildInputsV1.
 *
 * This object is deliberately closed. In particular, module-source authority
 * is not a rollout flag: `ExternalModuleInputV1.mode` is its sole authority.
 * Environment adapters may construct this value once, but downstream build
 * stages must consume the captured value rather than reading the environment.
 */
export interface RolloutFlagsV1 {
  schemaVersion: "rollout-flags@1";
  includeLegacyRooms: boolean;
  includeDevelopmentBlockout: boolean;
  shelterProvider: "legacy-oracle" | "semantic-dual-run" | "semantic-primary";
  registryAuthority: "legacy-build-all-rooms" | "world-spec-shadow" | "world-spec-primary";
  publicationStrategy: "legacy-direct-upload" | "manifest-verified" | "two-phase-rollback";
}

/** A normalized row captured from the external module source. */
export interface ExternalModuleSnapshotV1 {
  schemaVersion: "external-module@1";
  moduleId: string;
  eventId: string;
  name: string;
  description: string | null;
  wave: number | null;
  capacity: number;
  waRoomSlug: string;
  moduleLaunchUrl: string | null;
}

export interface ProductionModuleSnapshotV1 {
  mode: "production-db";
  queryVersion: "modules-with-wa-room-slug-v1";
  rowsSha256: string;
  modules: ExternalModuleSnapshotV1[];
}

export interface CheckedModuleFixtureSnapshotV1 {
  mode: "checked-fixture";
  fixturePath: string;
  fixtureSha256: string;
  rowsSha256: string;
  modules: ExternalModuleSnapshotV1[];
}

/** The single, discriminated authority for external module rows. */
export type ExternalModuleInputV1 = ProductionModuleSnapshotV1 | CheckedModuleFixtureSnapshotV1;

/** Explicit approvals needed before migration authorities may be primary. */
export interface RolloutGateStatusV1 {
  shelterEquivalencePassed: boolean;
  registryPrimaryParityPassed: boolean;
  twoPhaseRollbackFailureTestsPassed: boolean;
}

export type BuildExecutionModeV1 = "production" | "test" | "offline-development";

export class RolloutContractError extends TypeError {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`Invalid map-generation input at ${path}: ${message}`);
    this.name = "RolloutContractError";
    this.path = path;
  }
}

const SHA256_HEX = /^[0-9a-f]{64}$/;
const UUID_LOWERCASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function plainRecord(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new RolloutContractError(path, "expected an object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new RolloutContractError(path, "expected a plain object");
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  path: string,
): void {
  const expectedSet = new Set(expected);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") {
      throw new RolloutContractError(path, "symbol-keyed fields are not allowed");
    }
    if (!expectedSet.has(key)) {
      throw new RolloutContractError(`${path}.${key}`, "unknown field");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
      throw new RolloutContractError(`${path}.${key}`, "must be an enumerable data field");
    }
  }
  for (const key of expected) {
    if (!Object.hasOwn(value, key)) {
      throw new RolloutContractError(`${path}.${key}`, "required field is missing");
    }
  }
}

function literal<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new RolloutContractError(path, `expected one of ${allowed.join(", ")}`);
  }
  return value as T;
}

function booleanValue(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") {
    throw new RolloutContractError(path, "expected a boolean");
  }
  return value;
}

function assertUnicodeScalars(value: string, path: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!Number.isInteger(next) || next < 0xdc00 || next > 0xdfff) {
        throw new RolloutContractError(path, "contains an unpaired high surrogate");
      }
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      throw new RolloutContractError(path, "contains an unpaired low surrogate");
    }
  }
}

function normalizedText(
  value: unknown,
  path: string,
  minimumScalars: number,
  maximumScalars: number,
): string {
  if (typeof value !== "string") {
    throw new RolloutContractError(path, "expected a string");
  }
  assertUnicodeScalars(value, path);
  const normalized = value.normalize("NFC");
  const scalarLength = Array.from(normalized).length;
  if (scalarLength < minimumScalars || scalarLength > maximumScalars) {
    throw new RolloutContractError(
      path,
      `expected ${minimumScalars}..${maximumScalars} Unicode scalar values`,
    );
  }
  return normalized;
}

function sha256(value: unknown, path: string): string {
  if (typeof value !== "string" || !SHA256_HEX.test(value)) {
    throw new RolloutContractError(path, "expected 64 lowercase hexadecimal SHA-256 digits");
  }
  return value;
}

function integerInRange(value: unknown, minimum: number, maximum: number, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new RolloutContractError(path, `expected a safe integer in ${minimum}..${maximum}`);
  }
  return Object.is(value, -0) ? 0 : (value as number);
}

function nullableInteger(value: unknown, path: string): number | null {
  return value === null ? null : integerInRange(value, 0, Number.MAX_SAFE_INTEGER, path);
}

function uuid(value: unknown, path: string): string {
  if (typeof value !== "string" || !UUID_LOWERCASE.test(value)) {
    throw new RolloutContractError(path, "expected a canonical lowercase UUID");
  }
  return value;
}

function repositoryRelativePath(value: unknown, path: string): string {
  const normalized = normalizedText(value, path, 1, 512);
  if (Buffer.byteLength(normalized, "utf8") > 512) {
    throw new RolloutContractError(path, "must contain at most 512 UTF-8 bytes");
  }
  const segments = normalized.split("/");
  if (
    posix.isAbsolute(normalized) ||
    win32.isAbsolute(normalized) ||
    normalized.includes("\\") ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new RolloutContractError(path, "expected a normalized repository-relative POSIX path");
  }
  return normalized;
}

/** Strictly parse and normalize the closed rollout-flags object. */
export function normalizeRolloutFlags(value: unknown): RolloutFlagsV1 {
  const input = plainRecord(value, "rollout");
  exactKeys(
    input,
    [
      "schemaVersion",
      "includeLegacyRooms",
      "includeDevelopmentBlockout",
      "shelterProvider",
      "registryAuthority",
      "publicationStrategy",
    ],
    "rollout",
  );

  return {
    schemaVersion: literal(input.schemaVersion, ["rollout-flags@1"], "rollout.schemaVersion"),
    includeLegacyRooms: booleanValue(input.includeLegacyRooms, "rollout.includeLegacyRooms"),
    includeDevelopmentBlockout: booleanValue(
      input.includeDevelopmentBlockout,
      "rollout.includeDevelopmentBlockout",
    ),
    shelterProvider: literal(
      input.shelterProvider,
      ["legacy-oracle", "semantic-dual-run", "semantic-primary"],
      "rollout.shelterProvider",
    ),
    registryAuthority: literal(
      input.registryAuthority,
      ["legacy-build-all-rooms", "world-spec-shadow", "world-spec-primary"],
      "rollout.registryAuthority",
    ),
    publicationStrategy: literal(
      input.publicationStrategy,
      ["legacy-direct-upload", "manifest-verified", "two-phase-rollback"],
      "rollout.publicationStrategy",
    ),
  };
}

/** Normalize one external module row without retaining database-only fields. */
export function normalizeExternalModule(value: unknown, index = 0): ExternalModuleSnapshotV1 {
  const path = `moduleInput.modules[${index}]`;
  const input = plainRecord(value, path);
  exactKeys(
    input,
    [
      "schemaVersion",
      "moduleId",
      "eventId",
      "name",
      "description",
      "wave",
      "capacity",
      "waRoomSlug",
      "moduleLaunchUrl",
    ],
    path,
  );

  const waRoomSlug = repositoryRelativePath(input.waRoomSlug, `${path}.waRoomSlug`);
  try {
    slugToDistPath(waRoomSlug);
  } catch (error) {
    throw new RolloutContractError(
      `${path}.waRoomSlug`,
      error instanceof Error ? error.message : "invalid map-storage WAM path",
    );
  }
  if (!/^maps\/modules\/[^/]+\.wam$/.test(waRoomSlug)) {
    throw new RolloutContractError(
      `${path}.waRoomSlug`,
      "current lobby compatibility requires maps/modules/<basename>.wam",
    );
  }
  if (input.moduleLaunchUrl !== null) {
    throw new RolloutContractError(
      `${path}.moduleLaunchUrl`,
      "must remain null until the database query exposes a reviewed source",
    );
  }

  return {
    schemaVersion: literal(input.schemaVersion, ["external-module@1"], `${path}.schemaVersion`),
    moduleId: uuid(input.moduleId, `${path}.moduleId`),
    eventId: uuid(input.eventId, `${path}.eventId`),
    name: normalizedText(input.name, `${path}.name`, 1, 200),
    description:
      input.description === null
        ? null
        : normalizedText(input.description, `${path}.description`, 0, 4000),
    wave: nullableInteger(input.wave, `${path}.wave`),
    capacity: integerInRange(input.capacity, 1, 12, `${path}.capacity`),
    waRoomSlug,
    moduleLaunchUrl: null,
  };
}

function compareModules(left: ExternalModuleSnapshotV1, right: ExternalModuleSnapshotV1): number {
  return (
    compareUtf8(left.waRoomSlug, right.waRoomSlug) || compareUtf8(left.moduleId, right.moduleId)
  );
}

/**
 * Normalize and sort captured module rows by `(waRoomSlug,moduleId)`.
 * Duplicate module IDs or storage paths are rejected before they can alias a
 * generated room.
 */
export function normalizeExternalModules(value: unknown): ExternalModuleSnapshotV1[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new RolloutContractError("moduleInput.modules", "expected a plain array");
  }
  if (value.length > 100_000) {
    throw new RolloutContractError("moduleInput.modules", "cannot contain more than 100,000 rows");
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new RolloutContractError(`moduleInput.modules[${index}]`, "sparse rows are forbidden");
    }
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol" || (key !== "length" && !/^(0|[1-9][0-9]*)$/.test(key))) {
      throw new RolloutContractError("moduleInput.modules", "non-index array fields are forbidden");
    }
  }
  const modules = value.map((module, index) => normalizeExternalModule(module, index));
  modules.sort(compareModules);

  const moduleIds = new Set<string>();
  const storagePaths = new Set<string>();
  const storageBasenames = new Set<string>();
  for (const module of modules) {
    if (moduleIds.has(module.moduleId)) {
      throw new RolloutContractError(
        "moduleInput.modules",
        `duplicate moduleId ${JSON.stringify(module.moduleId)}`,
      );
    }
    if (storagePaths.has(module.waRoomSlug)) {
      throw new RolloutContractError(
        "moduleInput.modules",
        `duplicate waRoomSlug ${JSON.stringify(module.waRoomSlug)}`,
      );
    }
    const basename = posix.basename(module.waRoomSlug);
    if (storageBasenames.has(basename)) {
      throw new RolloutContractError(
        "moduleInput.modules",
        `duplicate WAM basename ${JSON.stringify(basename)}`,
      );
    }
    moduleIds.add(module.moduleId);
    storagePaths.add(module.waRoomSlug);
    storageBasenames.add(basename);
  }

  return modules;
}

/**
 * Digest for the normalized external-module row array.
 *
 * The digest has a stable, versioned domain of its own, so it
 * cannot be confused with another canonical array hash.
 */
export function externalModuleRowsSha256(modules: readonly ExternalModuleSnapshotV1[]): string {
  return canonicalJsonSha256("dystopia/external-module-rows/v1", modules);
}

/** Construct a fail-closed, normalized production database snapshot. */
export function createProductionModuleInput(modules: unknown): ProductionModuleSnapshotV1 {
  const normalized = normalizeExternalModules(modules);
  return {
    mode: "production-db",
    queryVersion: "modules-with-wa-room-slug-v1",
    rowsSha256: externalModuleRowsSha256(normalized),
    modules: normalized,
  };
}

/** Construct a normalized offline/test fixture snapshot pinned by file digest. */
export function createCheckedModuleFixtureInput(input: {
  fixturePath: string;
  fixtureSha256: string;
  modules: unknown;
}): CheckedModuleFixtureSnapshotV1 {
  const modules = normalizeExternalModules(input.modules);
  return {
    mode: "checked-fixture",
    fixturePath: repositoryRelativePath(input.fixturePath, "moduleInput.fixturePath"),
    fixtureSha256: sha256(input.fixtureSha256, "moduleInput.fixtureSha256"),
    rowsSha256: externalModuleRowsSha256(modules),
    modules,
  };
}

/**
 * Strictly parse a serialized module-input snapshot and verify its row digest.
 * Unknown fields are rejected so a second source/rollout authority cannot be
 * smuggled into BuildInputs.
 */
export function normalizeExternalModuleInput(value: unknown): ExternalModuleInputV1 {
  const input = plainRecord(value, "moduleInput");
  const mode = literal(input.mode, ["production-db", "checked-fixture"], "moduleInput.mode");
  const modules = normalizeExternalModules(input.modules);
  const expectedRowsSha256 = externalModuleRowsSha256(modules);

  if (mode === "production-db") {
    exactKeys(input, ["mode", "queryVersion", "rowsSha256", "modules"], "moduleInput");
    const rowsSha256 = sha256(input.rowsSha256, "moduleInput.rowsSha256");
    if (rowsSha256 !== expectedRowsSha256) {
      throw new RolloutContractError(
        "moduleInput.rowsSha256",
        `does not match normalized modules (expected ${expectedRowsSha256})`,
      );
    }
    return {
      mode,
      queryVersion: literal(
        input.queryVersion,
        ["modules-with-wa-room-slug-v1"],
        "moduleInput.queryVersion",
      ),
      rowsSha256,
      modules,
    };
  }

  exactKeys(
    input,
    ["mode", "fixturePath", "fixtureSha256", "rowsSha256", "modules"],
    "moduleInput",
  );
  const rowsSha256 = sha256(input.rowsSha256, "moduleInput.rowsSha256");
  if (rowsSha256 !== expectedRowsSha256) {
    throw new RolloutContractError(
      "moduleInput.rowsSha256",
      `does not match normalized modules (expected ${expectedRowsSha256})`,
    );
  }
  return {
    mode,
    fixturePath: repositoryRelativePath(input.fixturePath, "moduleInput.fixturePath"),
    fixtureSha256: sha256(input.fixtureSha256, "moduleInput.fixtureSha256"),
    rowsSha256,
    modules,
  };
}

/**
 * Enforce environment-specific policy after both captured objects are final.
 * Gate booleans are explicit inputs; no process environment is consulted.
 */
export function assertRolloutPolicy(input: {
  executionMode: BuildExecutionModeV1;
  rollout: RolloutFlagsV1;
  moduleInput: ExternalModuleInputV1;
  gates?: Partial<RolloutGateStatusV1>;
}): void {
  const gates: RolloutGateStatusV1 = {
    shelterEquivalencePassed: false,
    registryPrimaryParityPassed: false,
    twoPhaseRollbackFailureTestsPassed: false,
    ...input.gates,
  };
  const violations: string[] = [];

  if (input.executionMode === "production") {
    if (input.rollout.includeDevelopmentBlockout) {
      violations.push("production builds cannot include the development blockout");
    }
    if (input.moduleInput.mode !== "production-db") {
      violations.push("production builds require moduleInput.mode=production-db");
    }
    if (input.rollout.shelterProvider === "semantic-primary" && !gates.shelterEquivalencePassed) {
      violations.push("semantic-primary Shelter requires the Shelter equivalence gate");
    }
    if (
      input.rollout.registryAuthority === "world-spec-primary" &&
      !gates.registryPrimaryParityPassed
    ) {
      violations.push("world-spec-primary registry requires the registry parity gate");
    }
    if (
      input.rollout.publicationStrategy === "two-phase-rollback" &&
      !gates.twoPhaseRollbackFailureTestsPassed
    ) {
      violations.push("two-phase rollback requires its pinned failure-test gate");
    }
  } else if (input.moduleInput.mode !== "checked-fixture") {
    violations.push(`${input.executionMode} builds require a digest-pinned checked fixture`);
  }

  if (violations.length > 0) {
    throw new RolloutContractError("buildInputs", violations.join("; "));
  }
}

/** Ensure the blockout flag and captured input-blob presence agree exactly. */
export function assertDevelopmentBlockoutCapture(
  rollout: RolloutFlagsV1,
  developmentBlockoutPresent: boolean,
): void {
  if (rollout.includeDevelopmentBlockout !== developmentBlockoutPresent) {
    throw new RolloutContractError(
      "buildInputs.external.developmentBlockout",
      rollout.includeDevelopmentBlockout
        ? "is required when includeDevelopmentBlockout is true"
        : "must be null when includeDevelopmentBlockout is false",
    );
  }
}
