import { describe, expect, it } from "vitest";
import {
  projectPropAssetBrowser,
  projectPropAssetRecord,
  type PropBrowserRecord,
} from "../src/asset-registry/prop-browser.ts";
import {
  loadWorldPropManifest,
  type WorldPropManifest,
  type WorldPropManifestItem,
} from "../src/asset-registry/prop-manifest.ts";
import type {
  PropAssetCollectionSummary,
  PropAssetListFilter,
  PropAssetOrigin,
} from "../src/routes/manager/prop-assets.ts";
import type { PropGroup } from "@manytowns/wa-maps/src/prop-groups.ts";

const template = loadWorldPropManifest(
  new URL("../../wa-maps/generated/prop-asset-manifest.json", import.meta.url),
).items[0]!;
const item = (
  name: string,
  displayName: string,
  patch: Partial<WorldPropManifestItem> = {},
): WorldPropManifestItem => ({
  ...template,
  prefabName: name,
  manifestKey: `mt:chairs:${name}`,
  namespace: "chairs",
  displayName,
  sourceAtlas: { ...template.sourceAtlas, path: "assets/chairs.png", packName: "props-chairs" },
  imagePath: `props/chairs/${name}.png`,
  ...patch,
});
const blue = item("FIXTURE_CHAIR_BLUE_FRONT", "Blue chair");
const blueBack = item("FIXTURE_CHAIR_BLUE_BACK", "Blue chair facing away");
const green = item("FIXTURE_CHAIR_GREEN_FRONT", "Green chair");
const alias = item("FIXTURE_CHAIR_COPY", "Chair copy");
const stone = item("FIXTURE_STONE", "Stone");
const manifest: WorldPropManifest = {
  schemaVersion: "asset-manifest@1",
  assetType: "world_prop",
  collectionName: "World Props",
  sourceDigest: "a".repeat(64),
  items: [blue, blueBack, green, alias, stone],
  itemCount: 5,
};

function record(
  source: WorldPropManifestItem,
  patch: Partial<PropBrowserRecord["asset"]> = {},
): PropBrowserRecord {
  const asset: PropBrowserRecord["asset"] = {
    id: `registry-${source.prefabName}`,
    manifestKey: source.manifestKey,
    sourceName: source.sourceAtlas.packName,
    displayName: source.displayName,
    presentationCategory: "mt-seats",
    tags: ["wood"],
    availabilityState: "live",
    moderationState: "live",
    tier: "public",
    source: "compiler",
    healthStatus: "healthy",
    healthReasons: [],
    imagePath: source.imagePath,
    imageUrl: `https://maps.example.com/${source.imagePath}`,
    className: "prop",
    widthTiles: 1,
    heightTiles: 1,
    currentSourceSpineSha256: source.sourceDigest,
    reviewedSourceSpineSha256: source.sourceDigest,
    version: "1",
    updatedAt: "2026-01-01T00:00:00Z",
    ...patch,
  };
  return {
    asset,
    aliases: [],
    policy: { ...asset, assetType: "world_prop", licenseShareAlike: source.licenseShareAlike },
  };
}

const records = () => manifest.items.map((source) => record(source));
const filter = (patch: Partial<PropAssetListFilter> = {}): PropAssetListFilter => ({
  q: "",
  page: 1,
  pageSize: 60,
  ...patch,
});
const groupOf = (source: WorldPropManifestItem): PropGroup | undefined => {
  if (!source.prefabName.startsWith("FIXTURE_CHAIR")) return undefined;
  return {
    name: "Chair",
    engine: true,
    kind: "Seats",
    look: source === green ? "Green" : "Blue",
    facing: source === blueBack ? "back" : "front",
    ...(source === alias ? { like: blue.prefabName } : {}),
  };
};
const project = (rows = records(), query = filter()) =>
  projectPropAssetBrowser(rows, manifest, query, { groupOf, availableCollections: [] });

describe("deployment prop browser projection", () => {
  it("shares record enrichment with detail without inventing a one-variant family", () => {
    const selected = record(alias);
    const detail = projectPropAssetRecord(selected, manifest, {
      groupOf,
      get availableCollections(): never {
        throw new Error("Detail must not read preparation inventory");
      },
    });
    const full = project(records(), filter({ selectedId: selected.asset.id }));
    expect(detail).toEqual(full.items.find((asset) => asset.id === selected.asset.id));
    expect(detail).toMatchObject({
      id: selected.asset.id,
      manifestKey: alias.manifestKey,
      group: { aliasOf: blue.manifestKey },
    });
    expect(detail).not.toHaveProperty("browser");
    expect(detail.group).not.toHaveProperty("variantCount");
    expect(full.browser.cards.find((card) => card.name === "Chair")).toMatchObject({
      variantCount: 3,
      recordCount: 4,
      selectedId: selected.asset.id,
    });
    expect(
      projectPropAssetRecord(record(green, { displayName: "Custom seat" }), manifest, { groupOf })
        .group,
    ).toBeNull();
  });

  it("preserves distinct non-alias ids when unrelated packs share look and facing labels", () => {
    const other = item("FIXTURE_CHAIR_OTHER", "Other blue chair", {
      manifestKey: "mt:other:FIXTURE_CHAIR_OTHER",
      namespace: "other",
      sourceAtlas: { ...blue.sourceAtlas, packName: "props-other-chairs" },
    });
    const source = { ...manifest, items: [...manifest.items, other], itemCount: 6 };
    const rows = [...records(), record(other)];
    const result = projectPropAssetBrowser(rows, source, filter(), {
      groupOf,
      availableCollections: [],
    });
    const chair = result.browser.cards.find((card) => card.name === "Chair")!;
    expect(chair.variants.map((asset) => asset.id)).toContain(`registry-${blue.prefabName}`);
    expect(chair.variants.map((asset) => asset.id)).toContain(`registry-${other.prefabName}`);
    expect(chair.variantCount).toBe(4);
    const selected = projectPropAssetBrowser(
      rows,
      source,
      filter({ selectedId: `registry-${alias.prefabName}` }),
      { groupOf, availableCollections: [] },
    ).browser.cards.find((card) => card.name === "Chair")!;
    expect(selected.variants.map((asset) => asset.id)).toContain(`registry-${alias.prefabName}`);
    expect(selected.variants.map((asset) => asset.id)).toContain(`registry-${other.prefabName}`);
    expect(selected.variants.map((asset) => asset.id)).not.toContain(`registry-${blue.prefabName}`);
  });

  it("summarizes mixed source states independently of display order", () => {
    const mixed = [
      record(blue, { healthStatus: "invalid" }),
      record(blueBack, { healthStatus: "pending" }),
      record(green),
    ];
    const first = project(mixed).browser.collections[0]!;
    expect(first.inclusion).toMatchObject({
      state: "blocked",
      included: true,
      preparation: "review",
    });
    expect(first.inclusionCounts).toEqual({ included: 3, awaitingReview: 1, blocked: 1 });
    const changedOrder = mixed.map((entry, index) => ({
      ...entry,
      asset: { ...entry.asset, displayName: ["Z blocked", "A review", "B included"][index]! },
    }));
    const second = project(changedOrder).browser.collections[0]!;
    expect(second.inclusion).toEqual(first.inclusion);
    expect(second.inclusionCounts).toEqual(first.inclusionCounts);
  });

  it("searches visible facing labels as well as names", () => {
    const result = project(records(), filter({ q: "Chair Away" }));
    expect(result.items.map((asset) => asset.manifestKey)).toEqual([blueBack.manifestKey]);
    expect(
      project(records(), filter({ q: "Chair back" })).items.map((asset) => asset.manifestKey),
    ).toEqual([blueBack.manifestKey]);
  });

  it("does not claim an unclassified included atlas comes from the engine", () => {
    const unknown = item("FIXTURE_UNKNOWN", "Unclassified chair", {
      sourceAtlas: { ...blue.sourceAtlas, path: "other/source.png" },
    });
    const source = { ...manifest, items: [blue, unknown], itemCount: 2 };
    const result = projectPropAssetBrowser([record(blue), record(unknown)], source, filter(), {
      availableCollections: [],
    });
    expect(
      result.items.find((asset) => asset.manifestKey === unknown.manifestKey)!.origin,
    ).toMatchObject({ id: "unknown", kind: "unknown", label: "Unknown origin" });
    expect(result.items.find((asset) => asset.manifestKey === blue.manifestKey)!.origin.kind).toBe(
      "core",
    );
  });

  it("pages whole groups separately from the retained record table", () => {
    const first = project(records(), filter({ pageSize: 1 }));
    expect(first.items).toHaveLength(1);
    expect(first.total).toBe(5);
    expect(first.browser.pagination).toEqual({
      unit: "groups",
      page: 1,
      pageSize: 1,
      total: 2,
      totalPages: 2,
    });
    expect(first.browser.cards[0]).toMatchObject({
      name: "Chair",
      variantCount: 3,
      recordCount: 4,
    });
    expect(first.browser.cards[0]!.variants.map((variant) => variant.id)).not.toContain(
      `registry-${alias.prefabName}`,
    );
    const last = project(records(), filter({ pageSize: 1, page: 99 }));
    expect(last.page).toBe(5);
    expect(last.browser.pagination.page).toBe(2);
    expect(last.browser.cards[0]!.name).toBe("Stone");
  });

  it("retains an explicitly selected alias's exact row, manifest key and picture", () => {
    const selected = `registry-${alias.prefabName}`;
    const result = project(records(), filter({ selectedId: selected }));
    const chair = result.browser.cards.find((card) => card.name === "Chair")!;
    expect(chair.selectedId).toBe(selected);
    expect(chair.variants.find((variant) => variant.id === selected)).toMatchObject({
      manifestKey: alias.manifestKey,
      imagePath: alias.imagePath,
      group: { aliasOf: blue.manifestKey },
    });
    expect(chair.variants.some((variant) => variant.id === `registry-${blue.prefabName}`)).toBe(
      false,
    );
    expect(chair.variantCount).toBe(3);
    expect(result.browser.selectedId).toBe(selected);
    expect(result.items).toHaveLength(5);
  });

  it("keeps a staff-renamed grouped prop standalone, with current name and tags", () => {
    const rows = records();
    rows[0] = record(blue, { displayName: "The cook's chair", tags: ["favorite"] });
    rows[0]!.aliases = ["Old chair"];
    const result = project(rows, filter({ q: "cook favorite", collection: "core" }));
    expect(result.browser.cards).toHaveLength(1);
    expect(result.browser.cards[0]).toMatchObject({
      kind: "standalone",
      name: "The cook's chair",
      selectedId: rows[0]!.asset.id,
    });
    expect(result.browser.cards[0]!.variants[0]).toMatchObject({ group: null, tags: ["favorite"] });
    expect(project(rows, filter({ q: "old chair" })).items.map((asset) => asset.id)).toContain(
      rows[0]!.asset.id,
    );
  });

  it("keeps an alias-only search honest while retaining that record for administration", () => {
    const result = project(records(), filter({ q: "copy" }));
    expect(result.total).toBe(1);
    expect(result.items[0]!.manifestKey).toBe(alias.manifestKey);
    expect(result.browser.cards).toEqual([]);
    expect(result.browser.recordCount).toBe(1);
    expect(result.browser.groupCount).toBe(0);
  });

  it("combines real origin, collection, pack and existing record filters", () => {
    const themed = item("FIXTURE_CUP", "Cup", {
      sourceAtlas: {
        ...template.sourceAtlas,
        path: "themes/offices/assets/cups.png",
        packName: "props-cups",
      },
    });
    const source = { ...manifest, items: [...manifest.items, themed], itemCount: 6 };
    const rows = [...records(), record(themed, { tier: "staff", tags: ["tea"] })];
    const result = projectPropAssetBrowser(
      rows,
      source,
      filter({
        origin: "theme",
        collection: "theme:offices",
        pack: "theme:offices:props-cups",
        q: "cup tea",
        tier: "staff",
        status: "live",
      }),
      { availableCollections: [] },
    );
    expect(result.items.map((asset) => asset.manifestKey)).toEqual([themed.manifestKey]);
    expect(result.browser.facets.origins).toEqual([{ id: "theme", label: "Theme", count: 1 }]);
    expect(
      projectPropAssetBrowser(rows, source, filter({ collection: "core", origin: "theme" }), {
        availableCollections: [],
      }).total,
    ).toBe(0);
  });

  it("uses existing runtime reason codes for every audience while preserving staff authoring", () => {
    const draft = record(blue, { availabilityState: "draft", moderationState: "draft" });
    const result = project([draft]);
    const prop = result.items[0]!;
    expect(prop.inclusion).toMatchObject({ state: "included", included: true });
    for (const role of ["player", "staff", "gm"] as const)
      expect(prop.effectiveUse[role]).toMatchObject({
        allowed: false,
        reason: "availability-draft",
      });
    expect(prop.effectiveUse.authoring).toMatchObject({ allowed: true, reason: null });
    expect(prop.effectiveUse.authoring.explanation).toContain(
      "runtime placement has separate checks",
    );
    const gmOnly = project([record(blue, { tier: "gm" })]).items[0]!;
    expect(gmOnly.effectiveUse.player).toMatchObject({ allowed: false, reason: "tier-gm" });
    expect(gmOnly.effectiveUse.staff).toMatchObject({ allowed: false, reason: "tier-gm" });
    expect(gmOnly.effectiveUse.gm).toMatchObject({ allowed: true, reason: null });
  });

  it("keeps physical inclusion independent of review and disabled availability", () => {
    const pending = record(blue, {
      healthStatus: "pending",
      reviewedSourceSpineSha256: "b".repeat(64),
    });
    const reviewed = project([pending], filter({ inclusion: "included" }));
    expect(reviewed.total).toBe(1);
    expect(reviewed.items[0]!.inclusion).toMatchObject({
      state: "awaiting-review",
      included: true,
    });
    expect(reviewed.items[0]!.effectiveUse.player).toMatchObject({
      allowed: false,
      reason: "source-spine-unreviewed",
    });
    expect(project([pending], filter({ inclusion: "awaiting-review" })).total).toBe(1);
    const disabled = project([record(blue, { availabilityState: "disabled" })]).items[0]!;
    expect(disabled.inclusion.state).toBe("included");
    expect(disabled.effectiveUse.authoring).toMatchObject({
      allowed: false,
      reason: "availability-disabled",
    });
  });

  it("does not make an orphan or invalid source available to place", () => {
    const orphan = record(item("FIXTURE_MISSING", "Missing chair"));
    const result = project([orphan], filter({ inclusion: "blocked" }));
    expect(result.items[0]).toMatchObject({
      inclusion: { state: "blocked", included: false },
      effectiveUse: {
        player: { allowed: false, reason: "manifest-missing" },
        authoring: { allowed: false, reason: "manifest-missing" },
      },
    });
    expect(project([record(blue, { healthStatus: "invalid" })]).items[0]!.inclusion).toMatchObject({
      state: "blocked",
      included: true,
    });
  });

  it("shows authorized preparation collections without inventing runtime rows", () => {
    const available: PropAssetCollectionSummary = {
      id: "theme:garden",
      label: "Garden",
      origin: { id: "theme", label: "Theme" },
      recordCount: 999,
      preparedCount: 14,
      packCount: 2,
      preparationHref: "/manager/assets/add",
      inclusion: {
        state: "available",
        included: false,
        preparation: "configure-build",
        explanation: "Configure and build before use.",
      },
    };
    const result = projectPropAssetBrowser(
      [],
      manifest,
      filter({ inclusion: "available", origin: "theme" }),
      { availableCollections: [available] },
    );
    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.browser.cards).toEqual([]);
    expect(result.browser.collections).toEqual([{ ...available, recordCount: 0 }]);
    expect(result.browser.facets.inclusion).toContainEqual({
      id: "available",
      label: "Available",
      count: 0,
    });
    expect(
      projectPropAssetBrowser([], manifest, filter({ inclusion: "available", status: "live" }), {
        availableCollections: [available],
      }).browser.collections,
    ).toEqual([]);
  });

  it("projects prepared pack identities from the shipped public theme manifests", () => {
    const available = projectPropAssetBrowser([], manifest, filter({ inclusion: "available" }));
    const collection = available.browser.collections.find((entry) => entry.preparedPacks?.length)!;
    expect(collection).toBeDefined();
    expect(collection.recordCount).toBe(0);
    expect(collection.preparedCount).toBe(
      collection.preparedPacks!.reduce((total, pack) => total + pack.preparedCount, 0),
    );
    const pack = collection.preparedPacks![0]!;
    const selected = projectPropAssetBrowser(
      [],
      manifest,
      filter({
        inclusion: "available",
        origin: collection.origin.id,
        collection: collection.id,
        pack: pack.id,
      }),
    );
    expect(selected.items).toEqual([]);
    expect(selected.browser.collections).toEqual([
      { ...collection, packCount: 1, preparedCount: pack.preparedCount, preparedPacks: [pack] },
    ]);
    expect(selected.browser.facets.packs).toContainEqual({
      id: pack.id,
      label: pack.label,
      count: 0,
    });
  });

  it("combines authorized preparation origin, collection, pack and search filters", () => {
    const available: PropAssetCollectionSummary = {
      id: "theme:garden",
      label: "Garden",
      origin: { id: "theme", label: "Theme" },
      recordCount: 0,
      preparedCount: 14,
      packCount: 2,
      preparedPacks: [
        { id: "theme:garden:seats", label: "Seats", preparedCount: 8 },
        { id: "theme:garden:pots", label: "Pots", preparedCount: 6 },
      ],
      preparationHref: "/manager/assets/add",
      inclusion: {
        state: "available",
        included: false,
        preparation: "configure-build",
        explanation: "Configure and build before use.",
      },
    };
    const query = filter({
      inclusion: "available",
      origin: "theme",
      collection: "theme:garden",
      pack: "theme:garden:seats",
      q: "garden seats",
    });
    const run = (patch: Partial<PropAssetListFilter> = {}) =>
      projectPropAssetBrowser(
        [],
        manifest,
        { ...query, ...patch },
        {
          availableCollections: [available],
        },
      );
    const result = run();
    expect(result.items).toEqual([]);
    expect(result.browser.cards).toEqual([]);
    expect(result.browser.recordCount).toBe(0);
    expect(result.browser.collections).toEqual([
      {
        ...available,
        packCount: 1,
        preparedCount: 8,
        preparedPacks: [available.preparedPacks![0]],
      },
    ]);
    expect(result.browser.facets.packs).toEqual([
      { id: "theme:garden:seats", label: "Seats", count: 0 },
    ]);
    expect(run({ q: "garden" }).browser.facets.packs).toEqual([
      { id: "theme:garden:pots", label: "Pots", count: 0 },
      { id: "theme:garden:seats", label: "Seats", count: 0 },
    ]);
    expect(run({ pack: "theme:garden:missing" }).browser.collections).toEqual([]);
    expect(run({ q: "pots" }).browser.collections).toEqual([]);
    expect(run({ origin: "core" }).browser.collections).toEqual([]);
    expect(run({ collection: "theme:other" }).browser.collections).toEqual([]);
  });

  it("uses only whitelisted origin labels for included manifest identities", () => {
    const approved: PropAssetOrigin & { privatePath?: string } = {
      id: "setting",
      kind: "setting",
      label: "Setting",
      collection: { id: "setting:town", label: "Town props" },
      pack: { id: "setting:town:seats", label: "Seats" },
      privatePath: "/private/source-library/paid.png",
    };
    const origins = new Map([
      [blue.manifestKey, approved],
      ["not-in-manifest", { ...approved, label: "Invisible private source" }],
    ]);
    const result = projectPropAssetBrowser([record(blue)], manifest, filter(), {
      availableCollections: [],
      authorizedOrigins: origins,
    });
    expect(result.items[0]!.origin).toEqual({
      id: "setting",
      kind: "setting",
      label: "Setting",
      collection: approved.collection,
      pack: approved.pack,
    });
    expect(JSON.stringify(result)).not.toContain("privatePath");
    expect(JSON.stringify(result)).not.toContain("/private/");
    expect(JSON.stringify(result)).not.toContain("Invisible private source");
    expect(result.browser.scope.kind).toBe("deployment-database");
  });

  it("drops private preparation fields and non-intake destinations", () => {
    const collection = {
      id: "theme:garden",
      label: "Garden",
      origin: { id: "theme", label: "Theme" },
      recordCount: 90,
      preparedCount: 14,
      packCount: 2,
      privatePath: "/private/source.png",
      preparedPacks: [
        {
          id: "theme:garden:seats",
          label: "Seats",
          preparedCount: 8,
          privatePath: "/private/pack.png",
        },
        { id: "/private/invalid", label: "Invalid", preparedCount: 6 },
      ],
      preparationHref: "https://example.com/outside",
      inclusion: {
        state: "available" as const,
        included: false,
        preparation: "configure-build" as const,
        explanation: "Configure and build before use.",
        privateSheet: "/private/sheet.png",
      },
    };
    const result = projectPropAssetBrowser([], manifest, filter(), {
      availableCollections: [collection],
    });
    expect(result.browser.collections[0]).not.toHaveProperty("privatePath");
    expect(result.browser.collections[0]!.inclusion).not.toHaveProperty("privateSheet");
    expect(result.browser.collections[0]).not.toHaveProperty("preparationHref");
    expect(result.browser.collections[0]!.recordCount).toBe(0);
    expect(result.browser.collections[0]!.preparedPacks).toEqual([
      { id: "theme:garden:seats", label: "Seats", preparedCount: 8 },
    ]);
    expect(result.browser.collections[0]!.packCount).toBe(1);
    expect(result.browser.collections[0]!.preparedCount).toBe(8);
    expect(JSON.stringify(result)).not.toContain("/private/");
  });
});
