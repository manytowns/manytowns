import { describe, expect, it } from "vitest";
import type { Catalog, CatalogItem } from "../src/lpc-catalog.ts";
import { getCatalog } from "../src/lpc-catalog.ts";
import {
  avatarAuthorityTier,
  avatarCatalogIdentityProjection,
  avatarEffectiveCacheComponent,
  avatarManifestFromCatalog,
  avatarPolicyCacheComponent,
  avatarRegistryIdentityProjection,
  avatarServedIdentityProjection,
  avatarTierAllows,
  diffAvatarIdentityProjections,
  overlayAvatarCatalog,
  projectEffectiveAvatarLayers,
  projectServedAvatarCatalog,
  resolveAvatarLayerColor,
  seedAvatarRegistryRecord,
  type AvatarRegistryRecord,
} from "../src/asset-registry/index.ts";

function item(overrides: Partial<CatalogItem> = {}): CatalogItem {
  return {
    typeName: "hat",
    name: "Hat",
    variants: ["red", "blue"],
    matchBodyColor: false,
    tags: [],
    requiredTags: [],
    path: ["head", "hat"],
    region: "headwear",
    supportedBodyTypes: ["male"],
    forcesShareAlike: false,
    zBands: [100],
    ...overrides,
  };
}

function makeCatalog(items: Record<string, CatalogItem>): Catalog {
  const categories: Catalog["categories"] = {};
  for (const [stem, source] of Object.entries(items)) {
    const category = categories[source.typeName] ?? {
      label: source.typeName,
      group: source.path[0] ?? "other",
      region: source.region,
      stems: [],
      isSubPart: false,
    };
    category.stems.push(stem);
    categories[source.typeName] = category;
  }
  const regions: Catalog["regions"] = {};
  for (const category of Object.values(categories)) {
    (regions[category.region] ??= []).push(category.label);
  }
  return {
    counts: { items: Object.keys(items).length },
    groups: {},
    regions,
    categories,
    items,
    swatches: {},
  };
}

function rowsFor(
  catalog: Catalog,
  overrides: Record<string, Partial<AvatarRegistryRecord>> = {},
): AvatarRegistryRecord[] {
  return avatarManifestFromCatalog(catalog).map((identity) => ({
    ...seedAvatarRegistryRecord(identity, "baseline"),
    ...overrides[identity.manifestKey],
  }));
}

describe("avatar policy authority and request-local overlay", () => {
  it("maps independent DB flags into the corrected GM-superset hierarchy", () => {
    expect(avatarAuthorityTier({ isStaff: false, isGm: false })).toBe("public");
    expect(avatarAuthorityTier({ isStaff: true, isGm: false })).toBe("staff");
    expect(avatarAuthorityTier({ isStaff: false, isGm: true })).toBe("gm");
    expect(avatarAuthorityTier({ isStaff: true, isGm: true })).toBe("gm");
    expect(avatarTierAllows("gm", "staff")).toBe(true);
    expect(avatarTierAllows("staff", "gm")).toBe(false);
  });

  it("fails closed for missing, unhealthy, disabled, above-tier, and source-drift rows", () => {
    const source = makeCatalog({ one: item() });
    const base = rowsFor(source)[0]!;
    expect(overlayAvatarCatalog(source, [], "gm").one!.decision).toEqual({
      selectable: false,
      reason: "registry-missing",
    });
    expect(
      overlayAvatarCatalog(source, [{ ...base, availabilityState: "disabled" }], "gm").one!
        .decision,
    ).toEqual({ selectable: false, reason: "availability-disabled" });
    expect(
      overlayAvatarCatalog(source, [{ ...base, healthStatus: "orphaned" }], "gm").one!.decision,
    ).toEqual({ selectable: false, reason: "health-orphaned" });
    expect(overlayAvatarCatalog(source, [{ ...base, tier: "gm" }], "staff").one!.decision).toEqual({
      selectable: false,
      reason: "tier-gm",
    });
    expect(
      overlayAvatarCatalog(source, [{ ...base, typeName: "forged" }], "gm").one!.decision,
    ).toEqual({ selectable: false, reason: "source-spine-drift" });
  });

  it("projects personalized catalogs without mutating source data or functional tags", () => {
    const source = getCatalog();
    const stem = "hair_afro";
    const originalItem = structuredClone(source.items[stem]!);
    const originalRegions = structuredClone(source.regions);
    const rows = avatarManifestFromCatalog(source).map((identity) =>
      seedAvatarRegistryRecord(identity, "baseline"),
    );
    const index = rows.findIndex((record) => record.manifestKey === stem);
    rows[index] = {
      ...rows[index]!,
      displayName: "Restricted Afro",
      presentationCategory: "accessories",
      tags: ["editable-search-tag"],
      tier: "staff",
    };

    const publicCatalog = projectServedAvatarCatalog(source, rows, "public");
    const staffCatalog = projectServedAvatarCatalog(source, rows, "staff");
    expect(publicCatalog.items[stem]).toMatchObject({
      name: "Restricted Afro",
      region: "accessories",
      presentationTags: ["editable-search-tag"],
      policy: { selectable: false, reason: "tier-staff", reasonLabel: "Staff only" },
    });
    expect(publicCatalog.items[stem]!.tags).toEqual(originalItem.tags);
    expect(staffCatalog.items[stem]!.policy).toEqual({
      selectable: true,
      reason: null,
      reasonLabel: null,
    });
    expect(publicCatalog.regions.accessories).toContain(originalItem.typeName);
    expect(source.items[stem]).toEqual(originalItem);
    expect(source.regions).toEqual(originalRegions);

    // Display/policy overlays cannot alter the closure-free differential projection.
    expect(
      diffAvatarIdentityProjections(
        avatarCatalogIdentityProjection(source),
        avatarServedIdentityProjection(publicCatalog),
      ),
    ).toEqual({ equal: true, missing: [], unexpected: [], changed: [] });
  });
});

describe("reversible effective avatar projection", () => {
  it("uses same-presentation-region preference, then lexical order, and resolves color", () => {
    const source = makeCatalog({
      requested: item({ name: "Requested" }),
      a_other_region: item({ name: "Other", region: "accessories", variants: ["green"] }),
      aa_staff: item({ name: "Staff", variants: ["black"] }),
      b_same_region: item({ name: "Same B", variants: ["blue", "green"] }),
      c_same_region: item({ name: "Same C", variants: ["yellow"] }),
      zero_wrong_body: item({ name: "Wrong body", supportedBodyTypes: ["female"] }),
    });
    const registry = rowsFor(source, {
      requested: { availabilityState: "disabled" },
      aa_staff: { tier: "staff" },
    });
    const stored = Object.freeze({ hat: Object.freeze({ stem: "requested", color: "red" }) });
    const projected = projectEffectiveAvatarLayers({
      catalog: source,
      registryRows: registry,
      authority: "gm",
      storedLayers: stored,
      bodyType: "male",
      skinTint: "amber",
    });
    expect(projected.layers).toEqual({ hat: { stem: "b_same_region", color: "blue" } });
    expect(projected.replacements).toEqual([
      {
        slot: "hat",
        requestedStem: "requested",
        effectiveStem: "b_same_region",
        reason: "availability-disabled",
      },
    ]);
    expect(stored).toEqual({ hat: { stem: "requested", color: "red" } });

    // Re-enable restores the saved selection automatically; no persisted auto-swap occurred.
    const restoredRows = registry.map((record) =>
      record.manifestKey === "requested"
        ? { ...record, availabilityState: "live" as const }
        : record,
    );
    expect(
      projectEffectiveAvatarLayers({
        catalog: source,
        registryRows: restoredRows,
        authority: "public",
        storedLayers: stored,
        bodyType: "male",
        skinTint: "amber",
      }).layers,
    ).toEqual({ hat: { stem: "requested", color: "red" } });
  });

  it("skips predicate-invalid fallbacks and never uses editable discovery tags", () => {
    const source = makeCatalog({
      requested: item(),
      a_needs_cape: item({ variants: ["a"], requiredTags: ["has-cape"] }),
      b_valid: item({ variants: ["b"] }),
    });
    const registry = rowsFor(source, {
      requested: { availabilityState: "retired" },
      a_needs_cape: { tags: ["has-cape"] },
    });
    const projected = projectEffectiveAvatarLayers({
      catalog: source,
      registryRows: registry,
      authority: "gm",
      storedLayers: { hat: { stem: "requested", color: "x" } },
      bodyType: "male",
      skinTint: "amber",
    });
    expect(projected.layers.hat).toEqual({ stem: "b_valid", color: "b" });
  });

  it("gives a muscular body a shirt of another cut only in place of one", () => {
    const shirt = (supportedBodyTypes: string[]) =>
      item({ typeName: "clothes", supportedBodyTypes });
    const source = makeCatalog({
      a_male: shirt(["male"]),
      b_male: shirt(["male"]),
      c_muscular: shirt(["muscular"]),
      d_child: shirt(["child"]),
    });
    const wearing = (stem: string, gone: string[] = []) =>
      projectEffectiveAvatarLayers({
        catalog: source,
        registryRows: rowsFor(
          source,
          Object.fromEntries(gone.map((one) => [one, { availabilityState: "retired" as const }])),
        ),
        authority: "public",
        storedLayers: { clothes: { stem, color: "red" } },
        bodyType: "muscular",
        skinTint: "light",
      }).layers.clothes?.stem;
    expect(wearing("b_male")).toBe("b_male");
    expect(wearing("b_male", ["b_male"])).toBe("a_male");
    // Who wore only what was drawn for them looks as before.
    expect(wearing("c_muscular")).toBe("c_muscular");
    expect(wearing("c_muscular", ["c_muscular"])).toBeUndefined();
    expect(wearing("d_child")).toBe("c_muscular");
  });

  it("lets immutable source provider tags satisfy dependencies, but excludes denied providers", () => {
    const source = makeCatalog({
      trim: item({
        typeName: "aaa_trim",
        name: "Trim",
        requiredTags: ["has-cape"],
      }),
      cape: item({
        typeName: "zzz_provider",
        name: "Cape",
        tags: ["has-cape"],
      }),
    });
    const registry = rowsFor(source, { cape: { tags: [] } });
    const options = {
      catalog: source,
      registryRows: registry,
      authority: "public" as const,
      storedLayers: {
        aaa_trim: { stem: "trim", color: "red" },
        zzz_provider: { stem: "cape", color: "red" },
      },
      bodyType: "male",
      skinTint: "amber",
    };
    expect(projectEffectiveAvatarLayers(options).layers).toEqual({
      aaa_trim: { stem: "trim", color: "red" },
      zzz_provider: { stem: "cape", color: "red" },
    });

    const deniedProvider = registry.map((record) =>
      record.manifestKey === "cape"
        ? { ...record, availabilityState: "disabled" as const, tags: ["has-cape"] }
        : record,
    );
    const deniedProjection = projectEffectiveAvatarLayers({
      ...options,
      registryRows: deniedProvider,
    });
    expect(deniedProjection.layers).toEqual({});
    expect(deniedProjection.dropped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ requestedStem: "cape", reason: "availability-disabled" }),
        expect.objectContaining({ requestedStem: "trim", reason: "predicate-unsatisfied" }),
      ]),
    );
  });

  it("reconsiders an original dependent after its denied provider receives a fallback", () => {
    const source = makeCatalog({
      trim: item({
        typeName: "aaa_trim",
        name: "Trim",
        requiredTags: ["has-cape"],
      }),
      disabled_cape: item({
        typeName: "zzz_provider",
        name: "Disabled cape",
        tags: ["has-cape"],
      }),
      fallback_cape: item({
        typeName: "zzz_provider",
        name: "Fallback cape",
        tags: ["has-cape"],
      }),
    });
    const registry = rowsFor(source, {
      disabled_cape: { availabilityState: "disabled" },
    });

    expect(
      projectEffectiveAvatarLayers({
        catalog: source,
        registryRows: registry,
        authority: "public",
        storedLayers: {
          aaa_trim: { stem: "trim", color: "red" },
          zzz_provider: { stem: "disabled_cape", color: "red" },
        },
        bodyType: "male",
        skinTint: "amber",
      }).layers,
    ).toEqual({
      aaa_trim: { stem: "trim", color: "red" },
      zzz_provider: { stem: "fallback_cape", color: "red" },
    });
  });

  it("locks body-matched colors and mirrors first-variant fallback", () => {
    expect(
      resolveAvatarLayerColor({ matchBodyColor: true, variants: ["ignored"] }, "red", "olive"),
    ).toBe("olive");
    expect(
      resolveAvatarLayerColor(
        { matchBodyColor: false, variants: ["blue", "green"] },
        "red",
        "olive",
      ),
    ).toBe("blue");
  });
});

describe("avatar policy digest", () => {
  it("changes for policy/source/category facts but ignores display/search/additive license metadata", () => {
    const source = makeCatalog({ one: item() });
    const registry = rowsFor(source);
    const base = avatarPolicyCacheComponent(source, registry);
    const metadataOnly = [
      {
        ...registry[0]!,
        displayName: "Renamed",
        tags: ["search"],
        licenseAdditions: [{ kind: "note" as const, value: "metadata" }],
      },
    ];
    expect(avatarPolicyCacheComponent(source, metadataOnly)).toBe(base);
    expect(
      avatarPolicyCacheComponent(source, [
        { ...registry[0]!, presentationCategory: "accessories" },
      ]),
    ).not.toBe(base);
    expect(
      avatarPolicyCacheComponent(source, [{ ...registry[0]!, availabilityState: "disabled" }]),
    ).not.toBe(base);
    expect(
      avatarPolicyCacheComponent(source, [{ ...registry[0]!, sourceTags: ["render-provider"] }]),
    ).not.toBe(base);
    expect(
      avatarPolicyCacheComponent(
        makeCatalog({ one: item({ typeName: "changed-source-slot" }) }),
        registry,
      ),
    ).not.toBe(base);
    expect(
      avatarPolicyCacheComponent(makeCatalog({ one: item({ forcesShareAlike: true }) }), registry),
    ).not.toBe(base);
    expect(
      avatarPolicyCacheComponent(source, [{ ...registry[0]!, licenseShareAlike: true }]),
    ).not.toBe(base);
    expect(avatarEffectiveCacheComponent("appearance-v1", base)).toBe(
      avatarEffectiveCacheComponent("appearance-v1", base),
    );
    expect(avatarEffectiveCacheComponent("appearance-v2", base)).not.toBe(
      avatarEffectiveCacheComponent("appearance-v1", base),
    );
    expect(avatarEffectiveCacheComponent("appearance-v1", base, "staff")).not.toBe(
      avatarEffectiveCacheComponent("appearance-v1", base, "public"),
    );
  });

  it("registry source projection remains stable under editable metadata", () => {
    const source = makeCatalog({ one: item() });
    const registry = rowsFor(source);
    const edited = [{ ...registry[0]!, displayName: "New", tags: ["new"] }];
    expect(
      diffAvatarIdentityProjections(
        avatarRegistryIdentityProjection(registry),
        avatarRegistryIdentityProjection(edited),
      ).equal,
    ).toBe(true);
  });
});
