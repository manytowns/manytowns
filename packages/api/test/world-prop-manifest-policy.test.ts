import { describe, expect, it } from "vitest";
import {
  loadWorldPropManifest,
  parseWorldPropManifestDocument,
  WORLD_PROP_COLLECTION_NAME,
} from "../src/asset-registry/prop-manifest.ts";
import {
  assetAuthorityTier,
  evaluateWorldPropPolicy,
  evaluateWorldPropAuthoringPolicy,
  worldPropAuthoringIsOff,
  explainWorldPropPolicy,
  projectWorldPropPolicy,
  projectWorldPropPolicyV2,
  type WorldPropRegistryPolicyRecord,
} from "../src/asset-registry/prop-policy.ts";
import type { PropPresentationTaxonomy } from "../src/asset-registry/prop-taxonomy.ts";

const manifest = loadWorldPropManifest(
  new URL("../../wa-maps/generated/prop-asset-manifest.json", import.meta.url),
);
const item = manifest.items[0]!;
const taxonomy: PropPresentationTaxonomy = {
  schemaVersion: "prop-presentation-taxonomy@1",
  taxonomyRevision: 1,
  manifestSourceDigest: manifest.sourceDigest,
  classificationInputDigest: "a".repeat(64),
  assignmentDigest: "b".repeat(64),
  itemCount: manifest.itemCount,
  categories: [
    {
      id: "mt-governed",
      label: "Governed props",
      order: 10,
      description: "Focused policy projection fixture.",
    },
  ],
  items: [],
};

function liveRow(
  patch: Partial<WorldPropRegistryPolicyRecord> = {},
): WorldPropRegistryPolicyRecord {
  return {
    manifestKey: item.manifestKey,
    assetType: "world_prop",
    displayName: "Governed display name",
    presentationCategory: "mt-governed",
    tags: ["rusty", "shelter"],
    availabilityState: "live",
    moderationState: "live",
    healthStatus: "healthy",
    tier: "public",
    licenseShareAlike: item.licenseShareAlike,
    currentSourceSpineSha256: item.sourceDigest,
    reviewedSourceSpineSha256: item.sourceDigest,
    ...patch,
  };
}

describe("world-prop manifest consumer", () => {
  it("strictly verifies the producer-owned manifest and exact collection", () => {
    expect(manifest).toMatchObject({
      schemaVersion: "asset-manifest@1",
      assetType: "world_prop",
      collectionName: WORLD_PROP_COLLECTION_NAME,
      itemCount: manifest.items.length,
    });
    expect(manifest.items.length).toBeGreaterThan(1_000);
  });

  it("rejects unknown fields, collection drift, and immutable-spine tampering", () => {
    const unknownField = structuredClone(manifest) as typeof manifest & { unexpected?: boolean };
    unknownField.unexpected = true;
    expect(parseWorldPropManifestDocument(unknownField)).toMatchObject({ ok: false });

    const wrongCollection = structuredClone(manifest);
    (wrongCollection as { collectionName: string }).collectionName = "Manytowns rising";
    expect(parseWorldPropManifestDocument(wrongCollection)).toMatchObject({ ok: false });

    const tampered = structuredClone(manifest);
    tampered.items[0]!.geometry.width += 1;
    const parsed = parseWorldPropManifestDocument(tampered);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.issues.join(" ")).toContain("sourceDigest");

    const oversized = structuredClone(manifest);
    oversized.items[0]!.geometry.width = Number.MAX_SAFE_INTEGER;
    expect(parseWorldPropManifestDocument(oversized)).toMatchObject({ ok: false });
  });
});

describe("world-prop policy", () => {
  it("keeps the map-maker off choice separate from source presence and runtime publication", () => {
    const draft = liveRow({ availabilityState: "draft", moderationState: "draft" });
    expect(worldPropAuthoringIsOff(draft)).toBe(false);
    expect(worldPropAuthoringIsOff(liveRow({ availabilityState: "disabled" }))).toBe(true);
    expect(worldPropAuthoringIsOff(liveRow({ availabilityState: "retired" }))).toBe(true);
    expect(evaluateWorldPropAuthoringPolicy(draft, item)).toEqual({ allowed: true, reason: null });
    expect(evaluateWorldPropPolicy(draft, item, "staff")).toMatchObject({ allowed: false });
    // A missing drawing is absent from choices, not a staff disable operation.
    expect(worldPropAuthoringIsOff(liveRow())).toBe(false);
    expect(evaluateWorldPropAuthoringPolicy(liveRow(), null)).toEqual({
      allowed: false,
      reason: "manifest-missing",
    });
    const text = explainWorldPropPolicy({ allowed: true, reason: null }, "authoring");
    expect(text).toContain("map maker");
    expect(text).not.toContain("Can place this prop during play");
  });

  it("uses platform authority and treats GM as including staff", () => {
    expect(assetAuthorityTier({ isStaff: false, isGm: false })).toBe("public");
    expect(assetAuthorityTier({ isStaff: true, isGm: false })).toBe("staff");
    expect(assetAuthorityTier({ isStaff: false, isGm: true })).toBe("gm");
    expect(evaluateWorldPropPolicy(liveRow({ tier: "staff" }), item, "public")).toEqual({
      allowed: false,
      reason: "tier-staff",
    });
    expect(evaluateWorldPropPolicy(liveRow({ tier: "staff" }), item, "gm")).toEqual({
      allowed: true,
      reason: null,
    });
  });

  it("fails closed for lifecycle, health, manifest, current, and unreviewed drift", () => {
    expect(evaluateWorldPropPolicy(null, item, "public").allowed).toBe(false);
    expect(evaluateWorldPropPolicy(liveRow(), null, "public").allowed).toBe(false);
    expect(
      evaluateWorldPropPolicy(liveRow({ availabilityState: "disabled" }), item, "public"),
    ).toMatchObject({ allowed: false, reason: "availability-disabled" });
    expect(
      evaluateWorldPropPolicy(liveRow({ healthStatus: "pending" }), item, "public"),
    ).toMatchObject({ allowed: false, reason: "health-pending" });
    expect(
      evaluateWorldPropPolicy(
        liveRow({ currentSourceSpineSha256: "a".repeat(64) }),
        item,
        "public",
      ),
    ).toMatchObject({ allowed: false, reason: "source-spine-drift" });
    expect(
      evaluateWorldPropPolicy(
        liveRow({ reviewedSourceSpineSha256: "b".repeat(64) }),
        item,
        "public",
      ),
    ).toMatchObject({ allowed: false, reason: "source-spine-unreviewed" });
  });

  it("projects only allowed identities with DB-owned metadata and discovery tags", () => {
    const policy = projectWorldPropPolicy(manifest, [liveRow()], "public");
    expect(policy).toEqual({
      schemaVersion: "prop-placement-policy@1",
      digest: expect.stringMatching(/^[0-9a-f]{64}$/u),
      assets: [
        {
          manifestKey: item.manifestKey,
          displayName: "Governed display name",
          presentationCategory: "mt-governed",
          tags: ["rusty", "shelter"],
        },
      ],
    });
  });

  it("projects an ordered category registry and bridges unregistered legacy metadata", () => {
    const policy = projectWorldPropPolicyV2(manifest, [liveRow()], "public", taxonomy);
    expect(policy).toEqual({
      schemaVersion: "prop-placement-policy@2",
      digest: expect.stringMatching(/^[0-9a-f]{64}$/u),
      categories: [{ id: "mt-governed", label: "Governed props", order: 10 }],
      assets: [
        {
          manifestKey: item.manifestKey,
          displayName: "Governed display name",
          presentationCategory: "mt-governed",
          tags: ["rusty", "shelter"],
        },
      ],
    });

    const legacyPolicy = projectWorldPropPolicyV2(
      manifest,
      [liveRow({ presentationCategory: "mt-unregistered" })],
      "public",
      taxonomy,
    );
    expect(legacyPolicy.categories).toEqual([
      { id: "mt-governed", label: "Governed props", order: 10 },
      { id: "mt-unregistered", label: "Legacy: Unregistered", order: 11 },
    ]);
    expect(legacyPolicy.assets).toEqual([
      {
        manifestKey: item.manifestKey,
        displayName: "Governed display name",
        presentationCategory: "mt-unregistered",
        tags: ["rusty", "shelter"],
      },
    ]);
  });
});
