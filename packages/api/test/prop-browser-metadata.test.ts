import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AUTHORIZED_PROP_BROWSER_INPUT_SCHEMA,
  loadConfiguredPropBrowserMetadata,
  parsePropBrowserMetadata,
  preparationSheetKey,
  preparationSourceRevision,
  producePropBrowserMetadata,
  serializePropBrowserMetadata,
} from "../src/asset-registry/prop-browser-metadata.ts";
import { readPreparedArtBaseline } from "../src/asset-registry/prop-browser-metadata-producer.ts";
import {
  compiledPropPackIdentity,
  projectPropAssetBrowser,
  type PropBrowserRecord,
} from "../src/asset-registry/prop-browser.ts";
import { loadWorldPropManifest } from "../src/asset-registry/prop-manifest.ts";
import {
  parsePreparationQuery,
  safePreparationHref,
} from "../src/asset-registry/prop-preparation.ts";
import type { PropAssetListFilter } from "../src/routes/manager/prop-assets.ts";
import { main as produceMetadataFile } from "../tools/produce-prop-browser-metadata.ts";

const manifest = loadWorldPropManifest(
  new URL("../../wa-maps/generated/prop-asset-manifest.json", import.meta.url),
);
const first = manifest.items[0]!;
const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const roots: string[] = [];
const temporary = () => {
  const root = mkdtempSync(join(tmpdir(), "prop-metadata-"));
  roots.push(root);
  return root;
};
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
  "base64",
);
function prepared(root: string): string {
  const folder = join(root, "selected");
  mkdirSync(folder, { recursive: true });
  for (const [name, skip] of [
    ["chairs", false],
    ["material", true],
  ] as const) {
    writeFileSync(join(folder, `${name}.png`), png);
    writeFileSync(
      join(folder, `${name}.sheet.json`),
      JSON.stringify({
        schemaVersion: "art-sheet@1",
        id: `stable-${name}`,
        picture: hash(png),
        ...(skip ? { skip: true } : {}),
        things: [{ id: "CHAIR" }, { id: "CHAIR_COPY", like: "CHAIR" }],
      }),
    );
  }
  return folder;
}
function scope(directory?: string) {
  return {
    schemaVersion: AUTHORIZED_PROP_BROWSER_INPUT_SCHEMA,
    layerKey: "game:town",
    origins: [
      {
        manifestKey: first.manifestKey,
        sourceDigest: first.sourceDigest,
        originKind: "core",
        collectionKey: "core",
        collectionLabel: "Engine core",
        lineageState: "verified-original",
        sourceRevision: "a".repeat(64),
        originalPacks: [{ id: "original:chairs", label: "Original chairs" }],
      },
    ],
    preparationCollections: directory
      ? [
          {
            id: "collection:chairs",
            label: "Prepared chairs",
            originKind: "custom",
            packs: [{ id: "pack:chairs", label: "Chairs", sourceDirectory: directory }],
          },
        ]
      : [],
  };
}
function produce(directory?: string) {
  return producePropBrowserMetadata(scope(directory), {
    layerKey: "game:town",
    manifest,
    readPreparation: readPreparedArtBaseline,
  });
}
function install(root: string, artifact: ReturnType<typeof produce>): void {
  const folder = join(root, "games/town/props");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "browser-metadata.json"), serializePropBrowserMetadata(artifact));
  writeFileSync(join(folder, "manifest.json"), JSON.stringify(manifest));
}
const filter = (patch: Partial<PropAssetListFilter> = {}): PropAssetListFilter => ({
  q: "",
  view: "groups",
  page: 1,
  pageSize: 60,
  ...patch,
});
function registryRecord(): PropBrowserRecord {
  return {
    aliases: [],
    asset: {
      id: "registry-chair",
      manifestKey: first.manifestKey,
      sourceName: first.sourceAtlas.packName,
      displayName: "Chair",
      presentationCategory: first.presentationCategory,
      tags: [],
      availabilityState: "draft",
      moderationState: "draft",
      tier: "gm",
      source: "compiler",
      healthStatus: "healthy",
      healthReasons: [],
      imagePath: first.imagePath,
      imageUrl: "https://example.com/chair.png",
      className: first.class,
      widthTiles: 1,
      heightTiles: 1,
      currentSourceSpineSha256: first.sourceDigest,
      reviewedSourceSpineSha256: first.sourceDigest,
      version: "v1",
      updatedAt: "2026-01-01",
    },
    policy: {
      assetType: "world_prop",
      displayName: "Chair",
      presentationCategory: first.presentationCategory,
      tags: [],
      licenseShareAlike: first.licenseShareAlike,
      manifestKey: first.manifestKey,
      availabilityState: "draft",
      moderationState: "draft",
      tier: "gm",
      healthStatus: "healthy",
      currentSourceSpineSha256: first.sourceDigest,
      reviewedSourceSpineSha256: first.sourceDigest,
    },
  };
}

describe("authorized production prop browser metadata", () => {
  it("runs the host producer and discovers its real file through the production loader", () => {
    const root = temporary(),
      directory = prepared(root),
      input = join(root, "scope.json");
    writeFileSync(input, JSON.stringify(scope(directory)));
    const output = join(root, "games/town/props/browser-metadata.json");
    const selectedManifest = join(root, "manifest.json");
    writeFileSync(selectedManifest, JSON.stringify(manifest));
    produceMetadataFile([
      "--game",
      "town",
      "--input",
      input,
      "--manifest",
      selectedManifest,
      "--output",
      output,
    ]);
    const loaded = loadConfiguredPropBrowserMetadata({ game: "town", manifest, root });
    expect(loaded.diagnostics).toEqual([]);
    expect(loaded.metadata.authorizedOrigins!.has(first.manifestKey)).toBe(true);
    expect(
      loaded.metadata.availableCollections!.find((entry) => entry.id === "collection:chairs")!
        .recordCount,
    ).toBe(0);
    expect(readFileSync(output, "utf8")).not.toContain(directory);
  });
  it("reads every selected baseline pair including skipped sheets without exposing names or paths", () => {
    const root = temporary(),
      directory = prepared(root);
    const baseline = readPreparedArtBaseline(directory);
    expect(baseline.sources).toHaveLength(2);
    expect(baseline.preparedCount).toBe(2);
    expect(baseline.sources.map((source) => source.key)).toContain(
      preparationSheetKey("stable-material"),
    );
    const artifact = produce(directory),
      serialized = serializePropBrowserMetadata(artifact);
    expect(serialized).not.toContain(directory);
    expect(serialized).not.toContain("stable-material");
    expect(serialized).not.toContain("sourceDirectory");
    expect(artifact.preparationCollections[0]!.packs[0]!.sourceRevision).toBe(
      preparationSourceRevision(baseline.sources),
    );
  });
  it("loads the configured file and drives real facets, current pack identity and unchanged policy", () => {
    const root = temporary();
    install(root, produce(prepared(root)));
    const loaded = loadConfiguredPropBrowserMetadata({ game: "town", manifest, root });
    expect(loaded.diagnostics).toEqual([]);
    const projection = projectPropAssetBrowser(
      [registryRecord()],
      manifest,
      filter({ pack: "original:chairs" }),
      loaded.metadata,
    );
    expect(projection.items.map((item) => item.id)).toEqual(["registry-chair"]);
    expect(projection.browser.facets.packs).toContainEqual({
      id: "original:chairs",
      label: "Verified original: Original chairs",
      count: 1,
    });
    const asset = projection.items[0]!;
    expect(asset.origin!.pack).toEqual(
      compiledPropPackIdentity("core", first.sourceAtlas.packName),
    );
    const legacy = projectPropAssetBrowser([registryRecord()], manifest, filter(), {
      availableCollections: [],
    }).items[0]!;
    expect(asset.origin!.pack.id).toBe(legacy.origin!.pack.id);
    expect(asset.effectiveUse).toEqual(legacy.effectiveUse);
    expect(asset.effectiveUse!.player.allowed).toBe(false);
    expect(asset.effectiveUse!.authoring.allowed).toBe(true);
    const available = projectPropAssetBrowser(
      [],
      manifest,
      filter({
        origin: "custom",
        collection: "collection:chairs",
        pack: "pack:chairs",
        inclusion: "available",
      }),
      loaded.metadata,
    );
    expect(available.items).toEqual([]);
    expect(available.browser.collections).toHaveLength(1);
    expect(available.browser.collections[0]!.recordCount).toBe(0);
    const href = available.browser.collections[0]!.preparationHref!;
    expect(safePreparationHref(href)).toBe(href);
    const context = loaded.preparations.resolve(
      Object.fromEntries(new URL(href, "https://example.com").searchParams),
    );
    expect(context.ok).toBe(true);
    if (context.ok) expect(context.context.packs[0]!.sources).toHaveLength(2);
  });
  it("keeps maximum-length collection keys coherent across origins, facets and preparation", () => {
    const root = temporary(),
      artifact = produce(prepared(root));
    const includedCollection = "c".repeat(128),
      preparedCollection = "p".repeat(128);
    artifact.origins[0]!.collectionKey = includedCollection;
    artifact.preparationCollections[0]!.id = preparedCollection;
    install(root, artifact);
    const loaded = loadConfiguredPropBrowserMetadata({ game: "town", manifest, root });
    expect(loaded.diagnostics).toEqual([]);
    const projected = projectPropAssetBrowser(
      [registryRecord()],
      manifest,
      filter(),
      loaded.metadata,
    );
    const asset = projected.items[0]!;
    expect(asset.origin!.collection.id).toBe(includedCollection);
    const compiled = asset.origin!.pack.id;
    expect(compiled).toMatch(/^compiled:[0-9a-f]{64}$/u);
    expect(compiled).toBe(
      compiledPropPackIdentity(includedCollection, first.sourceAtlas.packName).id,
    );
    expect(compiled).not.toBe(
      compiledPropPackIdentity("d".repeat(128), first.sourceAtlas.packName).id,
    );
    expect(projected.browser.facets.packs).toContainEqual({
      id: compiled,
      label: asset.origin!.pack.label,
      count: 1,
    });
    expect(
      projectPropAssetBrowser(
        [registryRecord()],
        manifest,
        filter({ collection: includedCollection, pack: compiled }),
        loaded.metadata,
      ).items.map((item) => item.id),
    ).toEqual(["registry-chair"]);
    const preparation = projected.browser.collections.find(
      (entry) => entry.id === preparedCollection,
    )!;
    expect(preparation.recordCount).toBe(0);
    expect(safePreparationHref(preparation.preparationHref!)).toBe(preparation.preparationHref);
    expect(
      loaded.preparations.resolve(
        Object.fromEntries(
          new URL(preparation.preparationHref!, "https://example.com").searchParams,
        ),
      ).ok,
    ).toBe(true);
  });
  it("never confirms whole original packs from partial derived or candidate lineage", () => {
    for (const lineageState of [
      "derived-verified",
      "candidate",
      "recorded-source-definition",
      "unknown",
    ]) {
      const input = scope();
      input.origins[0]!.lineageState = lineageState;
      expect(() =>
        producePropBrowserMetadata(input, {
          layerKey: "game:town",
          manifest,
          readPreparation: readPreparedArtBaseline,
        }),
      ).toThrow("Invalid authorized");
      input.origins[0]!.originalPacks = [];
      expect(
        producePropBrowserMetadata(input, {
          layerKey: "game:town",
          manifest,
          readPreparation: readPreparedArtBaseline,
        }).origins[0]!.originalPacks,
      ).toEqual([]);
    }
  });
  it("rejects private fields, source paths, duplicate identities and unbound origin rows", () => {
    const artifact = produce();
    for (const patch of [
      { privatePath: "/source/chairs.png" },
      { collectionLabel: "/source/chairs" },
      { sourceDigest: "b".repeat(64) },
    ]) {
      const input = scope();
      Object.assign(input.origins[0]!, patch);
      expect(() =>
        producePropBrowserMetadata(input, {
          layerKey: "game:town",
          manifest,
          readPreparation: readPreparedArtBaseline,
        }),
      ).toThrow("Invalid authorized");
    }
    expect(() =>
      parsePropBrowserMetadata({
        ...artifact,
        origins: [...artifact.origins, ...artifact.origins],
      }),
    ).toThrow("Invalid authorized");
    expect(() =>
      parsePropBrowserMetadata({
        ...artifact,
        origins: artifact.origins.map((entry) => ({
          ...entry,
          componentOriginalPacks: entry.originalPacks,
        })),
      }),
    ).toThrow("Invalid authorized");
  });
  it("ignores missing, wrong-layer and stale files with generic diagnostics", () => {
    const root = temporary();
    const load = () => loadConfiguredPropBrowserMetadata({ game: "town", manifest, root });
    expect(load().diagnostics).toEqual(["missing"]);
    install(root, { ...produce(), layerKey: "game:other" });
    expect(load().diagnostics).toEqual(["wrong-layer"]);
    const stale = produce();
    stale.origins[0]!.sourceDigest = "b".repeat(64);
    install(root, stale);
    expect(load().diagnostics).toEqual(["stale"]);
    expect(load().metadata.authorizedOrigins!.size).toBe(0);
  });
  it("does not discover unconfigured folders or follow metadata symlinks", () => {
    const root = temporary();
    install(root, produce());
    expect(
      loadConfiguredPropBrowserMetadata({ game: "other", manifest, root }).metadata
        .authorizedOrigins!.size,
    ).toBe(0);
    const artifact = join(root, "games/town/props/browser-metadata.json");
    const saved = readFileSync(artifact);
    rmSync(artifact);
    const outside = join(root, "outside.json");
    writeFileSync(outside, saved);
    symlinkSync(outside, artifact);
    const result = loadConfiguredPropBrowserMetadata({ game: "town", manifest, root });
    expect(result.diagnostics).toEqual(["invalid"]);
    expect(result.metadata.authorizedOrigins!.size).toBe(0);
  });
  it("resolves only canonical authorized selectors and rejects stale revisions or query labels", () => {
    const root = temporary();
    install(root, produce(prepared(root)));
    const result = loadConfiguredPropBrowserMetadata({ game: "town", manifest, root });
    const summary = result.metadata.availableCollections!.find(
      (entry) => entry.id === "collection:chairs",
    )!;
    const query = Object.fromEntries(
      new URL(summary.preparationHref!, "https://example.com").searchParams,
    );
    expect(result.preparations.resolve(query).ok).toBe(true);
    expect(result.preparations.resolve({ ...query, revision: "b".repeat(64) })).toMatchObject({
      ok: false,
      statusCode: 409,
    });
    expect(result.preparations.resolve({ ...query, pack: "pack:other" })).toMatchObject({
      ok: false,
      statusCode: 404,
    });
    for (const change of [
      { label: "Other" },
      { collection: [query.collection, query.collection] },
      { path: "source" },
      { revision: "ABC" },
    ])
      expect(result.preparations.resolve({ ...query, ...change })).toMatchObject({
        ok: false,
        statusCode: 400,
      });
    expect(parsePreparationQuery({ ...query, collection: "/other" })).toBeUndefined();
    for (const href of [
      summary.preparationHref! + "&pack=pack%3Aother",
      summary.preparationHref! + "#private",
      "//example.com" + summary.preparationHref,
      summary.preparationHref!.replace("collection=", "collection=%2F"),
    ])
      expect(safePreparationHref(href)).toBeUndefined();
  });
  it("binds raw definitions and images while preserving the original baseline after edits", () => {
    const directory = prepared(temporary()),
      before = readPreparedArtBaseline(directory);
    const originalBytes = readFileSync(join(directory, "chairs.sheet.json"));
    expect(
      before.sources.find((entry) => entry.key === preparationSheetKey("stable-chairs"))!
        .definitionSha256,
    ).toBe(hash(originalBytes));
    writeFileSync(join(directory, "chairs.sheet.json"), originalBytes.toString() + "\n");
    expect(preparationSourceRevision(readPreparedArtBaseline(directory).sources)).not.toBe(
      preparationSourceRevision(before.sources),
    );
    expect(
      before.sources.find((entry) => entry.key === preparationSheetKey("stable-chairs"))!
        .definitionSha256,
    ).toBe(hash(originalBytes));
    writeFileSync(join(directory, "chairs.png"), Buffer.concat([png, Buffer.from("changed")]));
    expect(() => readPreparedArtBaseline(directory)).toThrow("Invalid authorized");
  });
  it("uses the same 2MiB budget for producer output and consumer parsing", () => {
    const input = scope();
    input.origins = Array.from({ length: 20_000 }, (_, index) => ({
      ...input.origins[0]!,
      manifestKey: `mt:chairs:CHAIR_${index}`,
    }));
    const many = {
      ...manifest,
      items: input.origins.map((entry) => ({ ...first, manifestKey: entry.manifestKey })),
      itemCount: input.origins.length,
    };
    expect(() =>
      producePropBrowserMetadata(input, {
        layerKey: "game:town",
        manifest: many,
        readPreparation: readPreparedArtBaseline,
      }),
    ).toThrow("Invalid authorized");
    expect(() => parsePropBrowserMetadata({ ...produce(), origins: input.origins })).toThrow(
      "Invalid authorized",
    );
  });
  it("applies no rows or collections when a later derived pack label is invalid", () => {
    expect(manifest.items.length).toBeGreaterThan(1);
    const root = temporary(),
      artifact = produce(prepared(root));
    const second = manifest.items[1]!;
    artifact.origins.push({
      ...artifact.origins[0]!,
      manifestKey: second.manifestKey,
      sourceDigest: second.sourceDigest,
    });
    install(root, artifact);
    const bad = {
      ...manifest,
      items: manifest.items.map((item, index) =>
        index === 1
          ? { ...item, sourceAtlas: { ...item.sourceAtlas, packName: "folder/private-source" } }
          : item,
      ),
    };
    const result = loadConfiguredPropBrowserMetadata({ game: "town", manifest: bad, root });
    expect(result.diagnostics).toEqual(["invalid"]);
    expect(result.metadata.authorizedOrigins!.size).toBe(0);
    expect(
      result.metadata.availableCollections!.some((entry) => entry.id === "collection:chairs"),
    ).toBe(false);
  });
});
