import { describe, expect, it } from "vitest";
import { getCatalog } from "../src/lpc-catalog.ts";
import {
  AvatarManifestInvariantError,
  avatarCatalogIdentityProjection,
  avatarManifestFromCatalog,
  avatarRegistryIdentityProjection,
  diffAvatarIdentityProjections,
  planAvatarManifestActivation,
  reconcileAvatarRegistry,
  seedAvatarRegistryRecord,
  type AvatarRegistryRecord,
} from "../src/asset-registry/index.ts";

const catalog = getCatalog();
const manifest = avatarManifestFromCatalog(catalog);

function row(key: string, overrides: Partial<AvatarRegistryRecord> = {}): AvatarRegistryRecord {
  const identity = manifest.find((entry) => entry.manifestKey === key);
  if (!identity) throw new Error(`missing fixture manifest identity ${key}`);
  return { ...seedAvatarRegistryRecord(identity, "baseline"), ...overrides };
}

describe("avatar manifest activation — corrected baseline contract", () => {
  it("extracts every current generated identity with lossless multi-z source fields", () => {
    expect(manifest).toHaveLength(Object.keys(catalog.items).length);
    expect(manifest.find((entry) => entry.zPositions.length > 1)).toBeDefined();
    expect(manifest.find((entry) => entry.requiredTags.length > 0)).toBeDefined();
  });

  it("seeds the first current baseline live/public/healthy, then reruns idempotently", () => {
    const first = planAvatarManifestActivation(manifest, [], "baseline");
    expect(first.toCreate).toHaveLength(manifest.length);
    expect(
      first.toCreate.every(
        (record) =>
          record.availabilityState === "live" &&
          record.moderationState === "live" &&
          record.healthStatus === "healthy" &&
          record.tier === "public",
      ),
    ).toBe(true);

    const rerun = planAvatarManifestActivation(manifest, first.toCreate, "baseline");
    expect(rerun.toCreate).toEqual([]);
    expect(rerun.matched).toHaveLength(manifest.length);
    expect(rerun.healthUpdates).toEqual([]);
  });

  it("refuses a partial second baseline that could silently publish new identities", () => {
    const existing = [seedAvatarRegistryRecord(manifest[0]!, "baseline")];
    expect(() => planAvatarManifestActivation(manifest, existing, "baseline")).toThrow(
      AvatarManifestInvariantError,
    );
  });

  it("creates future compiler identities as healthy public drafts", () => {
    const next = {
      ...manifest[0]!,
      manifestKey: "future_generated_identity",
      displayName: "Future Generated Identity",
    };
    const plan = planAvatarManifestActivation(
      [manifest[0]!, next],
      [row(manifest[0]!.manifestKey)],
      "incremental",
    );
    expect(plan.toCreate).toEqual([
      expect.objectContaining({
        manifestKey: "future_generated_identity",
        availabilityState: "draft",
        moderationState: "draft",
        healthStatus: "healthy",
        tier: "public",
      }),
    ]);
  });

  it("marks missing compiler identities orphaned without changing availability", () => {
    const activeMissing = row(manifest[0]!.manifestKey, {
      availabilityState: "disabled",
      healthStatus: "healthy",
    });
    const retiredMissing = row(manifest[1]!.manifestKey, {
      availabilityState: "retired",
      healthStatus: "invalid",
    });
    const kept = row(manifest[2]!.manifestKey);
    const plan = planAvatarManifestActivation(
      [manifest[2]!],
      [activeMissing, retiredMissing, kept],
      "incremental",
    );
    expect(plan.orphaned).toEqual([activeMissing]);
    expect(plan.retiredOrphans).toEqual([retiredMissing]);
    expect(plan.healthUpdates).toEqual([
      {
        manifestKey: activeMissing.manifestKey,
        from: "healthy",
        to: "orphaned",
        reason: "missing-from-catalog",
      },
      {
        manifestKey: retiredMissing.manifestKey,
        from: "invalid",
        to: "orphaned",
        reason: "missing-from-catalog",
      },
    ]);
    expect(activeMissing.availabilityState).toBe("disabled");
    expect(retiredMissing.availabilityState).toBe("retired");
  });

  it("plans an audited health restore for a clean reappearance, preserving disabled state", () => {
    const identity = manifest[0]!;
    const restored = row(identity.manifestKey, {
      availabilityState: "disabled",
      healthStatus: "orphaned",
    });
    const plan = planAvatarManifestActivation([identity], [restored], "incremental");
    expect(plan.healthUpdates).toEqual([
      {
        manifestKey: identity.manifestKey,
        from: "orphaned",
        to: "healthy",
        reason: "catalog-identity-restored",
      },
    ]);
    expect(plan.matched[0]!.availabilityState).toBe("disabled");
  });

  it("heals resolved source drift and rejects fabricated share-alike provenance", () => {
    const identity = manifest.find((entry) => !entry.forcesShareAlike)!;
    const fabricated = row(identity.manifestKey, {
      healthStatus: "invalid",
      licenseShareAlike: true,
    });
    const drift = planAvatarManifestActivation([identity], [fabricated], "incremental");
    expect(drift.sourceSpineDrift[0]?.issues).toContain("licenseShareAlike");

    const healed = planAvatarManifestActivation(
      [identity],
      [{ ...fabricated, licenseShareAlike: false }],
      "incremental",
    );
    expect(healed.healthUpdates).toEqual([
      {
        manifestKey: identity.manifestKey,
        from: "invalid",
        to: "healthy",
        reason: "catalog-identity-restored",
      },
    ]);
  });

  it("fails source drift closed and plans invalid health instead of rewriting the spine", () => {
    const identity = manifest[0]!;
    const drifted = row(identity.manifestKey, { typeName: "forged_slot" });
    const plan = planAvatarManifestActivation([identity], [drifted], "incremental");
    expect(plan.sourceSpineDrift[0]).toMatchObject({ issues: ["typeName"] });
    expect(plan.healthUpdates).toEqual([
      {
        manifestKey: identity.manifestKey,
        from: "healthy",
        to: "invalid",
        reason: "source-spine-drift",
      },
    ]);
  });
});

describe("avatar registry reconciliation and differential oracle", () => {
  it("classifies manifest-only, orphan, retired, drift, and served-only records deterministically", () => {
    const a = manifest[0]!;
    const b = manifest[1]!;
    const c = manifest[2]!;
    const orphan = row(manifest[3]!.manifestKey);
    const retired = row(manifest[4]!.manifestKey, { availabilityState: "retired" });
    const drifted = row(c.manifestKey, { variants: ["forged"] });
    const rows = reconcileAvatarRegistry(
      [a, b, c],
      [row(a.manifestKey), orphan, retired, drifted],
      new Set([a.manifestKey, c.manifestKey, "served_only"]),
    );
    expect(rows.map(({ manifestKey, status }) => [manifestKey, status])).toEqual(
      expect.arrayContaining([
        [a.manifestKey, "ok"],
        [b.manifestKey, "manifest-only"],
        [c.manifestKey, "source-spine-drift"],
        [orphan.manifestKey, "registry-orphaned"],
        [retired.manifestKey, "retired"],
        ["served_only", "served-not-registered"],
      ]),
    );
    expect(rows.map((entry) => entry.manifestKey)).toEqual(
      [...rows.map((entry) => entry.manifestKey)].sort(),
    );
  });

  it("proves a seeded registry preserves every immutable source field", () => {
    const seeded = manifest.map((identity) => seedAvatarRegistryRecord(identity, "baseline"));
    const diff = diffAvatarIdentityProjections(
      avatarCatalogIdentityProjection(catalog),
      avatarRegistryIdentityProjection(seeded),
    );
    expect(diff).toEqual({ equal: true, missing: [], unexpected: [], changed: [] });
  });

  it("reports exact missing, unexpected, and changed closure-free identities", () => {
    const expected = avatarCatalogIdentityProjection(catalog).slice(0, 2);
    const actual = [
      { ...expected[0]!, variants: ["changed"] },
      { ...expected[1]!, manifestKey: "unexpected" },
    ];
    expect(diffAvatarIdentityProjections(expected, actual)).toEqual({
      equal: false,
      missing: [expected[1]!.manifestKey],
      unexpected: ["unexpected"],
      changed: [{ manifestKey: expected[0]!.manifestKey, fields: ["variants"] }],
    });
  });
});
