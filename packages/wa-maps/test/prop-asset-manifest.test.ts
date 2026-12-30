import { PROP_DISPLAY_NAMES } from "../packs/prop-display-names.ts";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildWorldPropAssetManifest,
  worldPropManifestHealthIssues,
  worldPropSourceDigest,
  type WorldPropAssetManifestItemV1,
} from "../src/asset-library/prop-asset-manifest.ts";
import {
  generateWorldPropAssetManifest,
  renderWorldPropAssetManifest,
  WORLD_PROP_MANIFEST_OUTPUT,
} from "../tools/generate-prop-asset-manifest.ts";

// The 48 cars were redrawn under their own names on 2026-12-27, so their grids are new.
const BASELINE_COLLECTION_PROJECTION_SHA256 =
  "9d986c59c2e80ea58fb73ca7b2a4b4f694783e3ecdd05c9be6929df410c9562d";
const BASELINE_ITEM_COUNT = 1_339;
const HOME_FURNISHING_ITEM_COUNT = 68;
// The second cut of LPC Revised (2026-12-23) is one source of its own. Most of
// it furnishes a home; the rest stands in a yard, a workshop or a street, and
// is no part of the original projection either.
const SECOND_CUT_NAMESPACE = "authored-revised-seats-lights";
const SECOND_CUT_ITEM_COUNT = 66;
const SECOND_CUT_OUTDOOR_ITEM_COUNT = 14;
// The third cut (the work yards: a wall lantern, troughs, coal, ore, the
// smith's bench and racks) stands outdoors, every piece of it.
const THIRD_CUT_NAMESPACE = "authored-revised-work-yards";
const THIRD_CUT_ITEM_COUNT = 25;
// The props drawn for the project are sources of their own as well. A game can leave some of
// them out, so only the sets everybody has are counted: none of the others furnishes a home.
const DRAWN = "authored-drawn-";
// A home in three states (2026-12-27) is two more: the bathroom and kitchen, and
// the worn states of furniture the game had. All of it furnishes a home.
const HOME_STATES_NAMESPACES = ["authored-drawn-home", "authored-drawn-home-worn"];
const HOME_STATES_ITEM_COUNT = 133;
// The bunker and the workshop, in three states as well (2026-12-27).
const SHELTER_NAMESPACE = "authored-drawn-shelter";
const SHELTER_ITEM_COUNT = 84;
// Food, beds and everyday things out of LPC Revised (2026-12-28), on three sheets, and
// what grows, pecks and floats in the starter town (2026-12-30), on a fourth.
const EVERYDAY = "authored-everyday-";
const EVERYDAY_ITEM_COUNT = 167;
// Market stalls with cloth roofs (2026-12-28).
const MARKET_STALLS = "authored-market-stalls";
const MARKET_STALL_COUNT = 6;
const COUNTED_ITEM_COUNT =
  BASELINE_ITEM_COUNT +
  HOME_FURNISHING_ITEM_COUNT +
  SECOND_CUT_OUTDOOR_ITEM_COUNT +
  THIRD_CUT_ITEM_COUNT +
  HOME_STATES_ITEM_COUNT +
  SHELTER_ITEM_COUNT +
  EVERYDAY_ITEM_COUNT +
  MARKET_STALL_COUNT;
const HOME_FURNISHING_TAG = "mt-home-furnishing";
const EXPECTED_HOME_FURNISHING_PREFABS = [
  "BED_SINGLE_BROWN_HORIZONTAL",
  "BED_SINGLE_BROWN_VERTICAL",
  "CANDLESTICK_LIT",
  "CHAIR_N",
  "CHAIR_S",
  "END_TABLE_DARK_BROWN",
  "FLOOR_LAMP_WARM",
  "PAINTING_STILL_LIFE_YELLOW",
  "RUG_DIAMOND_DARK_PURPLE",
  "RUG_VINE_RUST",
  "SOFA_TAN",
  "STOOL_DARK_BROWN",
  "STOOL_RED_BROWN",
  "TABLE_ROUND",
  "WALL_MIRROR_OVAL",
  "WALL_SCONCE_LIT",
  // The second cut of LPC Revised (2026-12-23): seats from every side, card
  // tables, lamps with their unlit twins, the cast-iron stove.
  "ARMCHAIR_BROWN_E",
  "ARMCHAIR_BROWN_N",
  "ARMCHAIR_BROWN_S",
  "ARMCHAIR_BROWN_W",
  "ARMCHAIR_CREAM_E",
  "ARMCHAIR_CREAM_N",
  "ARMCHAIR_CREAM_S",
  "ARMCHAIR_CREAM_W",
  "ARMCHAIR_GREEN_E",
  "ARMCHAIR_GREEN_N",
  "ARMCHAIR_GREEN_S",
  "ARMCHAIR_GREEN_W",
  "BRASS_SCONCE_LIT",
  "BRASS_SCONCE_UNLIT",
  "CANDLE_STAND_LIT_A",
  "CANDLE_STAND_LIT_B",
  "CANDLE_STAND_UNLIT",
  "CARD_TABLE_CREAM",
  "CARD_TABLE_CREAM_END",
  "CARD_TABLE_CREAM_SMALL",
  "CARD_TABLE_DARK",
  "CARD_TABLE_DARK_END",
  "CARD_TABLE_DARK_SMALL",
  "CAST_IRON_STOVE",
  "CAST_IRON_STOVE_FIRE_A",
  "CAST_IRON_STOVE_FIRE_B",
  "CAST_IRON_STOVE_FIRE_C",
  "CAST_IRON_STOVE_FIRE_OUT",
  "CAST_IRON_STOVE_PIPE",
  "FLOOR_LAMP_WOOD_LIT",
  "FLOOR_LAMP_WOOD_UNLIT",
  "PAPER_LOOSE",
  "PAPER_STACK",
  "PLANK_CHAIR_E",
  "PLANK_CHAIR_N",
  "PLANK_CHAIR_S",
  "PLANK_CHAIR_W",
  "PLANK_STOOL",
  "SOFA_BROWN_E",
  "SOFA_BROWN_N",
  "SOFA_BROWN_S",
  "SOFA_BROWN_W",
  "SOFA_TAN_E",
  "SOFA_TAN_N",
  "SOFA_TAN_W",
  "TABLE_CANDLE_LIT_A",
  "TABLE_CANDLE_LIT_B",
  "TABLE_CANDLE_UNLIT",
  "TABLE_LAMP_GLASS_LIT",
  "TABLE_LAMP_GLASS_UNLIT",
  "WALL_LAMP_GLASS_LIT",
  "WALL_LAMP_GLASS_UNLIT",
] as const;
const EXPECTED_HOME_FURNISHING_COLLISION_ROWS = {
  BED_SINGLE_BROWN_HORIZONTAL: [1, 1, 1],
  BED_SINGLE_BROWN_VERTICAL: [1, 1],
  CANDLESTICK_LIT: null,
  CHAIR_N: [1],
  CHAIR_S: [1],
  END_TABLE_DARK_BROWN: [1],
  FLOOR_LAMP_WARM: [1],
  PAINTING_STILL_LIFE_YELLOW: null,
  RUG_DIAMOND_DARK_PURPLE: null,
  RUG_VINE_RUST: null,
  SOFA_TAN: [1, 1, 1],
  STOOL_DARK_BROWN: [1],
  STOOL_RED_BROWN: [1],
  TABLE_ROUND: [1],
  WALL_MIRROR_OVAL: null,
  WALL_SCONCE_LIT: null,
  // A sofa seen end on runs two tiles back from its foot.
  ARMCHAIR_BROWN_E: [1],
  ARMCHAIR_BROWN_N: [1],
  ARMCHAIR_BROWN_S: [1],
  ARMCHAIR_BROWN_W: [1],
  ARMCHAIR_CREAM_E: [1],
  ARMCHAIR_CREAM_N: [1],
  ARMCHAIR_CREAM_S: [1],
  ARMCHAIR_CREAM_W: [1],
  ARMCHAIR_GREEN_E: [1],
  ARMCHAIR_GREEN_N: [1],
  ARMCHAIR_GREEN_S: [1],
  ARMCHAIR_GREEN_W: [1],
  BRASS_SCONCE_LIT: null,
  BRASS_SCONCE_UNLIT: null,
  CANDLE_STAND_LIT_A: [1],
  CANDLE_STAND_LIT_B: [1],
  CANDLE_STAND_UNLIT: [1],
  CARD_TABLE_CREAM: [1, 1],
  CARD_TABLE_CREAM_END: [1],
  CARD_TABLE_CREAM_SMALL: [1],
  CARD_TABLE_DARK: [1, 1],
  CARD_TABLE_DARK_END: [1],
  CARD_TABLE_DARK_SMALL: [1],
  CAST_IRON_STOVE: [1],
  CAST_IRON_STOVE_FIRE_A: null,
  CAST_IRON_STOVE_FIRE_B: null,
  CAST_IRON_STOVE_FIRE_C: null,
  CAST_IRON_STOVE_FIRE_OUT: null,
  CAST_IRON_STOVE_PIPE: null,
  FLOOR_LAMP_WOOD_LIT: [1],
  FLOOR_LAMP_WOOD_UNLIT: [1],
  PAPER_LOOSE: null,
  PAPER_STACK: null,
  PLANK_CHAIR_E: [1],
  PLANK_CHAIR_N: [1],
  PLANK_CHAIR_S: [1],
  PLANK_CHAIR_W: [1],
  PLANK_STOOL: [1],
  SOFA_BROWN_E: [[1], [1]],
  SOFA_BROWN_N: [1, 1, 1],
  SOFA_BROWN_S: [1, 1, 1],
  SOFA_BROWN_W: [[1], [1]],
  SOFA_TAN_E: [[1], [1]],
  SOFA_TAN_N: [1, 1, 1],
  SOFA_TAN_W: [[1], [1]],
  TABLE_CANDLE_LIT_A: null,
  TABLE_CANDLE_LIT_B: null,
  TABLE_CANDLE_UNLIT: null,
  TABLE_LAMP_GLASS_LIT: null,
  TABLE_LAMP_GLASS_UNLIT: null,
  WALL_LAMP_GLASS_LIT: null,
  WALL_LAMP_GLASS_UNLIT: null,
} satisfies Record<(typeof EXPECTED_HOME_FURNISHING_PREFABS)[number], number[] | number[][] | null>;
const HYDRATED_COLLECTION_ROOT = fileURLToPath(
  new URL("../../../assets/lpc-composed/props/", import.meta.url),
);

function isHomeState(item: WorldPropAssetManifestItemV1): boolean {
  return HOME_STATES_NAMESPACES.includes(item.namespace);
}

/** One of the home pieces the game had before they came in three states. */
function isHomeFurnishing(item: WorldPropAssetManifestItemV1): boolean {
  return (
    !isHomeState(item) &&
    !item.namespace.startsWith(EVERYDAY) &&
    item.tags.length === 1 &&
    item.tags[0] === HOME_FURNISHING_TAG
  );
}

/** One of the props the editor's collection held before any set was added. */
function isOriginal(item: WorldPropAssetManifestItemV1): boolean {
  return (
    !isHomeFurnishing(item) &&
    !isHomeState(item) &&
    item.namespace !== SECOND_CUT_NAMESPACE &&
    item.namespace !== THIRD_CUT_NAMESPACE &&
    !item.namespace.startsWith(DRAWN) &&
    !item.namespace.startsWith(EVERYDAY) &&
    item.namespace !== MARKET_STALLS
  );
}

function collectionProjection(
  manifest = buildWorldPropAssetManifest(),
  include: (item: WorldPropAssetManifestItemV1) => boolean = () => true,
) {
  const collection = manifest.items
    .filter(include)
    .map((item) => ({
      id: item.manifestKey,
      name: item.displayName,
      tags: item.tags,
      imagePath: item.imagePath,
      direction: "Down",
      color: "default",
      ...(item.collisionGrid === null ? {} : { collisionGrid: item.collisionGrid }),
    }))
    .sort(
      (left, right) =>
        (left.tags[0]! < right.tags[0]! ? -1 : left.tags[0]! > right.tags[0]! ? 1 : 0) ||
        (left.name < right.name ? -1 : left.name > right.name ? 1 : 0) ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    );
  return {
    collectionName: manifest.collectionName,
    tags: [],
    version: "1",
    collection,
  };
}

function cloneItem(item: WorldPropAssetManifestItemV1): WorldPropAssetManifestItemV1 {
  return structuredClone(item);
}

describe("world prop asset manifest", () => {
  it("adds one filterable home set without drifting the original editor projection", () => {
    const manifest = buildWorldPropAssetManifest();
    const ids = manifest.items.map((item) => item.manifestKey);
    const homeFurnishings = manifest.items.filter(isHomeFurnishing);
    const originalItems = manifest.items.filter(isOriginal);
    const secondCut = manifest.items.filter((item) => item.namespace === SECOND_CUT_NAMESPACE);
    const thirdCut = manifest.items.filter((item) => item.namespace === THIRD_CUT_NAMESPACE);
    const drawn = manifest.items.filter(
      (item) =>
        item.namespace.startsWith(DRAWN) &&
        item.namespace !== SHELTER_NAMESPACE &&
        !isHomeState(item),
    );
    const compactBaselineProjection = JSON.stringify(collectionProjection(manifest, isOriginal));

    expect(manifest).toMatchObject({
      schemaVersion: "asset-manifest@1",
      assetType: "world_prop",
      collectionName: "World Props",
      itemCount: COUNTED_ITEM_COUNT + drawn.length,
    });
    expect(new Set(ids).size).toBe(manifest.itemCount);
    const packs = new Set(manifest.items.map((item) => item.sourceAtlas.packName));
    expect([...packs].filter((name) => !name.startsWith(`props-${DRAWN}`))).toHaveLength(33);
    expect(new Set(manifest.items.map((item) => item.presentationCategory)).size).toBe(59);
    expect(homeFurnishings).toHaveLength(HOME_FURNISHING_ITEM_COUNT);
    expect(originalItems).toHaveLength(BASELINE_ITEM_COUNT);
    expect(secondCut).toHaveLength(SECOND_CUT_ITEM_COUNT);
    expect(secondCut.filter((item) => !isHomeFurnishing(item))).toHaveLength(
      SECOND_CUT_OUTDOOR_ITEM_COUNT,
    );
    // The work yards add no set of their own to the editor: each piece is
    // filed with a set that was already there.
    expect(thirdCut).toHaveLength(THIRD_CUT_ITEM_COUNT);
    expect(thirdCut.some(isHomeFurnishing)).toBe(false);
    expect(new Set(thirdCut.map((item) => item.presentationCategory))).toEqual(
      new Set(["mt-blacksmithing", "mt-civic-fixture", "mt-farm-furnishing"]),
    );
    // Nor do the drawn props: every one is filed with a set the editor already
    // had (the count of sets above is unchanged).
    const setsBefore = new Set(
      manifest.items
        .filter((item) => !item.namespace.startsWith(DRAWN))
        .map((item) => item.presentationCategory),
    );
    expect(drawn.some(isHomeFurnishing)).toBe(false);
    expect(drawn.filter((item) => !setsBefore.has(item.presentationCategory))).toEqual([]);
    // The everyday set adds two sets to the editor: food, and what stands in gardens and yards.
    const everyday = manifest.items.filter((item) => item.namespace.startsWith(EVERYDAY));
    expect(everyday).toHaveLength(EVERYDAY_ITEM_COUNT);
    expect(new Set(everyday.map((item) => item.presentationCategory))).toEqual(
      new Set([HOME_FURNISHING_TAG, "mt-food", "mt-settlement-decor"]),
    );
    // The stalls are filed with the market's other pieces.
    const stalls = manifest.items.filter((item) => item.namespace === MARKET_STALLS);
    expect(stalls).toHaveLength(MARKET_STALL_COUNT);
    expect(stalls.filter((item) => !setsBefore.has(item.presentationCategory))).toEqual([]);
    const homeStates = manifest.items.filter(isHomeState);
    expect(homeStates).toHaveLength(HOME_STATES_ITEM_COUNT);
    expect(homeStates.filter((item) => !setsBefore.has(item.presentationCategory))).toEqual([]);
    const shelter = manifest.items.filter((item) => item.namespace === SHELTER_NAMESPACE);
    expect(shelter).toHaveLength(SHELTER_ITEM_COUNT);
    expect(shelter.some(isHomeFurnishing)).toBe(false);
    expect(shelter.filter((item) => !setsBefore.has(item.presentationCategory))).toEqual([]);
    expect(homeFurnishings.map((item) => item.prefabName).sort()).toEqual(
      [...EXPECTED_HOME_FURNISHING_PREFABS].sort(),
    );
    expect(homeFurnishings.every((item) => item.presentationCategory === HOME_FURNISHING_TAG)).toBe(
      true,
    );
    expect(createHash("sha256").update(compactBaselineProjection).digest("hex")).toBe(
      BASELINE_COLLECTION_PROJECTION_SHA256,
    );
  });

  it("gives every state of a piece the same shape, so one can stand in another's place", () => {
    const { items } = buildWorldPropAssetManifest();
    const byName = new Map(items.map((item) => [item.prefabName, item]));
    const worn = items.filter(
      (item) =>
        (isHomeState(item) || item.namespace === SHELTER_NAMESPACE) &&
        /_(RUINED|PATCHED)/u.test(item.prefabName),
    );
    expect(worn).toHaveLength(137);
    for (const item of worn) {
      const good = byName.get(item.prefabName.replace(/_(RUINED|PATCHED)/u, ""));
      expect(good, item.prefabName).toBeDefined();
      const { x: _x, y: _y, ...shape } = item.geometry;
      expect(good!.geometry, item.prefabName).toMatchObject(shape);
      expect(good!.collisionGrid, item.prefabName).toEqual(item.collisionGrid);
      expect(good!.class, item.prefabName).toBe(item.class);
    }
  });

  it("keeps the domestic set safe for the actual seven-by-five player-home interior", () => {
    const manifest = buildWorldPropAssetManifest();
    const homeFurnishings = manifest.items.filter(isHomeFurnishing);
    const byKey = new Map(homeFurnishings.map((item) => [item.manifestKey, item]));

    expect(homeFurnishings).toHaveLength(HOME_FURNISHING_ITEM_COUNT);
    for (const item of homeFurnishings) {
      expect(item.tags, item.manifestKey).toEqual([HOME_FURNISHING_TAG]);
      expect(item.imagePath, item.manifestKey).toBe(
        `props/${item.namespace}/${item.prefabName}.png`,
      );
      expect(item.imagePath, item.manifestKey).not.toMatch(/(?:^|\/)\.\.(?:\/|$)|\\/u);
      expect(item.electedLicense, item.manifestKey).toBe("CC-BY-SA-4.0");
      expect(item.licenseShareAlike, item.manifestKey).toBe(true);

      const { footprint, footprintRows } = item.geometry;
      const expectedCollisionRow =
        EXPECTED_HOME_FURNISHING_COLLISION_ROWS[
          item.prefabName as keyof typeof EXPECTED_HOME_FURNISHING_COLLISION_ROWS
        ];
      if (expectedCollisionRow === null) {
        expect(footprintRows, item.manifestKey).toBe(0);
        expect(item.collisionGrid, item.manifestKey).toBeNull();
      } else {
        // A player home's floor is 7x5 inside the 9x7 shell. A domestic
        // object's occupied band must remain a small contact strip, never a
        // room-consuming sprite-sized rectangle. Only a sofa seen end on
        // stands on two rows.
        const expectedRows = (
          Array.isArray(expectedCollisionRow[0]) ? expectedCollisionRow : [expectedCollisionRow]
        ) as number[][];
        expect(footprint.width, item.manifestKey).toBeLessThanOrEqual(3);
        expect(footprintRows, item.manifestKey).toBe(expectedRows.length);
        expect(footprintRows, item.manifestKey).toBeLessThanOrEqual(2);
        expect(footprint.x, item.manifestKey).toBe(0);
        expect(footprint.width, item.manifestKey).toBe(expectedRows[0]!.length);
        expect(item.collisionGrid, item.manifestKey).toEqual([
          ...Array.from({ length: item.geometry.overheadRows }, () =>
            Array(item.geometry.width).fill(0),
          ),
          ...expectedRows,
        ]);
        expect(footprint.width * footprintRows, item.manifestKey).toBeLessThan(7);
      }
    }

    expect(byKey.get("mt:authored-lpcu-domestic:CHAIR_N")).toMatchObject({
      geometry: {
        width: 1,
        height: 1,
        footprintRows: 1,
        footprint: { x: 0, width: 1 },
      },
      collisionGrid: [[1]],
    });
    expect(byKey.get("mt:authored-lpcu-domestic:CHAIR_S")).toMatchObject({
      geometry: {
        width: 1,
        height: 1,
        footprintRows: 1,
        footprint: { x: 0, width: 1 },
      },
      collisionGrid: [[1]],
    });
    // Promotion intentionally trims the transparent upper cell from the old
    // 1x2 LPCU atlas extent while retaining the same one-cell contact area.
    expect(byKey.get("mt:authored-lpcu-domestic:TABLE_ROUND")).toMatchObject({
      geometry: {
        width: 1,
        height: 1,
        footprintRows: 1,
        footprint: { x: 0, width: 1 },
      },
      collisionGrid: [[1]],
    });
  });

  it("resolves every domestic image path when the licensed collection is hydrated", () => {
    if (!existsSync(HYDRATED_COLLECTION_ROOT)) return;

    const homeFurnishings = buildWorldPropAssetManifest().items.filter(isHomeFurnishing);
    expect(homeFurnishings).toHaveLength(HOME_FURNISHING_ITEM_COUNT);
    for (const item of homeFurnishings) {
      const image = join(HYDRATED_COLLECTION_ROOT, ...item.imagePath.split("/"));
      expect(existsSync(image) && lstatSync(image).isFile(), item.imagePath).toBe(true);
    }
  });

  it("names props in words, each its own, never by a letter or a place on a sheet", () => {
    const { items } = buildWorldPropAssetManifest();
    const own = new Set(items.map(({ prefabName }) => prefabName));
    expect(Object.keys(PROP_DISPLAY_NAMES).filter((name) => !own.has(name))).toEqual([]);
    const names = Object.values(PROP_DISPLAY_NAMES);
    const others = items.filter(({ prefabName }) => !PROP_DISPLAY_NAMES[prefabName]);
    const all = [...names, ...others.map(({ displayName }) => displayName)];
    expect(all.filter((name, at) => all.indexOf(name) !== at)).toEqual([]);
    // N, E, S and W say which way a prop faces.
    const code = / (?:R\d+C\d+(?: \d+)?|(?![NESW]$)[A-Z]\d*|\d+)$/u;
    expect(others.map(({ displayName }) => displayName).filter((name) => code.test(name))).toEqual(
      [],
    );
  });

  it("preserves stable legacy and promoted identity, geometry, taxonomy, and license facts", () => {
    const manifest = buildWorldPropAssetManifest();
    const byKey = new Map(manifest.items.map((item) => [item.manifestKey, item]));

    expect(byKey.get("mt:trees-dead:TREE_DEAD_LARGE")).toMatchObject({
      displayName: "Tree Dead Large",
      presentationCategory: "mt-flora",
      tags: ["mt-flora"],
      imagePath: "props/trees-dead/TREE_DEAD_LARGE.png",
      class: "flora",
      sourceAtlas: {
        path: expect.stringMatching(/^assets\/lpc-composed\//),
        packName: "props-trees",
        tileSize: 32,
      },
      geometry: {
        width: 9,
        height: 10,
        footprintRows: 3,
        overheadRows: 7,
        footprint: { x: 3, width: 3 },
      },
      electedLicense: "CC-BY-SA-4.0",
      licenseShareAlike: true,
    });
    expect(byKey.get("mt:reviewed-city-inside:BRAZIER_BOWL_UNLIT")).toMatchObject({
      displayName: "Brazier Bowl Unlit",
      presentationCategory: "mt-furnishing",
      tags: ["mt-furnishing"],
      imagePath: "props/reviewed-city-inside/BRAZIER_BOWL_UNLIT.png",
      collisionGrid: [[1]],
    });
  });

  it("hashes immutable source facts but not editable presentation defaults", () => {
    const item = buildWorldPropAssetManifest().items[0]!;
    const presentationEdit = cloneItem(item);
    presentationEdit.displayName = "A staff-facing rename";
    presentationEdit.presentationCategory = "mt-other";
    presentationEdit.tags = ["mt-other"];
    expect(worldPropSourceDigest(presentationEdit)).toBe(item.sourceDigest);

    const geometryDrift = cloneItem(item);
    geometryDrift.geometry.x += 1;
    expect(worldPropSourceDigest(geometryDrift)).not.toBe(item.sourceDigest);
  });

  it("fails health on geometry, collision, license, identity, or digest drift", () => {
    const healthy = buildWorldPropAssetManifest();
    expect(worldPropManifestHealthIssues(healthy)).toEqual([]);

    const unhealthy = structuredClone(healthy);
    const item = unhealthy.items[0]!;
    item.geometry.footprint.width = item.geometry.width + 1;
    item.collisionGrid = [[7]];
    item.licenseShareAlike = false;
    item.manifestKey = `${item.manifestKey}-renamed`;
    unhealthy.items.push(structuredClone(unhealthy.items[1]!));

    expect(worldPropManifestHealthIssues(unhealthy).join("\n")).toMatch(
      /stable id|footprint exceeds|collisionGrid|licenseShareAlike|duplicated|sourceDigest/,
    );
  });

  it("keeps the tracked generated API input byte-for-byte current", () => {
    expect(readFileSync(WORLD_PROP_MANIFEST_OUTPUT, "utf8")).toBe(renderWorldPropAssetManifest());
    expect(() => generateWorldPropAssetManifest(true)).not.toThrow();
  });
});
