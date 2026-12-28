import type { LicenseId } from "../../packs/catalog/schema.ts";
import type {
  ResourceTransformCapabilitiesV1,
  Sha256HexV1,
  StableIdV1,
  TileRectV1,
} from "../spec/schema-types.ts";

export const ASSET_LICENSE_IDS_V1 = [
  "CC0-1.0",
  "CC-BY-3.0",
  "CC-BY-4.0",
  "OGA-BY-3.0",
  "OGA-BY-4.0",
  "CC-BY-SA-3.0",
  "CC-BY-SA-4.0",
  "GPL-2.0",
  "GPL-3.0",
  "LGPL-3.0",
  "custom-no-redistribution",
  "project-owned",
] as const satisfies readonly LicenseId[];

export const STANDARD_ASSET_LICENSE_URIS_V1 = {
  "CC0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
  "CC-BY-3.0": "https://creativecommons.org/licenses/by/3.0/",
  "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
  "OGA-BY-3.0": "https://opengameart.org/content/oga-by-30-faq",
  "OGA-BY-4.0": "https://opengameart.org/content/oga-by-40-faq",
  "CC-BY-SA-3.0": "https://creativecommons.org/licenses/by-sa/3.0/",
  "CC-BY-SA-4.0": "https://creativecommons.org/licenses/by-sa/4.0/",
  "GPL-2.0": "https://www.gnu.org/licenses/old-licenses/gpl-2.0.html",
  "GPL-3.0": "https://www.gnu.org/licenses/gpl-3.0.html",
  "LGPL-3.0": "https://www.gnu.org/licenses/lgpl-3.0.html",
  "project-owned": "https://manytowns.local/licenses/project-owned",
} as const satisfies Readonly<Record<Exclude<LicenseId, "custom-no-redistribution">, string>>;

/**
 * Audit-only asset-library contracts. These records deliberately do not replace
 * PACK_CATALOG or SHIPPED_PACKS yet; the migration adapter must first prove that
 * it reproduces current map bytes and attribution consumers exactly.
 */

export type AssetBlobMediaTypeV1 =
  | "application/json"
  | "application/octet-stream"
  | "application/zip"
  | "image/png"
  | "text/csv"
  | "text/markdown"
  | "text/plain"
  | "text/xml";

export interface PixelDimensionsV1 {
  width: number;
  height: number;
}

export interface AssetBlobRefV1 {
  path: string;
  mediaType: AssetBlobMediaTypeV1;
  sha256: Sha256HexV1;
  byteLength: number;
  /** Required for PNGs and null for non-raster artifacts. */
  pixelDimensions: PixelDimensionsV1 | null;
}

export const SOURCE_TREE_HASH_ALGORITHM_V1 = "dystopia-source-tree-v1" as const;

/** One symlink-free regular file in a source's immutable materialized tree. */
export interface SourceTreeFileV1 {
  artifact: AssetBlobRefV1;
  executable: boolean;
}

export type SourceRetentionV1 = "active" | "cold-storage" | "reference" | "retired" | "rejected";

export type RuntimeEligibilityV1 = "eligible" | "prohibited";

export interface GitSourceLocatorV1 {
  kind: "git";
  repositoryUrl: string;
  commitSha: string;
  unpackedTreeSha256: Sha256HexV1;
  lfsManifestSha256: Sha256HexV1 | null;
  submoduleManifestSha256: Sha256HexV1 | null;
}

export interface ArchiveSourceLocatorV1 {
  kind: "https-archive";
  retrievalUrl: string;
  retrievedAt: string;
  archive: AssetBlobRefV1;
  unpackedTreeSha256: Sha256HexV1;
}

export interface ProjectSourceLocatorV1 {
  kind: "project-file";
  artifact: AssetBlobRefV1;
}

/** The recovery key is a non-secret identifier resolved by an operator runbook. */
export interface PrivateBackupSourceLocatorV1 {
  kind: "private-backup";
  recoveryKey: StableIdV1;
  archiveSha256: Sha256HexV1;
  byteLength: number;
  unpackedTreeSha256: Sha256HexV1;
  restoreProcedure: AssetBlobRefV1;
}

export type SourceLocatorV1 =
  | GitSourceLocatorV1
  | ArchiveSourceLocatorV1
  | ProjectSourceLocatorV1
  | PrivateBackupSourceLocatorV1;

export interface UpstreamSourceArtifactV1 {
  id: StableIdV1;
  title: string;
  retention: SourceRetentionV1;
  runtimeEligibility: RuntimeEligibilityV1;
  locator: SourceLocatorV1;
  evidenceDocumentIds: StableIdV1[];
  /** Complete, path-sorted inventory used by SOURCE_TREE_HASH_ALGORITHM_V1. */
  files: SourceTreeFileV1[];
  treeHashAlgorithm: typeof SOURCE_TREE_HASH_ALGORITHM_V1;
  treeSha256: Sha256HexV1;
}

export interface LicenseEvidenceDocumentV1 {
  id: StableIdV1;
  artifact: AssetBlobRefV1;
  originUrl: string | null;
  capturedAt: string;
}

export type LicenseScopeV1 =
  | { kind: "whole-source" }
  | { kind: "path-prefix"; path: string }
  | { kind: "tile-ids"; sourceSheet: string; tileIds: number[] }
  | { kind: "pixel-rects"; sourceSheet: string; rects: TileRectV1[] };

export interface CustomLicensePermissionMatrixV1 {
  rawRedistribution: boolean;
  transformedAssetPublication: boolean;
  gameEmbedding: boolean;
  commercialUse: boolean;
  resaleAsAsset: boolean;
}

export interface LicenseGrantElectionV1 {
  id: StableIdV1;
  sourceArtifactId: StableIdV1;
  scope: LicenseScopeV1;
  offeredLicenses: LicenseId[];
  electedLicense: LicenseId;
  licenseUri: string;
  evidenceDocumentIds: StableIdV1[];
  workTitle: string;
  attributionParties: string[];
  copyrightNotice: string | null;
  sourceUrls: string[];
  specialInstructions: string[];
  customPermissions: CustomLicensePermissionMatrixV1 | null;
}

export type AssetFamilySelectorV1 =
  | {
      kind: "wang-colors";
      wangSet: string;
      colorNames: string[];
      requiredSignatureSetSha256: Sha256HexV1;
    }
  | { kind: "tile-ids"; tileIds: number[] }
  | { kind: "prefab-ids"; prefabIds: StableIdV1[] }
  | { kind: "pixel-rects"; rects: TileRectV1[] };

export interface SourceTileGridV1 {
  tileWidth: number;
  tileHeight: number;
  columns: number;
  rows: number;
}

export interface AssetFamilySelectionV1 {
  id: StableIdV1;
  sourceArtifactId: StableIdV1;
  sourceSheet: AssetBlobRefV1;
  /** Pinned extraction evidence whose selector digest exactly binds this family. */
  selectorEvidenceArtifactId: StableIdV1;
  /** Required by tile-id and Wang selectors; null for pixel/prefab selectors. */
  sourceTileGrid: SourceTileGridV1 | null;
  selector: AssetFamilySelectorV1;
  semanticRole: StableIdV1;
  defaultBindingKey: StableIdV1 | null;
  variantFamilyId: StableIdV1 | null;
  variantSemantics: "visual-only" | "semantic-state";
  transformCapabilities: ResourceTransformCapabilitiesV1;
  licenseGrantIds: StableIdV1[];
}

export type AssetTransformOperationKindV1 =
  "crop" | "compose" | "wang-extract" | "retone" | "downscale" | "extrude" | "repack";

interface OwnedSupportArtifactV1 {
  id: StableIdV1;
  sourceArtifactId: StableIdV1;
  /** Must exactly match a file in sourceArtifactId's pinned source tree. */
  artifact: AssetBlobRefV1;
}

export type AssetSupportArtifactV1 =
  | (OwnedSupportArtifactV1 & {
      kind: "selector-evidence";
      familyId: StableIdV1;
      selectorSha256: Sha256HexV1;
    })
  | (OwnedSupportArtifactV1 & {
      kind: "transform-tool";
      operationKinds: AssetTransformOperationKindV1[];
    })
  | (OwnedSupportArtifactV1 & {
      kind: "compose-layout";
      familyIds: StableIdV1[];
      inputPixelDimensions: PixelDimensionsV1[];
      outputPixelDimensions: PixelDimensionsV1;
    })
  | (OwnedSupportArtifactV1 & {
      kind: "wang-coverage";
      familyId: StableIdV1;
      selectorSha256: Sha256HexV1;
      inputPixelDimensions: PixelDimensionsV1;
      outputPixelDimensions: PixelDimensionsV1;
    })
  | (OwnedSupportArtifactV1 & {
      kind: "retone-palette";
      paletteEntryCount: number;
    })
  | (OwnedSupportArtifactV1 & {
      kind: "repack-placement";
      familyIds: StableIdV1[];
      inputPixelDimensions: PixelDimensionsV1[];
      outputPixelDimensions: PixelDimensionsV1;
    });

export type AssetTransformationInputV1 =
  | {
      kind: "family-selection";
      familyId: StableIdV1;
      sourceSheet: AssetBlobRefV1;
      selectorEvidenceArtifactId: StableIdV1;
    }
  | {
      kind: "transformation-output";
      transformationNodeId: StableIdV1;
      artifact: AssetBlobRefV1;
    };

export type AssetTransformOperationV1 =
  | { kind: "crop"; rect: TileRectV1 }
  | { kind: "compose"; layoutArtifactId: StableIdV1 }
  | { kind: "wang-extract"; familyId: StableIdV1; coverageArtifactId: StableIdV1 }
  | {
      kind: "retone";
      mode: "oklab-snap" | "rank-preserving-lut";
      paletteArtifactId: StableIdV1;
    }
  | { kind: "downscale"; factor: number; filter: "box-alpha-weighted" }
  | { kind: "extrude"; pixels: number; tileGrid: SourceTileGridV1 }
  | { kind: "repack"; placementArtifactId: StableIdV1 };

export interface AssetTransformationNodeV1 {
  id: StableIdV1;
  inputs: AssetTransformationInputV1[];
  operation: AssetTransformOperationV1;
  toolArtifactId: StableIdV1;
  output: AssetBlobRefV1;
}

export interface AssetPublicationContextV1 {
  audience: "public" | "non-public-test";
  commerciality: "commercial" | "noncommercial";
}

/** Physical, license-segregated output recipe. Family membership is authored here only. */
export interface RuntimeAtlasRecipeV1 {
  id: StableIdV1;
  tier: "core" | "optional" | "compatibility";
  familyIds: StableIdV1[];
  transformationNodeIds: StableIdV1[];
  /** Must exactly equal the terminal transformation blob. */
  expectedOutput: AssetBlobRefV1;
  noticeBundleId: StableIdV1;
}

/** Semantic grouping; it does not own output paths or duplicate atlas membership. */
export interface CapabilityBundleV1 {
  id: StableIdV1;
  tier: "core" | "optional";
  familyIds: StableIdV1[];
}

export interface AssetNoticeEntryV1 {
  grantElectionId: StableIdV1;
  familyIds: StableIdV1[];
  /** Exact terminal-ancestry nodes affecting these family contributions. */
  transformationNodeIds: StableIdV1[];
  /** Deterministically rendered from transformationNodeIds and their operations. */
  modifications: string[];
}

export interface AssetNoticeBundleV1 {
  id: StableIdV1;
  entries: AssetNoticeEntryV1[];
}

export interface AssetLibraryContractV1 {
  schemaVersion: "asset-library-contract@1";
  publicationContext: AssetPublicationContextV1;
  sources: UpstreamSourceArtifactV1[];
  evidenceDocuments: LicenseEvidenceDocumentV1[];
  grantElections: LicenseGrantElectionV1[];
  families: AssetFamilySelectionV1[];
  supportArtifacts: AssetSupportArtifactV1[];
  transformations: AssetTransformationNodeV1[];
  runtimeAtlases: RuntimeAtlasRecipeV1[];
  capabilityBundles: CapabilityBundleV1[];
  noticeBundles: AssetNoticeBundleV1[];
}
