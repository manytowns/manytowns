import { createHash } from "node:crypto";
import type {
  AvatarAssetTier,
  AvatarCatalog,
  AvatarRegistryRecord,
  ServedAvatarCatalog,
} from "./types.ts";

const lexical = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const strings = (values: readonly string[]): string[] => [...new Set(values)].sort(lexical);
const numbers = (values: readonly number[]): number[] => [...new Set(values)].sort((a, b) => a - b);

/** Source-only projection used by the differential oracle. */
export interface AvatarIdentityProjection {
  manifestKey: string;
  typeName: string;
  zPositions: number[];
  supportedBodyTypes: string[];
  requiredTags: string[];
  sourceTags: string[];
  /** Order preserved because index zero is the deterministic color fallback. */
  variants: string[];
  matchBodyColor: boolean;
}

export interface AvatarIdentityChange {
  manifestKey: string;
  fields: Array<keyof Omit<AvatarIdentityProjection, "manifestKey">>;
}

export interface AvatarIdentityDiff {
  equal: boolean;
  missing: string[];
  unexpected: string[];
  changed: AvatarIdentityChange[];
}

export function avatarCatalogIdentityProjection(
  catalog: AvatarCatalog,
): AvatarIdentityProjection[] {
  return Object.entries(catalog.items)
    .sort(([left], [right]) => lexical(left, right))
    .map(([manifestKey, item]) => ({
      manifestKey,
      typeName: item.typeName,
      zPositions: numbers(item.zBands),
      supportedBodyTypes: strings(item.supportedBodyTypes),
      requiredTags: strings(item.requiredTags),
      sourceTags: strings(item.tags),
      variants: [...item.variants],
      matchBodyColor: item.matchBodyColor,
    }));
}

export function avatarRegistryIdentityProjection(
  rows: readonly AvatarRegistryRecord[],
): AvatarIdentityProjection[] {
  return [...rows]
    .sort((left, right) => lexical(left.manifestKey, right.manifestKey))
    .map((row) => ({
      manifestKey: row.manifestKey,
      typeName: row.typeName,
      zPositions: numbers(row.zPositions),
      supportedBodyTypes: strings(row.supportedBodyTypes),
      requiredTags: strings(row.requiredTags),
      sourceTags: strings(row.sourceTags),
      variants: [...row.variants],
      matchBodyColor: row.matchBodyColor,
    }));
}

export function avatarServedIdentityProjection(
  catalog: ServedAvatarCatalog,
): AvatarIdentityProjection[] {
  return avatarCatalogIdentityProjection(catalog);
}

function projectionMap(
  values: readonly AvatarIdentityProjection[],
  label: string,
): Map<string, AvatarIdentityProjection> {
  const result = new Map<string, AvatarIdentityProjection>();
  for (const value of values) {
    if (result.has(value.manifestKey)) {
      throw new Error(`${label} contains duplicate manifest key ${value.manifestKey}.`);
    }
    result.set(value.manifestKey, value);
  }
  return result;
}

export function diffAvatarIdentityProjections(
  expected: readonly AvatarIdentityProjection[],
  actual: readonly AvatarIdentityProjection[],
): AvatarIdentityDiff {
  const expectedByKey = projectionMap(expected, "Expected avatar identity projection");
  const actualByKey = projectionMap(actual, "Actual avatar identity projection");
  const missing = [...expectedByKey.keys()].filter((key) => !actualByKey.has(key)).sort(lexical);
  const unexpected = [...actualByKey.keys()].filter((key) => !expectedByKey.has(key)).sort(lexical);
  const fields: Array<keyof Omit<AvatarIdentityProjection, "manifestKey">> = [
    "typeName",
    "zPositions",
    "supportedBodyTypes",
    "requiredTags",
    "sourceTags",
    "variants",
    "matchBodyColor",
  ];
  const changed: AvatarIdentityChange[] = [];
  for (const manifestKey of [...expectedByKey.keys()].sort(lexical)) {
    const left = expectedByKey.get(manifestKey)!;
    const right = actualByKey.get(manifestKey);
    if (!right) continue;
    const changedFields = fields.filter(
      (field) => JSON.stringify(left[field]) !== JSON.stringify(right[field]),
    );
    if (changedFields.length > 0) changed.push({ manifestKey, fields: changedFields });
  }
  return {
    equal: missing.length === 0 && unexpected.length === 0 && changed.length === 0,
    missing,
    unexpected,
    changed,
  };
}

interface DigestCatalogIdentity {
  manifestKey: string;
  typeName: string;
  sourceRegion: string;
  zPositions: number[];
  supportedBodyTypes: string[];
  requiredTags: string[];
  sourceTags: string[];
  variants: string[];
  matchBodyColor: boolean;
  forcesShareAlike: boolean;
}

interface DigestRegistryRow {
  manifestKey: string;
  typeName: string;
  presentationCategory: string;
  zPositions: number[];
  supportedBodyTypes: string[];
  requiredTags: string[];
  sourceTags: string[];
  variants: string[];
  matchBodyColor: boolean;
  licenseShareAlike: boolean;
  availabilityState: AvatarRegistryRecord["availabilityState"];
  moderationState: AvatarRegistryRecord["moderationState"];
  healthStatus: AvatarRegistryRecord["healthStatus"];
  tier: AvatarRegistryRecord["tier"];
}

/**
 * Hash every fact capable of changing effective pixels. Presentation category is
 * included because it ranks fallbacks; name, search tags, and attribution are not.
 */
export function avatarPolicyCacheComponent(
  catalog: AvatarCatalog,
  registryRows: readonly AvatarRegistryRecord[],
): string {
  const catalogItems = catalog.items;
  const catalogSpine: DigestCatalogIdentity[] = Object.entries(catalogItems)
    .sort(([left], [right]) => lexical(left, right))
    .map(([manifestKey, item]) => ({
      manifestKey,
      typeName: item.typeName,
      sourceRegion: item.region,
      zPositions: numbers(item.zBands),
      supportedBodyTypes: strings(item.supportedBodyTypes),
      requiredTags: strings(item.requiredTags),
      sourceTags: strings(item.tags),
      variants: [...item.variants],
      matchBodyColor: item.matchBodyColor,
      forcesShareAlike: item.forcesShareAlike,
    }));
  const rows: DigestRegistryRow[] = [...registryRows]
    .sort((left, right) => lexical(left.manifestKey, right.manifestKey))
    .map((row) => ({
      manifestKey: row.manifestKey,
      typeName: row.typeName,
      presentationCategory: row.presentationCategory,
      zPositions: numbers(row.zPositions),
      supportedBodyTypes: strings(row.supportedBodyTypes),
      requiredTags: strings(row.requiredTags),
      sourceTags: strings(row.sourceTags),
      variants: [...row.variants],
      matchBodyColor: row.matchBodyColor,
      licenseShareAlike: row.licenseShareAlike,
      availabilityState: row.availabilityState,
      moderationState: row.moderationState,
      healthStatus: row.healthStatus,
      tier: row.tier,
    }));

  // Missing registry rows are also policy: the serve path must fail closed.
  const registered = new Set(registryRows.map((row) => row.manifestKey));
  const missingRegistry = Object.keys(catalogItems)
    .filter((key) => !registered.has(key))
    .sort(lexical);
  const json = JSON.stringify({
    version: 2,
    catalogSpine,
    rows,
    missingRegistry,
    // Left out without any, so that addresses of pictures stay as they were.
    ...(catalog.ownDigest ? { own: catalog.ownDigest } : {}),
  });
  return `avatar-policy-v2-${createHash("sha256").update(json).digest("hex")}`;
}

/** A role change can change effective pixels even when registry policy is unchanged. */
export function avatarAuthorityPolicyCacheComponent(
  policyComponent: string,
  authority: AvatarAssetTier,
): string {
  return `avatar-authority-policy-v1-${createHash("sha256")
    .update(`${authority}\u0000${policyComponent}`)
    .digest("hex")}`;
}

/** URL-safe cache component combining a row version with the global policy digest. */
export function avatarEffectiveCacheComponent(
  appearanceVersion: Date | string | number | null | undefined,
  policyComponent: string,
  authority?: AvatarAssetTier,
): string {
  const normalizedVersion =
    appearanceVersion instanceof Date
      ? appearanceVersion.toISOString()
      : appearanceVersion == null
        ? "none"
        : String(appearanceVersion);
  return `avatar-effective-v1-${createHash("sha256")
    .update(`${normalizedVersion}\u0000${authority ?? "unspecified"}\u0000${policyComponent}`)
    .digest("hex")}`;
}
