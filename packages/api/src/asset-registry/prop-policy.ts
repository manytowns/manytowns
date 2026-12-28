import { createHash } from "node:crypto";
import type { WorldPropManifest, WorldPropManifestItem } from "./prop-manifest.ts";
import type { PropPresentationTaxonomy } from "./prop-taxonomy.ts";

export const PROP_POLICY_SCHEMA = "prop-placement-policy@1" as const;
export const PROP_POLICY_SCHEMA_V2 = "prop-placement-policy@2" as const;

export type AssetAuthorityTier = "public" | "staff" | "gm";

export interface WorldPropRegistryPolicyRecord {
  manifestKey: string;
  assetType: "world_prop" | "avatar_layer";
  displayName: string;
  presentationCategory: string;
  tags: readonly string[];
  availabilityState: "draft" | "live" | "disabled" | "retired";
  moderationState: "draft" | "live";
  healthStatus: "pending" | "healthy" | "invalid" | "orphaned";
  tier: AssetAuthorityTier;
  licenseShareAlike: boolean;
  currentSourceSpineSha256: string | null;
  reviewedSourceSpineSha256: string | null;
}

export type WorldPropPolicyDenialReason =
  | "registry-missing"
  | "manifest-missing"
  | "asset-type-mismatch"
  | "source-spine-drift"
  | "source-spine-unreviewed"
  | "license-provenance-drift"
  | "availability-draft"
  | "availability-disabled"
  | "availability-retired"
  | "moderation-draft"
  | "health-pending"
  | "health-invalid"
  | "health-orphaned"
  | "tier-staff"
  | "tier-gm";

export type WorldPropPolicyDecision =
  { allowed: true; reason: null } | { allowed: false; reason: WorldPropPolicyDenialReason };

export interface PropPolicyAsset {
  manifestKey: string;
  displayName: string;
  presentationCategory: string;
  tags: string[];
}

export interface PropPlacementPolicy {
  schemaVersion: typeof PROP_POLICY_SCHEMA;
  digest: string;
  assets: PropPolicyAsset[];
}

export interface PropPolicyCategory {
  id: string;
  label: string;
  order: number;
}

export interface PropPlacementPolicyV2 {
  schemaVersion: typeof PROP_POLICY_SCHEMA_V2;
  digest: string;
  categories: PropPolicyCategory[];
  assets: PropPolicyAsset[];
}

const TIER_RANK: Record<AssetAuthorityTier, number> = { public: 0, staff: 1, gm: 2 };

function lexical(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function legacyCategoryLabel(category: string): string {
  const words = category
    .replace(/^mt-/u, "")
    .split("-")
    .filter(Boolean)
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(" ");
  return `Legacy: ${words || category}`;
}

export function assetAuthorityTier(player: {
  isStaff: boolean;
  isGm: boolean;
}): AssetAuthorityTier {
  if (player.isGm) return "gm";
  if (player.isStaff) return "staff";
  return "public";
}

export function assetTierAllows(
  authority: AssetAuthorityTier,
  required: AssetAuthorityTier,
): boolean {
  return TIER_RANK[authority] >= TIER_RANK[required];
}

function denied(reason: WorldPropPolicyDenialReason): WorldPropPolicyDecision {
  return { allowed: false, reason };
}

/** The single server-authoritative predicate used by both catalog and placement paths. */
export function evaluateWorldPropPolicy(
  registry: WorldPropRegistryPolicyRecord | null,
  manifest: WorldPropManifestItem | null,
  authority: AssetAuthorityTier,
): WorldPropPolicyDecision {
  if (!registry) return denied("registry-missing");
  if (!manifest) return denied("manifest-missing");
  if (registry.assetType !== "world_prop") return denied("asset-type-mismatch");
  if (registry.currentSourceSpineSha256 !== manifest.sourceDigest) {
    return denied("source-spine-drift");
  }
  if (registry.reviewedSourceSpineSha256 !== registry.currentSourceSpineSha256) {
    return denied("source-spine-unreviewed");
  }
  if (registry.licenseShareAlike !== manifest.licenseShareAlike) {
    return denied("license-provenance-drift");
  }
  if (registry.availabilityState !== "live") {
    return denied(`availability-${registry.availabilityState}` as WorldPropPolicyDenialReason);
  }
  if (registry.moderationState !== "live") return denied("moderation-draft");
  if (registry.healthStatus !== "healthy") {
    return denied(`health-${registry.healthStatus}` as WorldPropPolicyDenialReason);
  }
  if (!assetTierAllows(authority, registry.tier)) {
    return denied(registry.tier === "gm" ? "tier-gm" : "tier-staff");
  }
  return { allowed: true, reason: null };
}

function projectWorldPropPolicyAssets(
  manifest: WorldPropManifest,
  registryRows: readonly WorldPropRegistryPolicyRecord[],
  authority: AssetAuthorityTier,
): PropPolicyAsset[] {
  const rows = new Map(registryRows.map((row) => [row.manifestKey, row]));
  return manifest.items
    .filter(
      (item) =>
        evaluateWorldPropPolicy(rows.get(item.manifestKey) ?? null, item, authority).allowed,
    )
    .map((item) => {
      const row = rows.get(item.manifestKey)!;
      return {
        manifestKey: item.manifestKey,
        displayName: row.displayName,
        presentationCategory: row.presentationCategory,
        tags: [...row.tags].sort(lexical),
      };
    })
    .sort((left, right) => lexical(left.manifestKey, right.manifestKey));
}

export function projectWorldPropPolicy(
  manifest: WorldPropManifest,
  registryRows: readonly WorldPropRegistryPolicyRecord[],
  authority: AssetAuthorityTier,
): PropPlacementPolicy {
  const assets = projectWorldPropPolicyAssets(manifest, registryRows, authority);
  const digest = createHash("sha256")
    .update(JSON.stringify({ schemaVersion: PROP_POLICY_SCHEMA, assets }))
    .digest("hex");
  return { schemaVersion: PROP_POLICY_SCHEMA, digest, assets };
}

export function projectWorldPropPolicyV2(
  manifest: WorldPropManifest,
  registryRows: readonly WorldPropRegistryPolicyRecord[],
  authority: AssetAuthorityTier,
  taxonomy: PropPresentationTaxonomy,
): PropPlacementPolicyV2 {
  const assets = projectWorldPropPolicyAssets(manifest, registryRows, authority);
  const categories = taxonomy.categories.map(({ id, label, order }) => ({ id, label, order }));
  const registeredCategories = new Set(categories.map(({ id }) => id));
  const legacyCategories = [
    ...new Set(
      assets
        .map((asset) => asset.presentationCategory)
        .filter((category) => !registeredCategories.has(category)),
    ),
  ].sort(lexical);
  const maximumOrder = categories.reduce(
    (maximum, category) => Math.max(maximum, category.order),
    0,
  );
  categories.push(
    ...legacyCategories.map((id, index) => ({
      id,
      label: legacyCategoryLabel(id),
      order: maximumOrder + index + 1,
    })),
  );
  const digest = createHash("sha256")
    .update(JSON.stringify({ schemaVersion: PROP_POLICY_SCHEMA_V2, categories, assets }))
    .digest("hex");
  return { schemaVersion: PROP_POLICY_SCHEMA_V2, digest, categories, assets };
}
