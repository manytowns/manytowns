import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import {
  ContractValidationError,
  assertAbsoluteHttpUrl,
  assertNfc,
  assertSafeRelativePath,
  assertSafeInteger,
  assertSha256Hex,
  assertStableId,
  compareUtf8,
  validateTransformCapabilities,
} from "../spec/validate-inputs.ts";
import { TILE_TRANSFORMS_V1 } from "../spec/schema-types.ts";
import type { Sha256HexV1, TileRectV1 } from "../spec/schema-types.ts";
import { canonicalJsonSha256 } from "../spec/canonical-json.ts";
import type {
  AssetBlobRefV1,
  AssetFamilySelectionV1,
  AssetLibraryContractV1,
  AssetSupportArtifactV1,
  AssetTransformationInputV1,
  AssetTransformationNodeV1,
  LicenseGrantElectionV1,
  PixelDimensionsV1,
  SourceTreeFileV1,
} from "./contracts.ts";
import {
  ASSET_LICENSE_IDS_V1,
  SOURCE_TREE_HASH_ALGORITHM_V1,
  STANDARD_ASSET_LICENSE_URIS_V1,
} from "./contracts.ts";

type Schema = Record<string, unknown>;

const closed = (
  properties: Record<string, Schema>,
  required = Object.keys(properties),
): Schema => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});
const array = (items: Schema, minimum = 0): Schema => ({
  type: "array",
  items,
  minItems: minimum,
});
const stringEnum = (values: readonly string[]): Schema => ({ type: "string", enum: [...values] });
const ref = (name: string): Schema => ({ $ref: `#/$defs/${name}` });
const nullable = (schema: Schema): Schema => ({ anyOf: [schema, { type: "null" }] });

const schema: Schema = {
  $id: "https://manytowns.local/schemas/asset-library/contract-v1.json",
  ...closed({
    schemaVersion: { const: "asset-library-contract@1" },
    publicationContext: closed({
      audience: stringEnum(["public", "non-public-test"]),
      commerciality: stringEnum(["commercial", "noncommercial"]),
    }),
    sources: array(ref("source")),
    evidenceDocuments: array(ref("evidence")),
    grantElections: array(ref("grant")),
    families: array(ref("family")),
    supportArtifacts: array(ref("supportArtifact")),
    transformations: array(ref("transformation")),
    runtimeAtlases: array(ref("atlas")),
    capabilityBundles: array(ref("bundle")),
    noticeBundles: array(ref("noticeBundle")),
  }),
  $defs: {
    stableId: { type: "string", minLength: 1, maxLength: 160 },
    sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
    path: { type: "string", minLength: 1, maxLength: 512 },
    url: { type: "string", minLength: 1, maxLength: 2048 },
    nonEmptyString: { type: "string", minLength: 1 },
    positiveInteger: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    nonNegativeInteger: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    pixelDimensions: closed({
      width: ref("positiveInteger"),
      height: ref("positiveInteger"),
    }),
    blob: closed({
      path: ref("path"),
      mediaType: stringEnum([
        "application/json",
        "application/octet-stream",
        "application/zip",
        "image/png",
        "text/csv",
        "text/markdown",
        "text/plain",
        "text/xml",
      ]),
      sha256: ref("sha256"),
      byteLength: ref("nonNegativeInteger"),
      pixelDimensions: nullable(ref("pixelDimensions")),
    }),
    sourceFile: closed({ artifact: ref("blob"), executable: { type: "boolean" } }),
    tileRect: closed({
      x: ref("nonNegativeInteger"),
      y: ref("nonNegativeInteger"),
      width: ref("positiveInteger"),
      height: ref("positiveInteger"),
    }),
    transformCapabilities: closed({
      schemaVersion: { const: "resource-transform-capabilities@1" },
      allowed: array(stringEnum(TILE_TRANSFORMS_V1), 1),
      directionalLighting: stringEnum(["invariant", "north-west-authored"]),
      rectangularQuarterTurns: stringEnum(["allowed", "forbidden"]),
    }),
    sourceLocator: {
      oneOf: [
        closed({
          kind: { const: "git" },
          repositoryUrl: ref("url"),
          commitSha: { type: "string", pattern: "^[0-9a-f]{40}(?:[0-9a-f]{24})?$" },
          unpackedTreeSha256: ref("sha256"),
          lfsManifestSha256: nullable(ref("sha256")),
          submoduleManifestSha256: nullable(ref("sha256")),
        }),
        closed({
          kind: { const: "https-archive" },
          retrievalUrl: ref("url"),
          retrievedAt: ref("nonEmptyString"),
          archive: ref("blob"),
          unpackedTreeSha256: ref("sha256"),
        }),
        closed({ kind: { const: "project-file" }, artifact: ref("blob") }),
        closed({
          kind: { const: "private-backup" },
          recoveryKey: ref("stableId"),
          archiveSha256: ref("sha256"),
          byteLength: ref("nonNegativeInteger"),
          unpackedTreeSha256: ref("sha256"),
          restoreProcedure: ref("blob"),
        }),
      ],
    },
    source: closed({
      id: ref("stableId"),
      title: ref("nonEmptyString"),
      retention: stringEnum(["active", "cold-storage", "reference", "retired", "rejected"]),
      runtimeEligibility: stringEnum(["eligible", "prohibited"]),
      locator: ref("sourceLocator"),
      evidenceDocumentIds: array(ref("stableId")),
      files: array(ref("sourceFile"), 1),
      treeHashAlgorithm: { const: SOURCE_TREE_HASH_ALGORITHM_V1 },
      treeSha256: ref("sha256"),
    }),
    evidence: closed({
      id: ref("stableId"),
      artifact: ref("blob"),
      originUrl: nullable(ref("url")),
      capturedAt: ref("nonEmptyString"),
    }),
    licenseScope: {
      oneOf: [
        closed({ kind: { const: "whole-source" } }),
        closed({ kind: { const: "path-prefix" }, path: ref("path") }),
        closed({
          kind: { const: "tile-ids" },
          sourceSheet: ref("path"),
          tileIds: array(ref("nonNegativeInteger"), 1),
        }),
        closed({
          kind: { const: "pixel-rects" },
          sourceSheet: ref("path"),
          rects: array(ref("tileRect"), 1),
        }),
      ],
    },
    permissions: closed({
      rawRedistribution: { type: "boolean" },
      transformedAssetPublication: { type: "boolean" },
      gameEmbedding: { type: "boolean" },
      commercialUse: { type: "boolean" },
      resaleAsAsset: { type: "boolean" },
    }),
    grant: closed({
      id: ref("stableId"),
      sourceArtifactId: ref("stableId"),
      scope: ref("licenseScope"),
      offeredLicenses: array(stringEnum(ASSET_LICENSE_IDS_V1), 1),
      electedLicense: stringEnum(ASSET_LICENSE_IDS_V1),
      licenseUri: ref("url"),
      evidenceDocumentIds: array(ref("stableId"), 1),
      workTitle: ref("nonEmptyString"),
      attributionParties: array(ref("nonEmptyString"), 1),
      copyrightNotice: nullable({ type: "string" }),
      sourceUrls: array(ref("url"), 1),
      specialInstructions: array({ type: "string" }),
      customPermissions: nullable(ref("permissions")),
    }),
    familySelector: {
      oneOf: [
        closed({
          kind: { const: "wang-colors" },
          wangSet: ref("nonEmptyString"),
          colorNames: array(ref("nonEmptyString"), 1),
          requiredSignatureSetSha256: ref("sha256"),
        }),
        closed({ kind: { const: "tile-ids" }, tileIds: array(ref("nonNegativeInteger"), 1) }),
        closed({ kind: { const: "prefab-ids" }, prefabIds: array(ref("stableId"), 1) }),
        closed({ kind: { const: "pixel-rects" }, rects: array(ref("tileRect"), 1) }),
      ],
    },
    family: closed({
      id: ref("stableId"),
      sourceArtifactId: ref("stableId"),
      sourceSheet: ref("blob"),
      selectorEvidenceArtifactId: ref("stableId"),
      sourceTileGrid: nullable(
        closed({
          tileWidth: ref("positiveInteger"),
          tileHeight: ref("positiveInteger"),
          columns: ref("positiveInteger"),
          rows: ref("positiveInteger"),
        }),
      ),
      selector: ref("familySelector"),
      semanticRole: ref("stableId"),
      defaultBindingKey: nullable(ref("stableId")),
      variantFamilyId: nullable(ref("stableId")),
      variantSemantics: stringEnum(["visual-only", "semantic-state"]),
      transformCapabilities: ref("transformCapabilities"),
      licenseGrantIds: array(ref("stableId"), 1),
    }),
    supportArtifact: {
      oneOf: [
        closed({
          id: ref("stableId"),
          kind: { const: "selector-evidence" },
          sourceArtifactId: ref("stableId"),
          artifact: ref("blob"),
          familyId: ref("stableId"),
          selectorSha256: ref("sha256"),
        }),
        closed({
          id: ref("stableId"),
          kind: { const: "transform-tool" },
          sourceArtifactId: ref("stableId"),
          artifact: ref("blob"),
          operationKinds: array(
            stringEnum([
              "crop",
              "compose",
              "wang-extract",
              "retone",
              "downscale",
              "extrude",
              "repack",
            ]),
            1,
          ),
        }),
        closed({
          id: ref("stableId"),
          kind: { const: "compose-layout" },
          sourceArtifactId: ref("stableId"),
          artifact: ref("blob"),
          familyIds: array(ref("stableId"), 1),
          inputPixelDimensions: array(ref("pixelDimensions"), 1),
          outputPixelDimensions: ref("pixelDimensions"),
        }),
        closed({
          id: ref("stableId"),
          kind: { const: "wang-coverage" },
          sourceArtifactId: ref("stableId"),
          artifact: ref("blob"),
          familyId: ref("stableId"),
          selectorSha256: ref("sha256"),
          inputPixelDimensions: ref("pixelDimensions"),
          outputPixelDimensions: ref("pixelDimensions"),
        }),
        closed({
          id: ref("stableId"),
          kind: { const: "retone-palette" },
          sourceArtifactId: ref("stableId"),
          artifact: ref("blob"),
          paletteEntryCount: ref("positiveInteger"),
        }),
        closed({
          id: ref("stableId"),
          kind: { const: "repack-placement" },
          sourceArtifactId: ref("stableId"),
          artifact: ref("blob"),
          familyIds: array(ref("stableId"), 1),
          inputPixelDimensions: array(ref("pixelDimensions"), 1),
          outputPixelDimensions: ref("pixelDimensions"),
        }),
      ],
    },
    transformationInput: {
      oneOf: [
        closed({
          kind: { const: "family-selection" },
          familyId: ref("stableId"),
          sourceSheet: ref("blob"),
          selectorEvidenceArtifactId: ref("stableId"),
        }),
        closed({
          kind: { const: "transformation-output" },
          transformationNodeId: ref("stableId"),
          artifact: ref("blob"),
        }),
      ],
    },
    transformOperation: {
      oneOf: [
        closed({ kind: { const: "crop" }, rect: ref("tileRect") }),
        closed({ kind: { const: "compose" }, layoutArtifactId: ref("stableId") }),
        closed({
          kind: { const: "wang-extract" },
          familyId: ref("stableId"),
          coverageArtifactId: ref("stableId"),
        }),
        closed({
          kind: { const: "retone" },
          mode: stringEnum(["oklab-snap", "rank-preserving-lut"]),
          paletteArtifactId: ref("stableId"),
        }),
        closed({
          kind: { const: "downscale" },
          factor: ref("positiveInteger"),
          filter: { const: "box-alpha-weighted" },
        }),
        closed({
          kind: { const: "extrude" },
          pixels: ref("positiveInteger"),
          tileGrid: closed({
            tileWidth: ref("positiveInteger"),
            tileHeight: ref("positiveInteger"),
            columns: ref("positiveInteger"),
            rows: ref("positiveInteger"),
          }),
        }),
        closed({ kind: { const: "repack" }, placementArtifactId: ref("stableId") }),
      ],
    },
    transformation: closed({
      id: ref("stableId"),
      inputs: array(ref("transformationInput"), 1),
      operation: ref("transformOperation"),
      toolArtifactId: ref("stableId"),
      output: ref("blob"),
    }),
    atlas: closed({
      id: ref("stableId"),
      tier: stringEnum(["core", "optional", "compatibility"]),
      familyIds: array(ref("stableId"), 1),
      transformationNodeIds: array(ref("stableId"), 1),
      expectedOutput: ref("blob"),
      noticeBundleId: ref("stableId"),
    }),
    bundle: closed({
      id: ref("stableId"),
      tier: stringEnum(["core", "optional"]),
      familyIds: array(ref("stableId"), 1),
    }),
    noticeEntry: closed({
      grantElectionId: ref("stableId"),
      familyIds: array(ref("stableId"), 1),
      transformationNodeIds: array(ref("stableId"), 1),
      modifications: array(ref("nonEmptyString"), 1),
    }),
    noticeBundle: closed({
      id: ref("stableId"),
      entries: array(ref("noticeEntry"), 1),
    }),
  },
};

let validator: ValidateFunction | undefined;

function compiledValidator(): ValidateFunction {
  if (validator) return validator;
  const ajv = new Ajv({ allErrors: true, strict: false });
  validator = ajv.compile(schema);
  return validator;
}

function issueText(error: ErrorObject): string {
  const location = error.instancePath || "/";
  if (error.keyword === "additionalProperties") {
    return `${location}: unknown property ${JSON.stringify(error.params.additionalProperty)}`;
  }
  return `${location}: ${error.message ?? error.keyword}`;
}

export function assetLibraryContractSchemaErrors(value: unknown): string[] {
  const validate = compiledValidator();
  if (validate(value)) return [];
  return (validate.errors ?? []).map(issueText).sort(compareUtf8);
}

function unique(values: readonly string[], path: string): void {
  if (new Set(values).size !== values.length) {
    throw new ContractValidationError(path, "must not contain duplicates");
  }
}

function canonicalStrings(values: readonly string[], path: string): void {
  unique(values, path);
  for (const [index, value] of values.entries()) assertNfc(value, `${path}[${index}]`);
  const expected = [...values].sort(compareUtf8);
  if (expected.some((value, index) => value !== values[index])) {
    throw new ContractValidationError(path, "must be sorted by unsigned UTF-8 bytes");
  }
}

function canonicalIntegers(values: readonly number[], path: string): void {
  for (const [index, value] of values.entries()) {
    assertSafeInteger(value, `${path}[${index}]`);
    if (value < 0) throw new ContractValidationError(`${path}[${index}]`, "must be non-negative");
  }
  if (new Set(values).size !== values.length) {
    throw new ContractValidationError(path, "must not contain duplicates");
  }
  if (values.some((value, index) => index > 0 && value <= values[index - 1]!)) {
    throw new ContractValidationError(path, "must be strictly increasing");
  }
}

function idMap<T extends { id: string }>(values: readonly T[], path: string): Map<string, T> {
  const result = new Map<string, T>();
  for (const [index, value] of values.entries()) {
    assertStableId(value.id, `${path}[${index}].id`);
    if (result.has(value.id)) {
      throw new ContractValidationError(`${path}[${index}].id`, "is duplicated");
    }
    result.set(value.id, value);
  }
  return result;
}

function assertBlob(blob: AssetBlobRefV1, path: string): void {
  assertSafeRelativePath(blob.path, `${path}.path`);
  assertSha256Hex(blob.sha256, `${path}.sha256`);
  assertSafeInteger(blob.byteLength, `${path}.byteLength`);
  if (blob.byteLength < 0) {
    throw new ContractValidationError(`${path}.byteLength`, "must be non-negative");
  }
  if (blob.mediaType === "image/png") {
    if (blob.pixelDimensions === null) {
      throw new ContractValidationError(`${path}.pixelDimensions`, "is required for image/png");
    }
    assertSafeInteger(blob.pixelDimensions.width, `${path}.pixelDimensions.width`);
    assertSafeInteger(blob.pixelDimensions.height, `${path}.pixelDimensions.height`);
    if (blob.pixelDimensions.width < 1 || blob.pixelDimensions.height < 1) {
      throw new ContractValidationError(`${path}.pixelDimensions`, "must be positive");
    }
  } else if (blob.pixelDimensions !== null) {
    throw new ContractValidationError(
      `${path}.pixelDimensions`,
      "must be null for non-PNG artifacts",
    );
  }
}

function blobKey(blob: AssetBlobRefV1): string {
  const dimensions = blob.pixelDimensions
    ? `${blob.pixelDimensions.width}x${blob.pixelDimensions.height}`
    : "-";
  return `${blob.path}\0${blob.sha256}\0${blob.byteLength}\0${blob.mediaType}\0${dimensions}`;
}

function inputBlob(input: AssetTransformationInputV1): AssetBlobRefV1 {
  return input.kind === "family-selection" ? input.sourceSheet : input.artifact;
}

function sameDimensions(left: PixelDimensionsV1, right: PixelDimensionsV1): boolean {
  return left.width === right.width && left.height === right.height;
}

function samePublishedBytes(left: AssetBlobRefV1, right: AssetBlobRefV1): boolean {
  return (
    left.mediaType === right.mediaType &&
    left.sha256 === right.sha256 &&
    left.byteLength === right.byteLength &&
    ((left.pixelDimensions === null && right.pixelDimensions === null) ||
      (left.pixelDimensions !== null &&
        right.pixelDimensions !== null &&
        sameDimensions(left.pixelDimensions, right.pixelDimensions)))
  );
}

function rectKey(rect: TileRectV1): string {
  return `${rect.x},${rect.y},${rect.width},${rect.height}`;
}

function assertRect(
  rect: TileRectV1,
  path: string,
  dimensions?: { width: number; height: number },
): void {
  for (const key of ["x", "y", "width", "height"] as const) {
    assertSafeInteger(rect[key], `${path}.${key}`);
  }
  if (rect.x < 0 || rect.y < 0 || rect.width < 1 || rect.height < 1) {
    throw new ContractValidationError(path, "must have a non-negative origin and positive extent");
  }
  if (
    dimensions &&
    (rect.x + rect.width > dimensions.width || rect.y + rect.height > dimensions.height)
  ) {
    throw new ContractValidationError(path, "extends beyond the source PNG bounds");
  }
}

function rectContains(container: TileRectV1, selected: TileRectV1): boolean {
  return (
    selected.x >= container.x &&
    selected.y >= container.y &&
    selected.x + selected.width <= container.x + container.width &&
    selected.y + selected.height <= container.y + container.height
  );
}

/**
 * Canonical source-tree hash: symlinks are prohibited by contract, paths are
 * repo-relative NFC POSIX paths, and executable mode is the only retained mode bit.
 */
export function sourceTreeSha256V1(files: readonly SourceTreeFileV1[]): Sha256HexV1 {
  const records = [...files]
    .sort((left, right) => compareUtf8(left.artifact.path, right.artifact.path))
    .map((file) => ({
      path: file.artifact.path,
      mediaType: file.artifact.mediaType,
      sha256: file.artifact.sha256,
      byteLength: file.artifact.byteLength,
      pixelDimensions: file.artifact.pixelDimensions,
      executable: file.executable,
    }));
  return canonicalJsonSha256(SOURCE_TREE_HASH_ALGORITHM_V1, records) as Sha256HexV1;
}

/** Exact selector claim bound into every extraction-evidence artifact. */
export function familySelectorSha256V1(family: AssetFamilySelectionV1): Sha256HexV1 {
  return canonicalJsonSha256("dystopia-family-selector-v1", {
    familyId: family.id,
    sourceArtifactId: family.sourceArtifactId,
    sourceSheet: {
      path: family.sourceSheet.path,
      sha256: family.sourceSheet.sha256,
      byteLength: family.sourceSheet.byteLength,
      pixelDimensions: family.sourceSheet.pixelDimensions,
    },
    sourceTileGrid: family.sourceTileGrid,
    selector: family.selector,
  }) as Sha256HexV1;
}

/** Deterministic human-readable change statement for one typed operation. */
export function transformationModificationV1(node: AssetTransformationNodeV1): string {
  const operation = node.operation;
  switch (operation.kind) {
    case "crop":
      return `Crop to pixel rect ${rectKey(operation.rect)}.`;
    case "compose":
      return `Compose with pinned layout ${operation.layoutArtifactId}.`;
    case "wang-extract":
      return `Extract Wang family ${operation.familyId} with pinned coverage ${operation.coverageArtifactId}.`;
    case "retone":
      return `Retone with ${operation.mode} palette ${operation.paletteArtifactId}.`;
    case "downscale":
      return `Downscale by ${operation.factor} using ${operation.filter}.`;
    case "extrude":
      return `Extrude repeated edges by ${operation.pixels}px.`;
    case "repack":
      return `Repack with pinned placement ${operation.placementArtifactId}.`;
  }
}

function reference<T>(map: ReadonlyMap<string, T>, id: string, path: string): T {
  const value = map.get(id);
  if (!value)
    throw new ContractValidationError(path, `references unknown id ${JSON.stringify(id)}`);
  return value;
}

function familyGrantPairs(families: readonly AssetFamilySelectionV1[]): Set<string> {
  return new Set(
    families.flatMap((family) =>
      family.licenseGrantIds.map((grantId) => `${family.id}\0${grantId}`),
    ),
  );
}

function familySelectorTokens(family: AssetFamilySelectionV1): string[] {
  switch (family.selector.kind) {
    case "tile-ids":
      return family.selector.tileIds.map((id) => `tile:${id}`);
    case "pixel-rects":
      return family.selector.rects.map((rect) => `rect:${rectKey(rect)}`);
    case "prefab-ids":
      return family.selector.prefabIds.map((id) => `prefab:${id}`);
    case "wang-colors":
      return family.selector.colorNames.map((name) => `wang:${name}`);
  }
}

function grantCoverageTokens(
  family: AssetFamilySelectionV1,
  grant: LicenseGrantElectionV1,
): Set<string> {
  const all = familySelectorTokens(family);
  const scope = grant.scope;
  if (scope.kind === "whole-source") return new Set(all);
  if (scope.kind === "path-prefix") {
    if (
      family.sourceSheet.path === scope.path ||
      family.sourceSheet.path.startsWith(`${scope.path}/`)
    ) {
      return new Set(all);
    }
    return new Set();
  }
  if (scope.sourceSheet !== family.sourceSheet.path) return new Set();
  if (scope.kind === "tile-ids" && family.selector.kind === "tile-ids") {
    const elected = new Set(scope.tileIds);
    return new Set(
      family.selector.tileIds.filter((id) => elected.has(id)).map((id) => `tile:${id}`),
    );
  }
  if (scope.kind === "pixel-rects" && family.selector.kind === "pixel-rects") {
    return new Set(
      family.selector.rects
        .filter((selected) => scope.rects.some((elected) => rectContains(elected, selected)))
        .map((rect) => `rect:${rectKey(rect)}`),
    );
  }
  return new Set();
}

/** Closed-shape and referential validation for the audit-only v1 contract. */
export function assertAssetLibraryContractV1(
  value: unknown,
): asserts value is AssetLibraryContractV1 {
  const schemaErrors = assetLibraryContractSchemaErrors(value);
  if (schemaErrors.length > 0) {
    throw new ContractValidationError("assetLibrary", schemaErrors.join("; "));
  }
  const contract = value as AssetLibraryContractV1;
  const sources = idMap(contract.sources, "sources");
  const evidence = idMap(contract.evidenceDocuments, "evidenceDocuments");
  const grants = idMap(contract.grantElections, "grantElections");
  const families = idMap(contract.families, "families");
  const supports = idMap(contract.supportArtifacts, "supportArtifacts");
  const transformations = idMap(contract.transformations, "transformations");
  const atlases = idMap(contract.runtimeAtlases, "runtimeAtlases");
  const bundles = idMap(contract.capabilityBundles, "capabilityBundles");
  const notices = idMap(contract.noticeBundles, "noticeBundles");
  const blobsByPath = new Map<string, { key: string; owner: string }>();
  const registerBlob = (blob: AssetBlobRefV1, path: string): void => {
    assertBlob(blob, path);
    const key = blobKey(blob);
    const prior = blobsByPath.get(blob.path);
    if (prior && prior.key !== key) {
      throw new ContractValidationError(
        path,
        `conflicts with immutable blob identity declared by ${prior.owner}`,
      );
    }
    blobsByPath.set(blob.path, { key, owner: prior?.owner ?? path });
  };
  const sourceFilesById = new Map<string, Map<string, AssetBlobRefV1>>();
  const sourceOwnerByPath = new Map<string, string>();

  for (const [index, document] of contract.evidenceDocuments.entries()) {
    registerBlob(document.artifact, `evidenceDocuments[${index}].artifact`);
    if (document.originUrl !== null) {
      assertAbsoluteHttpUrl(document.originUrl, `evidenceDocuments[${index}].originUrl`);
    }
    if (!Number.isFinite(Date.parse(document.capturedAt))) {
      throw new ContractValidationError(
        `evidenceDocuments[${index}].capturedAt`,
        "must be an ISO-compatible timestamp",
      );
    }
  }

  for (const [index, source] of contract.sources.entries()) {
    unique(source.evidenceDocumentIds, `sources[${index}].evidenceDocumentIds`);
    for (const [evidenceIndex, evidenceId] of source.evidenceDocumentIds.entries()) {
      reference(evidence, evidenceId, `sources[${index}].evidenceDocumentIds[${evidenceIndex}]`);
    }
    if (
      (source.retention === "reference" ||
        source.retention === "rejected" ||
        source.retention === "retired") &&
      source.runtimeEligibility !== "prohibited"
    ) {
      throw new ContractValidationError(
        `sources[${index}].runtimeEligibility`,
        `${source.retention} sources must be prohibited from runtime selection`,
      );
    }
    const sourceFiles = new Map<string, AssetBlobRefV1>();
    let priorFilePath: string | undefined;
    for (const [fileIndex, file] of source.files.entries()) {
      const filePath = `sources[${index}].files[${fileIndex}]`;
      registerBlob(file.artifact, `${filePath}.artifact`);
      if (priorFilePath !== undefined && compareUtf8(priorFilePath, file.artifact.path) >= 0) {
        throw new ContractValidationError(
          `sources[${index}].files`,
          "must be strictly sorted by artifact path",
        );
      }
      priorFilePath = file.artifact.path;
      if (sourceFiles.has(file.artifact.path)) {
        throw new ContractValidationError(`${filePath}.artifact.path`, "is duplicated");
      }
      const priorOwner = sourceOwnerByPath.get(file.artifact.path);
      if (priorOwner && priorOwner !== source.id) {
        throw new ContractValidationError(
          `${filePath}.artifact.path`,
          `is already owned by source ${JSON.stringify(priorOwner)}`,
        );
      }
      sourceOwnerByPath.set(file.artifact.path, source.id);
      sourceFiles.set(file.artifact.path, file.artifact);
    }
    sourceFilesById.set(source.id, sourceFiles);
    const calculatedTree = sourceTreeSha256V1(source.files);
    if (source.treeSha256 !== calculatedTree) {
      throw new ContractValidationError(
        `sources[${index}].treeSha256`,
        `must equal the ${SOURCE_TREE_HASH_ALGORITHM_V1} file inventory digest`,
      );
    }
    const locator = source.locator;
    if (locator.kind === "git") {
      assertAbsoluteHttpUrl(locator.repositoryUrl, `sources[${index}].locator.repositoryUrl`);
      assertSha256Hex(locator.unpackedTreeSha256, `sources[${index}].locator.unpackedTreeSha256`);
      if (locator.lfsManifestSha256 !== null)
        assertSha256Hex(locator.lfsManifestSha256, `sources[${index}].locator.lfsManifestSha256`);
      if (locator.submoduleManifestSha256 !== null)
        assertSha256Hex(
          locator.submoduleManifestSha256,
          `sources[${index}].locator.submoduleManifestSha256`,
        );
      if (locator.unpackedTreeSha256 !== calculatedTree) {
        throw new ContractValidationError(
          `sources[${index}].locator.unpackedTreeSha256`,
          "must equal the declared source file inventory digest",
        );
      }
    } else if (locator.kind === "https-archive") {
      assertAbsoluteHttpUrl(locator.retrievalUrl, `sources[${index}].locator.retrievalUrl`);
      if (!Number.isFinite(Date.parse(locator.retrievedAt))) {
        throw new ContractValidationError(
          `sources[${index}].locator.retrievedAt`,
          "must be an ISO-compatible timestamp",
        );
      }
      registerBlob(locator.archive, `sources[${index}].locator.archive`);
      assertSha256Hex(locator.unpackedTreeSha256, `sources[${index}].locator.unpackedTreeSha256`);
      if (locator.unpackedTreeSha256 !== calculatedTree) {
        throw new ContractValidationError(
          `sources[${index}].locator.unpackedTreeSha256`,
          "must equal the declared source file inventory digest",
        );
      }
    } else if (locator.kind === "project-file") {
      registerBlob(locator.artifact, `sources[${index}].locator.artifact`);
      if (
        source.files.length !== 1 ||
        blobKey(source.files[0]!.artifact) !== blobKey(locator.artifact)
      ) {
        throw new ContractValidationError(
          `sources[${index}].files`,
          "project-file sources must contain exactly the locator artifact",
        );
      }
    } else {
      assertStableId(locator.recoveryKey, `sources[${index}].locator.recoveryKey`);
      assertSha256Hex(locator.archiveSha256, `sources[${index}].locator.archiveSha256`);
      assertSafeInteger(locator.byteLength, `sources[${index}].locator.byteLength`);
      if (locator.byteLength < 0) {
        throw new ContractValidationError(
          `sources[${index}].locator.byteLength`,
          "must be non-negative",
        );
      }
      assertSha256Hex(locator.unpackedTreeSha256, `sources[${index}].locator.unpackedTreeSha256`);
      if (locator.unpackedTreeSha256 !== calculatedTree) {
        throw new ContractValidationError(
          `sources[${index}].locator.unpackedTreeSha256`,
          "must equal the declared source file inventory digest",
        );
      }
      registerBlob(locator.restoreProcedure, `sources[${index}].locator.restoreProcedure`);
    }
  }

  for (const [index, grant] of contract.grantElections.entries()) {
    const source = reference(
      sources,
      grant.sourceArtifactId,
      `grantElections[${index}].sourceArtifactId`,
    );
    unique(grant.offeredLicenses, `grantElections[${index}].offeredLicenses`);
    if (!grant.offeredLicenses.includes(grant.electedLicense)) {
      throw new ContractValidationError(
        `grantElections[${index}].electedLicense`,
        "must be one of offeredLicenses",
      );
    }
    const isCustom = grant.electedLicense === "custom-no-redistribution";
    if (isCustom !== (grant.customPermissions !== null)) {
      throw new ContractValidationError(
        `grantElections[${index}].customPermissions`,
        isCustom
          ? "is required for custom-no-redistribution"
          : "must be null for a standard license",
      );
    }
    assertAbsoluteHttpUrl(grant.licenseUri, `grantElections[${index}].licenseUri`);
    if (grant.electedLicense !== "custom-no-redistribution") {
      const canonicalUri = STANDARD_ASSET_LICENSE_URIS_V1[grant.electedLicense];
      if (grant.licenseUri !== canonicalUri) {
        throw new ContractValidationError(
          `grantElections[${index}].licenseUri`,
          `must equal canonical URI ${JSON.stringify(canonicalUri)}`,
        );
      }
    }
    unique(grant.evidenceDocumentIds, `grantElections[${index}].evidenceDocumentIds`);
    const grantEvidence: Array<{ originUrl: string | null }> = [];
    for (const [evidenceIndex, evidenceId] of grant.evidenceDocumentIds.entries()) {
      const document = reference(
        evidence,
        evidenceId,
        `grantElections[${index}].evidenceDocumentIds[${evidenceIndex}]`,
      );
      grantEvidence.push(document);
      if (!source.evidenceDocumentIds.includes(evidenceId)) {
        throw new ContractValidationError(
          `grantElections[${index}].evidenceDocumentIds[${evidenceIndex}]`,
          "is not evidence owned by the elected source artifact",
        );
      }
    }
    if (isCustom && !grantEvidence.some((document) => document.originUrl === grant.licenseUri)) {
      throw new ContractValidationError(
        `grantElections[${index}].licenseUri`,
        "custom license URI must be bound to an elected evidence document originUrl",
      );
    }
    for (const [urlIndex, url] of grant.sourceUrls.entries()) {
      assertAbsoluteHttpUrl(url, `grantElections[${index}].sourceUrls[${urlIndex}]`);
    }
    if (grant.scope.kind === "path-prefix") {
      assertSafeRelativePath(grant.scope.path, `grantElections[${index}].scope.path`);
      const prefix = grant.scope.path;
      if (
        ![...sourceFilesById.get(source.id)!.keys()].some(
          (path) => path === prefix || path.startsWith(`${prefix}/`),
        )
      ) {
        throw new ContractValidationError(
          `grantElections[${index}].scope.path`,
          "matches no file in the elected source artifact",
        );
      }
    } else if (grant.scope.kind === "tile-ids" || grant.scope.kind === "pixel-rects") {
      assertSafeRelativePath(grant.scope.sourceSheet, `grantElections[${index}].scope.sourceSheet`);
      const scopedArtifact = sourceFilesById.get(source.id)!.get(grant.scope.sourceSheet);
      if (!scopedArtifact) {
        throw new ContractValidationError(
          `grantElections[${index}].scope.sourceSheet`,
          "is not a file in the elected source artifact",
        );
      }
      if (grant.scope.kind === "tile-ids") {
        canonicalIntegers(grant.scope.tileIds, `grantElections[${index}].scope.tileIds`);
      } else {
        const dimensions = scopedArtifact.pixelDimensions ?? undefined;
        const keys: string[] = [];
        for (const [rectIndex, rect] of grant.scope.rects.entries()) {
          assertRect(rect, `grantElections[${index}].scope.rects[${rectIndex}]`, dimensions);
          keys.push(rectKey(rect));
        }
        canonicalStrings(keys, `grantElections[${index}].scope.rects`);
      }
    }
  }

  const consumedSupportIds = new Set<string>();
  for (const [index, support] of contract.supportArtifacts.entries()) {
    const source = reference(
      sources,
      support.sourceArtifactId,
      `supportArtifacts[${index}].sourceArtifactId`,
    );
    if (source.runtimeEligibility === "prohibited") {
      throw new ContractValidationError(
        `supportArtifacts[${index}].sourceArtifactId`,
        "selects a runtime-prohibited support source",
      );
    }
    registerBlob(support.artifact, `supportArtifacts[${index}].artifact`);
    const owned = sourceFilesById.get(source.id)!.get(support.artifact.path);
    if (!owned || blobKey(owned) !== blobKey(support.artifact)) {
      throw new ContractValidationError(
        `supportArtifacts[${index}].artifact`,
        "must exactly match a file in sourceArtifactId's pinned tree",
      );
    }
    if (support.kind === "transform-tool") {
      canonicalStrings(support.operationKinds, `supportArtifacts[${index}].operationKinds`);
    } else if (support.kind === "compose-layout" || support.kind === "repack-placement") {
      canonicalStrings(support.familyIds, `supportArtifacts[${index}].familyIds`);
      if (support.inputPixelDimensions.length < 1) {
        throw new ContractValidationError(
          `supportArtifacts[${index}].inputPixelDimensions`,
          "must contain at least one input dimension",
        );
      }
    } else if (support.kind === "retone-palette") {
      assertSafeInteger(support.paletteEntryCount, `supportArtifacts[${index}].paletteEntryCount`);
      if (support.paletteEntryCount < 1) {
        throw new ContractValidationError(
          `supportArtifacts[${index}].paletteEntryCount`,
          "must be positive",
        );
      }
    }
  }

  const familyAtlasMembership = new Map<string, string>();
  for (const [index, family] of contract.families.entries()) {
    const source = reference(
      sources,
      family.sourceArtifactId,
      `families[${index}].sourceArtifactId`,
    );
    if (source.runtimeEligibility === "prohibited") {
      throw new ContractValidationError(
        `families[${index}].sourceArtifactId`,
        "selects a runtime-prohibited source",
      );
    }
    registerBlob(family.sourceSheet, `families[${index}].sourceSheet`);
    if (family.sourceSheet.mediaType !== "image/png") {
      throw new ContractValidationError(
        `families[${index}].sourceSheet.mediaType`,
        "must be image/png",
      );
    }
    const ownedSourceFile = sourceFilesById.get(source.id)!.get(family.sourceSheet.path);
    if (!ownedSourceFile || blobKey(ownedSourceFile) !== blobKey(family.sourceSheet)) {
      throw new ContractValidationError(
        `families[${index}].sourceSheet`,
        "must exactly match a file in sourceArtifactId's pinned tree",
      );
    }
    assertStableId(family.semanticRole, `families[${index}].semanticRole`);
    if (family.defaultBindingKey !== null) {
      assertStableId(family.defaultBindingKey, `families[${index}].defaultBindingKey`);
    }
    if (family.variantFamilyId !== null) {
      assertStableId(family.variantFamilyId, `families[${index}].variantFamilyId`);
    }
    const dimensions = family.sourceSheet.pixelDimensions!;
    const requiresGrid =
      family.selector.kind === "tile-ids" || family.selector.kind === "wang-colors";
    if (requiresGrid !== (family.sourceTileGrid !== null)) {
      throw new ContractValidationError(
        `families[${index}].sourceTileGrid`,
        requiresGrid
          ? "is required by tile-id and Wang selectors"
          : "must be null for pixel-rect and prefab selectors",
      );
    }
    if (family.sourceTileGrid !== null) {
      for (const key of ["tileWidth", "tileHeight", "columns", "rows"] as const) {
        assertSafeInteger(family.sourceTileGrid[key], `families[${index}].sourceTileGrid.${key}`);
        if (family.sourceTileGrid[key] < 1) {
          throw new ContractValidationError(
            `families[${index}].sourceTileGrid.${key}`,
            "must be positive",
          );
        }
      }
      const gridPixelWidth = family.sourceTileGrid.tileWidth * family.sourceTileGrid.columns;
      const gridPixelHeight = family.sourceTileGrid.tileHeight * family.sourceTileGrid.rows;
      const gridTileCount = family.sourceTileGrid.columns * family.sourceTileGrid.rows;
      if (
        !Number.isSafeInteger(gridPixelWidth) ||
        !Number.isSafeInteger(gridPixelHeight) ||
        !Number.isSafeInteger(gridTileCount)
      ) {
        throw new ContractValidationError(
          `families[${index}].sourceTileGrid`,
          "products must remain JavaScript safe integers",
        );
      }
      if (gridPixelWidth !== dimensions.width || gridPixelHeight !== dimensions.height) {
        throw new ContractValidationError(
          `families[${index}].sourceTileGrid`,
          "must exactly cover sourceSheet.pixelDimensions",
        );
      }
    }
    unique(family.licenseGrantIds, `families[${index}].licenseGrantIds`);
    const selectedTokens = new Set(familySelectorTokens(family));
    const coveredTokens = new Set<string>();
    for (const [grantIndex, grantId] of family.licenseGrantIds.entries()) {
      const grant = reference(grants, grantId, `families[${index}].licenseGrantIds[${grantIndex}]`);
      if (grant.sourceArtifactId !== family.sourceArtifactId) {
        throw new ContractValidationError(
          `families[${index}].licenseGrantIds[${grantIndex}]`,
          "belongs to a different source artifact",
        );
      }
      if (
        grant.scope.kind === "tile-ids" &&
        grant.scope.sourceSheet === family.sourceSheet.path &&
        family.sourceTileGrid !== null
      ) {
        const tileCount = family.sourceTileGrid.columns * family.sourceTileGrid.rows;
        if (grant.scope.tileIds.some((tileId) => tileId >= tileCount)) {
          throw new ContractValidationError(
            `families[${index}].licenseGrantIds[${grantIndex}]`,
            `grant tile scope exceeds source grid tile count ${tileCount}`,
          );
        }
      }
      const contribution = grantCoverageTokens(family, grant);
      if (contribution.size === 0) {
        throw new ContractValidationError(
          `families[${index}].licenseGrantIds[${grantIndex}]`,
          "grant scope contributes none of the selected family",
        );
      }
      for (const token of contribution) coveredTokens.add(token);
    }
    if (
      coveredTokens.size !== selectedTokens.size ||
      [...selectedTokens].some((token) => !coveredTokens.has(token))
    ) {
      throw new ContractValidationError(
        `families[${index}].licenseGrantIds`,
        "grant scopes do not cover every selected family element",
      );
    }
    validateTransformCapabilities(family.transformCapabilities);
    if (family.selector.kind === "tile-ids") {
      canonicalIntegers(family.selector.tileIds, `families[${index}].selector.tileIds`);
      const tileCount = family.sourceTileGrid!.columns * family.sourceTileGrid!.rows;
      if (family.selector.tileIds.some((tileId) => tileId >= tileCount)) {
        throw new ContractValidationError(
          `families[${index}].selector.tileIds`,
          `must be less than source grid tile count ${tileCount}`,
        );
      }
    } else if (family.selector.kind === "prefab-ids") {
      for (const [prefabIndex, prefabId] of family.selector.prefabIds.entries()) {
        assertStableId(prefabId, `families[${index}].selector.prefabIds[${prefabIndex}]`);
      }
      canonicalStrings(family.selector.prefabIds, `families[${index}].selector.prefabIds`);
    } else if (family.selector.kind === "wang-colors") {
      assertNfc(family.selector.wangSet, `families[${index}].selector.wangSet`);
      assertSha256Hex(
        family.selector.requiredSignatureSetSha256,
        `families[${index}].selector.requiredSignatureSetSha256`,
      );
      canonicalStrings(family.selector.colorNames, `families[${index}].selector.colorNames`);
    } else {
      const keys: string[] = [];
      for (const [rectIndex, rect] of family.selector.rects.entries()) {
        assertRect(rect, `families[${index}].selector.rects[${rectIndex}]`, dimensions);
        keys.push(rectKey(rect));
      }
      canonicalStrings(keys, `families[${index}].selector.rects`);
    }
    const selectorEvidence = reference(
      supports,
      family.selectorEvidenceArtifactId,
      `families[${index}].selectorEvidenceArtifactId`,
    );
    if (
      selectorEvidence.kind !== "selector-evidence" ||
      selectorEvidence.familyId !== family.id ||
      selectorEvidence.sourceArtifactId !== family.sourceArtifactId ||
      selectorEvidence.selectorSha256 !== familySelectorSha256V1(family)
    ) {
      throw new ContractValidationError(
        `families[${index}].selectorEvidenceArtifactId`,
        "must bind this exact family, source, sheet, grid, and selector digest",
      );
    }
    consumedSupportIds.add(selectorEvidence.id);
  }

  for (const [index, transformation] of contract.transformations.entries()) {
    for (const [inputIndex, input] of transformation.inputs.entries()) {
      const blob = inputBlob(input);
      registerBlob(blob, `transformations[${index}].inputs[${inputIndex}]`);
      if (input.kind === "family-selection") {
        const family = reference(
          families,
          input.familyId,
          `transformations[${index}].inputs[${inputIndex}].familyId`,
        );
        if (
          blobKey(input.sourceSheet) !== blobKey(family.sourceSheet) ||
          input.selectorEvidenceArtifactId !== family.selectorEvidenceArtifactId
        ) {
          throw new ContractValidationError(
            `transformations[${index}].inputs[${inputIndex}]`,
            "must bind the named family's exact source sheet and selector evidence",
          );
        }
        if (
          family.selector.kind === "wang-colors" &&
          transformation.operation.kind !== "wang-extract"
        ) {
          throw new ContractValidationError(
            `transformations[${index}].inputs[${inputIndex}]`,
            "a Wang family must enter the graph through wang-extract coverage evidence",
          );
        }
        if (family.selector.kind === "prefab-ids" && transformation.operation.kind !== "repack") {
          throw new ContractValidationError(
            `transformations[${index}].inputs[${inputIndex}]`,
            "a prefab family must enter the graph through repack placement evidence",
          );
        }
        if (
          transformation.operation.kind !== "crop" &&
          transformation.operation.kind !== "compose" &&
          transformation.operation.kind !== "repack" &&
          family.selector.kind === "tile-ids"
        ) {
          const tileCount = family.sourceTileGrid!.columns * family.sourceTileGrid!.rows;
          if (
            family.selector.tileIds.length !== tileCount ||
            family.selector.tileIds.some((tileId, tileIndex) => tileId !== tileIndex)
          ) {
            throw new ContractValidationError(
              `transformations[${index}].inputs[${inputIndex}]`,
              "a partial tile family requires crop, compose, or repack extraction evidence",
            );
          }
        }
        if (
          transformation.operation.kind !== "crop" &&
          transformation.operation.kind !== "compose" &&
          transformation.operation.kind !== "repack" &&
          family.selector.kind === "pixel-rects"
        ) {
          const dimensions = family.sourceSheet.pixelDimensions!;
          const wholeSheet = { x: 0, y: 0, width: dimensions.width, height: dimensions.height };
          if (!family.selector.rects.some((rect) => rectContains(rect, wholeSheet))) {
            throw new ContractValidationError(
              `transformations[${index}].inputs[${inputIndex}]`,
              "a partial pixel family requires crop, compose, or repack extraction evidence",
            );
          }
        }
      } else {
        const producer = reference(
          transformations,
          input.transformationNodeId,
          `transformations[${index}].inputs[${inputIndex}].transformationNodeId`,
        );
        if (blobKey(input.artifact) !== blobKey(producer.output)) {
          throw new ContractValidationError(
            `transformations[${index}].inputs[${inputIndex}].artifact`,
            "must exactly equal the named transformation output",
          );
        }
      }
    }
    registerBlob(transformation.output, `transformations[${index}].output`);
    const inputBlobs = transformation.inputs.map(inputBlob);
    if (
      transformation.output.mediaType !== "image/png" ||
      inputBlobs.some((input) => input.mediaType !== "image/png")
    ) {
      throw new ContractValidationError(
        `transformations[${index}]`,
        "atlas transformations require PNG inputs and a PNG output",
      );
    }
    const tool = reference(
      supports,
      transformation.toolArtifactId,
      `transformations[${index}].toolArtifactId`,
    );
    if (
      tool.kind !== "transform-tool" ||
      !tool.operationKinds.includes(transformation.operation.kind)
    ) {
      throw new ContractValidationError(
        `transformations[${index}].toolArtifactId`,
        `must name a pinned transform tool supporting ${transformation.operation.kind}`,
      );
    }
    consumedSupportIds.add(tool.id);
    const singleInputOperation =
      transformation.operation.kind !== "compose" && transformation.operation.kind !== "repack";
    if (singleInputOperation && transformation.inputs.length !== 1) {
      throw new ContractValidationError(
        `transformations[${index}].inputs`,
        `${transformation.operation.kind} requires exactly one input`,
      );
    }
    if (transformation.operation.kind === "compose") {
      const layout = reference(
        supports,
        transformation.operation.layoutArtifactId,
        `transformations[${index}].operation.layoutArtifactId`,
      );
      if (
        layout.kind !== "compose-layout" ||
        layout.inputPixelDimensions.length !== inputBlobs.length ||
        layout.inputPixelDimensions.some(
          (dimensions, inputIndex) =>
            !sameDimensions(dimensions, inputBlobs[inputIndex]!.pixelDimensions!),
        ) ||
        !sameDimensions(layout.outputPixelDimensions, transformation.output.pixelDimensions!)
      ) {
        throw new ContractValidationError(
          `transformations[${index}].operation.layoutArtifactId`,
          "must bind compose input arity, ordered dimensions, and output dimensions",
        );
      }
      consumedSupportIds.add(layout.id);
    } else if (transformation.operation.kind === "wang-extract") {
      const family = reference(
        families,
        transformation.operation.familyId,
        `transformations[${index}].operation.familyId`,
      );
      const coverage = reference(
        supports,
        transformation.operation.coverageArtifactId,
        `transformations[${index}].operation.coverageArtifactId`,
      );
      const input = transformation.inputs[0]!;
      if (family.selector.kind !== "wang-colors") {
        throw new ContractValidationError(
          `transformations[${index}].operation.familyId`,
          "Wang extraction requires a wang-colors family",
        );
      }
      if (
        input.kind !== "family-selection" ||
        input.familyId !== family.id ||
        coverage.kind !== "wang-coverage" ||
        coverage.familyId !== family.id ||
        coverage.selectorSha256 !== familySelectorSha256V1(family) ||
        !sameDimensions(coverage.inputPixelDimensions, inputBlobs[0]!.pixelDimensions!) ||
        !sameDimensions(coverage.outputPixelDimensions, transformation.output.pixelDimensions!)
      ) {
        throw new ContractValidationError(
          `transformations[${index}].operation.coverageArtifactId`,
          "must bind the named Wang family, selector digest, and exact input/output dimensions",
        );
      }
      consumedSupportIds.add(coverage.id);
    } else if (transformation.operation.kind === "retone") {
      const palette = reference(
        supports,
        transformation.operation.paletteArtifactId,
        `transformations[${index}].operation.paletteArtifactId`,
      );
      if (palette.kind !== "retone-palette") {
        throw new ContractValidationError(
          `transformations[${index}].operation.paletteArtifactId`,
          "must name a pinned retone palette",
        );
      }
      consumedSupportIds.add(palette.id);
      const inputDimensions = inputBlobs[0]!.pixelDimensions!;
      if (!sameDimensions(inputDimensions, transformation.output.pixelDimensions!)) {
        throw new ContractValidationError(
          `transformations[${index}].output.pixelDimensions`,
          "retone must preserve dimensions",
        );
      }
    } else if (transformation.operation.kind === "repack") {
      const placement = reference(
        supports,
        transformation.operation.placementArtifactId,
        `transformations[${index}].operation.placementArtifactId`,
      );
      if (
        placement.kind !== "repack-placement" ||
        placement.inputPixelDimensions.length !== inputBlobs.length ||
        placement.inputPixelDimensions.some(
          (dimensions, inputIndex) =>
            !sameDimensions(dimensions, inputBlobs[inputIndex]!.pixelDimensions!),
        ) ||
        !sameDimensions(placement.outputPixelDimensions, transformation.output.pixelDimensions!)
      ) {
        throw new ContractValidationError(
          `transformations[${index}].operation.placementArtifactId`,
          "must bind repack input arity, ordered dimensions, and output dimensions",
        );
      }
      consumedSupportIds.add(placement.id);
    } else if (transformation.operation.kind === "crop") {
      assertRect(
        transformation.operation.rect,
        `transformations[${index}].operation.rect`,
        inputBlobs[0]!.pixelDimensions!,
      );
      const input = transformation.inputs[0]!;
      if (input.kind === "family-selection") {
        const family = families.get(input.familyId)!;
        const rect = transformation.operation.rect;
        if (family.selector.kind === "tile-ids") {
          const grid = family.sourceTileGrid!;
          if (
            rect.x % grid.tileWidth !== 0 ||
            rect.y % grid.tileHeight !== 0 ||
            rect.width % grid.tileWidth !== 0 ||
            rect.height % grid.tileHeight !== 0
          ) {
            throw new ContractValidationError(
              `transformations[${index}].operation.rect`,
              "must align exactly to the selected family's source tile grid",
            );
          }
          const selected = new Set(family.selector.tileIds);
          for (
            let row = rect.y / grid.tileHeight;
            row < (rect.y + rect.height) / grid.tileHeight;
            row += 1
          ) {
            for (
              let column = rect.x / grid.tileWidth;
              column < (rect.x + rect.width) / grid.tileWidth;
              column += 1
            ) {
              const tileId = row * grid.columns + column;
              if (!selected.has(tileId)) {
                throw new ContractValidationError(
                  `transformations[${index}].operation.rect`,
                  `includes tile ${tileId}, which is not selected by family ${JSON.stringify(family.id)}`,
                );
              }
            }
          }
        } else if (family.selector.kind === "pixel-rects") {
          if (!family.selector.rects.some((selected) => rectContains(selected, rect))) {
            throw new ContractValidationError(
              `transformations[${index}].operation.rect`,
              "is not contained by any selected family pixel rect",
            );
          }
        } else {
          throw new ContractValidationError(
            `transformations[${index}].operation.rect`,
            "cannot extract prefab or Wang selectors; use their typed extraction evidence",
          );
        }
      }
      const { width, height } = transformation.operation.rect;
      if (
        transformation.output.pixelDimensions!.width !== width ||
        transformation.output.pixelDimensions!.height !== height
      ) {
        throw new ContractValidationError(
          `transformations[${index}].output.pixelDimensions`,
          "must equal the crop extent",
        );
      }
    } else if (transformation.operation.kind === "downscale") {
      assertSafeInteger(
        transformation.operation.factor,
        `transformations[${index}].operation.factor`,
      );
      if (transformation.operation.factor < 1) {
        throw new ContractValidationError(
          `transformations[${index}].operation.factor`,
          "must be positive",
        );
      }
      const inputDimensions = inputBlobs[0]!.pixelDimensions!;
      if (
        inputDimensions.width % transformation.operation.factor !== 0 ||
        inputDimensions.height % transformation.operation.factor !== 0 ||
        transformation.output.pixelDimensions!.width !==
          inputDimensions.width / transformation.operation.factor ||
        transformation.output.pixelDimensions!.height !==
          inputDimensions.height / transformation.operation.factor
      ) {
        throw new ContractValidationError(
          `transformations[${index}].output.pixelDimensions`,
          "must equal the exact integer downscale dimensions",
        );
      }
    } else if (transformation.operation.kind === "extrude") {
      assertSafeInteger(
        transformation.operation.pixels,
        `transformations[${index}].operation.pixels`,
      );
      if (transformation.operation.pixels < 1) {
        throw new ContractValidationError(
          `transformations[${index}].operation.pixels`,
          "must be positive",
        );
      }
      const grid = transformation.operation.tileGrid;
      for (const key of ["tileWidth", "tileHeight", "columns", "rows"] as const) {
        assertSafeInteger(grid[key], `transformations[${index}].operation.tileGrid.${key}`);
        if (grid[key] < 1) {
          throw new ContractValidationError(
            `transformations[${index}].operation.tileGrid.${key}`,
            "must be positive",
          );
        }
      }
      const inputDimensions = inputBlobs[0]!.pixelDimensions!;
      const expectedInputWidth = grid.tileWidth * grid.columns;
      const expectedInputHeight = grid.tileHeight * grid.rows;
      const expectedOutputWidth =
        (grid.tileWidth + 2 * transformation.operation.pixels) * grid.columns;
      const expectedOutputHeight =
        (grid.tileHeight + 2 * transformation.operation.pixels) * grid.rows;
      if (
        !Number.isSafeInteger(expectedInputWidth) ||
        !Number.isSafeInteger(expectedInputHeight) ||
        !Number.isSafeInteger(expectedOutputWidth) ||
        !Number.isSafeInteger(expectedOutputHeight)
      ) {
        throw new ContractValidationError(
          `transformations[${index}].operation.tileGrid`,
          "derived dimensions must remain JavaScript safe integers",
        );
      }
      if (
        inputDimensions.width !== expectedInputWidth ||
        inputDimensions.height !== expectedInputHeight ||
        transformation.output.pixelDimensions!.width !== expectedOutputWidth ||
        transformation.output.pixelDimensions!.height !== expectedOutputHeight
      ) {
        throw new ContractValidationError(
          `transformations[${index}].operation.tileGrid`,
          "does not bind the declared input and extruded output dimensions",
        );
      }
    }
  }

  const atlasOutputPaths = new Map<string, string>();
  const noticeAtlasMembership = new Map<string, string>();
  const transformationAtlasMembership = new Map<string, string>();
  for (const [index, atlas] of contract.runtimeAtlases.entries()) {
    registerBlob(atlas.expectedOutput, `runtimeAtlases[${index}].expectedOutput`);
    if (
      atlas.expectedOutput.mediaType !== "image/png" ||
      !/^tilesets\/[^/]+\.png$/.test(atlas.expectedOutput.path)
    ) {
      throw new ContractValidationError(
        `runtimeAtlases[${index}].expectedOutput`,
        'must be an image/png at "tilesets/<name>.png"',
      );
    }
    unique(atlas.familyIds, `runtimeAtlases[${index}].familyIds`);
    unique(atlas.transformationNodeIds, `runtimeAtlases[${index}].transformationNodeIds`);
    const atlasFamilies = atlas.familyIds.map((id, familyIndex) => {
      const family = reference(families, id, `runtimeAtlases[${index}].familyIds[${familyIndex}]`);
      const prior = familyAtlasMembership.get(id);
      if (prior) {
        throw new ContractValidationError(
          `runtimeAtlases[${index}].familyIds[${familyIndex}]`,
          `already belongs to runtime atlas ${JSON.stringify(prior)}`,
        );
      }
      familyAtlasMembership.set(id, atlas.id);
      return family;
    });
    const priorOutput = atlasOutputPaths.get(atlas.expectedOutput.path);
    if (priorOutput) {
      throw new ContractValidationError(
        `runtimeAtlases[${index}].expectedOutput.path`,
        `is already owned by runtime atlas ${JSON.stringify(priorOutput)}`,
      );
    }
    atlasOutputPaths.set(atlas.expectedOutput.path, atlas.id);
    const nodeLineages = new Map<string, Set<string>>();
    const graphBlobKeys = new Set(atlasFamilies.map((family) => blobKey(family.sourceSheet)));
    const consumedNodeOutputs = new Set<string>();
    let finalOutput: AssetBlobRefV1 | undefined;
    for (const [nodeIndex, nodeId] of atlas.transformationNodeIds.entries()) {
      const node = reference(
        transformations,
        nodeId,
        `runtimeAtlases[${index}].transformationNodeIds[${nodeIndex}]`,
      );
      const priorAtlas = transformationAtlasMembership.get(node.id);
      if (priorAtlas) {
        throw new ContractValidationError(
          `runtimeAtlases[${index}].transformationNodeIds[${nodeIndex}]`,
          `is already owned by runtime atlas ${JSON.stringify(priorAtlas)}`,
        );
      }
      transformationAtlasMembership.set(node.id, atlas.id);
      if (
        node.operation.kind === "wang-extract" &&
        !atlas.familyIds.includes(node.operation.familyId)
      ) {
        throw new ContractValidationError(
          `runtimeAtlases[${index}].transformationNodeIds[${nodeIndex}]`,
          `Wang extraction names family outside atlas ${JSON.stringify(node.operation.familyId)}`,
        );
      }
      const lineage = new Set<string>();
      for (const [inputIndex, input] of node.inputs.entries()) {
        if (input.kind === "family-selection") {
          if (!atlas.familyIds.includes(input.familyId)) {
            throw new ContractValidationError(
              `runtimeAtlases[${index}].transformationNodeIds[${nodeIndex}]`,
              `family-selection input names family outside atlas ${JSON.stringify(input.familyId)}`,
            );
          }
          lineage.add(input.familyId);
          continue;
        }
        const inputLineage = nodeLineages.get(input.transformationNodeId);
        if (!inputLineage) {
          throw new ContractValidationError(
            `runtimeAtlases[${index}].transformationNodeIds[${nodeIndex}]`,
            `input names transformation ${JSON.stringify(input.transformationNodeId)} that is not an earlier node in this atlas`,
          );
        }
        for (const familyId of inputLineage) lineage.add(familyId);
        consumedNodeOutputs.add(input.transformationNodeId);
      }
      const outputKey = blobKey(node.output);
      if (graphBlobKeys.has(outputKey)) {
        throw new ContractValidationError(
          `runtimeAtlases[${index}].transformationNodeIds[${nodeIndex}]`,
          `output ${JSON.stringify(node.output.path)} duplicates an existing graph blob`,
        );
      }
      graphBlobKeys.add(outputKey);
      nodeLineages.set(node.id, lineage);
      if (node.operation.kind === "compose" || node.operation.kind === "repack") {
        const supportId =
          node.operation.kind === "compose"
            ? node.operation.layoutArtifactId
            : node.operation.placementArtifactId;
        const support = supports.get(supportId)!;
        const declaredFamilies =
          support.kind === "compose-layout" || support.kind === "repack-placement"
            ? support.familyIds
            : [];
        const actualFamilies = [...lineage].sort(compareUtf8);
        if (
          declaredFamilies.length !== actualFamilies.length ||
          declaredFamilies.some((familyId, familyIndex) => familyId !== actualFamilies[familyIndex])
        ) {
          throw new ContractValidationError(
            `runtimeAtlases[${index}].transformationNodeIds[${nodeIndex}]`,
            `${node.operation.kind} evidence familyIds must exactly equal selector-aware input ancestry`,
          );
        }
      }
      finalOutput = node.output;
    }
    for (const nodeId of atlas.transformationNodeIds.slice(0, -1)) {
      if (!consumedNodeOutputs.has(nodeId)) {
        throw new ContractValidationError(
          `runtimeAtlases[${index}].transformationNodeIds`,
          `transformation ${JSON.stringify(nodeId)} has a dangling output`,
        );
      }
    }
    if (!finalOutput || blobKey(finalOutput) !== blobKey(atlas.expectedOutput)) {
      throw new ContractValidationError(
        `runtimeAtlases[${index}].expectedOutput`,
        "must exactly equal the terminal transformation path, media type, digest, length, and dimensions",
      );
    }
    const finalLineage = nodeLineages.get(atlas.transformationNodeIds.at(-1)!)!;
    const expectedFamilyIds = new Set(atlas.familyIds);
    if (
      finalLineage.size !== expectedFamilyIds.size ||
      [...expectedFamilyIds].some((familyId) => !finalLineage.has(familyId))
    ) {
      throw new ContractValidationError(
        `runtimeAtlases[${index}].transformationNodeIds`,
        "terminal transformation does not transitively depend on every selected family",
      );
    }
    for (const [familyIndex, family] of atlasFamilies.entries()) {
      for (const grantId of family.licenseGrantIds) {
        const grant = grants.get(grantId)!;
        if (grant.electedLicense !== "custom-no-redistribution") continue;
        const path = `runtimeAtlases[${index}].familyIds[${familyIndex}]`;
        if (contract.publicationContext.audience === "public") {
          throw new ContractValidationError(
            path,
            "custom-no-redistribution families are prohibited from public runtime publication in v1",
          );
        }
        const permissions = grant.customPermissions!;
        if (!permissions.gameEmbedding) {
          throw new ContractValidationError(path, "custom license does not permit game embedding");
        }
        if (samePublishedBytes(atlas.expectedOutput, family.sourceSheet)) {
          if (!permissions.rawRedistribution) {
            throw new ContractValidationError(
              path,
              "byte-identical publication requires custom rawRedistribution permission",
            );
          }
        } else if (!permissions.transformedAssetPublication) {
          throw new ContractValidationError(
            path,
            "transformed publication requires custom transformedAssetPublication permission",
          );
        }
        if (
          contract.publicationContext.commerciality === "commercial" &&
          !permissions.commercialUse
        ) {
          throw new ContractValidationError(
            path,
            "commercial publication requires custom commercialUse permission",
          );
        }
      }
    }
    const electedLicenses = new Set(
      atlasFamilies.flatMap((family) =>
        family.licenseGrantIds.map((grantId) => reference(grants, grantId, grantId).electedLicense),
      ),
    );
    if (electedLicenses.size !== 1) {
      throw new ContractValidationError(
        `runtimeAtlases[${index}].familyIds`,
        `physical atlas mixes elected licenses: ${[...electedLicenses].sort(compareUtf8).join(", ")}`,
      );
    }
    const notice = reference(
      notices,
      atlas.noticeBundleId,
      `runtimeAtlases[${index}].noticeBundleId`,
    );
    const priorNoticeAtlas = noticeAtlasMembership.get(notice.id);
    if (priorNoticeAtlas) {
      throw new ContractValidationError(
        `runtimeAtlases[${index}].noticeBundleId`,
        `is already bound to runtime atlas ${JSON.stringify(priorNoticeAtlas)}`,
      );
    }
    noticeAtlasMembership.set(notice.id, atlas.id);
    const expectedPairs = familyGrantPairs(atlasFamilies);
    const actualPairs = new Set<string>();
    for (const [entryIndex, entry] of notice.entries.entries()) {
      const grant = reference(
        grants,
        entry.grantElectionId,
        `noticeBundles.${notice.id}.entries[${entryIndex}].grantElectionId`,
      );
      unique(entry.familyIds, `noticeBundles.${notice.id}.entries[${entryIndex}].familyIds`);
      for (const familyId of entry.familyIds) {
        const family = reference(
          families,
          familyId,
          `noticeBundles.${notice.id}.entries.familyIds`,
        );
        if (!atlas.familyIds.includes(familyId) || !family.licenseGrantIds.includes(grant.id)) {
          throw new ContractValidationError(
            `noticeBundles.${notice.id}.entries[${entryIndex}]`,
            "does not describe a grant contribution in the referenced atlas",
          );
        }
        const pair = `${familyId}\0${grant.id}`;
        if (actualPairs.has(pair)) {
          throw new ContractValidationError(
            `noticeBundles.${notice.id}.entries[${entryIndex}]`,
            "duplicates a family/grant notice contribution",
          );
        }
        actualPairs.add(pair);
      }
      const entryFamilies = new Set(entry.familyIds);
      const expectedNodeIds = atlas.transformationNodeIds.filter((nodeId) =>
        [...nodeLineages.get(nodeId)!].some((familyId) => entryFamilies.has(familyId)),
      );
      if (
        entry.transformationNodeIds.length !== expectedNodeIds.length ||
        entry.transformationNodeIds.some(
          (nodeId, nodeIndex) => nodeId !== expectedNodeIds[nodeIndex],
        )
      ) {
        throw new ContractValidationError(
          `noticeBundles.${notice.id}.entries[${entryIndex}].transformationNodeIds`,
          "must equal the ordered terminal ancestry affecting its family contributions",
        );
      }
      const expectedModifications = expectedNodeIds.map((nodeId) =>
        transformationModificationV1(transformations.get(nodeId)!),
      );
      if (
        entry.modifications.length !== expectedModifications.length ||
        entry.modifications.some(
          (modification, modificationIndex) =>
            modification !== expectedModifications[modificationIndex],
        )
      ) {
        throw new ContractValidationError(
          `noticeBundles.${notice.id}.entries[${entryIndex}].modifications`,
          "must be deterministically rendered from transformationNodeIds",
        );
      }
    }
    if (
      expectedPairs.size !== actualPairs.size ||
      [...expectedPairs].some((pair) => !actualPairs.has(pair))
    ) {
      throw new ContractValidationError(
        `runtimeAtlases[${index}].noticeBundleId`,
        "notice bundle does not exactly cover every family/grant contribution",
      );
    }
  }
  for (const transformationId of transformations.keys()) {
    if (!transformationAtlasMembership.has(transformationId)) {
      throw new ContractValidationError(
        "runtimeAtlases",
        `transformation ${JSON.stringify(transformationId)} belongs to no physical atlas recipe`,
      );
    }
  }
  for (const noticeId of notices.keys()) {
    if (!noticeAtlasMembership.has(noticeId)) {
      throw new ContractValidationError(
        "runtimeAtlases",
        `notice bundle ${JSON.stringify(noticeId)} belongs to no physical atlas recipe`,
      );
    }
  }
  for (const familyId of families.keys()) {
    if (!familyAtlasMembership.has(familyId)) {
      throw new ContractValidationError(
        "runtimeAtlases",
        `family ${JSON.stringify(familyId)} belongs to no physical atlas recipe`,
      );
    }
  }
  for (const supportId of supports.keys()) {
    if (!consumedSupportIds.has(supportId)) {
      throw new ContractValidationError(
        "supportArtifacts",
        `support artifact ${JSON.stringify(supportId)} is not bound to a family or transformation`,
      );
    }
  }

  const bundledFamilies = new Set<string>();
  const coreBindings = new Map<string, string>();
  for (const [index, bundle] of contract.capabilityBundles.entries()) {
    unique(bundle.familyIds, `capabilityBundles[${index}].familyIds`);
    for (const [familyIndex, id] of bundle.familyIds.entries()) {
      const family = reference(
        families,
        id,
        `capabilityBundles[${index}].familyIds[${familyIndex}]`,
      );
      bundledFamilies.add(id);
      if (bundle.tier === "core" && family.defaultBindingKey !== null) {
        const prior = coreBindings.get(family.defaultBindingKey);
        if (prior && prior !== family.id) {
          throw new ContractValidationError(
            `capabilityBundles[${index}].familyIds[${familyIndex}]`,
            `default binding ${JSON.stringify(family.defaultBindingKey)} collides with family ${JSON.stringify(prior)}`,
          );
        }
        coreBindings.set(family.defaultBindingKey, family.id);
      }
    }
  }
  for (const familyId of families.keys()) {
    if (!bundledFamilies.has(familyId)) {
      throw new ContractValidationError(
        "capabilityBundles",
        `family ${JSON.stringify(familyId)} belongs to no semantic capability bundle`,
      );
    }
  }

  // Force maps to be observed so an accidental unused authority is visible in review.
  void atlases;
  void bundles;
}
