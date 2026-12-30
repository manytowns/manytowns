import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { arch, platform, tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { PNG } from "pngjs";
import { catalogEntry, folderForSourcePath, type LicenseId } from "../packs/catalog.ts";
import { shippedPacks } from "../packs/shipped.ts";
import { gamePropLayers } from "./game-props.ts";
import { gamePropFile } from "./read-game-props.ts";
import type { ProcessedPack } from "../packs/types.ts";
import {
  buildGamePropAssetManifest,
  buildWorldPropAssetManifest,
  withGameManifest,
  worldPropManifestHealthIssues,
  type WorldPropAssetManifestV1,
} from "./asset-library/prop-asset-manifest.ts";
import {
  EVERY_SHEET_FOLDER,
  processAtlases,
  rewritePackGeometry,
  withBuildFilename,
} from "./build-lib.ts";
import { pngDimensions } from "./deploy-contract.ts";
import { REPO_ROOT } from "./env.ts";
import { DARKEST_SHADOW_ALPHA } from "./light/bake.ts";
import { EXTRUSION } from "./process-assets.ts";
import { shadowTilesetName } from "./room-finish.ts";
import { SCENE_MARKS_TILESET, sceneMarksPng } from "./scene-marks.ts";
import {
  renderShippedAttribution,
  shippedAttributionEntries,
  shippedCreditFiles,
  type ShippedCreditFile,
} from "./attribution.ts";
import { canonicalJsonSha256, canonicalJsonString, sha256Hex } from "./spec/canonical-json.ts";
import {
  captureCompilerFingerprint,
  type CompilerFingerprintV1,
} from "./spec/compiler-fingerprint.ts";
import { captureImmutableFiles, captureImmutableTree } from "./spec/immutable-file-snapshot.ts";
import { SYNTHETIC_PACK, syntheticPngBytes } from "./synthetic-pack.ts";
import { WORLD_TILE_PX } from "./tile-size.ts";
import {
  buildLpcCollection,
  renderCollectionManifest,
  type WokaCollectionEntry,
} from "./woka-collection.ts";
import { LPC_ROSTER_AUTHORITY } from "./woka-roster-authority.ts";

export const V5B_H_EVIDENCE_ARCHIVE_PATH = "evidence/v5b-h/v5b-h-evidence.json";
export const V5B_H_EVIDENCE_PATH_ENV = "WA_MAPS_V5B_H_EVIDENCE_PATH";
export const V5B_H_AUTHORIZATION_REFERENCE_ENV = "WA_MAPS_V5B_H_AUTHORIZATION_REFERENCE";

const INPUT_CLOSURE_DOMAIN = "dystopia/v5b-h-input-closure/v1";
const CONSUMER_CLOSURE_DOMAIN = "dystopia/v5b-h-consumer-closure/v1";
const OUTPUT_CLOSURE_DOMAIN = "dystopia/v5b-h-output-closure/v1";
const SHA256 = /^[0-9a-f]{64}$/;
const GIT_SHA = /^[0-9a-f]{40}$/;
const STABLE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PACK_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONTROL_OR_DELIMITER = /[\u0000-\u001f\u007f%?#]/u;
const CREDENTIAL_REFERENCE_TERM = /(?:bearer|password|secret|token)/iu;

export const V5B_H_REQUIRED_CHECKS = Object.freeze(
  [
    "atlases.production-parity",
    "compiler.clean",
    "credits.byte-parity",
    "mt-collection.byte-parity",
    "hydration.snapshot-confined",
    "inputs.complete",
    "runtime.closure",
    "woka.byte-parity",
  ].sort(compareUtf8),
);

export type V5bHMediaType =
  "application/json" | "image/png" | "text/csv" | "text/markdown" | "text/plain" | "text/xml";

export interface V5bHPixelDimensions {
  width: number;
  height: number;
}

export interface V5bHArtifactRef {
  path: string;
  mediaType: V5bHMediaType;
  sha256: string;
  byteLength: number;
  pixelDimensions: V5bHPixelDimensions | null;
}

export type V5bHSourceInputKind =
  | "atlas-source"
  | "credit-source"
  | "palette"
  | "liberated-lut"
  | "woka-source"
  | "mt-collection-source"
  | "tracked-manifest";

export interface V5bHSourceInput {
  kind: V5bHSourceInputKind;
  logicalId: string;
  electedLicense: LicenseId | string | null;
  artifact: V5bHArtifactRef;
}

export interface V5bHCompiledAtlas {
  packName: string;
  sourcePath: string;
  artifact: V5bHArtifactRef;
}

export type V5bHRuntimeArtifactKind = "attribution" | "credit" | "woka" | "mt-collection";

export interface V5bHRuntimeArtifact {
  kind: V5bHRuntimeArtifactKind;
  artifact: V5bHArtifactRef;
}

export interface V5bHEvidenceV1 {
  schemaVersion: "v5b-h-evidence@1";
  gate: "V5b-H";
  claim: "production-art-and-elected-credit-byte-parity";
  fixtureProfile: "hydrated-production";
  publishable: true;
  status: "pass";
  authorizationReference: string;
  source: {
    gitCommitSha: string;
    compilerSourceTreeSha256: string;
    generatorVersion: string;
  };
  toolchain: {
    platform: "linux";
    architecture: string;
    nodeVersion: string;
    zlibVersion: string;
    pngEncoder: "pngjs-sync-write-lockfile-pinned";
  };
  scope: {
    mapAtlases: "complete";
    electedCredits: "complete";
    wokaCollection: "complete";
    mtEntityCollection: "complete";
  };
  sourceInputs: V5bHSourceInput[];
  compiledAtlases: V5bHCompiledAtlas[];
  runtimeArtifacts: V5bHRuntimeArtifact[];
  syntheticAtlas: V5bHArtifactRef;
  lpcManifest: V5bHArtifactRef;
  closures: {
    consumerSha256: string;
    inputSha256: string;
    outputSha256: string;
  };
  checks: string[];
}

export interface V5bHHydratedSnapshot {
  repositoryRoot: string;
  files: ReadonlyMap<string, Buffer>;
  atlasSourceBytes: ReadonlyMap<string, Uint8Array>;
  creditSourceBytes: ReadonlyMap<string, Uint8Array>;
  lpcSourceBytes: ReadonlyMap<string, Uint8Array>;
  mtCollectionSourceBytes: ReadonlyMap<string, Uint8Array>;
  /** Keyed by repository-relative palette/support paths. */
  supportSourceBytes: ReadonlyMap<string, Uint8Array>;
  propManifest: WorldPropAssetManifestV1;
}

export class V5bHEvidenceError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(`V5b-H evidence: ${message}`, options);
    this.name = "V5bHEvidenceError";
  }
}

/** A game's part of the inputs lies in its own folder, as its setting's and that of each pack do. */
const OF_GAME = /^(?:games|themes)\/[a-z0-9]+(?:-[a-z0-9]+)*\//u;
const ART_PATH = /^(?:(?:games|themes)\/[a-z0-9]+(?:-[a-z0-9]+)*\/)?assets\//u;
const GAME_MANIFEST = /^(?:games|themes)\/[a-z0-9]+(?:-[a-z0-9]+)*\/props\/manifest\.json$/u;
const ENGINE_MANIFEST = "packages/wa-maps/generated/prop-asset-manifest.json";

function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function exactObject(
  value: unknown,
  keys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new V5bHEvidenceError(`${label} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort(compareUtf8);
  const expected = [...keys].sort(compareUtf8);
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new V5bHEvidenceError(`${label} has unexpected fields`);
  }
  return record;
}

function plainString(value: unknown, label: string, maximum = 512): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value !== value.normalize("NFC") ||
    Buffer.byteLength(value, "utf8") > maximum ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new V5bHEvidenceError(`${label} must be bounded plain NFC text`);
  }
  return value;
}

function validateAuthorizationReference(value: unknown): string {
  const reference = plainString(value, "authorizationReference", 128);
  if (!STABLE_REFERENCE.test(reference) || CREDENTIAL_REFERENCE_TERM.test(reference)) {
    throw new V5bHEvidenceError("authorizationReference must be a nonsecret stable reference");
  }
  return reference;
}

function safePath(value: unknown, label: string): string {
  const path = plainString(value, label, 1024);
  if (
    posix.isAbsolute(path) ||
    /^[A-Za-z]:/u.test(path) ||
    path.includes("\\") ||
    CONTROL_OR_DELIMITER.test(path) ||
    path !== path.trim() ||
    path
      .split("/")
      .some(
        (segment) =>
          segment === "" ||
          segment === "." ||
          segment === ".." ||
          Buffer.byteLength(segment, "utf8") > 255,
      )
  ) {
    throw new V5bHEvidenceError(`${label} must be a canonical POSIX-relative path`);
  }
  return path;
}

function sha256(value: unknown, label: string): string {
  if (typeof value !== "string" || !SHA256.test(value)) {
    throw new V5bHEvidenceError(`${label} must be a lowercase SHA-256 digest`);
  }
  return value;
}

function nonnegativeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new V5bHEvidenceError(`${label} must be a non-negative safe integer`);
  }
  return value as number;
}

function positiveInteger(value: unknown, label: string): number {
  const integer = nonnegativeInteger(value, label);
  if (integer < 1) throw new V5bHEvidenceError(`${label} must be positive`);
  return integer;
}

function parseDimensions(value: unknown, label: string): V5bHPixelDimensions | null {
  if (value === null) return null;
  const dimensions = exactObject(value, ["width", "height"], label);
  return {
    width: positiveInteger(dimensions.width, `${label}.width`),
    height: positiveInteger(dimensions.height, `${label}.height`),
  };
}

function parseArtifact(value: unknown, label: string): V5bHArtifactRef {
  const artifact = exactObject(
    value,
    ["path", "mediaType", "sha256", "byteLength", "pixelDimensions"],
    label,
  );
  const mediaType = plainString(artifact.mediaType, `${label}.mediaType`) as V5bHMediaType;
  if (
    ![
      "application/json",
      "image/png",
      "text/csv",
      "text/markdown",
      "text/plain",
      "text/xml",
    ].includes(mediaType)
  ) {
    throw new V5bHEvidenceError(`${label}.mediaType is not supported`);
  }
  const pixelDimensions = parseDimensions(artifact.pixelDimensions, `${label}.pixelDimensions`);
  if ((mediaType === "image/png") !== (pixelDimensions !== null)) {
    throw new V5bHEvidenceError(`${label}.pixelDimensions must be present exactly for PNGs`);
  }
  return {
    path: safePath(artifact.path, `${label}.path`),
    mediaType,
    sha256: sha256(artifact.sha256, `${label}.sha256`),
    byteLength: nonnegativeInteger(artifact.byteLength, `${label}.byteLength`),
    pixelDimensions,
  };
}

function isBytewiseSortedUnique(values: readonly string[]): boolean {
  return values.every((value, index) => index === 0 || compareUtf8(values[index - 1]!, value) < 0);
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

function sameArtifactContent(left: V5bHArtifactRef, right: V5bHArtifactRef): boolean {
  return (
    left.mediaType === right.mediaType &&
    left.sha256 === right.sha256 &&
    left.byteLength === right.byteLength &&
    canonicalJsonString(left.pixelDimensions) === canonicalJsonString(right.pixelDimensions)
  );
}

function sourceInputProjection(input: V5bHSourceInput) {
  return {
    kind: input.kind,
    logicalId: input.logicalId,
    electedLicense: input.electedLicense,
    artifact: input.artifact,
  };
}

function consumerProjection(evidence: Pick<V5bHEvidenceV1, "sourceInputs" | "compiledAtlases">) {
  return {
    atlasConsumers: evidence.compiledAtlases.map((atlas) => ({
      packName: atlas.packName,
      sourcePath: atlas.sourcePath,
    })),
    creditConsumers: evidence.sourceInputs
      .filter((input) => input.kind === "credit-source")
      .map((input) => ({
        logicalId: input.logicalId,
        sourcePath: input.artifact.path,
      })),
  };
}

function inputProjection(evidence: Pick<V5bHEvidenceV1, "sourceInputs">) {
  return evidence.sourceInputs.map(sourceInputProjection);
}

function outputProjection(
  evidence: Pick<
    V5bHEvidenceV1,
    "compiledAtlases" | "runtimeArtifacts" | "syntheticAtlas" | "lpcManifest"
  >,
) {
  return {
    compiledAtlases: evidence.compiledAtlases,
    runtimeArtifacts: evidence.runtimeArtifacts,
    syntheticAtlas: evidence.syntheticAtlas,
    lpcManifest: evidence.lpcManifest,
  };
}

function expectedClosures(
  evidence: Pick<
    V5bHEvidenceV1,
    "sourceInputs" | "compiledAtlases" | "runtimeArtifacts" | "syntheticAtlas" | "lpcManifest"
  >,
) {
  return {
    consumerSha256: canonicalJsonSha256(CONSUMER_CLOSURE_DOMAIN, consumerProjection(evidence)),
    inputSha256: canonicalJsonSha256(INPUT_CLOSURE_DOMAIN, inputProjection(evidence)),
    outputSha256: canonicalJsonSha256(OUTPUT_CLOSURE_DOMAIN, outputProjection(evidence)),
  };
}

export function validateV5bHEvidence(value: unknown): V5bHEvidenceV1 {
  const root = exactObject(
    value,
    [
      "schemaVersion",
      "gate",
      "claim",
      "fixtureProfile",
      "publishable",
      "status",
      "authorizationReference",
      "source",
      "toolchain",
      "scope",
      "sourceInputs",
      "compiledAtlases",
      "runtimeArtifacts",
      "syntheticAtlas",
      "lpcManifest",
      "closures",
      "checks",
    ],
    "root",
  );
  if (
    root.schemaVersion !== "v5b-h-evidence@1" ||
    root.gate !== "V5b-H" ||
    root.claim !== "production-art-and-elected-credit-byte-parity" ||
    root.fixtureProfile !== "hydrated-production" ||
    root.publishable !== true ||
    root.status !== "pass"
  ) {
    throw new V5bHEvidenceError("root gate/profile/status fields do not describe passed V5b-H");
  }
  const reviewedAuthorizationReference = validateAuthorizationReference(
    root.authorizationReference,
  );

  const sourceRecord = exactObject(
    root.source,
    ["gitCommitSha", "compilerSourceTreeSha256", "generatorVersion"],
    "source",
  );
  const gitCommitSha = plainString(sourceRecord.gitCommitSha, "source.gitCommitSha");
  if (!GIT_SHA.test(gitCommitSha)) {
    throw new V5bHEvidenceError("source.gitCommitSha must be a full lowercase Git SHA-1");
  }
  const source = {
    gitCommitSha,
    compilerSourceTreeSha256: sha256(
      sourceRecord.compilerSourceTreeSha256,
      "source.compilerSourceTreeSha256",
    ),
    generatorVersion: plainString(sourceRecord.generatorVersion, "source.generatorVersion"),
  };

  const toolchainRecord = exactObject(
    root.toolchain,
    ["platform", "architecture", "nodeVersion", "zlibVersion", "pngEncoder"],
    "toolchain",
  );
  if (
    toolchainRecord.platform !== "linux" ||
    toolchainRecord.pngEncoder !== "pngjs-sync-write-lockfile-pinned"
  ) {
    throw new V5bHEvidenceError("toolchain must use Linux and the pinned pngjs encoder");
  }
  const toolchain = {
    platform: "linux" as const,
    architecture: plainString(toolchainRecord.architecture, "toolchain.architecture"),
    nodeVersion: plainString(toolchainRecord.nodeVersion, "toolchain.nodeVersion"),
    zlibVersion: plainString(toolchainRecord.zlibVersion, "toolchain.zlibVersion"),
    pngEncoder: "pngjs-sync-write-lockfile-pinned" as const,
  };

  const scopeRecord = exactObject(
    root.scope,
    ["mapAtlases", "electedCredits", "wokaCollection", "mtEntityCollection"],
    "scope",
  );
  if (
    scopeRecord.mapAtlases !== "complete" ||
    scopeRecord.electedCredits !== "complete" ||
    scopeRecord.wokaCollection !== "complete" ||
    scopeRecord.mtEntityCollection !== "complete"
  ) {
    throw new V5bHEvidenceError("every production-art scope must be complete");
  }
  const scope = {
    mapAtlases: "complete" as const,
    electedCredits: "complete" as const,
    wokaCollection: "complete" as const,
    mtEntityCollection: "complete" as const,
  };

  if (!Array.isArray(root.sourceInputs) || root.sourceInputs.length === 0) {
    throw new V5bHEvidenceError("sourceInputs must be a non-empty array");
  }
  const sourceInputKinds = new Set<V5bHSourceInputKind>([
    "atlas-source",
    "credit-source",
    "palette",
    "liberated-lut",
    "woka-source",
    "mt-collection-source",
    "tracked-manifest",
  ]);
  const sourceInputs = root.sourceInputs.map((candidate, index): V5bHSourceInput => {
    const record = exactObject(
      candidate,
      ["kind", "logicalId", "electedLicense", "artifact"],
      `sourceInputs[${index}]`,
    );
    if (!sourceInputKinds.has(record.kind as V5bHSourceInputKind)) {
      throw new V5bHEvidenceError(`sourceInputs[${index}].kind is unsupported`);
    }
    const electedLicense =
      record.electedLicense === null
        ? null
        : plainString(record.electedLicense, `sourceInputs[${index}].electedLicense`, 128);
    if (
      (record.kind === "atlas-source" || record.kind === "credit-source") &&
      electedLicense === null
    ) {
      throw new V5bHEvidenceError(
        `sourceInputs[${index}].electedLicense is required for shipped atlas and credit bytes`,
      );
    }
    return {
      kind: record.kind as V5bHSourceInputKind,
      logicalId: plainString(record.logicalId, `sourceInputs[${index}].logicalId`, 512),
      electedLicense,
      artifact: parseArtifact(record.artifact, `sourceInputs[${index}].artifact`),
    };
  });
  const sourceKeys = sourceInputs.map(
    (input) => `${input.artifact.path}\u0000${input.kind}\u0000${input.logicalId}`,
  );
  if (!isBytewiseSortedUnique(sourceKeys)) {
    throw new V5bHEvidenceError("sourceInputs must be unique and bytewise sorted");
  }

  if (!Array.isArray(root.compiledAtlases) || root.compiledAtlases.length === 0) {
    throw new V5bHEvidenceError("compiledAtlases must be a non-empty array");
  }
  const compiledAtlases = root.compiledAtlases.map((candidate, index): V5bHCompiledAtlas => {
    const record = exactObject(
      candidate,
      ["packName", "sourcePath", "artifact"],
      `compiledAtlases[${index}]`,
    );
    const packName = plainString(record.packName, `compiledAtlases[${index}].packName`, 160);
    if (!PACK_NAME.test(packName) || packName === "synthetic" || packName === SYNTHETIC_PACK.name) {
      throw new V5bHEvidenceError(`compiledAtlases[${index}].packName is invalid`);
    }
    const sourcePath = safePath(record.sourcePath, `compiledAtlases[${index}].sourcePath`);
    const artifact = parseArtifact(record.artifact, `compiledAtlases[${index}].artifact`);
    if (artifact.path !== `tilesets/${packName}.png` || artifact.mediaType !== "image/png") {
      throw new V5bHEvidenceError(
        `compiledAtlases[${index}].artifact must be the logical PNG for its pack`,
      );
    }
    return { packName, sourcePath, artifact };
  });
  if (!isBytewiseSortedUnique(compiledAtlases.map((atlas) => atlas.packName))) {
    throw new V5bHEvidenceError("compiledAtlases must be unique and bytewise sorted by packName");
  }

  if (!Array.isArray(root.runtimeArtifacts) || root.runtimeArtifacts.length === 0) {
    throw new V5bHEvidenceError("runtimeArtifacts must be a non-empty array");
  }
  const runtimeKinds = new Set<V5bHRuntimeArtifactKind>([
    "attribution",
    "credit",
    "woka",
    "mt-collection",
  ]);
  const runtimeArtifacts = root.runtimeArtifacts.map((candidate, index): V5bHRuntimeArtifact => {
    const record = exactObject(candidate, ["kind", "artifact"], `runtimeArtifacts[${index}]`);
    if (!runtimeKinds.has(record.kind as V5bHRuntimeArtifactKind)) {
      throw new V5bHEvidenceError(`runtimeArtifacts[${index}].kind is unsupported`);
    }
    const artifact = parseArtifact(record.artifact, `runtimeArtifacts[${index}].artifact`);
    if (
      artifact.path.toLowerCase().endsWith(".png") &&
      (!artifact.path.endsWith(".png") || artifact.mediaType !== "image/png")
    ) {
      throw new V5bHEvidenceError(
        `runtimeArtifacts[${index}] PNG path and mediaType are inconsistent`,
      );
    }
    return {
      kind: record.kind as V5bHRuntimeArtifactKind,
      artifact,
    };
  });
  if (!isBytewiseSortedUnique(runtimeArtifacts.map((entry) => entry.artifact.path))) {
    throw new V5bHEvidenceError(
      "runtimeArtifacts must be unique and bytewise sorted by artifact path",
    );
  }

  const syntheticAtlas = parseArtifact(root.syntheticAtlas, "syntheticAtlas");
  if (
    syntheticAtlas.path !== "tilesets/synthetic.png" ||
    syntheticAtlas.mediaType !== "image/png"
  ) {
    throw new V5bHEvidenceError("syntheticAtlas must be tilesets/synthetic.png");
  }
  const lpcManifest = parseArtifact(root.lpcManifest, "lpcManifest");
  if (lpcManifest.path !== "lpc-collection.json" || lpcManifest.mediaType !== "application/json") {
    throw new V5bHEvidenceError("lpcManifest must be lpc-collection.json");
  }

  const presentSourceKinds = new Set(sourceInputs.map((input) => input.kind));
  if (
    presentSourceKinds.size !== sourceInputKinds.size ||
    [...sourceInputKinds].some((kind) => !presentSourceKinds.has(kind))
  ) {
    throw new V5bHEvidenceError("sourceInputs do not cover every required production input kind");
  }
  const logicalPathsFor = (kind: V5bHSourceInputKind) =>
    sourceInputs
      .filter((input) => input.kind === kind)
      .map((input, index) => safePath(input.logicalId, `${kind} logicalId[${index}]`));
  const atlasInputPaths = sourceInputs
    .filter((input) => input.kind === "atlas-source")
    .map((input) => input.artifact.path);
  if (
    new Set(atlasInputPaths).size !== atlasInputPaths.length ||
    sourceInputs
      .filter((input) => input.kind === "atlas-source")
      .some(
        (input) =>
          input.logicalId !== input.artifact.path ||
          !ART_PATH.test(input.artifact.path) ||
          !input.artifact.path.endsWith(".png") ||
          input.artifact.mediaType !== "image/png",
      ) ||
    !sameStringSet(
      new Set(atlasInputPaths),
      new Set(compiledAtlases.map((atlas) => atlas.sourcePath)),
    )
  ) {
    throw new V5bHEvidenceError("atlas source inputs do not close compiled atlas consumers");
  }
  const runtimePathsFor = (kind: V5bHRuntimeArtifactKind) =>
    new Set(
      runtimeArtifacts.filter((entry) => entry.kind === kind).map((entry) => entry.artifact.path),
    );
  const runtimeByPath = new Map(
    runtimeArtifacts.map((entry) => [entry.artifact.path, entry] as const),
  );
  const creditLogicalPaths = logicalPathsFor("credit-source");
  if (
    new Set(creditLogicalPaths).size !== creditLogicalPaths.length ||
    !sameStringSet(new Set(creditLogicalPaths), runtimePathsFor("credit")) ||
    sourceInputs
      .filter((input) => input.kind === "credit-source")
      .some((input) => {
        const output = runtimeByPath.get(input.logicalId);
        const expectedSourcePath = input.logicalId.replace(/^credits\//u, "assets/");
        const own = input.artifact.path.replace(OF_GAME, "");
        return (
          !input.logicalId.startsWith("credits/") ||
          own !== expectedSourcePath ||
          !output ||
          !sameArtifactContent(input.artifact, output.artifact)
        );
      })
  ) {
    throw new V5bHEvidenceError("credit source inputs do not close runtime credit outputs");
  }
  const wokaLogicalPaths = logicalPathsFor("woka-source");
  if (
    new Set(wokaLogicalPaths).size !== wokaLogicalPaths.length ||
    wokaLogicalPaths.filter((path) => path === "manifest.json").length !== 1 ||
    !sameStringSet(
      new Set(
        wokaLogicalPaths
          .filter((path) => path !== "manifest.json")
          .map((path) => `wokas/lpc/${path}`),
      ),
      runtimePathsFor("woka"),
    ) ||
    sourceInputs
      .filter((input) => input.kind === "woka-source")
      .some((input) => {
        const output = runtimeByPath.get(`wokas/lpc/${input.logicalId}`);
        return (
          input.artifact.path !== `packages/wa-maps/.lpc-wokas/${input.logicalId}` ||
          (input.logicalId !== "manifest.json" &&
            (!output || !sameArtifactContent(input.artifact, output.artifact)))
        );
      })
  ) {
    throw new V5bHEvidenceError("WOKA source inputs do not close runtime WOKA outputs");
  }
  const mtLogicalPaths = logicalPathsFor("mt-collection-source");
  if (
    new Set(mtLogicalPaths).size !== mtLogicalPaths.length ||
    !mtLogicalPaths.includes("PropCollection.json") ||
    !sameStringSet(
      new Set(mtLogicalPaths.map((path) => `collections/props/${path}`)),
      runtimePathsFor("mt-collection"),
    ) ||
    sourceInputs
      .filter((input) => input.kind === "mt-collection-source")
      .some((input) => {
        const output = runtimeByPath.get(`collections/props/${input.logicalId}`);
        return (
          input.artifact.path !== `assets/lpc-composed/props/${input.logicalId}` ||
          !output ||
          !sameArtifactContent(input.artifact, output.artifact)
        );
      })
  ) {
    throw new V5bHEvidenceError("prop source inputs do not close runtime collection outputs");
  }
  const exactSingletonSource = (
    kind: "palette" | "liberated-lut" | "tracked-manifest",
    path: string,
  ) => {
    const inputs = sourceInputs.filter(
      (input) => input.kind === kind && !GAME_MANIFEST.test(input.artifact.path),
    );
    return (
      inputs.length === 1 &&
      inputs[0]!.logicalId === path &&
      inputs[0]!.artifact.path === path &&
      inputs[0]!.artifact.mediaType === "application/json" &&
      inputs[0]!.electedLicense === null
    );
  };
  const gameManifests = sourceInputs.filter((input) => GAME_MANIFEST.test(input.artifact.path));
  if (
    new Set(gameManifests.map(({ logicalId }) => logicalId)).size !== gameManifests.length ||
    gameManifests.some(
      ({ kind, logicalId, artifact, electedLicense }) =>
        kind !== "tracked-manifest" ||
        logicalId !== artifact.path ||
        artifact.mediaType !== "application/json" ||
        electedLicense !== null,
    ) ||
    !exactSingletonSource("palette", "packages/wa-maps/palette/master-palette.json") ||
    !exactSingletonSource("liberated-lut", "packages/wa-maps/palette/liberated-lut.json") ||
    !exactSingletonSource("tracked-manifest", ENGINE_MANIFEST)
  ) {
    throw new V5bHEvidenceError("support input bindings are incomplete or ambiguous");
  }
  const attributionOutputs = runtimeArtifacts.filter(
    (entry) => entry.kind === "attribution" && entry.artifact.path === "ATTRIBUTION.md",
  );
  if (
    attributionOutputs.length !== 1 ||
    runtimeArtifacts.some(
      (entry) => entry.kind === "attribution" && entry.artifact.path !== "ATTRIBUTION.md",
    )
  ) {
    throw new V5bHEvidenceError("runtime attribution binding is incomplete or ambiguous");
  }

  const closuresRecord = exactObject(
    root.closures,
    ["consumerSha256", "inputSha256", "outputSha256"],
    "closures",
  );
  const closures = {
    consumerSha256: sha256(closuresRecord.consumerSha256, "closures.consumerSha256"),
    inputSha256: sha256(closuresRecord.inputSha256, "closures.inputSha256"),
    outputSha256: sha256(closuresRecord.outputSha256, "closures.outputSha256"),
  };
  if (!Array.isArray(root.checks)) {
    throw new V5bHEvidenceError("checks must be an array");
  }
  const checks = root.checks.map((check, index) => plainString(check, `checks[${index}]`, 128));
  if (
    checks.length !== V5B_H_REQUIRED_CHECKS.length ||
    checks.some((check, index) => check !== V5B_H_REQUIRED_CHECKS[index])
  ) {
    throw new V5bHEvidenceError("checks must equal the complete sorted V5b-H check set");
  }

  const evidence: V5bHEvidenceV1 = {
    schemaVersion: "v5b-h-evidence@1",
    gate: "V5b-H",
    claim: "production-art-and-elected-credit-byte-parity",
    fixtureProfile: "hydrated-production",
    publishable: true,
    status: "pass",
    authorizationReference: reviewedAuthorizationReference,
    source,
    toolchain,
    scope,
    sourceInputs,
    compiledAtlases,
    runtimeArtifacts,
    syntheticAtlas,
    lpcManifest,
    closures,
    checks,
  };
  const expected = expectedClosures(evidence);
  if (
    closures.consumerSha256 !== expected.consumerSha256 ||
    closures.inputSha256 !== expected.inputSha256 ||
    closures.outputSha256 !== expected.outputSha256
  ) {
    throw new V5bHEvidenceError("closure digests do not match the evidence projections");
  }
  return evidence;
}

export function renderV5bHEvidence(value: V5bHEvidenceV1): Buffer {
  const evidence = validateV5bHEvidence(value);
  return Buffer.from(`${canonicalJsonString(evidence)}\n`, "utf8");
}

export interface AssembleV5bHEvidenceOptions {
  authorizationReference: string;
  source: V5bHEvidenceV1["source"];
  toolchain: V5bHEvidenceV1["toolchain"];
  sourceInputs: V5bHSourceInput[];
  compiledAtlases: V5bHCompiledAtlas[];
  runtimeArtifacts: V5bHRuntimeArtifact[];
  syntheticAtlas: V5bHArtifactRef;
  lpcManifest: V5bHArtifactRef;
}

/**
 * Assemble the one canonical evidence shape and derive all closure claims.
 *
 * Production capture supplies real snapshot-derived entries. Tests use this
 * pure seam to build complete miniature archives without weakening validation.
 */
export function assembleV5bHEvidence(options: AssembleV5bHEvidenceOptions): V5bHEvidenceV1 {
  const partial = {
    sourceInputs: options.sourceInputs,
    compiledAtlases: options.compiledAtlases,
    runtimeArtifacts: options.runtimeArtifacts,
    syntheticAtlas: options.syntheticAtlas,
    lpcManifest: options.lpcManifest,
  };
  return validateV5bHEvidence({
    schemaVersion: "v5b-h-evidence@1",
    gate: "V5b-H",
    claim: "production-art-and-elected-credit-byte-parity",
    fixtureProfile: "hydrated-production",
    publishable: true,
    status: "pass",
    authorizationReference: options.authorizationReference,
    source: options.source,
    toolchain: options.toolchain,
    scope: {
      mapAtlases: "complete",
      electedCredits: "complete",
      wokaCollection: "complete",
      mtEntityCollection: "complete",
    },
    ...partial,
    closures: expectedClosures(partial),
    checks: [...V5B_H_REQUIRED_CHECKS],
  });
}

export function parseV5bHEvidenceBytes(bytes: Uint8Array): V5bHEvidenceV1 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
  } catch (error) {
    throw new V5bHEvidenceError("document is not valid JSON", { cause: error });
  }
  const evidence = validateV5bHEvidence(parsed);
  if (!Buffer.from(bytes).equals(renderV5bHEvidence(evidence))) {
    throw new V5bHEvidenceError("document bytes are not canonical dystopia-cjson-v1 plus LF");
  }
  return evidence;
}

function artifactMediaType(path: string): V5bHMediaType {
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".json")) return "application/json";
  if (path.endsWith(".md")) return "text/markdown";
  if (path.endsWith(".csv")) return "text/csv";
  if (path.endsWith(".xml") || path.endsWith(".tsx")) return "text/xml";
  return "text/plain";
}

function artifactRef(path: string, bytes: Uint8Array): V5bHArtifactRef {
  const mediaType = artifactMediaType(path);
  return {
    path,
    mediaType,
    sha256: sha256Hex(bytes),
    byteLength: bytes.byteLength,
    pixelDimensions: mediaType === "image/png" ? pngDimensions(bytes) : null,
  };
}

function repositoryPath(repositoryRoot: string, absolutePath: string): string {
  const root = resolve(repositoryRoot);
  const target = resolve(absolutePath);
  const candidate = relative(root, target).split(sep).join("/");
  return safePath(candidate, "repository source path");
}

function stripPrefix(path: string, prefix: string): string {
  if (!path.startsWith(prefix)) {
    throw new V5bHEvidenceError(`${path} is outside expected snapshot prefix ${prefix}`);
  }
  return path.slice(prefix.length);
}

function subset(
  files: ReadonlyMap<string, Buffer>,
  prefix: string,
): ReadonlyMap<string, Uint8Array> {
  return new Map(
    [...files]
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, bytes]) => [stripPrefix(path, prefix), bytes] as const)
      .sort(([left], [right]) => compareUtf8(left, right)),
  );
}

function expectedDrProjection(manifest: WorldPropAssetManifestV1) {
  const collection = manifest.items
    .map((item) => ({
      id: item.manifestKey,
      name: item.displayName,
      tags: item.tags,
      imagePath: item.imagePath,
      direction: "Down",
      color: "default",
      ...(item.collisionGrid === null ? {} : { collisionGrid: item.collisionGrid }),
    }))
    .sort(
      (left, right) =>
        compareUtf8(left.tags[0]!, right.tags[0]!) ||
        compareUtf8(left.name, right.name) ||
        compareUtf8(left.id, right.id),
    );
  return {
    collectionName: manifest.collectionName,
    tags: [],
    version: "1",
    collection,
  };
}

function readTrackedManifest(
  bytes: Buffer | undefined,
  current: WorldPropAssetManifestV1,
): WorldPropAssetManifestV1 {
  if (!bytes) throw new V5bHEvidenceError("tracked world-prop manifest was not captured");
  let manifest: unknown;
  try {
    manifest = JSON.parse(bytes.toString("utf8")) as unknown;
  } catch (error) {
    throw new V5bHEvidenceError("tracked world-prop manifest is invalid JSON", { cause: error });
  }
  if (worldPropManifestHealthIssues(manifest).length > 0) {
    throw new V5bHEvidenceError("tracked world-prop manifest is unhealthy");
  }
  if (canonicalJsonString(manifest) !== canonicalJsonString(current)) {
    throw new V5bHEvidenceError("tracked world-prop manifest is stale");
  }
  return manifest as WorldPropAssetManifestV1;
}

/** Capture every ignored byte that can enter a production world release exactly once. */
export function captureV5bHHydratedSnapshot(
  repositoryRoot = REPO_ROOT,
  packs: readonly ProcessedPack[] = shippedPacks(),
): V5bHHydratedSnapshot {
  if (platform() !== "linux") {
    throw new V5bHEvidenceError("hydrated snapshot capture requires Linux");
  }
  const root = resolve(repositoryRoot);
  // One that brings only ground has no manifest.
  const layers = gamePropLayers().filter(({ sheets }) => sheets.length > 0);
  const manifestPaths = [
    ENGINE_MANIFEST,
    ...layers.map(({ game }) => gamePropFile(game, "manifest.json")),
  ];
  const trackedManifestSnapshot = captureImmutableFiles(root, manifestPaths);
  const [engineManifest, ...gameManifests] = manifestPaths.map((path, index) =>
    readTrackedManifest(
      trackedManifestSnapshot.get(path),
      index === 0 ? buildWorldPropAssetManifest() : buildGamePropAssetManifest(layers[index - 1]),
    ),
  );
  const typedManifest = gameManifests.reduce(withGameManifest, engineManifest!);

  const atlasPaths = packs.map((pack) => repositoryPath(root, pack.source.image));
  const creditFiles = shippedCreditFiles();
  const creditPaths = creditFiles.map((credit) => credit.sourcePath);
  const supportPaths = [
    "packages/wa-maps/palette/master-palette.json",
    "packages/wa-maps/palette/liberated-lut.json",
  ];
  const wokaPrefix = "packages/wa-maps/.lpc-wokas/";
  const wokaPaths = [
    `${wokaPrefix}manifest.json`,
    `${wokaPrefix}CREDITS.md`,
    ...LPC_ROSTER_AUTHORITY.flatMap((entry) => [
      `${wokaPrefix}${entry.file}`,
      `${wokaPrefix}${entry.provenance}`,
    ]),
  ];
  const files = captureImmutableFiles(root, [
    ...new Set([...atlasPaths, ...creditPaths, ...supportPaths, ...wokaPaths]),
  ]);

  const mtPrefix = "assets/lpc-composed/props/";
  const expectedDrFiles = [
    `${mtPrefix}PropCollection.json`,
    ...typedManifest.items.map((item) => `${mtPrefix}${item.imagePath}`),
  ].sort(compareUtf8);
  const mtFiles = captureImmutableTree(root, "assets/lpc-composed/props", {
    expectedFiles: expectedDrFiles,
  });
  const allFiles = new Map(
    [...trackedManifestSnapshot, ...files, ...mtFiles].sort(([left], [right]) =>
      compareUtf8(left, right),
    ),
  );
  const mtCollection = allFiles.get(`${mtPrefix}PropCollection.json`);
  if (!mtCollection) throw new V5bHEvidenceError("PropCollection.json was not captured");
  let mtDocument: unknown;
  try {
    mtDocument = JSON.parse(mtCollection.toString("utf8")) as unknown;
  } catch (error) {
    throw new V5bHEvidenceError("PropCollection.json is invalid JSON", { cause: error });
  }
  if (
    canonicalJsonString(mtDocument) !== canonicalJsonString(expectedDrProjection(typedManifest))
  ) {
    throw new V5bHEvidenceError("PropCollection.json does not match the tracked prop manifest");
  }

  const atlasSourceBytes = new Map<string, Uint8Array>();
  for (const pack of packs) {
    const path = repositoryPath(root, pack.source.image);
    const bytes = allFiles.get(path);
    if (!bytes) throw new V5bHEvidenceError(`atlas source snapshot is missing ${path}`);
    atlasSourceBytes.set(pack.source.image, bytes);
  }
  const creditSourceBytes = new Map<string, Uint8Array>();
  for (const credit of creditFiles) {
    const bytes = allFiles.get(credit.sourcePath);
    if (!bytes) {
      throw new V5bHEvidenceError(`credit source snapshot is missing ${credit.sourcePath}`);
    }
    creditSourceBytes.set(credit.sourcePath, bytes);
  }

  return {
    repositoryRoot: root,
    files: allFiles,
    atlasSourceBytes,
    creditSourceBytes,
    lpcSourceBytes: subset(allFiles, wokaPrefix),
    mtCollectionSourceBytes: subset(allFiles, mtPrefix),
    supportSourceBytes: new Map(supportPaths.map((path) => [path, allFiles.get(path)!] as const)),
    propManifest: typedManifest,
  };
}

function clonePacks(packs: readonly ProcessedPack[]): ProcessedPack[] {
  return packs.map((entry) => ({
    ...entry,
    pack: { ...entry.pack },
    source: { ...entry.source },
  }));
}

function cleanRepositorySha(repositoryRoot: string): string {
  const dirty = execFileSync("git", ["status", "--porcelain=v1", "--untracked-files=all"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  }).trim();
  if (dirty.length > 0) {
    throw new V5bHEvidenceError("candidate capture requires a clean repository");
  }
  const gitCommitSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  }).trim();
  if (!GIT_SHA.test(gitCommitSha)) {
    throw new V5bHEvidenceError("repository HEAD is not a full lowercase Git SHA-1");
  }
  return gitCommitSha;
}

function sourceLicense(repositoryRoot: string, path: string): string | null {
  const folder = folderForSourcePath(join(repositoryRoot, ...path.split("/")));
  return folder ? (catalogEntry(folder)?.electedLicense ?? null) : null;
}

function sourceInput(
  kind: V5bHSourceInputKind,
  logicalId: string,
  path: string,
  bytes: Uint8Array,
  electedLicense: string | null,
): V5bHSourceInput {
  return {
    kind,
    logicalId,
    electedLicense,
    artifact: artifactRef(path, bytes),
  };
}

function runtimeArtifact(
  kind: V5bHRuntimeArtifactKind,
  path: string,
  bytes: Uint8Array,
): V5bHRuntimeArtifact {
  return { kind, artifact: artifactRef(path, bytes) };
}

function buildWokaEvidence(snapshot: V5bHHydratedSnapshot): {
  entries: WokaCollectionEntry[];
  lpcManifestBytes: Buffer;
} {
  const output = mkdtempSync(join(tmpdir(), "v5b-h-woka-"));
  try {
    const entries = buildLpcCollection(output, {
      mode: "production-hydrated",
      sourceBytes: snapshot.lpcSourceBytes,
    });
    return {
      entries,
      lpcManifestBytes: Buffer.from(renderCollectionManifest(entries), "utf8"),
    };
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

function evidenceSourceInputs(
  snapshot: V5bHHydratedSnapshot,
  packs: readonly ProcessedPack[],
  creditFiles: readonly ShippedCreditFile[],
): V5bHSourceInput[] {
  const inputs: V5bHSourceInput[] = [];
  const atlasPaths = new Set<string>();
  for (const pack of packs) {
    const path = repositoryPath(snapshot.repositoryRoot, pack.source.image);
    if (atlasPaths.has(path)) continue;
    atlasPaths.add(path);
    inputs.push(
      sourceInput(
        "atlas-source",
        path,
        path,
        snapshot.files.get(path)!,
        sourceLicense(snapshot.repositoryRoot, path),
      ),
    );
  }
  for (const credit of creditFiles) {
    inputs.push(
      sourceInput(
        "credit-source",
        credit.targetPath,
        credit.sourcePath,
        snapshot.files.get(credit.sourcePath)!,
        sourceLicense(snapshot.repositoryRoot, credit.sourcePath),
      ),
    );
  }
  for (const [kind, path] of [
    ["palette", "packages/wa-maps/palette/master-palette.json"],
    ["liberated-lut", "packages/wa-maps/palette/liberated-lut.json"],
    ["tracked-manifest", ENGINE_MANIFEST],
  ] as const) {
    inputs.push(sourceInput(kind, path, path, snapshot.files.get(path)!, null));
  }
  for (const [path, bytes] of snapshot.files) {
    if (GAME_MANIFEST.test(path)) {
      inputs.push(sourceInput("tracked-manifest", path, path, bytes, null));
    }
  }
  const wokaPrefix = "packages/wa-maps/.lpc-wokas/";
  for (const [path, bytes] of snapshot.files) {
    if (!path.startsWith(wokaPrefix)) continue;
    const relativePath = stripPrefix(path, wokaPrefix);
    const roster = LPC_ROSTER_AUTHORITY.find(
      (entry) => entry.file === relativePath || entry.provenance === relativePath,
    );
    inputs.push(sourceInput("woka-source", relativePath, path, bytes, roster?.license ?? null));
  }
  const mtPrefix = "assets/lpc-composed/props/";
  const licenseByImage = new Map(
    snapshot.propManifest.items.map((item) => [item.imagePath, item.electedLicense] as const),
  );
  for (const [path, bytes] of snapshot.files) {
    if (!path.startsWith(mtPrefix)) continue;
    const relativePath = stripPrefix(path, mtPrefix);
    inputs.push(
      sourceInput(
        "mt-collection-source",
        relativePath,
        path,
        bytes,
        licenseByImage.get(relativePath) ?? null,
      ),
    );
  }
  return inputs.sort((left, right) =>
    compareUtf8(
      `${left.artifact.path}\u0000${left.kind}\u0000${left.logicalId}`,
      `${right.artifact.path}\u0000${right.kind}\u0000${right.logicalId}`,
    ),
  );
}

/** Build deterministic, digest-only public evidence from one immutable snapshot. */
export function createV5bHEvidence(
  snapshot: V5bHHydratedSnapshot,
  authorizationReference: string,
  packs: readonly ProcessedPack[] = shippedPacks(),
): V5bHEvidenceV1 {
  if (platform() !== "linux") throw new V5bHEvidenceError("candidate capture requires Linux");
  validateAuthorizationReference(authorizationReference);
  const gitCommitSha = cleanRepositorySha(snapshot.repositoryRoot);
  const compiler = captureCompilerFingerprint({
    repositoryRoot: snapshot.repositoryRoot,
    buildMode: "production",
  });
  if (compiler.gitCommitSha !== gitCommitSha) {
    throw new V5bHEvidenceError("compiler fingerprint and repository HEAD disagree");
  }

  const workingPacks = clonePacks(packs);
  rewritePackGeometry(workingPacks);
  const masterPalettePath = "packages/wa-maps/palette/master-palette.json";
  const lutPath = "packages/wa-maps/palette/liberated-lut.json";
  const masterPalette = JSON.parse(snapshot.files.get(masterPalettePath)!.toString("utf8"))
    .colors as [number, number, number][];
  const liberatedLut = JSON.parse(snapshot.files.get(lutPath)!.toString("utf8")) as {
    source: [number, number, number][];
    target: [number, number, number][];
  };
  const processed = processAtlases(
    workingPacks,
    { masterPalette, liberatedLut },
    snapshot.atlasSourceBytes,
  );
  const compiledAtlases = processed
    .map((entry): V5bHCompiledAtlas => {
      const pack = workingPacks.find((candidate) => candidate.pack.name === entry.name)!;
      const sourcePath = repositoryPath(snapshot.repositoryRoot, pack.source.image);
      const bytes = PNG.sync.write(entry.png);
      return {
        packName: entry.name,
        sourcePath,
        artifact: artifactRef(`tilesets/${entry.name}.png`, bytes),
      };
    })
    .sort((left, right) => compareUtf8(left.packName, right.packName));

  const creditFiles = shippedCreditFiles(shippedAttributionEntries());
  const runtimeArtifacts: V5bHRuntimeArtifact[] = [
    runtimeArtifact(
      "attribution",
      "ATTRIBUTION.md",
      Buffer.from(renderShippedAttribution(), "utf8"),
    ),
  ];
  for (const credit of creditFiles) {
    runtimeArtifacts.push(
      runtimeArtifact(
        "credit",
        credit.targetPath,
        snapshot.creditSourceBytes.get(credit.sourcePath)!,
      ),
    );
  }
  const { lpcManifestBytes } = buildWokaEvidence(snapshot);
  for (const [relativePath, bytes] of snapshot.lpcSourceBytes) {
    if (relativePath === "manifest.json") continue;
    runtimeArtifacts.push(runtimeArtifact("woka", `wokas/lpc/${relativePath}`, bytes));
  }
  for (const [relativePath, bytes] of snapshot.mtCollectionSourceBytes) {
    runtimeArtifacts.push(
      runtimeArtifact("mt-collection", `collections/props/${relativePath}`, bytes),
    );
  }
  runtimeArtifacts.sort((left, right) => compareUtf8(left.artifact.path, right.artifact.path));

  const sourceInputs = evidenceSourceInputs(snapshot, workingPacks, creditFiles);
  const syntheticAtlas = artifactRef("tilesets/synthetic.png", syntheticPngBytes());
  const lpcManifest = artifactRef("lpc-collection.json", lpcManifestBytes);
  return assembleV5bHEvidence({
    authorizationReference,
    source: {
      gitCommitSha,
      compilerSourceTreeSha256: compiler.sourceTreeSha256,
      generatorVersion: compiler.generatorVersion,
    },
    toolchain: {
      platform: "linux",
      architecture: arch(),
      nodeVersion: process.version,
      zlibVersion: process.versions.zlib,
      pngEncoder: "pngjs-sync-write-lockfile-pinned",
    },
    sourceInputs,
    compiledAtlases,
    runtimeArtifacts,
    syntheticAtlas,
    lpcManifest,
  });
}

function walkRegularFiles(root: string): string[] {
  const files: string[] = [];
  const visit = (directory: string, prefix: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        throw new V5bHEvidenceError(`runtime output contains a symlink at ${relativePath}`);
      }
      if (entry.isDirectory()) visit(path, relativePath);
      else if (entry.isFile()) files.push(safePath(relativePath, "runtime output path"));
      else throw new V5bHEvidenceError(`runtime output contains a non-regular entry`);
    }
  };
  visit(root, "");
  return files.sort(compareUtf8);
}

function assertArtifactBytes(
  artifact: V5bHArtifactRef,
  readArtifact: (path: string) => Uint8Array,
): void {
  const bytes = Buffer.from(readArtifact(artifact.path));
  if (bytes.byteLength !== artifact.byteLength || sha256Hex(bytes) !== artifact.sha256) {
    throw new V5bHEvidenceError(`runtime artifact bytes do not match evidence: ${artifact.path}`);
  }
  if (artifact.pixelDimensions) {
    const dimensions = pngDimensions(bytes);
    if (
      dimensions.width !== artifact.pixelDimensions.width ||
      dimensions.height !== artifact.pixelDimensions.height
    ) {
      throw new V5bHEvidenceError(
        `runtime artifact dimensions do not match evidence: ${artifact.path}`,
      );
    }
  }
}

function runtimeKindForPath(path: string): V5bHRuntimeArtifactKind | undefined {
  if (path === "ATTRIBUTION.md") return "attribution";
  if (path.startsWith("credits/")) return "credit";
  if (path.startsWith("wokas/lpc/")) return "woka";
  if (path.startsWith("collections/props/")) return "mt-collection";
  return undefined;
}

export interface V5bHRuntimeInventory {
  /** Canonical relative regular-file paths. Directories are not entries. */
  filePaths: readonly string[];
  /** Return the exact bytes for a path named by filePaths. */
  readFile(path: string): Uint8Array;
}

interface TmjAtlasRange {
  firstgid: number;
  lastgid: number;
}

function tmjObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new V5bHEvidenceError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function tmjArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new V5bHEvidenceError(`${label} must be an array`);
  }
  return value;
}

function derivedTmjAtlasGeometry(args: {
  artifact: Pick<V5bHArtifactRef, "pixelDimensions">;
  margin: number;
  spacing: number;
  label: string;
}) {
  const dimensions = args.artifact.pixelDimensions;
  if (!dimensions) {
    throw new V5bHEvidenceError(`${args.label} has no reviewed PNG dimensions`);
  }
  const stride = WORLD_TILE_PX + args.spacing;
  const columns = (dimensions.width - 2 * args.margin + args.spacing) / stride;
  const rows = (dimensions.height - 2 * args.margin + args.spacing) / stride;
  if (!Number.isSafeInteger(columns) || columns < 1 || !Number.isSafeInteger(rows) || rows < 1) {
    throw new V5bHEvidenceError(
      `${args.label} dimensions do not encode canonical ${WORLD_TILE_PX}px tile geometry`,
    );
  }
  return {
    imagewidth: dimensions.width,
    imageheight: dimensions.height,
    tilewidth: WORLD_TILE_PX,
    tileheight: WORLD_TILE_PX,
    columns,
    tilecount: columns * rows,
    margin: args.margin,
    spacing: args.spacing,
  };
}

function verifyTmjLayerGids(value: unknown, label: string, ranges: readonly TmjAtlasRange[]): void {
  for (const [index, candidate] of tmjArray(value, label).entries()) {
    const layerLabel = `${label}[${index}]`;
    const layer = tmjObject(candidate, layerLabel);
    const type = plainString(layer.type, `${layerLabel}.type`, 64);
    if (type === "group") {
      verifyTmjLayerGids(layer.layers, `${layerLabel}.layers`, ranges);
      continue;
    }
    if (type === "tilelayer") {
      if (
        Object.hasOwn(layer, "chunks") ||
        Object.hasOwn(layer, "encoding") ||
        Object.hasOwn(layer, "compression")
      ) {
        throw new V5bHEvidenceError(`${layerLabel} must use finite inline numeric tile data`);
      }
      for (const [gidIndex, raw] of tmjArray(layer.data, `${layerLabel}.data`).entries()) {
        if (!Number.isSafeInteger(raw) || (raw as number) < 0 || (raw as number) > 0xffffffff) {
          throw new V5bHEvidenceError(
            `${layerLabel}.data[${gidIndex}] must be an unsigned 32-bit GID`,
          );
        }
        const gid = ((raw as number) >>> 0) & 0x0fffffff;
        if (raw !== 0 && gid === 0) {
          throw new V5bHEvidenceError(`${layerLabel}.data[${gidIndex}] is a flag-only GID`);
        }
        if (gid !== 0 && !ranges.some((range) => gid >= range.firstgid && gid <= range.lastgid)) {
          throw new V5bHEvidenceError(
            `${layerLabel}.data[${gidIndex}] GID has no evidence-bound tileset`,
          );
        }
      }
      continue;
    }
    if (type === "objectgroup") {
      for (const [objectIndex, candidateObject] of tmjArray(
        layer.objects,
        `${layerLabel}.objects`,
      ).entries()) {
        const objectLabel = `${layerLabel}.objects[${objectIndex}]`;
        const object = tmjObject(candidateObject, objectLabel);
        if (Object.hasOwn(object, "template")) {
          throw new V5bHEvidenceError(`${objectLabel} must not reference an external template`);
        }
        if (object.gid === undefined) continue;
        if (
          !Number.isSafeInteger(object.gid) ||
          (object.gid as number) < 0 ||
          (object.gid as number) > 0xffffffff
        ) {
          throw new V5bHEvidenceError(`${objectLabel}.gid must be an unsigned 32-bit GID`);
        }
        const gid = ((object.gid as number) >>> 0) & 0x0fffffff;
        if (object.gid !== 0 && gid === 0) {
          throw new V5bHEvidenceError(`${objectLabel}.gid is a flag-only GID`);
        }
        if (gid !== 0 && !ranges.some((range) => gid >= range.firstgid && gid <= range.lastgid)) {
          throw new V5bHEvidenceError(`${objectLabel}.gid has no evidence-bound tileset`);
        }
      }
      continue;
    }
    throw new V5bHEvidenceError(`${layerLabel}.type is unsupported in generated TMJ output`);
  }
}

/**
 * Per-tile records may not swap in other art or shapes. The one thing they may
 * carry is a flame's flicker (light/flicker.ts), and only as frames of this same tileset,
 * whose atlas bytes the evidence already binds.
 */
export function verifyTmjTilesetTiles(args: {
  tiles: unknown;
  tilecount: number;
  label: string;
  path: string;
}): void {
  const inTileset = (id: unknown): boolean =>
    Number.isSafeInteger(id) && (id as number) >= 0 && (id as number) < args.tilecount;
  for (const [tileIndex, candidateTile] of tmjArray(args.tiles, args.label).entries()) {
    const label = `${args.label}[${tileIndex}]`;
    const tile = tmjObject(candidateTile, label);
    if (Object.hasOwn(tile, "image") || Object.hasOwn(tile, "objectgroup")) {
      throw new V5bHEvidenceError(
        `generated TMJ tileset tile must not carry alternate art or geometry: ${args.path}`,
      );
    }
    if (!Object.hasOwn(tile, "animation")) continue;
    const frames = tmjArray(tile.animation, `${label}.animation`);
    if (!inTileset(tile.id) || frames.length === 0) {
      throw new V5bHEvidenceError(
        `generated TMJ tileset tile animation needs a tile of its own tileset and frames: ${args.path}`,
      );
    }
    for (const [frameIndex, candidateFrame] of frames.entries()) {
      const frame = tmjObject(candidateFrame, `${label}.animation[${frameIndex}]`);
      if (
        Object.keys(frame).some((key) => key !== "tileid" && key !== "duration") ||
        !inTileset(frame.tileid) ||
        !Number.isSafeInteger(frame.duration) ||
        (frame.duration as number) <= 0
      ) {
        throw new V5bHEvidenceError(
          `generated TMJ tileset tile animation must stay inside its evidence-bound tileset: ${args.path}`,
        );
      }
    }
  }
}

/**
 * A room's baked shadows (light/bake.ts) follow its buildings and placed props,
 * so no reviewed digest can exist for them ahead of the build. What they may
 * hold is fixed instead: black, never darker than the baker paints. A picture
 * held to that cannot carry art.
 */
export function shadowPictureDimensions(bytes: Uint8Array, path: string): V5bHPixelDimensions {
  let picture: PNG;
  try {
    picture = PNG.sync.read(Buffer.from(bytes));
  } catch (error) {
    throw new V5bHEvidenceError(`baked shadow picture is not a readable PNG: ${path}`, {
      cause: error,
    });
  }
  const { data, width, height } = picture;
  for (let at = 0; at < data.length; at += 4) {
    if (
      data[at] !== 0 ||
      data[at + 1] !== 0 ||
      data[at + 2] !== 0 ||
      data[at + 3]! > DARKEST_SHADOW_ALPHA
    ) {
      throw new V5bHEvidenceError(`baked shadow picture holds more than shadow: ${path}`);
    }
  }
  return { width, height };
}

/**
 * Returns the names of the sheets this room uses, and the pictures made for it alone: its shadows,
 * and what action mode draws with.
 */
function verifyTmjAtlasConsumers(args: {
  path: string;
  bytes: Uint8Array;
  buildId: string;
  evidence: V5bHEvidenceV1;
  files: ReadonlySet<string>;
  read: (path: string) => Uint8Array;
}): { sheets: ReadonlySet<string>; own: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(args.bytes));
  } catch (error) {
    throw new V5bHEvidenceError(`generated TMJ is not valid UTF-8 JSON: ${args.path}`, {
      cause: error,
    });
  }
  const root = tmjObject(parsed, `generated TMJ root (${args.path})`);
  if (root.infinite !== false) {
    throw new V5bHEvidenceError(`generated TMJ must be an explicitly finite map: ${args.path}`);
  }
  const tilesets = tmjArray(root.tilesets, `generated TMJ tilesets (${args.path})`);
  const expectedAtlases = new Map(
    args.evidence.compiledAtlases.map((atlas) => [
      atlas.packName,
      {
        image: withBuildFilename(atlas.artifact.path, args.buildId),
        geometry: derivedTmjAtlasGeometry({
          artifact: atlas.artifact,
          margin: EXTRUSION,
          spacing: 2 * EXTRUSION,
          label: `compiled atlas ${atlas.packName}`,
        }),
      },
    ]),
  );
  expectedAtlases.set(SYNTHETIC_PACK.name, {
    image: withBuildFilename(args.evidence.syntheticAtlas.path, args.buildId),
    geometry: derivedTmjAtlasGeometry({
      artifact: args.evidence.syntheticAtlas,
      margin: 0,
      spacing: 0,
      label: "synthetic atlas",
    }),
  });
  const shadowName = shadowTilesetName(args.path.slice(0, -".tmj".length));
  const shadowImage = withBuildFilename(`tilesets/${shadowName}.png`, args.buildId);
  const shadowPath = posix.join(posix.dirname(args.path), shadowImage);
  if (args.files.has(shadowPath) && !expectedAtlases.has(shadowName)) {
    expectedAtlases.set(shadowName, {
      image: shadowImage,
      geometry: derivedTmjAtlasGeometry({
        artifact: { pixelDimensions: shadowPictureDimensions(args.read(shadowPath), shadowPath) },
        margin: EXTRUSION,
        spacing: 2 * EXTRUSION,
        label: `baked shadows ${shadowPath}`,
      }),
    });
  }
  const marksImage = withBuildFilename(`tilesets/${SCENE_MARKS_TILESET}.png`, args.buildId);
  const marksPath = posix.join(posix.dirname(args.path), marksImage);
  if (args.files.has(marksPath)) {
    const drawn = sceneMarksPng();
    // Drawn by our own code, so it needs no reviewed digest: it is that drawing or nothing.
    if (!drawn.equals(args.read(marksPath))) {
      throw new V5bHEvidenceError(`action mode's tiles are not the ones drawn here: ${marksPath}`);
    }
    const { width, height } = PNG.sync.read(drawn);
    expectedAtlases.set(SCENE_MARKS_TILESET, {
      image: marksImage,
      geometry: derivedTmjAtlasGeometry({
        artifact: { pixelDimensions: { width, height } },
        margin: EXTRUSION,
        spacing: 2 * EXTRUSION,
        label: `action mode's tiles ${marksPath}`,
      }),
    });
  }
  const seenNames = new Set<string>();
  const seenImages = new Set<string>();
  const ranges: TmjAtlasRange[] = [];
  for (const [index, value] of tilesets.entries()) {
    const record = tmjObject(value, `generated TMJ tilesets[${index}] (${args.path})`);
    if (Object.hasOwn(record, "source")) {
      throw new V5bHEvidenceError(
        `generated TMJ tileset must not reference an external source: ${args.path}`,
      );
    }
    const name = plainString(record.name, `generated TMJ tilesets[${index}].name`, 160);
    if (!PACK_NAME.test(name)) {
      throw new V5bHEvidenceError(`generated TMJ tilesets[${index}].name is invalid: ${args.path}`);
    }
    const image = safePath(record.image, `generated TMJ tilesets[${index}].image`);
    const expected = expectedAtlases.get(name);
    if (expected === undefined || image !== expected.image) {
      throw new V5bHEvidenceError(
        `generated TMJ tileset is not bound to reviewed evidence: ${args.path}`,
      );
    }
    if (seenNames.has(name) || seenImages.has(image)) {
      throw new V5bHEvidenceError(
        `generated TMJ contains duplicate tileset references: ${args.path}`,
      );
    }
    seenNames.add(name);
    seenImages.add(image);
    for (const [field, expectedValue] of Object.entries(expected.geometry)) {
      if (record[field] !== expectedValue) {
        throw new V5bHEvidenceError(
          `generated TMJ tileset geometry is not bound to reviewed evidence: ${args.path}`,
        );
      }
    }
    const firstgid = positiveInteger(record.firstgid, `generated TMJ tilesets[${index}].firstgid`);
    const tilecount = expected.geometry.tilecount;
    if (record.tiles !== undefined) {
      verifyTmjTilesetTiles({
        tiles: record.tiles,
        tilecount,
        label: `generated TMJ tilesets[${index}].tiles`,
        path: args.path,
      });
    }
    const lastgid = firstgid + tilecount - 1;
    if (!Number.isSafeInteger(lastgid) || lastgid > 0x0fffffff) {
      throw new V5bHEvidenceError(`generated TMJ tileset GID range is invalid: ${args.path}`);
    }
    const prior = ranges.at(-1);
    if (prior && firstgid <= prior.lastgid) {
      throw new V5bHEvidenceError(
        `generated TMJ tileset GID ranges overlap or are unordered: ${args.path}`,
      );
    }
    ranges.push({ firstgid, lastgid });
  }
  if (!seenNames.has(SYNTHETIC_PACK.name)) {
    throw new V5bHEvidenceError(
      `generated TMJ does not reference the evidence-bound synthetic atlas: ${args.path}`,
    );
  }
  const directory = posix.dirname(args.path);
  // Every room carries action mode's tiles, and those are checked against our own drawing above.
  const packs = [...seenNames].filter((name) => name !== SCENE_MARKS_TILESET);
  if ((directory === "test" || directory.endsWith("/test")) && packs.length !== 1) {
    throw new V5bHEvidenceError(
      `generated test TMJ references a production compiled atlas: ${args.path}`,
    );
  }
  verifyTmjLayerGids(root.layers, `generated TMJ layers (${args.path})`, ranges);
  return {
    sheets: seenNames,
    own: [
      ...(seenImages.has(shadowImage) ? [shadowPath] : []),
      ...(seenImages.has(marksImage) ? [marksPath] : []),
    ],
  };
}

/**
 * Verify one generated runtime inventory against reviewed evidence.
 *
 * Both the local dist verifier and independent ZIP verifier lower through this
 * same closure so archive verification cannot silently cover fewer bytes.
 */
export function verifyV5bHRuntimeInventory(args: {
  evidence: V5bHEvidenceV1;
  inventory: V5bHRuntimeInventory;
  lpcManifestBytes: Uint8Array;
  expectedGitSha: string;
}): void {
  const evidence = validateV5bHEvidence(args.evidence);
  if (evidence.source.gitCommitSha !== args.expectedGitSha) {
    throw new V5bHEvidenceError("evidence Git SHA does not match release source");
  }
  if (
    args.lpcManifestBytes.byteLength !== evidence.lpcManifest.byteLength ||
    sha256Hex(args.lpcManifestBytes) !== evidence.lpcManifest.sha256
  ) {
    throw new V5bHEvidenceError("neutral LPC manifest does not match evidence");
  }
  const files = args.inventory.filePaths.map((path) => safePath(path, "runtime inventory path"));
  const fileSet = new Set(files);
  if (fileSet.size !== files.length) {
    throw new V5bHEvidenceError("runtime inventory contains duplicate paths");
  }
  const read = (path: string): Uint8Array => {
    if (!fileSet.has(path)) {
      throw new V5bHEvidenceError(`runtime inventory is missing ${path}`);
    }
    return args.inventory.readFile(path);
  };
  const buildId = Buffer.from(read("BUILD_ID")).toString("utf8").trim();
  if (!/^[A-Za-z0-9_-]+$/.test(buildId)) {
    throw new V5bHEvidenceError("generated BUILD_ID is invalid");
  }
  for (const runtime of evidence.runtimeArtifacts) {
    assertArtifactBytes(runtime.artifact, read);
  }

  const tmjDirectories = [
    ...new Set(files.filter((path) => path.endsWith(".tmj")).map((path) => posix.dirname(path))),
  ].sort(compareUtf8);
  if (tmjDirectories.length === 0) throw new V5bHEvidenceError("generated dist has no TMJs");
  const expectedTilesets = new Set<string>();
  const sheetsUsedIn = new Map<string, Set<string>>();
  for (const tmjPath of files.filter((path) => path.endsWith(".tmj"))) {
    const { sheets, own } = verifyTmjAtlasConsumers({
      path: tmjPath,
      bytes: read(tmjPath),
      buildId,
      evidence,
      files: fileSet,
      read,
    });
    for (const path of own) expectedTilesets.add(path);
    const directory = posix.dirname(tmjPath);
    sheetsUsedIn.set(directory, new Set([...(sheetsUsedIn.get(directory) ?? []), ...sheets]));
  }
  for (const directory of tmjDirectories) {
    const prefix = directory === "." ? "" : `${directory}/`;
    const syntheticPath = `${prefix}${withBuildFilename(evidence.syntheticAtlas.path, buildId)}`;
    expectedTilesets.add(syntheticPath);
    assertArtifactBytes({ ...evidence.syntheticAtlas, path: syntheticPath }, read);
    if (directory === "test" || directory.endsWith("/test")) continue;
    for (const atlas of evidence.compiledAtlases) {
      const path = `${prefix}${withBuildFilename(atlas.artifact.path, buildId)}`;
      const needed =
        directory === EVERY_SHEET_FOLDER || sheetsUsedIn.get(directory)!.has(atlas.packName);
      // Releases made up to 0.1.15 have every sheet in every folder. One more is fine when it is
      // the reviewed picture.
      if (!needed && !fileSet.has(path)) continue;
      expectedTilesets.add(path);
      assertArtifactBytes({ ...atlas.artifact, path }, read);
    }
  }
  const actualTilesets = files.filter(
    (path) =>
      posix.basename(posix.dirname(path)) === "tilesets" && path.toLowerCase().endsWith(".png"),
  );
  if (
    actualTilesets.length !== expectedTilesets.size ||
    actualTilesets.some((path) => !expectedTilesets.has(path))
  ) {
    throw new V5bHEvidenceError("generated tileset inventory does not match evidence");
  }
  const governed = new Map(
    evidence.runtimeArtifacts.map((entry) => [entry.artifact.path, entry.kind] as const),
  );
  const actualGoverned = files.filter((path) => runtimeKindForPath(path) !== undefined);
  if (
    !actualGoverned.includes("ATTRIBUTION.md") ||
    actualGoverned.length !== governed.size ||
    actualGoverned.some((path) => governed.get(path) !== runtimeKindForPath(path))
  ) {
    throw new V5bHEvidenceError("generated fixed-artifact inventory does not match evidence");
  }
  const governedPngs = new Set([
    ...expectedTilesets,
    ...actualGoverned.filter((path) => path.toLowerCase().endsWith(".png")),
  ]);
  if (
    files.some(
      (path) =>
        path.toLowerCase().endsWith(".png") && (!path.endsWith(".png") || !governedPngs.has(path)),
    )
  ) {
    throw new V5bHEvidenceError("generated dist contains an ungoverned PNG");
  }
}

/** Verify generated dist and neutral LPC bytes against reviewed candidate evidence. */
export function verifyV5bHRuntimeOutput(args: {
  evidence: V5bHEvidenceV1;
  distDir: string;
  lpcManifestBytes: Uint8Array;
  expectedGitSha: string;
}): void {
  const dist = resolve(args.distDir);
  const filePaths = walkRegularFiles(dist);
  verifyV5bHRuntimeInventory({
    evidence: args.evidence,
    lpcManifestBytes: args.lpcManifestBytes,
    expectedGitSha: args.expectedGitSha,
    inventory: {
      filePaths,
      readFile(path) {
        const absolutePath = join(dist, ...path.split("/"));
        const entry = lstatSync(absolutePath);
        if (!entry.isFile() || entry.isSymbolicLink()) {
          throw new V5bHEvidenceError(`runtime artifact is not a regular file: ${path}`);
        }
        return readFileSync(absolutePath);
      },
    },
  });
}

/** Re-capture inputs, require candidate identity, and return build-only snapshots. */
export function verifyV5bHCandidateForRelease(args: {
  evidenceBytes: Uint8Array;
  repositoryRoot?: string;
}): { evidence: V5bHEvidenceV1; snapshot: V5bHHydratedSnapshot } {
  const evidence = parseV5bHEvidenceBytes(args.evidenceBytes);
  const snapshot = captureV5bHHydratedSnapshot(args.repositoryRoot ?? REPO_ROOT);
  const reproduced = createV5bHEvidence(snapshot, evidence.authorizationReference);
  if (!renderV5bHEvidence(reproduced).equals(Buffer.from(args.evidenceBytes))) {
    throw new V5bHEvidenceError("reviewed evidence does not match current hydrated inputs");
  }
  return { evidence, snapshot };
}

/** Atomically create one review candidate; never overwrites an existing path. */
export function writeV5bHEvidenceCandidate(args: {
  outputPath: string;
  authorizationReference: string;
  repositoryRoot?: string;
}): V5bHEvidenceV1 {
  const output = resolve(args.outputPath);
  if (existsSync(output)) throw new V5bHEvidenceError(`output already exists: ${output}`);
  const snapshot = captureV5bHHydratedSnapshot(args.repositoryRoot ?? REPO_ROOT);
  const evidence = createV5bHEvidence(snapshot, args.authorizationReference);
  const bytes = renderV5bHEvidence(evidence);
  mkdirSync(dirname(output), { recursive: true });
  const temporary = `${output}.tmp-${process.pid}`;
  if (existsSync(temporary)) {
    throw new V5bHEvidenceError("candidate temporary path already exists");
  }
  try {
    writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600 });
    // Hard-link publication is same-filesystem, atomic, and refuses replacement.
    linkSync(temporary, output);
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      // Preserve the primary error; a stale private temp file is not evidence.
    }
  }
  return evidence;
}

export function compilerIdentityForEvidence(
  evidence: V5bHEvidenceV1,
): Pick<CompilerFingerprintV1, "gitCommitSha" | "sourceTreeSha256" | "generatorVersion"> {
  return {
    gitCommitSha: evidence.source.gitCommitSha,
    sourceTreeSha256: evidence.source.compilerSourceTreeSha256,
    generatorVersion: evidence.source.generatorVersion,
  };
}

/* ------------------------------------------------------------------ *
 * Candidate delta classification (the re-approval fast path).
 *
 * A candidate is bound to its source commit, so any mainline merge
 * invalidates an approved candidate even when no production byte moved.
 * This classifier separates WHICH commit prepared the candidate from WHAT
 * the candidate attests, so re-approval effort tracks real change:
 *
 *   green  — only identity fields moved. The reviewed corpus, its
 *            reproduction environment, and the gate's own posture claims
 *            are byte-identical, so a prior full packet review still
 *            describes this candidate exactly.
 *   amber  — corpus identical, but environment (toolchain) or posture
 *            (scope/status/checks) moved. Needs owner attention naming the
 *            moved field; not an art review.
 *   red    — any corpus delta: an artifact added, removed, or rehashed, or
 *            a closure digest change. Full packet review, as before.
 *
 * Pure: no filesystem, no process state. `diff` reads both candidates
 * through the same confined capture `check` uses and calls this.
 * ------------------------------------------------------------------ */

export type V5bHDeltaVerdict = "green" | "amber" | "red";

export type V5bHDeltaClass = "identity" | "content" | "environment" | "posture";

export interface V5bHFieldDelta {
  /** Dotted path of the field, or the artifact key for corpus entries. */
  field: string;
  approved: string;
  candidate: string;
}

export interface V5bHCandidateDelta {
  verdict: V5bHDeltaVerdict;
  identity: V5bHFieldDelta[];
  content: V5bHFieldDelta[];
  environment: V5bHFieldDelta[];
  posture: V5bHFieldDelta[];
}

/** Stable text for one artifact reference; any byte-level change alters it. */
function artifactFingerprint(artifact: V5bHArtifactRef): string {
  const pixels = artifact.pixelDimensions;
  const dimensions = pixels ? `${pixels.width}x${pixels.height}` : "-";
  return `${artifact.sha256} ${artifact.byteLength}B ${artifact.mediaType} ${dimensions} ${artifact.path}`;
}

/**
 * The complete reviewed corpus as key -> fingerprint. Keys are the stable
 * identity of each entry (logical id, pack name, or runtime path), so a
 * renamed or re-pathed artifact surfaces as a real delta rather than
 * silently pairing with an unrelated entry.
 */
function corpusEntries(evidence: V5bHEvidenceV1): Map<string, string> {
  const entries = new Map<string, string>();
  const put = (key: string, value: string): void => {
    if (entries.has(key)) {
      throw new V5bHEvidenceError(`candidate repeats corpus key ${JSON.stringify(key)}`);
    }
    entries.set(key, value);
  };
  for (const input of evidence.sourceInputs) {
    put(
      `source-input:${input.kind}:${input.logicalId}`,
      `${artifactFingerprint(input.artifact)} license=${input.electedLicense ?? "-"}`,
    );
  }
  for (const atlas of evidence.compiledAtlases) {
    put(
      `compiled-atlas:${atlas.packName}`,
      `${artifactFingerprint(atlas.artifact)} from=${atlas.sourcePath}`,
    );
  }
  for (const runtime of evidence.runtimeArtifacts) {
    put(
      `runtime-artifact:${runtime.kind}:${runtime.artifact.path}`,
      artifactFingerprint(runtime.artifact),
    );
  }
  put("synthetic-atlas", artifactFingerprint(evidence.syntheticAtlas));
  put("lpc-manifest", artifactFingerprint(evidence.lpcManifest));
  put("closure:consumer", evidence.closures.consumerSha256);
  put("closure:input", evidence.closures.inputSha256);
  put("closure:output", evidence.closures.outputSha256);
  return entries;
}

function scalarDeltas(
  approved: V5bHEvidenceV1,
  candidate: V5bHEvidenceV1,
  fields: ReadonlyArray<readonly [string, (evidence: V5bHEvidenceV1) => string]>,
): V5bHFieldDelta[] {
  const deltas: V5bHFieldDelta[] = [];
  for (const [field, read] of fields) {
    const before = read(approved);
    const after = read(candidate);
    if (before !== after) deltas.push({ field, approved: before, candidate: after });
  }
  return deltas;
}

const IDENTITY_FIELDS = [
  ["source.gitCommitSha", (e: V5bHEvidenceV1) => e.source.gitCommitSha],
  ["source.compilerSourceTreeSha256", (e: V5bHEvidenceV1) => e.source.compilerSourceTreeSha256],
  ["source.generatorVersion", (e: V5bHEvidenceV1) => e.source.generatorVersion],
  ["authorizationReference", (e: V5bHEvidenceV1) => e.authorizationReference],
] as const;

const ENVIRONMENT_FIELDS = [
  ["toolchain.platform", (e: V5bHEvidenceV1) => e.toolchain.platform],
  ["toolchain.architecture", (e: V5bHEvidenceV1) => e.toolchain.architecture],
  ["toolchain.nodeVersion", (e: V5bHEvidenceV1) => e.toolchain.nodeVersion],
  ["toolchain.zlibVersion", (e: V5bHEvidenceV1) => e.toolchain.zlibVersion],
  ["toolchain.pngEncoder", (e: V5bHEvidenceV1) => e.toolchain.pngEncoder],
] as const;

const POSTURE_FIELDS = [
  ["schemaVersion", (e: V5bHEvidenceV1) => e.schemaVersion],
  ["gate", (e: V5bHEvidenceV1) => e.gate],
  ["claim", (e: V5bHEvidenceV1) => e.claim],
  ["fixtureProfile", (e: V5bHEvidenceV1) => e.fixtureProfile],
  ["publishable", (e: V5bHEvidenceV1) => String(e.publishable)],
  ["status", (e: V5bHEvidenceV1) => e.status],
  ["scope.mapAtlases", (e: V5bHEvidenceV1) => e.scope.mapAtlases],
  ["scope.electedCredits", (e: V5bHEvidenceV1) => e.scope.electedCredits],
  ["scope.wokaCollection", (e: V5bHEvidenceV1) => e.scope.wokaCollection],
  ["scope.mtEntityCollection", (e: V5bHEvidenceV1) => e.scope.mtEntityCollection],
  // Order is part of the claim: checks are emitted in a fixed sequence.
  ["checks", (e: V5bHEvidenceV1) => e.checks.join("\n")],
] as const;

/**
 * Classify what changed between an approved candidate and a fresh one.
 * Read-only and total: it never mutates, never touches the filesystem, and
 * reports every delta it finds rather than stopping at the first.
 */
export function classifyV5bHCandidateDelta(
  approved: V5bHEvidenceV1,
  candidate: V5bHEvidenceV1,
): V5bHCandidateDelta {
  const identity = scalarDeltas(approved, candidate, IDENTITY_FIELDS);
  const environment = scalarDeltas(approved, candidate, ENVIRONMENT_FIELDS);
  const posture = scalarDeltas(approved, candidate, POSTURE_FIELDS);

  const before = corpusEntries(approved);
  const after = corpusEntries(candidate);
  const content: V5bHFieldDelta[] = [];
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort(compareUtf8)) {
    const approvedValue = before.get(key);
    const candidateValue = after.get(key);
    if (approvedValue === candidateValue) continue;
    content.push({
      field: key,
      approved: approvedValue ?? "(absent)",
      candidate: candidateValue ?? "(absent)",
    });
  }

  const verdict: V5bHDeltaVerdict =
    content.length > 0 ? "red" : environment.length + posture.length > 0 ? "amber" : "green";
  return { verdict, identity, content, environment, posture };
}
