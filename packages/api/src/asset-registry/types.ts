import type { Catalog, CatalogItem } from "../lpc-catalog.ts";

export const AVATAR_ASSET_TYPE = "avatar_layer" as const;

export type AvatarAssetTier = "public" | "staff" | "gm";
export type AvatarAvailabilityState = "draft" | "live" | "disabled" | "retired";
export type AvatarModerationState = "draft" | "live";
export type AvatarHealthStatus = "pending" | "healthy" | "invalid" | "orphaned";
export type AvatarAssetSource = "compiler" | "staff";

export type AvatarLicenseAdditionKind = "license" | "author" | "url" | "note";

export interface AvatarLicenseAddition {
  kind: AvatarLicenseAdditionKind;
  value: string;
}

/**
 * The pure service's DB boundary. Callers adapt Drizzle's selected row into this
 * shape; the policy layer deliberately has no database or route dependency.
 *
 * `sourceTags` and `requiredTags` are immutable catalog facts used by rendering
 * predicates. `tags` are editable discovery metadata and must never participate
 * in compatibility decisions.
 */
export interface AvatarRegistryRecord {
  manifestKey: string;
  assetType: typeof AVATAR_ASSET_TYPE;
  displayName: string;
  presentationCategory: string;
  tags: readonly string[];
  availabilityState: AvatarAvailabilityState;
  moderationState: AvatarModerationState;
  healthStatus: AvatarHealthStatus;
  tier: AvatarAssetTier;
  licenseShareAlike: boolean;
  licenseAdditions: readonly AvatarLicenseAddition[];
  source: AvatarAssetSource;
  typeName: string;
  zPositions: readonly number[];
  supportedBodyTypes: readonly string[];
  requiredTags: readonly string[];
  sourceTags: readonly string[];
  variants: readonly string[];
  matchBodyColor: boolean;
}

/** The subset of the generated catalog used by the pure policy service. */
export type AvatarCatalog = Pick<Catalog, "items" | "categories" | "ownDigest">;

/** Lossless, closure-free source identity extracted from the generated catalog. */
export interface AvatarManifestIdentity {
  /** From the game's own list, where somebody has approved it already. */
  isOwn?: true;
  manifestKey: string;
  displayName: string;
  presentationCategory: string;
  typeName: string;
  region: string;
  zPositions: readonly number[];
  supportedBodyTypes: readonly string[];
  requiredTags: readonly string[];
  sourceTags: readonly string[];
  variants: readonly string[];
  matchBodyColor: boolean;
  forcesShareAlike: boolean;
}

export type AvatarPolicyDenialReason =
  | "registry-missing"
  | "asset-type-mismatch"
  | "source-spine-drift"
  | "availability-draft"
  | "availability-disabled"
  | "availability-retired"
  | "moderation-draft"
  | "health-pending"
  | "health-invalid"
  | "health-orphaned"
  | "tier-staff"
  | "tier-gm";

export type AvatarPolicyDecision =
  { selectable: true; reason: null } | { selectable: false; reason: AvatarPolicyDenialReason };

/**
 * A request-local overlay. The generated catalog item remains untouched; all
 * editable and policy data lives beside it so one actor's projection cannot leak
 * into another actor's response.
 */
export interface AvatarAssetOverlay {
  manifestKey: string;
  catalogItem: CatalogItem;
  registry: AvatarRegistryRecord | null;
  displayName: string;
  presentationCategory: string;
  discoveryTags: readonly string[];
  decision: AvatarPolicyDecision;
  sourceSpineMatches: boolean;
}

export interface ServedAvatarCatalogItem extends CatalogItem {
  /** Editable discovery/search metadata; never used for render predicates. */
  presentationTags: string[];
  policy:
    | { selectable: true; reason: null; reasonLabel: null }
    | { selectable: false; reason: AvatarPolicyDenialReason; reasonLabel: string };
}

export interface ServedAvatarCatalog extends Omit<Catalog, "items"> {
  items: Record<string, ServedAvatarCatalogItem>;
}

export interface StoredAvatarLayer {
  stem: string;
  color: string;
}

export type StoredAvatarLayers = Record<string, StoredAvatarLayer | null | undefined>;
export type EffectiveAvatarLayers = Record<string, StoredAvatarLayer>;

export type AvatarProjectionReason =
  | AvatarPolicyDenialReason
  | "unknown-source"
  | "body-incompatible"
  | "predicate-unsatisfied"
  | "slot-mismatch";

export interface AvatarProjectionReplacement {
  slot: string;
  requestedStem: string;
  effectiveStem: string;
  reason: AvatarProjectionReason;
}

export interface AvatarProjectionDrop {
  slot: string;
  requestedStem: string;
  reason: AvatarProjectionReason;
}

export interface EffectiveAvatarProjection {
  /** A new object; the caller's saved layers are never mutated. */
  layers: EffectiveAvatarLayers;
  replacements: AvatarProjectionReplacement[];
  dropped: AvatarProjectionDrop[];
  /** Safe to fold into the avatar URL/cache freshness key. */
  policyCacheComponent: string;
}

export interface ValidationSuccess<T> {
  ok: true;
  value: T;
}

export interface ValidationFailure {
  ok: false;
  errors: string[];
}

export type ValidationResult<T> = ValidationSuccess<T> | ValidationFailure;
