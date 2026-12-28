import { describe, expect, it } from "vitest";
import type {
  AssetBlobRefV1,
  AssetFamilySelectionV1,
  AssetLibraryContractV1,
  AssetTransformOperationKindV1,
} from "../src/asset-library/contracts.ts";
import {
  assertAssetLibraryContractV1,
  assetLibraryContractSchemaErrors,
  familySelectorSha256V1,
  sourceTreeSha256V1,
  transformationModificationV1,
} from "../src/asset-library/validate-contract.ts";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

function validContract(): AssetLibraryContractV1 {
  const sourceSheet = {
    path: "assets/source/core.png",
    mediaType: "image/png" as const,
    sha256: A,
    byteLength: 128,
    pixelDimensions: { width: 64, height: 32 },
  };
  const selectorEvidence = {
    path: "assets/source/core.selector.json",
    mediaType: "application/json" as const,
    sha256: C,
    byteLength: 48,
    pixelDimensions: null,
  };
  const tool = {
    path: "assets/source/tool.ts",
    mediaType: "text/plain" as const,
    sha256: C,
    byteLength: 96,
    pixelDimensions: null,
  };
  const sourceFiles = [
    { artifact: sourceSheet, executable: false },
    { artifact: selectorEvidence, executable: false },
    { artifact: tool, executable: false },
  ];
  const output = {
    path: "tilesets/core.png",
    mediaType: "image/png" as const,
    sha256: B,
    byteLength: 32,
    pixelDimensions: { width: 32, height: 16 },
  };
  const transformation = {
    id: "transform.core",
    inputs: [
      {
        kind: "family-selection" as const,
        familyId: "surface.core",
        sourceSheet,
        selectorEvidenceArtifactId: "support.selector.core",
      },
    ],
    operation: { kind: "downscale" as const, factor: 2, filter: "box-alpha-weighted" as const },
    toolArtifactId: "support.tool.core",
    output,
  };
  const family = {
    id: "surface.core",
    sourceArtifactId: "source.core",
    sourceSheet,
    selectorEvidenceArtifactId: "support.selector.core",
    sourceTileGrid: { tileWidth: 32, tileHeight: 32, columns: 2, rows: 1 },
    selector: { kind: "tile-ids" as const, tileIds: [0, 1] },
    semanticRole: "surface",
    defaultBindingKey: "surface.default",
    variantFamilyId: null,
    variantSemantics: "visual-only" as const,
    transformCapabilities: {
      schemaVersion: "resource-transform-capabilities@1" as const,
      allowed: ["identity" as const],
      directionalLighting: "north-west-authored" as const,
      rectangularQuarterTurns: "forbidden" as const,
    },
    licenseGrantIds: ["grant.core"],
  };
  return {
    schemaVersion: "asset-library-contract@1",
    publicationContext: { audience: "public", commerciality: "commercial" },
    sources: [
      {
        id: "source.core",
        title: "Core source",
        retention: "active",
        runtimeEligibility: "eligible",
        locator: {
          kind: "git",
          repositoryUrl: "https://example.com/core.git",
          commitSha: "d".repeat(40),
          unpackedTreeSha256: sourceTreeSha256V1(sourceFiles),
          lfsManifestSha256: null,
          submoduleManifestSha256: null,
        },
        evidenceDocumentIds: ["evidence.core"],
        files: sourceFiles,
        treeHashAlgorithm: "dystopia-source-tree-v1",
        treeSha256: sourceTreeSha256V1(sourceFiles),
      },
    ],
    evidenceDocuments: [
      {
        id: "evidence.core",
        artifact: {
          path: "assets/source/CREDITS.md",
          mediaType: "text/markdown",
          sha256: B,
          byteLength: 64,
          pixelDimensions: null,
        },
        originUrl: "https://example.com/core",
        capturedAt: "2026-07-11T10:00:00.000Z",
      },
    ],
    grantElections: [
      {
        id: "grant.core",
        sourceArtifactId: "source.core",
        scope: { kind: "whole-source" },
        offeredLicenses: ["CC-BY-4.0"],
        electedLicense: "CC-BY-4.0",
        licenseUri: "https://creativecommons.org/licenses/by/4.0/",
        evidenceDocumentIds: ["evidence.core"],
        workTitle: "Core source",
        attributionParties: ["Example Artist"],
        copyrightNotice: null,
        sourceUrls: ["https://example.com/core"],
        specialInstructions: [],
        customPermissions: null,
      },
    ],
    families: [family],
    supportArtifacts: [
      {
        id: "support.selector.core",
        kind: "selector-evidence",
        sourceArtifactId: "source.core",
        artifact: selectorEvidence,
        familyId: "surface.core",
        selectorSha256: familySelectorSha256V1(family),
      },
      {
        id: "support.tool.core",
        kind: "transform-tool",
        sourceArtifactId: "source.core",
        artifact: tool,
        operationKinds: ["downscale"],
      },
    ],
    transformations: [transformation],
    runtimeAtlases: [
      {
        id: "atlas.core",
        tier: "core",
        familyIds: ["surface.core"],
        transformationNodeIds: ["transform.core"],
        expectedOutput: output,
        noticeBundleId: "notice.core",
      },
    ],
    capabilityBundles: [{ id: "environment.core", tier: "core", familyIds: ["surface.core"] }],
    noticeBundles: [
      {
        id: "notice.core",
        entries: [
          {
            grantElectionId: "grant.core",
            familyIds: ["surface.core"],
            transformationNodeIds: ["transform.core"],
            modifications: [transformationModificationV1(transformation)],
          },
        ],
      },
    ],
  };
}

function refreshSourceTree(contract: AssetLibraryContractV1): void {
  const source = contract.sources[0]!;
  source.files.sort((left, right) =>
    left.artifact.path < right.artifact.path
      ? -1
      : left.artifact.path > right.artifact.path
        ? 1
        : 0,
  );
  source.treeSha256 = sourceTreeSha256V1(source.files);
  if (source.locator.kind !== "git") throw new Error("fixture source locator changed");
  source.locator.unpackedTreeSha256 = source.treeSha256;
}

function addSourceFile(
  contract: AssetLibraryContractV1,
  path: string,
  mediaType: AssetBlobRefV1["mediaType"] = "application/json",
): AssetBlobRefV1 {
  const artifact: AssetBlobRefV1 = {
    path,
    mediaType,
    sha256: C,
    byteLength: 48,
    pixelDimensions: null,
  };
  contract.sources[0]!.files.push({ artifact, executable: false });
  refreshSourceTree(contract);
  return artifact;
}

function bindSelectorEvidence(
  contract: AssetLibraryContractV1,
  family: AssetFamilySelectionV1,
  suffix: string,
): void {
  const id = `support.selector.${suffix}`;
  family.selectorEvidenceArtifactId = id;
  contract.supportArtifacts.push({
    id,
    kind: "selector-evidence",
    sourceArtifactId: family.sourceArtifactId,
    artifact: addSourceFile(contract, `assets/source/${suffix}.selector.json`),
    familyId: family.id,
    selectorSha256: familySelectorSha256V1(family),
  });
}

function refreshSelectorEvidence(
  contract: AssetLibraryContractV1,
  family: AssetFamilySelectionV1,
): void {
  const evidence = contract.supportArtifacts.find(
    (support) => support.id === family.selectorEvidenceArtifactId,
  );
  if (!evidence || evidence.kind !== "selector-evidence") {
    throw new Error("fixture selector evidence changed");
  }
  evidence.selectorSha256 = familySelectorSha256V1(family);
}

function familyInput(family: AssetFamilySelectionV1) {
  return {
    kind: "family-selection" as const,
    familyId: family.id,
    sourceSheet: family.sourceSheet,
    selectorEvidenceArtifactId: family.selectorEvidenceArtifactId,
  };
}

function allowToolOperation(
  contract: AssetLibraryContractV1,
  kind: AssetTransformOperationKindV1,
): void {
  const tool = contract.supportArtifacts.find((support) => support.kind === "transform-tool");
  if (!tool || tool.kind !== "transform-tool") throw new Error("fixture tool changed");
  tool.operationKinds = [...new Set([...tool.operationKinds, kind])].sort();
}

function addLayoutSupport(
  contract: AssetLibraryContractV1,
  id: string,
  familyIds: string[],
  inputPixelDimensions: Array<{ width: number; height: number }>,
  outputPixelDimensions: { width: number; height: number },
): void {
  contract.supportArtifacts.push({
    id,
    kind: "compose-layout",
    sourceArtifactId: "source.core",
    artifact: addSourceFile(contract, `assets/source/${id}.json`),
    familyIds: [...familyIds].sort(),
    inputPixelDimensions,
    outputPixelDimensions,
  });
}

describe("asset-library contract v1", () => {
  it("accepts one closed source-to-family-to-atlas lineage", () => {
    const contract: unknown = validContract();
    expect(assetLibraryContractSchemaErrors(contract)).toEqual([]);
    expect(() => assertAssetLibraryContractV1(contract)).not.toThrow();
  });

  it("rejects unknown wire properties", () => {
    const contract = validContract() as AssetLibraryContractV1 & { compatibilityDefault?: true };
    contract.compatibilityDefault = true;
    expect(assetLibraryContractSchemaErrors(contract)).toContain(
      '/: unknown property "compatibilityDefault"',
    );
  });

  it("rejects a grant election not offered by its evidence", () => {
    const contract = validContract();
    contract.grantElections[0]!.offeredLicenses = ["CC0-1.0"];
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /electedLicense: must be one of offeredLicenses/,
    );
  });

  it("requires an explicit permission matrix for a custom license", () => {
    const contract = validContract();
    contract.grantElections[0]!.offeredLicenses = ["custom-no-redistribution"];
    contract.grantElections[0]!.electedLicense = "custom-no-redistribution";
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /customPermissions: is required for custom-no-redistribution/,
    );
  });

  it("rejects a runtime family selected from a prohibited source", () => {
    const contract = validContract();
    contract.sources[0]!.runtimeEligibility = "prohibited";
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /selects a runtime-prohibited (?:support )?source/,
    );
  });

  it("requires exact notice closure over every family/grant contribution", () => {
    const contract = validContract();
    contract.noticeBundles[0]!.entries[0]!.familyIds = ["missing.family"];
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(/unknown id "missing.family"/);
  });

  it("forbids one family from belonging to two physical atlas recipes", () => {
    const contract = validContract();
    contract.runtimeAtlases.push({
      ...contract.runtimeAtlases[0]!,
      id: "atlas.duplicate",
      expectedOutput: {
        ...contract.runtimeAtlases[0]!.expectedOutput,
        path: "tilesets/duplicate.png",
      },
    });
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /already belongs to runtime atlas "atlas.core"/,
    );
  });

  it("binds the complete atlas artifact to the final ordered transformation output", () => {
    const contract = validContract();
    contract.runtimeAtlases[0]!.expectedOutput = {
      ...contract.runtimeAtlases[0]!.expectedOutput,
      path: "tilesets/not-the-terminal.png",
    };
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /must exactly equal the terminal transformation/,
    );
  });

  it("rejects a transform input outside selected-family and earlier-output closure", () => {
    const contract = validContract();
    const input = contract.transformations[0]!.inputs[0]!;
    if (input.kind !== "family-selection") throw new Error("fixture input changed");
    input.sourceSheet = {
      ...input.sourceSheet,
      path: "assets/unbound.png",
    };
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /must bind the named family's exact source sheet and selector evidence/,
    );
  });

  it("forbids different elected licenses in one physical runtime atlas", () => {
    const contract = validContract();
    contract.grantElections.push({
      ...contract.grantElections[0]!,
      id: "grant.cc0",
      offeredLicenses: ["CC0-1.0"],
      electedLicense: "CC0-1.0",
      licenseUri: "https://creativecommons.org/publicdomain/zero/1.0/",
    });
    const alternate: AssetFamilySelectionV1 = {
      ...contract.families[0]!,
      id: "surface.alternate",
      defaultBindingKey: null,
      licenseGrantIds: ["grant.cc0"],
    };
    bindSelectorEvidence(contract, alternate, "alternate");
    contract.families.push(alternate);
    allowToolOperation(contract, "compose");
    addLayoutSupport(
      contract,
      "support.layout.mixed",
      ["surface.alternate", "surface.core"],
      [alternate.sourceSheet.pixelDimensions!, contract.families[0]!.sourceSheet.pixelDimensions!],
      contract.runtimeAtlases[0]!.expectedOutput.pixelDimensions!,
    );
    contract.transformations[0]!.inputs = [
      familyInput(alternate),
      familyInput(contract.families[0]!),
    ];
    contract.transformations[0]!.operation = {
      kind: "compose",
      layoutArtifactId: "support.layout.mixed",
    };
    contract.runtimeAtlases[0]!.familyIds.push("surface.alternate");
    contract.capabilityBundles[0]!.familyIds.push("surface.alternate");
    contract.noticeBundles[0]!.entries[0]!.modifications = [
      transformationModificationV1(contract.transformations[0]!),
    ];
    contract.noticeBundles[0]!.entries.push({
      grantElectionId: "grant.cc0",
      familyIds: ["surface.alternate"],
      transformationNodeIds: ["transform.core"],
      modifications: [transformationModificationV1(contract.transformations[0]!)],
    });
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /physical atlas mixes elected licenses: CC-BY-4.0, CC0-1.0/,
    );
  });

  it("rejects custom grants that prohibit transformed publication or embedding", () => {
    const contract = validContract();
    const grant = contract.grantElections[0]!;
    grant.offeredLicenses = ["custom-no-redistribution"];
    grant.electedLicense = "custom-no-redistribution";
    grant.licenseUri = "https://example.com/core";
    contract.publicationContext = {
      audience: "non-public-test",
      commerciality: "noncommercial",
    };
    grant.customPermissions = {
      rawRedistribution: false,
      transformedAssetPublication: false,
      gameEmbedding: false,
      commercialUse: false,
      resaleAsAsset: false,
    };
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(/does not permit game embedding/);
  });

  it("fails closed for custom nonredistributable families in a public runtime", () => {
    const contract = validContract();
    const grant = contract.grantElections[0]!;
    grant.offeredLicenses = ["custom-no-redistribution"];
    grant.electedLicense = "custom-no-redistribution";
    grant.licenseUri = "https://example.com/core";
    grant.customPermissions = {
      rawRedistribution: true,
      transformedAssetPublication: true,
      gameEmbedding: true,
      commercialUse: true,
      resaleAsAsset: false,
    };
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /prohibited from public runtime publication in v1/,
    );
  });

  it("enforces the declared commercial publication context", () => {
    const contract = validContract();
    const grant = contract.grantElections[0]!;
    grant.offeredLicenses = ["custom-no-redistribution"];
    grant.electedLicense = "custom-no-redistribution";
    grant.licenseUri = "https://example.com/core";
    grant.customPermissions = {
      rawRedistribution: false,
      transformedAssetPublication: true,
      gameEmbedding: true,
      commercialUse: false,
      resaleAsAsset: false,
    };
    contract.publicationContext = {
      audience: "non-public-test",
      commerciality: "commercial",
    };
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /commercial publication requires custom commercialUse permission/,
    );
  });

  it("requires transformed publication permission in a non-public context", () => {
    const contract = validContract();
    const grant = contract.grantElections[0]!;
    grant.offeredLicenses = ["custom-no-redistribution"];
    grant.electedLicense = "custom-no-redistribution";
    grant.licenseUri = "https://example.com/core";
    grant.customPermissions = {
      rawRedistribution: false,
      transformedAssetPublication: false,
      gameEmbedding: true,
      commercialUse: false,
      resaleAsAsset: false,
    };
    contract.publicationContext = {
      audience: "non-public-test",
      commerciality: "noncommercial",
    };
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /transformed publication requires custom transformedAssetPublication permission/,
    );
  });

  it("requires raw redistribution permission for byte-identical non-public output", () => {
    const contract = validContract();
    const grant = contract.grantElections[0]!;
    grant.offeredLicenses = ["custom-no-redistribution"];
    grant.electedLicense = "custom-no-redistribution";
    grant.licenseUri = "https://example.com/core";
    grant.customPermissions = {
      rawRedistribution: false,
      transformedAssetPublication: true,
      gameEmbedding: true,
      commercialUse: false,
      resaleAsAsset: false,
    };
    contract.publicationContext = {
      audience: "non-public-test",
      commerciality: "noncommercial",
    };
    contract.transformations[0]!.operation = {
      kind: "downscale",
      factor: 1,
      filter: "box-alpha-weighted",
    };
    const rawOutput = contract.transformations[0]!.output;
    rawOutput.sha256 = contract.families[0]!.sourceSheet.sha256;
    rawOutput.byteLength = contract.families[0]!.sourceSheet.byteLength;
    rawOutput.pixelDimensions = contract.families[0]!.sourceSheet.pixelDimensions;
    contract.runtimeAtlases[0]!.expectedOutput = rawOutput;
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /byte-identical publication requires custom rawRedistribution/,
    );
  });

  it("enforces canonical standard-license URIs", () => {
    const contract = validContract();
    contract.grantElections[0]!.licenseUri = "https://example.com/not-canonical";
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(/must equal canonical URI/);
  });

  it("prohibits reference-retained sources from runtime eligibility", () => {
    const contract = validContract();
    contract.sources[0]!.retention = "reference";
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /reference sources must be prohibited from runtime selection/,
    );
  });

  it("requires elected grant scopes to cover every selected element", () => {
    const contract = validContract();
    contract.grantElections[0]!.scope = {
      kind: "path-prefix",
      path: "assets/different-source",
    };
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /matches no file in the elected source artifact/,
    );
  });

  it("bounds selected tile IDs by the pinned PNG grid", () => {
    const contract = validContract();
    const selector = contract.families[0]!.selector;
    if (selector.kind !== "tile-ids") throw new Error("fixture selector changed");
    selector.tileIds = [2];
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /less than source grid tile count 2/,
    );
  });

  it("enforces global immutable blob identity by path", () => {
    const contract = validContract();
    contract.families[0]!.sourceSheet = {
      ...contract.families[0]!.sourceSheet,
      sha256: C,
    };
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /conflicts with immutable blob identity/,
    );
  });

  it("binds source trees to the canonical complete file inventory", () => {
    const contract = validContract();
    contract.sources[0]!.treeSha256 = C;
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /dystopia-source-tree-v1 file inventory digest/,
    );
  });

  it("does not infer two selected families from their shared source-sheet blob", () => {
    const contract = validContract();
    const second: AssetFamilySelectionV1 = {
      ...contract.families[0]!,
      id: "surface.second",
      selector: { kind: "tile-ids", tileIds: [1] },
      defaultBindingKey: null,
    };
    bindSelectorEvidence(contract, second, "second");
    contract.families.push(second);
    contract.runtimeAtlases[0]!.familyIds.push("surface.second");
    contract.capabilityBundles[0]!.familyIds.push("surface.second");
    contract.noticeBundles[0]!.entries[0]!.familyIds.push("surface.second");
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /terminal transformation does not transitively depend on every selected family/,
    );
  });

  it("rejects a tile-1 family whose crop actually extracts tile 0", () => {
    const contract = validContract();
    const family = contract.families[0]!;
    family.selector = { kind: "tile-ids", tileIds: [1] };
    const evidence = contract.supportArtifacts.find(
      (support) => support.id === family.selectorEvidenceArtifactId,
    );
    if (!evidence || evidence.kind !== "selector-evidence") throw new Error("fixture changed");
    evidence.selectorSha256 = familySelectorSha256V1(family);
    allowToolOperation(contract, "crop");
    contract.transformations[0]!.operation = {
      kind: "crop",
      rect: { x: 0, y: 0, width: 32, height: 32 },
    };
    contract.transformations[0]!.output.pixelDimensions = { width: 32, height: 32 };
    contract.runtimeAtlases[0]!.expectedOutput = contract.transformations[0]!.output;
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /includes tile 0, which is not selected by family "surface.core"/,
    );
  });

  it("binds prefab repacking to a pinned placement artifact and exact dimensions", () => {
    const contract = validContract();
    const family = contract.families[0]!;
    family.sourceTileGrid = null;
    family.selector = { kind: "prefab-ids", prefabIds: ["desk.basic"] };
    refreshSelectorEvidence(contract, family);
    allowToolOperation(contract, "repack");
    contract.supportArtifacts.push({
      id: "support.placement.prefab",
      kind: "repack-placement",
      sourceArtifactId: "source.core",
      artifact: addSourceFile(contract, "assets/source/prefab-placement.json"),
      familyIds: [family.id],
      inputPixelDimensions: [{ width: 64, height: 32 }],
      outputPixelDimensions: { width: 32, height: 16 },
    });
    contract.transformations[0]!.operation = {
      kind: "repack",
      placementArtifactId: "support.placement.prefab",
    };
    contract.noticeBundles[0]!.entries[0]!.modifications = [
      transformationModificationV1(contract.transformations[0]!),
    ];
    expect(() => assertAssetLibraryContractV1(contract)).not.toThrow();

    const placement = contract.supportArtifacts.find(
      (support) => support.id === "support.placement.prefab",
    );
    if (!placement || placement.kind !== "repack-placement") throw new Error("fixture changed");
    placement.inputPixelDimensions[0] = { width: 63, height: 32 };
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /must bind repack input arity, ordered dimensions, and output dimensions/,
    );
  });

  it("binds Wang extraction to the named family and pinned coverage digest", () => {
    const contract = validContract();
    const family = contract.families[0]!;
    family.selector = {
      kind: "wang-colors",
      wangSet: "terrain",
      colorNames: ["grass"],
      requiredSignatureSetSha256: A,
    };
    refreshSelectorEvidence(contract, family);
    allowToolOperation(contract, "wang-extract");
    contract.supportArtifacts.push({
      id: "support.coverage.wang",
      kind: "wang-coverage",
      sourceArtifactId: "source.core",
      artifact: addSourceFile(contract, "assets/source/wang-coverage.json"),
      familyId: family.id,
      selectorSha256: familySelectorSha256V1(family),
      inputPixelDimensions: { width: 64, height: 32 },
      outputPixelDimensions: { width: 32, height: 16 },
    });
    contract.transformations[0]!.operation = {
      kind: "wang-extract",
      familyId: family.id,
      coverageArtifactId: "support.coverage.wang",
    };
    contract.noticeBundles[0]!.entries[0]!.modifications = [
      transformationModificationV1(contract.transformations[0]!),
    ];
    expect(() => assertAssetLibraryContractV1(contract)).not.toThrow();

    const coverage = contract.supportArtifacts.find(
      (support) => support.id === "support.coverage.wang",
    );
    if (!coverage || coverage.kind !== "wang-coverage") throw new Error("fixture changed");
    coverage.selectorSha256 = B;
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /must bind the named Wang family, selector digest, and exact input\/output dimensions/,
    );
  });

  it("requires every transform tool and palette to be pinned in an owned source tree", () => {
    const contract = validContract();
    const tool = contract.supportArtifacts.find((support) => support.kind === "transform-tool")!;
    tool.artifact = { ...tool.artifact, path: "assets/source/unowned-tool.ts" };
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /must exactly match a file in sourceArtifactId's pinned tree/,
    );

    const retone = validContract();
    allowToolOperation(retone, "retone");
    retone.transformations[0]!.operation = {
      kind: "retone",
      mode: "oklab-snap",
      paletteArtifactId: "support.selector.core",
    };
    retone.transformations[0]!.output.pixelDimensions = { width: 64, height: 32 };
    retone.runtimeAtlases[0]!.expectedOutput = retone.transformations[0]!.output;
    expect(() => assertAssetLibraryContractV1(retone)).toThrow(/must name a pinned retone palette/);
  });

  it("rejects dangling transformation branches", () => {
    const contract = validContract();
    allowToolOperation(contract, "crop");
    contract.transformations.unshift({
      id: "transform.dangling",
      inputs: [familyInput(contract.families[0]!)],
      operation: { kind: "crop", rect: { x: 0, y: 0, width: 32, height: 32 } },
      toolArtifactId: "support.tool.core",
      output: {
        ...contract.families[0]!.sourceSheet,
        path: "generated/dangling.png",
        sha256: C,
        pixelDimensions: { width: 32, height: 32 },
      },
    });
    contract.runtimeAtlases[0]!.transformationNodeIds.unshift("transform.dangling");
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(/has a dangling output/);
  });

  it("derives exact notice modifications from typed transformation ancestry", () => {
    const contract = validContract();
    contract.noticeBundles[0]!.entries[0]!.modifications = ["Cropped somehow."];
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /must be deterministically rendered from transformationNodeIds/,
    );
  });

  it("requires canonical transform order and stable semantic IDs", () => {
    const contract = validContract();
    contract.families[0]!.transformCapabilities.allowed = ["rotate-90", "identity"];
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(/canonical transform order/);

    const malformed = validContract();
    malformed.families[0]!.semanticRole = "../surface";
    expect(() => assertAssetLibraryContractV1(malformed)).toThrow(/semanticRole/);
  });

  it("rejects integers outside JavaScript's exact domain", () => {
    const contract = validContract();
    contract.families[0]!.sourceSheet.byteLength = Number.MAX_SAFE_INTEGER + 1;
    expect(assetLibraryContractSchemaErrors(contract).join("; ")).toMatch(/byteLength/);
  });

  it("binds deterministic operations to exact image dimensions and arity", () => {
    const contract = validContract();
    contract.transformations[0]!.output.pixelDimensions = { width: 31, height: 16 };
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /exact integer downscale dimensions/,
    );

    const multipleInputs = validContract();
    multipleInputs.transformations[0]!.inputs.push(familyInput(multipleInputs.families[0]!));
    expect(() => assertAssetLibraryContractV1(multipleInputs)).toThrow(
      /downscale requires exactly one input/,
    );
  });

  it("rejects duplicate family/grant notice contributions", () => {
    const contract = validContract();
    contract.noticeBundles[0]!.entries.push({
      ...contract.noticeBundles[0]!.entries[0]!,
      familyIds: [...contract.noticeBundles[0]!.entries[0]!.familyIds],
      transformationNodeIds: [...contract.noticeBundles[0]!.entries[0]!.transformationNodeIds],
      modifications: [...contract.noticeBundles[0]!.entries[0]!.modifications],
    });
    expect(() => assertAssetLibraryContractV1(contract)).toThrow(
      /duplicates a family\/grant notice contribution/,
    );
  });
});
