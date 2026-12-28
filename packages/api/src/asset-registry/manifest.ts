import type {
  AvatarCatalog,
  AvatarHealthStatus,
  AvatarManifestIdentity,
  AvatarRegistryRecord,
} from "./types.ts";
import type { CatalogItem } from "../lpc-catalog.ts";
import { AVATAR_ASSET_TYPE } from "./types.ts";

export type AvatarActivationMode = "baseline" | "incremental";

export interface AvatarHealthUpdate {
  manifestKey: string;
  from: AvatarHealthStatus;
  to: AvatarHealthStatus;
  reason: "missing-from-catalog" | "catalog-identity-restored" | "source-spine-drift";
}

export interface AvatarSourceSpineDrift {
  manifest: AvatarManifestIdentity;
  registry: AvatarRegistryRecord;
  issues: string[];
}

export interface AvatarManifestActivationPlan {
  mode: AvatarActivationMode;
  manifestCount: number;
  matched: AvatarRegistryRecord[];
  toCreate: AvatarRegistryRecord[];
  orphaned: AvatarRegistryRecord[];
  retiredOrphans: AvatarRegistryRecord[];
  sourceSpineDrift: AvatarSourceSpineDrift[];
  /** Apply with an audit row; availability is intentionally left untouched. */
  healthUpdates: AvatarHealthUpdate[];
}

export type AvatarReconcileStatus =
  | "ok"
  | "manifest-only"
  | "registry-orphaned"
  | "retired"
  | "source-spine-drift"
  | "registered-not-served"
  | "served-not-registered";

export interface AvatarReconcileEntry {
  manifestKey: string;
  status: AvatarReconcileStatus;
  manifest: AvatarManifestIdentity | null;
  registry: AvatarRegistryRecord | null;
  served: boolean;
  sourceSpineIssues: string[];
}

export class AvatarManifestInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AvatarManifestInvariantError";
  }
}

const lexical = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const sortedStrings = (values: readonly string[]): string[] => [...new Set(values)].sort(lexical);
const sortedNumbers = (values: readonly number[]): number[] =>
  [...new Set(values)].sort((a, b) => a - b);

function sameArray<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** Extract the generated catalog's lossless, closure-free avatar identity spine. */
export function avatarManifestFromCatalog(catalog: AvatarCatalog): AvatarManifestIdentity[] {
  return Object.entries(catalog.items)
    .sort(([left], [right]) => lexical(left, right))
    .map(([manifestKey, item]) => avatarManifestIdentityFromCatalogItem(manifestKey, item));
}

export function avatarManifestIdentityFromCatalogItem(
  manifestKey: string,
  item: CatalogItem,
): AvatarManifestIdentity {
  return {
    manifestKey,
    displayName: item.name,
    // The current semantic rail is the safest initial presentation category.
    presentationCategory: item.region,
    typeName: item.typeName,
    region: item.region,
    zPositions: sortedNumbers(item.zBands),
    supportedBodyTypes: sortedStrings(item.supportedBodyTypes),
    requiredTags: sortedStrings(item.requiredTags),
    sourceTags: sortedStrings(item.tags),
    // Variant order is render-significant: the first value is the color fallback.
    variants: [...item.variants],
    matchBodyColor: item.matchBodyColor,
    forcesShareAlike: item.forcesShareAlike,
    ...(item.isOwn ? { isOwn: true as const } : {}),
  };
}

/**
 * Compare only immutable/lossless source facts. Editable name, category, discovery
 * tags, policy, and additive license metadata are deliberately excluded.
 */
export function avatarSourceSpineIssues(
  manifest: AvatarManifestIdentity,
  registry: AvatarRegistryRecord,
): string[] {
  const issues: string[] = [];
  if (registry.assetType !== AVATAR_ASSET_TYPE) issues.push("assetType");
  if (registry.typeName !== manifest.typeName) issues.push("typeName");
  if (!sameArray(sortedNumbers(registry.zPositions), sortedNumbers(manifest.zPositions))) {
    issues.push("zPositions");
  }
  if (
    !sameArray(
      sortedStrings(registry.supportedBodyTypes),
      sortedStrings(manifest.supportedBodyTypes),
    )
  ) {
    issues.push("supportedBodyTypes");
  }
  if (!sameArray(sortedStrings(registry.requiredTags), sortedStrings(manifest.requiredTags))) {
    issues.push("requiredTags");
  }
  if (!sameArray(sortedStrings(registry.sourceTags), sortedStrings(manifest.sourceTags))) {
    issues.push("sourceTags");
  }
  if (!sameArray(registry.variants, manifest.variants)) issues.push("variants");
  if (registry.matchBodyColor !== manifest.matchBodyColor) issues.push("matchBodyColor");
  // This is catalog provenance, not a staff-authored policy knob. Either direction
  // is drift: false -> true would fabricate a source fact, while true -> false
  // would strip a real requirement.
  if (manifest.forcesShareAlike !== registry.licenseShareAlike) {
    issues.push("licenseShareAlike");
  }
  return issues;
}

export function seedAvatarRegistryRecord(
  manifest: AvatarManifestIdentity,
  mode: AvatarActivationMode,
): AvatarRegistryRecord {
  const baseline = mode === "baseline" || manifest.isOwn === true;
  return {
    manifestKey: manifest.manifestKey,
    assetType: AVATAR_ASSET_TYPE,
    displayName: manifest.displayName,
    presentationCategory: manifest.presentationCategory,
    // Discovery tags start with a copy of the source vocabulary but are independent thereafter.
    tags: [...manifest.sourceTags],
    availabilityState: baseline ? "live" : "draft",
    moderationState: baseline ? "live" : "draft",
    // Activation itself is the structural catalog check. Raw DB/staff inserts may remain pending.
    healthStatus: "healthy",
    tier: "public",
    licenseShareAlike: manifest.forcesShareAlike,
    licenseAdditions: [],
    source: "compiler",
    typeName: manifest.typeName,
    zPositions: [...manifest.zPositions],
    supportedBodyTypes: [...manifest.supportedBodyTypes],
    requiredTags: [...manifest.requiredTags],
    sourceTags: [...manifest.sourceTags],
    variants: [...manifest.variants],
    matchBodyColor: manifest.matchBodyColor,
  };
}

function uniqueByManifestKey<T extends { manifestKey: string }>(
  values: readonly T[],
  label: string,
): Map<string, T> {
  const result = new Map<string, T>();
  for (const value of values) {
    if (result.has(value.manifestKey)) {
      throw new AvatarManifestInvariantError(
        `${label} contains duplicate manifest key ${value.manifestKey}.`,
      );
    }
    result.set(value.manifestKey, value);
  }
  return result;
}

/**
 * Plan activation without touching the DB. First activation is explicitly
 * `baseline`; later activations are `incremental`. A partial/non-empty baseline
 * may not introduce more live records, preventing an accidental second bootstrap.
 */
export function planAvatarManifestActivation(
  manifest: readonly AvatarManifestIdentity[],
  registry: readonly AvatarRegistryRecord[],
  mode: AvatarActivationMode,
): AvatarManifestActivationPlan {
  const manifestByKey = uniqueByManifestKey(manifest, "Avatar manifest");
  const registryByKey = uniqueByManifestKey(registry, "Avatar registry");
  const matched: AvatarRegistryRecord[] = [];
  const toCreate: AvatarRegistryRecord[] = [];
  const sourceSpineDrift: AvatarSourceSpineDrift[] = [];
  const healthUpdates: AvatarHealthUpdate[] = [];

  for (const identity of [...manifest].sort((a, b) => lexical(a.manifestKey, b.manifestKey))) {
    const row = registryByKey.get(identity.manifestKey);
    if (!row) {
      toCreate.push(seedAvatarRegistryRecord(identity, mode));
      continue;
    }
    matched.push(row);
    const issues = avatarSourceSpineIssues(identity, row);
    if (issues.length > 0) {
      sourceSpineDrift.push({ manifest: identity, registry: row, issues });
      if (row.healthStatus !== "invalid") {
        healthUpdates.push({
          manifestKey: row.manifestKey,
          from: row.healthStatus,
          to: "invalid",
          reason: "source-spine-drift",
        });
      }
    } else if (row.healthStatus !== "healthy") {
      healthUpdates.push({
        manifestKey: row.manifestKey,
        from: row.healthStatus,
        to: "healthy",
        reason: "catalog-identity-restored",
      });
    }
  }

  if (mode === "baseline" && registry.length > 0 && toCreate.length > 0) {
    throw new AvatarManifestInvariantError(
      "A non-empty avatar registry cannot bootstrap additional live baseline identities; use incremental activation.",
    );
  }

  const orphaned = registry
    .filter(
      (row) =>
        row.source === "compiler" &&
        row.availabilityState !== "retired" &&
        !manifestByKey.has(row.manifestKey),
    )
    .sort((a, b) => lexical(a.manifestKey, b.manifestKey));
  const retiredOrphans = registry
    .filter(
      (row) =>
        row.source === "compiler" &&
        row.availabilityState === "retired" &&
        !manifestByKey.has(row.manifestKey),
    )
    .sort((a, b) => lexical(a.manifestKey, b.manifestKey));

  for (const row of [...orphaned, ...retiredOrphans]) {
    if (row.healthStatus !== "orphaned") {
      healthUpdates.push({
        manifestKey: row.manifestKey,
        from: row.healthStatus,
        to: "orphaned",
        reason: "missing-from-catalog",
      });
    }
  }

  healthUpdates.sort((a, b) => lexical(a.manifestKey, b.manifestKey));
  return {
    mode,
    manifestCount: manifestByKey.size,
    matched,
    toCreate,
    orphaned,
    retiredOrphans,
    sourceSpineDrift,
    healthUpdates,
  };
}

/**
 * Reconcile the three pure sources. `servedManifestKeys=null` means the serve
 * path was unavailable, so no served/not-served drift is asserted.
 */
export function reconcileAvatarRegistry(
  manifest: readonly AvatarManifestIdentity[],
  registry: readonly AvatarRegistryRecord[],
  servedManifestKeys: ReadonlySet<string> | null,
): AvatarReconcileEntry[] {
  const manifestByKey = uniqueByManifestKey(manifest, "Avatar manifest");
  const registryByKey = uniqueByManifestKey(registry, "Avatar registry");
  const keys = new Set([...manifestByKey.keys(), ...registryByKey.keys()]);
  if (servedManifestKeys) {
    for (const key of servedManifestKeys) keys.add(key);
  }

  return [...keys].sort(lexical).map((manifestKey) => {
    const identity = manifestByKey.get(manifestKey) ?? null;
    const row = registryByKey.get(manifestKey) ?? null;
    const served = servedManifestKeys?.has(manifestKey) ?? false;
    const issues = identity && row ? avatarSourceSpineIssues(identity, row) : [];
    let status: AvatarReconcileStatus;
    if (!identity && !row) status = "served-not-registered";
    else if (identity && !row) status = "manifest-only";
    else if (!identity && row?.availabilityState === "retired") status = "retired";
    else if (!identity && row) status = "registry-orphaned";
    else if (issues.length > 0) status = "source-spine-drift";
    else if (row?.availabilityState === "retired") status = "retired";
    else if (servedManifestKeys && !served) status = "registered-not-served";
    else status = "ok";
    return {
      manifestKey,
      status,
      manifest: identity,
      registry: row,
      served,
      sourceSpineIssues: issues,
    };
  });
}
