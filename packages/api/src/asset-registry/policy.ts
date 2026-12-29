import type { Catalog } from "../lpc-catalog.ts";
import {
  avatarManifestIdentityFromCatalogItem,
  avatarSourceSpineIssues,
  AvatarManifestInvariantError,
} from "./manifest.ts";
import type {
  AvatarAssetOverlay,
  AvatarAssetTier,
  AvatarCatalog,
  AvatarPolicyDecision,
  AvatarPolicyDenialReason,
  AvatarRegistryRecord,
  ServedAvatarCatalog,
  ServedAvatarCatalogItem,
} from "./types.ts";
import { AVATAR_ASSET_TYPE } from "./types.ts";

const TIER_RANK: Record<AvatarAssetTier, number> = { public: 0, staff: 1, gm: 2 };

const lexical = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

/** Corrected contract: GM includes staff, staff includes public. */
export function avatarAuthorityTier(player: { isStaff: boolean; isGm: boolean }): AvatarAssetTier {
  if (player.isGm) return "gm";
  if (player.isStaff) return "staff";
  return "public";
}

export function avatarTierAllows(authority: AvatarAssetTier, required: AvatarAssetTier): boolean {
  return TIER_RANK[authority] >= TIER_RANK[required];
}

const denied = (reason: AvatarPolicyDenialReason): AvatarPolicyDecision => ({
  selectable: false,
  reason,
});

/** Evaluate only registry policy. Body and dependency predicates are separate. */
export function evaluateAvatarPolicy(
  registry: AvatarRegistryRecord | null,
  authority: AvatarAssetTier,
  sourceSpineMatches = true,
): AvatarPolicyDecision {
  if (!registry) return denied("registry-missing");
  if ((registry.assetType as string) !== AVATAR_ASSET_TYPE) {
    return denied("asset-type-mismatch");
  }
  if (!sourceSpineMatches) return denied("source-spine-drift");
  if (registry.availabilityState !== "live") {
    return denied(`availability-${registry.availabilityState}` as AvatarPolicyDenialReason);
  }
  if (registry.moderationState !== "live") return denied("moderation-draft");
  if (registry.healthStatus !== "healthy") {
    return denied(`health-${registry.healthStatus}` as AvatarPolicyDenialReason);
  }
  if (!avatarTierAllows(authority, registry.tier)) {
    return denied(registry.tier === "gm" ? "tier-gm" : "tier-staff");
  }
  return { selectable: true, reason: null };
}

function registryByKey(rows: readonly AvatarRegistryRecord[]): Map<string, AvatarRegistryRecord> {
  const result = new Map<string, AvatarRegistryRecord>();
  for (const row of rows) {
    if (result.has(row.manifestKey)) {
      throw new AvatarManifestInvariantError(
        `Avatar registry contains duplicate manifest key ${row.manifestKey}.`,
      );
    }
    result.set(row.manifestKey, row);
  }
  return result;
}

/**
 * Build fresh per-request overlays. Neither the generated catalog singleton nor
 * registry rows are mutated, so sequential actors cannot inherit each other's gate.
 */
export function overlayAvatarCatalog(
  catalog: AvatarCatalog,
  registryRows: readonly AvatarRegistryRecord[],
  authority: AvatarAssetTier,
): Record<string, AvatarAssetOverlay> {
  const rows = registryByKey(registryRows);
  return Object.fromEntries(
    Object.entries(catalog.items)
      .sort(([left], [right]) => lexical(left, right))
      .map(([manifestKey, catalogItem]) => {
        const registry = rows.get(manifestKey) ?? null;
        const manifest = avatarManifestIdentityFromCatalogItem(manifestKey, catalogItem);
        const sourceSpineMatches =
          registry !== null && avatarSourceSpineIssues(manifest, registry).length === 0;
        const overlay: AvatarAssetOverlay = {
          manifestKey,
          catalogItem,
          registry,
          displayName: registry?.displayName ?? catalogItem.name,
          presentationCategory: registry?.presentationCategory ?? catalogItem.region,
          discoveryTags: registry ? [...registry.tags] : [],
          decision: evaluateAvatarPolicy(registry, authority, sourceSpineMatches),
          sourceSpineMatches,
        };
        return [manifestKey, overlay];
      }),
  );
}

/**
 * Request-local creator payload. Functional `tags`/`requiredTags` remain catalog
 * facts; editable discovery tags are exposed separately as `presentationTags`.
 */
export function projectServedAvatarCatalog(
  catalog: Catalog,
  registryRows: readonly AvatarRegistryRecord[],
  authority: AvatarAssetTier,
): ServedAvatarCatalog {
  const overlays = overlayAvatarCatalog(catalog, registryRows, authority);
  const items: Record<string, ServedAvatarCatalogItem> = Object.fromEntries(
    Object.entries(overlays).map(([manifestKey, overlay]) => {
      const item = overlay.catalogItem;
      return [
        manifestKey,
        {
          ...item,
          name: overlay.displayName,
          region: overlay.presentationCategory,
          // Preserve source predicates; discovery tags never replace these.
          tags: [...item.tags],
          requiredTags: [...item.requiredTags],
          variants: [...item.variants],
          path: [...item.path],
          supportedBodyTypes: [...item.supportedBodyTypes],
          zBands: [...item.zBands],
          ...(item.preview ? { preview: { ...item.preview } } : {}),
          presentationTags: [...overlay.discoveryTags],
          policy: overlay.decision.selectable
            ? ({ selectable: true, reason: null, reasonLabel: null } as const)
            : {
                selectable: false as const,
                reason: overlay.decision.reason,
                reasonLabel: avatarPolicyReasonLabel(overlay.decision.reason),
              },
        },
      ];
    }),
  );

  // A presentation category is per item. A typeName may therefore appear in more
  // than one rail; the future client can filter each category's stems by item.region.
  const regionSets = new Map<string, Set<string>>();
  for (const item of Object.values(items)) {
    const entries = regionSets.get(item.region) ?? new Set<string>();
    entries.add(item.typeName);
    regionSets.set(item.region, entries);
  }
  const regions = Object.fromEntries(
    [...regionSets.entries()]
      .sort(([left], [right]) => lexical(left, right))
      .map(([region, typeNames]) => [region, [...typeNames].sort(lexical)]),
  );

  const categories = Object.fromEntries(
    Object.entries(catalog.categories).map(([typeName, category]) => {
      const itemRegions = new Set(
        category.stems
          .map((stem) => items[stem]?.region)
          .filter((region): region is string => !!region),
      );
      return [
        typeName,
        {
          ...category,
          stems: [...category.stems],
          // Keep the legacy scalar coherent when the whole slot moved together.
          region: itemRegions.size === 1 ? [...itemRegions][0]! : category.region,
        },
      ];
    }),
  );

  return {
    counts: { ...catalog.counts },
    groups: Object.fromEntries(
      Object.entries(catalog.groups).map(([group, typeNames]) => [group, [...typeNames]]),
    ),
    regions,
    categories,
    items,
    swatches: Object.fromEntries(
      Object.entries(catalog.swatches).map(([stem, colors]) => [stem, { ...colors }]),
    ),
    ...(catalog.skins ? { skins: { ...catalog.skins } } : {}),
    ...(catalog.builds ? { builds: { ...catalog.builds } } : {}),
  };
}

const DENIAL_LABELS: Record<AvatarPolicyDenialReason, string> = {
  "registry-missing": "Unavailable pending registry activation",
  "asset-type-mismatch": "Unavailable due to registry type mismatch",
  "source-spine-drift": "Unavailable pending source reconciliation",
  "availability-draft": "Draft",
  "availability-disabled": "Temporarily disabled",
  "availability-retired": "Retired",
  "moderation-draft": "Pending approval",
  "health-pending": "Pending validation",
  "health-invalid": "Invalid asset",
  "health-orphaned": "Missing from the current catalog",
  "tier-staff": "Staff only",
  "tier-gm": "GM only",
};

export function avatarPolicyReasonLabel(reason: AvatarPolicyDenialReason): string {
  return DENIAL_LABELS[reason];
}
