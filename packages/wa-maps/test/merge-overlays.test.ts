/**
 * mergeOverlay — the deploy fetch-merge-reship core (Map Manager). Fixtures
 * mirror a real served WAM (map-storage /maps/demo/mainstreet.wam): compiler areas
 * carry deterministic UUIDs, staff-added areas carry editor v4 UUIDs.
 */
import { describe, expect, it } from "vitest";
import { mergeOverlay, type OverlayWam } from "../tools/merge-overlays.ts";

const DET_A = "0a1c5903-f904-559f-8a75-c72eeca140b6"; // compiler area "the-drag"
const DET_B = "89b8e887-280a-572b-ac7a-a3d821181a1a"; // compiler area "gate-out"
const PERSONAL = "1af64c34-9c11-5aa6-95a1-c23cc23b1a55"; // compiler area "unit-1"
const STAFF_X = "12345678-1234-4234-8234-123456789abc"; // staff-added area (v4)

function compiled(): OverlayWam {
  return {
    version: "1.0.0",
    mapUrl: "./mainstreet.tmj?v=NEW-BUILD",
    entities: {},
    areas: [
      { id: DET_A, name: "the-drag", x: 480, y: 384, width: 320, height: 256 },
      { id: DET_B, name: "gate-out", x: 608, y: 928, width: 64, height: 32 },
    ],
    entityCollections: [{ url: "https://play/collections/FurnitureCollection.json", type: "file" }],
    vendor: { manytowns: { voiceMode: "roomSpatial" } },
  };
}

function served(): OverlayWam {
  return {
    version: "1.0.0",
    mapUrl: "./mainstreet.tmj?v=OLD-BUILD", // a STALE buildId — must not survive
    entities: { "ent-1": { prefabRef: "chair", x: 512, y: 400 } }, // staff-placed prop
    areas: [
      { id: DET_A, name: "the-drag", x: 480, y: 384, width: 320, height: 256, stale: true },
      { id: DET_B, name: "gate-out", x: 608, y: 928, width: 64, height: 32 },
      {
        id: STAFF_X,
        name: "staff-bench-zone",
        x: 100,
        y: 100,
        width: 32,
        height: 32,
        properties: [{ type: "focusable" }, { type: "silent" }],
      }, // staff-added
    ],
    entityCollections: [
      { url: "https://play/collections/FurnitureCollection.json", type: "file" },
      { url: "https://play/collections/StaffCustomPack.json", type: "file" }, // staff upload
    ],
  };
}

describe("mergeOverlay — regenerate", () => {
  it("ships the compiler WAM verbatim (staff overlay wiped)", () => {
    const out = mergeOverlay(compiled(), served(), "regenerate");
    expect(out).toEqual(compiled());
    expect(out.entities).toEqual({}); // staff prop gone
  });
  it("returns compiled when nothing is served yet, for any policy", () => {
    expect(mergeOverlay(compiled(), null, "merge")).toEqual(compiled());
    expect(mergeOverlay(compiled(), null, "frozen")).toEqual(compiled());
  });
});

describe("mergeOverlay — merge", () => {
  const out = mergeOverlay(compiled(), served(), "merge");

  it("keeps the fresh compiler base linkage (mapUrl buildId), never the stale one", () => {
    expect(out.mapUrl).toBe("./mainstreet.tmj?v=NEW-BUILD");
    expect(out.version).toBe("1.0.0");
  });
  it("preserves staff-placed entities", () => {
    expect(out.entities).toEqual({ "ent-1": { prefabRef: "chair", x: 512, y: 400 } });
  });
  it("preserves only validated staff-placement provenance while vendor policy stays compiled", () => {
    const fresh = compiled();
    fresh.vendor = {
      manytowns: { voiceMode: "roomSpatial", plotType: "shop", compilerFlag: true },
      compilerNamespace: { retained: true },
    };
    const old = served();
    old.vendor = {
      manytowns: {
        voiceMode: "served-stale",
        plotType: "served-stale",
        staffFlag: true,
        staffPlacedEntityIds: ["staff-z", "ent-1"],
      },
      servedNamespace: { mustNotSurvive: true },
    };

    const merged = mergeOverlay(fresh, old, "merge");

    expect(merged.entities).toEqual(old.entities);
    expect(merged.vendor).toEqual({
      manytowns: {
        voiceMode: "roomSpatial",
        plotType: "shop",
        compilerFlag: true,
        staffPlacedEntityIds: ["ent-1", "staff-z"],
      },
      compilerNamespace: { retained: true },
    });
  });
  it.each([
    ["a non-array", { manytowns: { staffPlacedEntityIds: "ent-1" } }],
    ["an empty id", { manytowns: { staffPlacedEntityIds: [""] } }],
    ["a duplicate id", { manytowns: { staffPlacedEntityIds: ["ent-1", "ent-1"] } }],
    ["a malformed namespace", { manytowns: null }],
  ])("fails a merge closed when served staff provenance has %s", (_caseName, vendor) => {
    const old = served();
    old.vendor = vendor;
    expect(() => mergeOverlay(compiled(), old, "merge")).toThrow(
      "Staff placement provenance is malformed; write denied",
    );
  });
  it("replaces compiler areas with the fresh build (no stale, no dupes) and keeps staff areas", () => {
    const ids = (out.areas ?? []).map((a) => a.id);
    expect(ids).toEqual([DET_A, DET_B, STAFF_X]); // compiler (fresh) then staff-added
    const drag = (out.areas ?? []).find((a) => a.id === DET_A)!;
    expect(drag.stale).toBeUndefined(); // the fresh compiler area, not the served stale one
    const bench = (out.areas ?? []).find((a) => a.id === STAFF_X)!;
    expect(bench.name).toBe("staff-bench-zone"); // staff area preserved
    expect(bench.properties).toEqual([{ type: "focusable" }, { type: "silent" }]);
  });
  it("drops removed/renamed compiler areas (v5) instead of keeping them as phantom staff areas", () => {
    const REMOVED = "aaaaaaaa-aaaa-5aaa-aaaa-aaaaaaaaaaaa"; // a compiler v5 area no longer built
    const s = served();
    s.areas!.push({ id: REMOVED, name: "gate-out-old (deleted)", x: 0, y: 0 });
    const ids = (mergeOverlay(compiled(), s, "merge").areas ?? []).map((a) => a.id);
    expect(ids).not.toContain(REMOVED); // classified by v5 version, not absence-from-build
    expect(ids).toEqual([DET_A, DET_B, STAFF_X]); // fresh compiler + staff v4 only
  });
  it("keeps a shop claim by exact id while the fresh compiler owns every other field", () => {
    const fresh = compiled();
    fresh.vendor = { manytowns: { plotType: "shop" } };
    fresh.areas!.push({
      id: PERSONAL,
      name: "unit-1",
      x: 32,
      y: 64,
      width: 96,
      height: 128,
      visible: true,
      properties: [
        {
          id: "b7f58ef9-56a4-55e7-89a9-e66ceff6bbdb",
          type: "personalAreaPropertyData",
          accessClaimMode: "dynamic",
          allowedTags: [],
          ownerId: null,
        },
      ],
    });
    const old = served();
    old.areas!.push({
      id: PERSONAL,
      name: "stale-unit-name",
      x: 32,
      y: 64,
      width: 96,
      height: 128,
      visible: false,
      properties: [
        {
          id: "old-property-id",
          type: "personalAreaPropertyData",
          accessClaimMode: "static",
          allowedTags: ["stale-tag"],
          ownerId: "player-stable-id",
        },
      ],
    });

    const merged = mergeOverlay(fresh, old, "merge");
    const claimed = (merged.areas ?? []).find((area) => area.id === PERSONAL);
    expect(merged.vendor).toEqual({
      manytowns: { plotType: "shop" },
    });
    expect(claimed).toEqual({
      id: PERSONAL,
      name: "unit-1",
      x: 32,
      y: 64,
      width: 96,
      height: 128,
      visible: true,
      properties: [
        {
          id: "b7f58ef9-56a4-55e7-89a9-e66ceff6bbdb",
          type: "personalAreaPropertyData",
          accessClaimMode: "dynamic",
          allowedTags: [],
          ownerId: "player-stable-id",
        },
      ],
    });
  });
  it("releases a personal-area claim when compiler-owned geometry moves", () => {
    const fresh = compiled();
    fresh.areas!.push({
      id: PERSONAL,
      name: "unit-1",
      x: 64,
      y: 64,
      width: 96,
      height: 128,
      properties: [{ type: "personalAreaPropertyData", ownerId: null }],
    });
    const old = served();
    old.areas!.push({
      id: PERSONAL,
      name: "unit-1",
      x: 32,
      y: 64,
      width: 96,
      height: 128,
      properties: [{ type: "personalAreaPropertyData", ownerId: "player-stable-id" }],
    });
    const moved = (mergeOverlay(fresh, old, "merge").areas ?? []).find(
      (area) => area.id === PERSONAL,
    );
    expect(moved?.properties?.[0]?.ownerId).toBeNull();
  });
  it("unions entity collections so staff custom uploads survive, without duplicating", () => {
    const urls = (out.entityCollections ?? []).map((c) => c.url);
    expect(urls).toEqual([
      "https://play/collections/FurnitureCollection.json", // compiler
      "https://play/collections/StaffCustomPack.json", // staff-only, preserved
    ]);
  });
});

describe("mergeOverlay — frozen", () => {
  const out = mergeOverlay(compiled(), served(), "frozen");

  it("keeps the entire served overlay (entities, all areas, custom collections)", () => {
    expect(out.entities).toEqual(served().entities);
    expect((out.areas ?? []).map((a) => a.id)).toEqual([DET_A, DET_B, STAFF_X]);
    // the served (stale-flagged) compiler area is kept as-is under frozen
    expect((out.areas ?? []).find((a) => a.id === DET_A)!.stale).toBe(true);
    expect((out.entityCollections ?? []).length).toBe(2);
  });
  it("refreshes only the base linkage (fresh mapUrl + version)", () => {
    expect(out.mapUrl).toBe("./mainstreet.tmj?v=NEW-BUILD");
    expect(out.version).toBe("1.0.0");
  });
  it("keeps every supported plot classification compiler-authoritative", () => {
    for (const plotType of ["home", "shop", "market"] as const) {
      const fresh = compiled();
      fresh.vendor = { manytowns: { voiceMode: "roomSpatial", plotType } };
      const old = served();
      old.vendor = {
        manytowns: { voiceMode: "default", plotType: "malicious-stale-type", staffFlag: true },
        staffNamespace: { retained: true },
      };
      expect(mergeOverlay(fresh, old, "frozen").vendor, plotType).toEqual({
        manytowns: { voiceMode: "default", plotType, staffFlag: true },
        staffNamespace: { retained: true },
      });
    }
  });

  it("removes a stale served plot classification when the compiler has none", () => {
    const old = served();
    old.vendor = {
      manytowns: { voiceMode: "default", plotType: "market", staffFlag: true },
      staffNamespace: { retained: true },
    };
    expect(mergeOverlay(compiled(), old, "frozen").vendor).toEqual({
      manytowns: { voiceMode: "default", staffFlag: true },
      staffNamespace: { retained: true },
    });
  });

  it("materializes a compiler plot marker even when served vendor metadata is malformed", () => {
    const fresh = compiled();
    fresh.vendor = { manytowns: { plotType: "market" } };
    const old = served();
    old.vendor = "malformed-served-vendor";
    expect(mergeOverlay(fresh, old, "frozen").vendor).toEqual({
      manytowns: { plotType: "market" },
    });
  });
});

/**
 * Entity collections across a domain change. A collection's identity is its
 * PATH: origin is environment-derived state, not staff state. Deduping by full
 * href left every merge-policy room carrying both origins, which
 * `releaseEntityCollections` rejects at publish time — a clean abort, but one
 * that costs a full prepare cycle.
 */
describe("mergeOverlay — entity collections across a domain change", () => {
  const NEW_FURNITURE = "https://play.new.example/collections/FurnitureCollection.json";
  const OLD_FURNITURE = "https://play.old.example/collections/FurnitureCollection.json";
  const NEW_PROPS = "https://maps.new.example/maps/collections/props/PropCollection.json";
  const OLD_PROPS = "https://maps.old.example/maps/collections/props/PropCollection.json";
  const STAFF_PACK = "https://play.old.example/collections/StaffCustomPack.json";

  function withCollections(base: OverlayWam, urls: string[]): OverlayWam {
    return { ...base, entityCollections: urls.map((url) => ({ url, type: "file" })) };
  }

  it("should keep only the compiler's origin when the served entries differ by origin alone", () => {
    const merged = mergeOverlay(
      withCollections(compiled(), [NEW_FURNITURE, NEW_PROPS]),
      withCollections(served(), [OLD_FURNITURE, OLD_PROPS]),
      "merge",
    );
    expect(merged.entityCollections?.map((c) => c.url)).toEqual([NEW_FURNITURE, NEW_PROPS]);
  });

  it("should preserve a staff custom pack, which is the regression that matters", () => {
    // The naive "compiler always wins" fix breaks exactly this: a staff pack
    // lives only in the served WAM and preserved staff entities reference it.
    const merged = mergeOverlay(
      withCollections(compiled(), [NEW_FURNITURE, NEW_PROPS]),
      withCollections(served(), [OLD_FURNITURE, OLD_PROPS, STAFF_PACK]),
      "merge",
    );
    expect(merged.entityCollections?.map((c) => c.url)).toEqual([
      NEW_FURNITURE,
      NEW_PROPS,
      STAFF_PACK,
    ]);
  });

  it("should be idempotent when nothing moved", () => {
    const merged = mergeOverlay(
      withCollections(compiled(), [NEW_FURNITURE, NEW_PROPS]),
      withCollections(served(), [NEW_FURNITURE, NEW_PROPS]),
      "merge",
    );
    expect(merged.entityCollections?.map((c) => c.url)).toEqual([NEW_FURNITURE, NEW_PROPS]);
  });

  it("should refresh a frozen room's compiler-known collections and keep its staff packs", () => {
    // Latent today — no frozen rooms exist — but the frozen path spread the
    // served overlay wholesale, so such a room would carry ONLY stale origins.
    const merged = mergeOverlay(
      withCollections(compiled(), [NEW_FURNITURE, NEW_PROPS]),
      withCollections(served(), [OLD_FURNITURE, OLD_PROPS, STAFF_PACK]),
      "frozen",
    );
    expect(merged.entityCollections?.map((c) => c.url)).toEqual([
      NEW_FURNITURE,
      NEW_PROPS,
      STAFF_PACK,
    ]);
  });

  it("should skip an unparseable collection url rather than throw", () => {
    // releaseEntityCollections is the validating authority; this stays quiet
    // the way the non-string case already does.
    const merged = mergeOverlay(
      withCollections(compiled(), [NEW_FURNITURE]),
      withCollections(served(), ["not a url at all"]),
      "merge",
    );
    expect(merged.entityCollections?.map((c) => c.url)).toEqual([NEW_FURNITURE]);
  });
});

describe("mergeOverlay — re-anchoring staff placements", () => {
  const moved = (): OverlayWam => ({
    ...compiled(),
    areas: [
      { id: DET_A, name: "the-drag", x: 480, y: 384, width: 320, height: 256 },
      { id: DET_B, name: "gate-out", x: 608, y: 960, width: 64, height: 32 },
    ],
  });

  it("moves entities and staff areas with the anchor area", () => {
    const out = mergeOverlay(moved(), served(), "merge", { reanchorOnArea: "gate-out" });
    expect(out.entities).toEqual({ "ent-1": { prefabRef: "chair", x: 512, y: 432 } });
    expect(out.areas?.find((area) => area.id === STAFF_X)).toMatchObject({ x: 100, y: 132 });
    expect(out.areas?.find((area) => area.id === DET_B)).toMatchObject({ y: 960 });
  });

  it("moves nothing on the next release, when the served anchor is already in place", () => {
    const first = mergeOverlay(moved(), served(), "merge", { reanchorOnArea: "gate-out" });
    const second = mergeOverlay(moved(), first, "merge", { reanchorOnArea: "gate-out" });
    expect(second.entities).toEqual(first.entities);
  });

  it("leaves placements alone without an anchor, or when the anchor changed size", () => {
    expect(mergeOverlay(moved(), served(), "merge").entities).toEqual(served().entities);
    const resized = moved();
    resized.areas![1] = { ...resized.areas![1]!, width: 96 };
    expect(
      mergeOverlay(resized, served(), "merge", { reanchorOnArea: "gate-out" }).entities,
    ).toEqual(served().entities);
  });
});

describe("retired staff placements", () => {
  it("leaves the named served entities out and keeps the rest", () => {
    const compiled: OverlayWam = { version: "2", mapUrl: "a.tmj", entities: {}, areas: [] };
    const served: OverlayWam = {
      version: "2",
      mapUrl: "a.tmj",
      entities: { old: { x: 1, y: 1 }, kept: { x: 2, y: 2 } },
      areas: [],
      vendor: { manytowns: { staffPlacedEntityIds: ["kept", "old"] } },
    };
    const out = mergeOverlay(compiled, served, "merge", { dropEntityIds: ["old"] });
    expect(Object.keys(out.entities ?? {})).toEqual(["kept"]);
    expect(out.vendor).toEqual({ manytowns: { staffPlacedEntityIds: ["kept"] } });
  });

  it("steps a served entity once, and leaves a re-placed one alone", () => {
    const sign = { id: "sign", from: { x: 480, y: 672 }, to: { x: 512, y: 672 } };
    const options = { moveEntities: [sign] };
    const served = { ...compiled(), entities: { sign: { ...sign.from }, other: { ...sign.from } } };
    const once = mergeOverlay(compiled(), served, "merge", options);
    expect(once.entities).toEqual({ sign: sign.to, other: sign.from });
    expect(mergeOverlay(compiled(), once, "merge", options).entities).toEqual(once.entities);
  });
});
