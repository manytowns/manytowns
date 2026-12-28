import { describe, expect, it } from "vitest";
import { loadWorldPropManifest } from "../src/asset-registry/prop-manifest.ts";
import {
  loadPropPresentationTaxonomy,
  parsePropPresentationTaxonomyDocument,
} from "../src/asset-registry/prop-taxonomy.ts";

const manifest = loadWorldPropManifest(
  new URL("../../wa-maps/generated/prop-asset-manifest.json", import.meta.url),
);
const taxonomyPath = new URL(
  "../../wa-maps/generated/prop-presentation-taxonomy.json",
  import.meta.url,
);

describe("prop presentation taxonomy consumer", () => {
  it("strictly loads the generated assignment bound to the world-prop manifest", () => {
    const taxonomy = loadPropPresentationTaxonomy(manifest, taxonomyPath);

    expect(taxonomy).toMatchObject({
      schemaVersion: "prop-presentation-taxonomy@1",
      taxonomyRevision: 2,
      manifestSourceDigest: manifest.sourceDigest,
      itemCount: manifest.itemCount,
    });
    expect(taxonomy.items).toHaveLength(manifest.itemCount);
    expect(taxonomy.categories.length).toBeGreaterThan(0);
    expect(taxonomy.categories.map(({ order }) => order)).toEqual(
      [...taxonomy.categories.map(({ order }) => order)].sort((left, right) => left - right),
    );
    expect(
      taxonomy.items.every(
        (item) =>
          !item.tags.includes(item.presentationCategory) &&
          item.tags.every((tag, index) => index === 0 || item.tags[index - 1]! < tag),
      ),
    ).toBe(true);
  });

  it("rejects unknown fields, unregistered assignments, and digest drift", () => {
    const taxonomy = loadPropPresentationTaxonomy(manifest, taxonomyPath);

    const unknownField = structuredClone(taxonomy) as typeof taxonomy & { unexpected?: boolean };
    unknownField.unexpected = true;
    expect(parsePropPresentationTaxonomyDocument(unknownField, manifest)).toMatchObject({
      ok: false,
    });

    const unregistered = structuredClone(taxonomy);
    unregistered.items[0]!.presentationCategory = "mt-not-registered";
    const unregisteredResult = parsePropPresentationTaxonomyDocument(unregistered, manifest);
    expect(unregisteredResult.ok).toBe(false);
    if (!unregisteredResult.ok) {
      expect(unregisteredResult.issues.join(" ")).toContain("is not registered");
    }

    const tampered = structuredClone(taxonomy);
    tampered.categories[0]!.label = `${tampered.categories[0]!.label} changed`;
    const tamperedResult = parsePropPresentationTaxonomyDocument(tampered, manifest);
    expect(tamperedResult.ok).toBe(false);
    if (!tamperedResult.ok) {
      expect(tamperedResult.issues).toContain(
        "assignmentDigest does not match the canonical taxonomy assignment",
      );
    }
  });

  it("reports malformed types and non-NFC text without throwing", () => {
    const taxonomy = loadPropPresentationTaxonomy(manifest, taxonomyPath);
    const malformed = structuredClone(taxonomy) as unknown as {
      categories: Array<{ order: unknown }>;
      items: Array<{ manifestKey: unknown }>;
    };
    malformed.categories[1]!.order = { toString: "not-callable" };
    malformed.items[1]!.manifestKey = {};
    expect(() => parsePropPresentationTaxonomyDocument(malformed, manifest)).not.toThrow();
    expect(parsePropPresentationTaxonomyDocument(malformed, manifest)).toMatchObject({
      ok: false,
    });

    const nonNfc = structuredClone(taxonomy);
    nonNfc.categories[0]!.label = "Cafe\u0301";
    const result = parsePropPresentationTaxonomyDocument(nonNfc, manifest);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues).toContain("assignmentDigest could not be verified");
  });
});
