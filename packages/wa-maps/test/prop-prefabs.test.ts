import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { PROP_PREFAB_SHEETS } from "../packs/prop-prefabs.generated.ts";
import { PROMOTED_PROP_PREFAB_SHEETS } from "../packs/prop-prefabs.promoted.generated.ts";
import { ENGINE_PROP_PACKS, PROPS, PROP_SEMANTICS } from "../packs/prop-prefabs.ts";
import { CARS } from "../packs/wrecks.ts";

describe("prop prefab catalog (owner-reviewed markup)", () => {
  it("flat namespace holds every sheet prefab (no cross-sheet collisions)", () => {
    const perSheet = Object.values(PROP_PREFAB_SHEETS).reduce(
      (n, s) => n + Object.keys(s.prefabs).length,
      0,
    );
    const promoted = Object.values(PROMOTED_PROP_PREFAB_SHEETS).reduce(
      (n, s) => n + Object.keys(s.prefabs).length,
      0,
    );
    assert.equal(Object.keys(PROPS).length, perSheet + promoted + Object.keys(CARS).length);
    assert.equal(Object.keys(PROP_SEMANTICS).length, promoted);
  });

  it("lists the promoted sheets in the order the promotion tool writes them", () => {
    // Any other order and regen-assets.py takes the next run for a change of packs, and stops.
    const keys = Object.keys(PROMOTED_PROP_PREFAB_SHEETS);
    assert.deepEqual(keys, [...keys].sort());
    for (const [key, { prefabs }] of Object.entries(PROMOTED_PROP_PREFAB_SHEETS)) {
      assert.deepEqual(Object.keys(prefabs), Object.keys(prefabs).sort(), key);
    }
  });

  it("every prefab sits inside its composed atlas grid", () => {
    const packs = new Map(ENGINE_PROP_PACKS.map((p) => [p.pack.name, p.pack]));
    for (const [name, prefab] of Object.entries(PROPS)) {
      const pack = packs.get(prefab.pack);
      assert.ok(pack, `${name}: unknown pack ${prefab.pack}`);
      assert.ok(prefab.w >= 1 && prefab.h >= 1, `${name}: empty extent`);
      assert.ok(prefab.x >= 0 && prefab.x + prefab.w <= pack!.columns, `${name}: x overflow`);
      assert.ok(
        prefab.y >= 0 && (prefab.y + prefab.h) * pack!.tileHeight <= pack!.imageHeight,
        `${name}: y overflow`,
      );
    }
  });

  it("footprints stay within their extents", () => {
    for (const [name, prefab] of Object.entries(PROPS)) {
      assert.ok(
        prefab.footprintRows >= 0 && prefab.footprintRows <= prefab.h,
        `${name}: footprintRows ${prefab.footprintRows} outside 0..${prefab.h}`,
      );
      if (prefab.footprint) {
        assert.ok(
          prefab.footprint.x >= 0 &&
            prefab.footprint.w >= 1 &&
            prefab.footprint.x + prefab.footprint.w <= prefab.w,
          `${name}: footprint inset outside extent`,
        );
      }
    }
  });

  it("exposes accepted semantic metadata for every promoted prefab", () => {
    for (const sheet of Object.values(PROMOTED_PROP_PREFAB_SHEETS)) {
      for (const [name, prefab] of Object.entries(sheet.prefabs)) {
        assert.deepEqual(PROP_SEMANTICS[name], {
          class: prefab.class,
          semanticRoles: prefab.semanticRoles,
          zoneTags: prefab.zoneTags,
          terrainTags: prefab.terrainTags,
          placementAnchors: prefab.placementAnchors,
          source: prefab.source,
        });
      }
    }
  });

  it("classes route stamping behavior per sheet", () => {
    for (const [name, prefab] of Object.entries(PROPS)) {
      if (name.startsWith("TREE_")) assert.equal(prefab.class, "flora");
      if (name.startsWith("DOOR_") || name.startsWith("WINDOW_"))
        assert.equal(prefab.class, "wall-mount", name);
      if (name.startsWith("CAR_")) {
        assert.equal(prefab.class, "vehicle");
        assert.ok(
          prefab.footprintRows >= 2 && prefab.footprintRows < prefab.h,
          `${name}: a figure can stand behind a vehicle, and not in it`,
        );
      }
    }
  });

  it("applies semantic overrides and retires the contaminated tree crop", () => {
    assert.equal(PROPS.SAND_CRATER?.class, "ground-decal");
    assert.equal(PROPS.PUDDLE_SMALL?.class, "ground-decal");
    assert.equal(PROPS.DEADTREE_BONSAI?.class, "flora");
    assert.equal(PROPS.DEADTREE_TALL, undefined);
  });

  it("hero pieces from the review survive with their curated names", () => {
    for (const hero of [
      "TREE_DEAD_LARGE",
      "DOOR_RUSTIC_RED",
      "CAR_POLICE_SIDE_E",
      "CAULDRON_BREW",
      "STILL_ALCHEMY",
      "WARDROBE_DARK",
    ]) {
      assert.ok(PROPS[hero], `${hero} missing from PROPS`);
    }
  });
});
