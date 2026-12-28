import { describe, expect, it } from "vitest";
import {
  MAX_SERVED_PROP_CATALOG_BYTES,
  compareServedWorldPropCatalog,
  parseServedWorldPropCatalog,
  readBoundedServedCatalogJson,
  type ServedWorldPropCatalog,
} from "../src/asset-registry/served-prop-catalog.ts";
import type { WorldPropManifest } from "../src/asset-registry/prop-manifest.ts";

const manifest: WorldPropManifest = {
  schemaVersion: "asset-manifest@1",
  assetType: "world_prop",
  collectionName: "World Props",
  itemCount: 1,
  sourceDigest: "a".repeat(64),
  items: [
    {
      manifestKey: "mt:test:CRATE",
      sourceDigest: "b".repeat(64),
      prefabName: "CRATE",
      namespace: "test",
      displayName: "Crate",
      presentationCategory: "mt-containers",
      tags: ["mt-containers"],
      imagePath: "props/test/CRATE.png",
      class: "prop",
      sourceAtlas: {
        path: "assets/test.png",
        packName: "test",
        tileSize: 32,
        columns: 1,
        rows: 1,
      },
      geometry: {
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        footprintRows: 1,
        overheadRows: 0,
        footprint: { x: 0, width: 1 },
      },
      collisionGrid: [[1]],
      electedLicense: "CC-BY-SA-4.0",
      licenseShareAlike: true,
    },
  ],
};

function catalog(): ServedWorldPropCatalog {
  return {
    collectionName: "World Props",
    tags: [],
    version: "1",
    collection: [
      {
        id: "mt:test:CRATE",
        name: "Crate",
        tags: ["mt-containers"],
        imagePath: "props/test/CRATE.png",
        direction: "Down",
        color: "default",
        collisionGrid: [[1]],
      },
    ],
  };
}

describe("served world-prop catalog reconciliation", () => {
  it("strictly parses and recognizes the exact compiler projection", () => {
    const parsed = parseServedWorldPropCatalog(catalog());
    expect(parsed).toEqual({ ok: true, catalog: catalog() });
    if (!parsed.ok) throw new Error("expected catalog to parse");
    expect(compareServedWorldPropCatalog(manifest, parsed.catalog)).toEqual({
      state: "current",
      expectedItemCount: 1,
      itemCount: 1,
      differenceCount: 0,
      detail: undefined,
      drift: [],
    });
  });

  it("reports valid but stale fields, missing identities, and deterministic order", () => {
    const stale = catalog();
    stale.collection[0]!.name = "Old crate";
    expect(compareServedWorldPropCatalog(manifest, stale)).toMatchObject({
      state: "stale",
      expectedItemCount: 1,
      itemCount: 1,
      drift: [{ manifestKey: "mt:test:CRATE", detail: expect.stringContaining("name") }],
    });

    stale.collection[0]!.id = "mt:test:OLD_CRATE";
    const former = { ...catalog(), collectionName: "Props of old" };
    expect(compareServedWorldPropCatalog(manifest, former).state).toBe("stale");
    expect(compareServedWorldPropCatalog(manifest, former, "Props of old").state).toBe("current");

    const identityDrift = compareServedWorldPropCatalog(manifest, stale);
    expect(identityDrift.state).toBe("stale");
    expect(identityDrift.drift).toEqual(
      expect.arrayContaining([
        { manifestKey: "mt:test:CRATE", detail: "missing from the served catalog" },
        { manifestKey: "mt:test:OLD_CRATE", detail: "unexpected identity in the served catalog" },
        {
          manifestKey: "(catalog order)",
          detail: "served ordering differs from the compiler projection",
        },
      ]),
    );
  });

  it("rejects extensions, duplicate identities, unsafe paths, and invalid collision cells", () => {
    const extended = structuredClone(catalog()) as unknown as Record<string, unknown>;
    extended.extra = true;
    expect(parseServedWorldPropCatalog(extended)).toMatchObject({
      ok: false,
      issues: [expect.stringContaining("must contain exactly")],
    });

    const invalid = catalog();
    invalid.collection.push({ ...structuredClone(invalid.collection[0]!) });
    invalid.collection[0]!.imagePath = "../escape.png";
    invalid.collection[0]!.collisionGrid = [[2]];
    const parsed = parseServedWorldPropCatalog(invalid);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) throw new Error("expected malformed catalog");
    expect(parsed.issues.join(" ")).toContain("imagePath");
    expect(parsed.issues.join(" ")).toContain("only 0 or 1");
    expect(parsed.issues.join(" ")).toContain("duplicates");
  });

  it("enforces the response byte cap before decoding", async () => {
    const response = new Response("{}", {
      headers: { "content-length": String(MAX_SERVED_PROP_CATALOG_BYTES + 1) },
    });
    await expect(readBoundedServedCatalogJson(response)).rejects.toThrow("response exceeds");
  });

  it("bounds mismatch detail while retaining the complete difference count", () => {
    const overloaded = catalog();
    overloaded.collection = Array.from({ length: 205 }, (_, index) => ({
      ...structuredClone(catalog().collection[0]!),
      id: `mt:test:UNEXPECTED_${index}`,
    }));
    const status = compareServedWorldPropCatalog(manifest, overloaded);
    expect(status).toMatchObject({ state: "stale", differenceCount: 207 });
    expect(status.drift).toHaveLength(200);
    expect(status.detail).toContain("first 200 shown");
  });
});
