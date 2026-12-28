import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  getPropFlickerCycle,
  PROP_FLICKER_SETS,
  setGameFlicker,
} from "../../../rpgjs/src/shared/prop-flicker.ts";
import { flickerSets } from "../src/light/flicker.ts";
import type { WorldPropAssetManifestV1 } from "../src/asset-library/prop-asset-manifest.ts";

const manifest = JSON.parse(
  readFileSync(new URL("../generated/prop-asset-manifest.json", import.meta.url), "utf8"),
) as WorldPropAssetManifestV1;
const itemsById = new Map(manifest.items.map((item) => [item.manifestKey, item]));

describe("hand-placed prop flicker", () => {
  it("plays the same sets as the fires compiled into the map", () => {
    const played = PROP_FLICKER_SETS.map(({ frames, duration }) => ({ frames, duration }));
    for (const set of flickerSets()) expect(played).toContainEqual(set);
  });

  it("only names drawings in the collection that can stand in for each other", () => {
    const namespaces = new Set(manifest.items.map(({ namespace }) => namespace));
    // Some are a game's own.
    const sets = PROP_FLICKER_SETS.filter(({ namespace }) => namespaces.has(namespace));
    expect(sets.length).toBeGreaterThanOrEqual(flickerSets().length);
    for (const set of sets) {
      const items = set.frames.map((frame) => itemsById.get(`mt:${set.namespace}:${frame}`));
      expect(new Set(set.frames).size, set.frames.join()).toBeGreaterThan(1);
      for (const item of items) {
        expect(item, set.frames.join()).toBeDefined();
        // A drawing of another size or footprint would make the prop jump or
        // disagree with the collision it was placed with.
        expect(item!.geometry.width).toBe(items[0]!.geometry.width);
        expect(item!.geometry.height).toBe(items[0]!.geometry.height);
        expect(item!.collisionGrid).toEqual(items[0]!.collisionGrid);
      }
    }
  });

  it("starts each prop on the drawing that was placed", () => {
    expect(getPropFlickerCycle("mt:reviewed-medieval:CAMPFIRE_B")).toEqual({
      prefabIds: ["CAMPFIRE_B", "CAMPFIRE_C", "CAMPFIRE_G", "CAMPFIRE_A"].map(
        (name) => `mt:reviewed-medieval:${name}`,
      ),
      duration: 200,
    });
    expect(getPropFlickerCycle("mt:reviewed-city-inside:BRAZIER_BOWL_UNLIT")).toBeUndefined();
  });

  it("plays a game's own beside the engine's", () => {
    const fire = getPropFlickerCycle("mt:reviewed-medieval:CAMPFIRE_A");
    const [a, b] = ["mt:authored-mill:PUMP_A", "mt:authored-mill:PUMP_B"];
    setGameFlicker([{ prefabIds: [a, b, a], duration: 120 }]);
    expect(getPropFlickerCycle(b)).toEqual({ prefabIds: [b, a, a], duration: 120 });
    expect(getPropFlickerCycle(a)?.prefabIds).toEqual([a, b, a]);
    expect(getPropFlickerCycle("mt:reviewed-medieval:CAMPFIRE_A")).toEqual(fire);
    setGameFlicker([]);
    expect(getPropFlickerCycle(a)).toBeUndefined();
  });
});
