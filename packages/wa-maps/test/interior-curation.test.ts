import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  DEFAULT_FURNISHABLE_KEYS,
  INTERIOR_CURATION,
  interiorCurationFor,
  REVIEW_EXCLUDED_KEYS,
  validateInteriorCuration,
  type InteriorCurationRow,
} from "../packs/interior-curation.ts";
import {
  INTERIOR_CURATION_ROWS,
  INTERIOR_CURATION_SOURCE_SHA256,
} from "../packs/interior-curation.generated.ts";
import { PROMOTED_PROP_PREFAB_SHEETS } from "../packs/prop-prefabs.promoted.generated.ts";
import {
  CURATION_SOURCE_PATH,
  CURATION_TABLE_PATH,
  CURATION_TARGET_PATH,
  emitInteriorCurationModule,
  emitInteriorCurationTable,
} from "../tools/generate-interior-curation.ts";

describe("interior curation overlay closure", () => {
  it("holds the reviewed 122 rows with the reviewed distribution", () => {
    expect(INTERIOR_CURATION.size).toBe(122);
    const bySheet: Record<string, number> = {};
    const byConfidence: Record<string, number> = {};
    const byAnchor: Record<string, number> = {};
    const byWallProjection: Record<string, number> = {};
    for (const row of INTERIOR_CURATION.values()) {
      bySheet[row.sheet] = (bySheet[row.sheet] ?? 0) + 1;
      byConfidence[row.confidence] = (byConfidence[row.confidence] ?? 0) + 1;
      byAnchor[row.anchor] = (byAnchor[row.anchor] ?? 0) + 1;
      if (row.wall_projection_rows !== undefined) {
        const projection = String(row.wall_projection_rows);
        byWallProjection[projection] = (byWallProjection[projection] ?? 0) + 1;
      }
    }
    expect(bySheet).toEqual({ "home-objects": 13, interior: 87, "city-inside": 22 });
    expect(byConfidence).toEqual({ high: 76, medium: 38, low: 8 });
    expect(byAnchor).toEqual({
      "against-wall": 56,
      "wall-mount": 31,
      "on-surface": 13,
      "floor-decal": 8,
      freestanding: 8,
      corner: 6,
    });
    expect(byWallProjection).toEqual({ "0": 4, "1": 7 });
  });

  it("pins the 8-key exclusion set: exactly the reviewed horse-head mounts", () => {
    expect(REVIEW_EXCLUDED_KEYS).toHaveLength(8);
    expect(DEFAULT_FURNISHABLE_KEYS).toHaveLength(114);
    expect(REVIEW_EXCLUDED_KEYS.every((key) => key.includes("HORSE_HEAD"))).toBe(true);
    const excludeMarked = [...INTERIOR_CURATION.entries()]
      .filter(([, row]) => row.exclusions.includes("EXCLUDE"))
      .map(([key]) => key);
    expect(excludeMarked).toHaveLength(8);
    for (const key of excludeMarked) expect(REVIEW_EXCLUDED_KEYS).toContain(key);
    for (const key of REVIEW_EXCLUDED_KEYS) {
      expect(DEFAULT_FURNISHABLE_KEYS).not.toContain(key);
    }
  });

  it("records the reviewed source bytes and known corrections", () => {
    expect(INTERIOR_CURATION_SOURCE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(interiorCurationFor("HOME_FURNISHING_WHITE_BED")).toMatchObject({
      anchor: "against-wall",
      support: "wall-behind",
      confidence: "high",
      wall_projection_rows: 0,
    });
    expect(interiorCurationFor("WOODEN_COUNTER")).toMatchObject({
      anchor: "against-wall",
      support: "wall-behind",
      confidence: "high",
      wall_projection_rows: 1,
    });
    expect(interiorCurationFor("IRON_STOVE_BURNING_A")).toMatchObject({
      anchor: "against-wall",
      support: "wall-behind",
      confidence: "high",
      front_attachment_host_keys: ["IRON_STOVETOP"],
    });
    // The overlay's reviewed correction: the catalog-mis-tagged round table
    // is a plain freestanding social table here.
    expect(interiorCurationFor("TABLE_SMALL_ROUND")).toMatchObject({
      anchor: "freestanding",
      support: "floor",
      confidence: "medium",
    });
    // 2026-07-26 pixel review: the "O" object is a mantel clock on furniture.
    expect(interiorCurationFor("HOUSEHOLD_OBJECT_O")).toMatchObject({
      anchor: "on-surface",
      support: "host-surface",
      confidence: "medium",
    });
    expect(() => interiorCurationFor("NOT_A_PROP")).toThrow(/no interior curation row/);
  });

  it("fails closed on drifted rows", () => {
    const clone = (): Record<string, InteriorCurationRow> =>
      JSON.parse(JSON.stringify(INTERIOR_CURATION_ROWS));

    const missing = clone();
    delete missing["HOME_FURNISHING_WHITE_BED"];
    expect(() => validateInteriorCuration(missing)).toThrow(/122 rows/);

    const wrongSupport = clone();
    wrongSupport["HOME_FURNISHING_WHITE_BED"]!.support = "floor";
    expect(() => validateInteriorCuration(wrongSupport)).toThrow(/implies support/);

    const wrongClass = clone();
    wrongClass["HOME_FURNISHING_WHITE_BED"]!.class = "flora";
    expect(() => validateInteriorCuration(wrongClass)).toThrow(/class/);

    const impossibleProjection = clone();
    impossibleProjection["HOME_FURNISHING_WHITE_BED"]!.wall_projection_rows = 2;
    expect(() => validateInteriorCuration(impossibleProjection)).toThrow(/wall-projection/);

    const unknownFrontHost = clone();
    unknownFrontHost["IRON_STOVE_BURNING_A"]!.front_attachment_host_keys = ["NOT_A_PROP"];
    expect(() => validateInteriorCuration(unknownFrontHost)).toThrow(/front attachment host/);

    const smuggledExclude = clone();
    smuggledExclude["HOME_FURNISHING_WHITE_BED"]!.exclusions = "EXCLUDE from everything";
    expect(() => validateInteriorCuration(smuggledExclude)).toThrow(/review set/);

    const renamed = clone();
    renamed["NOT_A_REAL_PROP"] = renamed["HOME_FURNISHING_WHITE_BED"]!;
    delete renamed["HOME_FURNISHING_WHITE_BED"];
    expect(() => validateInteriorCuration(renamed)).toThrow(/no promoted catalog entry/);
  });

  it("regenerates byte-for-byte from the repo-owned reviewed source (review B6)", () => {
    const raw = readFileSync(CURATION_SOURCE_PATH);
    // The recorded hash IS the real hash of the reviewed source bytes…
    expect(createHash("sha256").update(raw).digest("hex")).toBe(INTERIOR_CURATION_SOURCE_SHA256);
    // …and the committed outputs are exactly what the generator emits from them.
    expect(readFileSync(CURATION_TARGET_PATH, "utf8")).toBe(emitInteriorCurationModule(raw));
    expect(readFileSync(CURATION_TABLE_PATH, "utf8")).toBe(emitInteriorCurationTable(raw));
  });

  it("closes the three-sheet key set in both directions (review B6)", () => {
    // Overlay -> catalog is proven per row by the validator; prove the
    // catalog -> overlay direction is exact set equality per sheet.
    for (const sheetKey of ["home-objects", "interior", "city-inside"] as const) {
      const catalogKeys = Object.keys(PROMOTED_PROP_PREFAB_SHEETS[sheetKey]!.prefabs).sort();
      const overlayKeys = [...INTERIOR_CURATION.entries()]
        .filter(([, row]) => row.sheet === sheetKey)
        .map(([key]) => key)
        .sort();
      expect(overlayKeys, sheetKey).toEqual(catalogKeys);
    }
    // …and an uncurated promoted prop fails closed.
    const sheets = JSON.parse(
      JSON.stringify(PROMOTED_PROP_PREFAB_SHEETS),
    ) as typeof PROMOTED_PROP_PREFAB_SHEETS;
    sheets.interior!.prefabs["BRAND_NEW_UNREVIEWED_PROP"] =
      sheets.interior!.prefabs["WOOD_OLD_TABLE"]!;
    expect(() => validateInteriorCuration(INTERIOR_CURATION_ROWS, sheets)).toThrow(
      /has no curation row/,
    );
  });
});
