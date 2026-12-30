import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(
  readFileSync(new URL("../generated/prop-asset-manifest.json", import.meta.url), "utf8"),
) as {
  sourceDigest: string;
  itemCount: number;
  items: Array<{
    manifestKey: string;
    sourceDigest: string;
    presentationCategory: string;
    tags: string[];
  }>;
};
const taxonomy = JSON.parse(
  readFileSync(new URL("../generated/prop-presentation-taxonomy.json", import.meta.url), "utf8"),
) as {
  schemaVersion: string;
  taxonomyRevision: number;
  manifestSourceDigest: string;
  classificationInputDigest: string;
  assignmentDigest: string;
  itemCount: number;
  categories: Array<{ id: string; label: string; order: number; description: string }>;
  items: Array<{
    manifestKey: string;
    sourceDigest: string;
    semanticInputDigest: string;
    presentationCategory: string;
    tags: string[];
    ruleId: string;
  }>;
};

const expectedCategories = [
  ["mt-building", "Building Pieces"],
  ["mt-structures", "Structures & Shelters"],
  ["mt-furniture", "Furniture & Decor"],
  ["mt-storage", "Crates, Barrels & Sacks"],
  ["mt-containers", "Bottles, Pots & Buckets"],
  ["mt-workshop", "Workshop & Tools"],
  ["mt-weapons", "Weapons & Training"],
  ["mt-fire-light", "Fire & Light"],
  ["mt-signs", "Signs & Markers"],
  ["mt-town-fixtures", "Street & Town Fixtures"],
  ["mt-vehicles", "Vehicles & Carts"],
  ["mt-trees", "Trees & Bushes"],
  ["mt-plants", "Plants & Ground Cover"],
  ["mt-terrain", "Rocks & Ground Details"],
  ["mt-ruins", "Ruins & Scrap"],
  ["mt-food", "Food & Meals"],
] as const;

const assignmentByKey = new Map(taxonomy.items.map((item) => [item.manifestKey, item]));

describe("generated prop presentation taxonomy", () => {
  it("is byte-for-byte reproducible from tracked inputs", () => {
    expect(() =>
      execFileSync("python3", ["tools/classify_prop_presentation.py", "--check"], {
        cwd: packageRoot,
        encoding: "utf8",
      }),
    ).not.toThrow();
  });

  it("defines the approved category rail in its exact display order", () => {
    expect(taxonomy.categories.map(({ id, label }) => [id, label])).toEqual(expectedCategories);
    expect(taxonomy.categories.map(({ order }) => order)).toEqual(
      expectedCategories.map((_, index) => index + 1),
    );
    expect(taxonomy.categories.every(({ description }) => description.length > 0)).toBe(true);
  });

  it("covers every placeable manifest identity with runtime-safe values", () => {
    const categoryIds = new Set(taxonomy.categories.map(({ id }) => id));
    const manifestByKey = new Map(manifest.items.map((item) => [item.manifestKey, item]));

    expect(taxonomy).toMatchObject({
      schemaVersion: "prop-presentation-taxonomy@1",
      taxonomyRevision: 3,
      manifestSourceDigest: manifest.sourceDigest,
      itemCount: manifest.itemCount,
    });
    expect(taxonomy.classificationInputDigest).toMatch(/^[0-9a-f]{64}$/u);
    expect(taxonomy.assignmentDigest).toMatch(/^[0-9a-f]{64}$/u);
    expect(taxonomy.items).toHaveLength(taxonomy.itemCount);
    expect(new Set(taxonomy.items.map(({ manifestKey }) => manifestKey)).size).toBe(
      taxonomy.itemCount,
    );
    expect(taxonomy.items.map(({ manifestKey }) => manifestKey)).toEqual(
      manifest.items.map(({ manifestKey }) => manifestKey),
    );

    for (const item of taxonomy.items) {
      const source = manifestByKey.get(item.manifestKey);
      expect(source, item.manifestKey).toBeDefined();
      expect(item.sourceDigest, item.manifestKey).toBe(source?.sourceDigest);
      expect(item.semanticInputDigest, item.manifestKey).toMatch(/^[0-9a-f]{64}$/u);
      expect(categoryIds.has(item.presentationCategory), item.manifestKey).toBe(true);
      expect(item.tags, item.manifestKey).toEqual([...new Set(item.tags)].sort());
      expect(
        item.tags.every((tag) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(tag)),
        item.manifestKey,
      ).toBe(true);
      expect(item.tags, item.manifestKey).not.toContain(item.presentationCategory);
      expect(item.ruleId, item.manifestKey).toMatch(/^[a-z0-9]+(?::[a-z0-9]+(?:-[a-z0-9]+)*)*$/u);
    }
  });

  it("keeps every category populated and makes bulk shifts review-visible", () => {
    // Without the props drawn for the project, of which a game can leave some out.
    const counted = taxonomy.items.filter(
      ({ manifestKey }) => !manifestKey.startsWith("mt:authored-drawn-"),
    );
    const counts = Object.fromEntries(
      expectedCategories.map(([id]) => [
        id,
        counted.filter(({ presentationCategory }) => presentationCategory === id).length,
      ]),
    );

    expect(counts).toEqual({
      "mt-building": 137,
      "mt-structures": 55,
      "mt-furniture": 168,
      "mt-storage": 192,
      "mt-containers": 213,
      "mt-workshop": 51,
      "mt-weapons": 27,
      "mt-fire-light": 100,
      "mt-signs": 68,
      "mt-town-fixtures": 61,
      "mt-vehicles": 84,
      "mt-trees": 142,
      "mt-plants": 116,
      "mt-terrain": 117,
      "mt-ruins": 29,
      "mt-food": 59,
    });
  });

  it("corrects known legacy leakage and representative overlap cases", () => {
    expect(
      manifest.items.find(({ manifestKey }) => manifestKey.endsWith(":BLACKSMITH_TOOL_A")),
    ).toMatchObject({
      presentationCategory: "mt-agricultural",
      tags: ["mt-agricultural"],
    });
    expect(assignmentByKey.get("mt:reviewed-medieval:BLACKSMITH_TOOL_A")).toMatchObject({
      presentationCategory: "mt-workshop",
      tags: ["blacksmith", "equipment", "smithing", "tool", "workshop"],
    });

    const goldenCategories: Record<string, string> = {
      "mt:authored-domestic-furnishings:CANDLESTICK_LIT": "mt-fire-light",
      "mt:authored-domestic-furnishings:FLOOR_LAMP_WARM": "mt-fire-light",
      "mt:authored-domestic-furnishings:SOFA_TAN": "mt-furniture",
      "mt:authored-domestic-furnishings:WALL_MIRROR_OVAL": "mt-furniture",
      "mt:authored-domestic-furnishings:WALL_SCONCE_LIT": "mt-fire-light",
      "mt:authored-drawn-ruins:FALLEN_STONE": "mt-ruins",
      "mt:authored-drawn-ruins:IVY_WALL": "mt-plants",
      "mt:authored-drawn-ruins:ROOF_HOLE": "mt-structures",
      "mt:authored-revised-seats-lights:BRASS_SCONCE_UNLIT": "mt-fire-light",
      "mt:authored-revised-seats-lights:CARPENTER_BENCH": "mt-workshop",
      "mt:authored-revised-seats-lights:CAST_IRON_STOVE_FIRE_OUT": "mt-fire-light",
      "mt:authored-revised-seats-lights:SOFA_BROWN_N": "mt-furniture",
      "mt:authored-revised-work-yards:COAL_PILE": "mt-workshop",
      "mt:authored-revised-work-yards:IRON_WALL_LANTERN_UNLIT": "mt-fire-light",
      "mt:authored-revised-work-yards:ORE_ROCK_IRON_A": "mt-terrain",
      "mt:authored-revised-work-yards:PLANK_TROUGH_WATER": "mt-furniture",
      "mt:authored-revised-work-yards:SMITH_BENCH": "mt-workshop",
      "mt:containers:FLASK_ALCHEMY": "mt-containers",
      "mt:containers:LAMP_OIL_A": "mt-containers",
      "mt:containers:STILL_ALCHEMY": "mt-workshop",
      "mt:reviewed-city-inside:ARCHED_WINDOW": "mt-building",
      "mt:reviewed-city-inside:BRAZIER_BOWL_UNLIT": "mt-fire-light",
      "mt:reviewed-city-inside:FRAMED_FLOWER_PAINTING": "mt-furniture",
      "mt:reviewed-city-outside:ROUND_CLOCK_FACE": "mt-town-fixtures",
      "mt:reviewed-city-outside:STONE_OBELISK_PILLAR": "mt-signs",
      "mt:reviewed-interior:BOTTLE_A": "mt-containers",
      "mt:reviewed-interior:DAMAGED_FLOOR_TILE": "mt-ruins",
      "mt:reviewed-interior:HOUSEHOLD_OBJECT_WALL_BOW2": "mt-weapons",
      "mt:reviewed-medieval:GIBBET": "mt-town-fixtures",
      "mt:reviewed-medieval:HAY_PILE_PITCHFORK": "mt-storage",
      "mt:reviewed-medieval:MARKET_HANGING_SHEILD_TOWER": "mt-signs",
      "mt:reviewed-medieval:MARKET_OVERHANG_GREEN_LEFT": "mt-building",
      "mt:reviewed-medieval:MARKET_STALL_D": "mt-structures",
      "mt:reviewed-medieval:MARKET_STALL_OR_WAGON_B": "mt-structures",
      "mt:reviewed-medieval:ROOF_TILE_SECTION_A": "mt-structures",
      "mt:reviewed-medieval:STAGE_OR_GALLERY": "mt-structures",
      "mt:reviewed-medieval:TENT_LARGE_OPEN": "mt-structures",
      "mt:reviewed-medieval:WOODEN_STORAGE_SHED_A": "mt-structures",
      "mt:reviewed-medieval:WOOD_OUTHOUSE": "mt-structures",
      "mt:reviewed-plants-wood:PLANK_BRIDGE_A": "mt-building",
      "mt:reviewed-plants-wood:WOODLAND_FLORA_PLANTS": "mt-plants",
      "mt:reviewed-ruins:DESERT_RUIN_DEBRIS_A": "mt-ruins",
      "mt:windows:FLOWERBOX_A": "mt-plants",
      "mt:containers:BARREL_DARKOAK_A": "mt-storage",
      "mt:cars:CAR_COUPE_BLUE_SIDE_E": "mt-vehicles",
      "mt:reviewed-conifers:CONIFER_GREEN_A": "mt-trees",
      "mt:rocks:ROCK_R00C00": "mt-terrain",
    };
    for (const [manifestKey, presentationCategory] of Object.entries(goldenCategories)) {
      expect(assignmentByKey.get(manifestKey), manifestKey).toMatchObject({
        presentationCategory,
      });
    }
  });
});
