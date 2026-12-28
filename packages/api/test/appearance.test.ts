import { describe, expect, it } from "vitest";
import { appearanceForDerive } from "../src/appearance.ts";

describe("appearanceForDerive — canonical shape (Increment 2 P1)", () => {
  const base = { bodyType: "male", bodyBase: "human", skinTint: "light" };

  it("nests layers under `layers` and drops null selections", () => {
    const d = appearanceForDerive({
      ...base,
      layers: { hair: { stem: "hair_afro", color: "black" }, hat: null },
    });
    expect(d).toEqual({
      body_type: "male",
      body_base: "human",
      skin: "light",
      layers: { hair: { stem: "hair_afro", color: "black" } },
    });
  });

  it("legacy slot keys and canonical type_names derive IDENTICALLY (hash-stable)", () => {
    // #1 risk guard: an old-shape row and the equivalent full-catalog row must produce
    // deep-equal derive output — so the eager/lazy/preview hashes can never disagree
    // (server.py canonicalizes with sort_keys, so deep-equal ⇒ identical hash).
    const legacy = appearanceForDerive({
      ...base,
      layers: {
        torso: { stem: "torso_clothes_longsleeve", color: "black" },
        feet: { stem: "feet_boots_basic", color: "brown" },
        headwear: { stem: "hat_helmet_xeon", color: "steel" },
        hair: { stem: "hair_afro", color: "blonde" },
      },
    });
    const canonical = appearanceForDerive({
      ...base,
      layers: {
        clothes: { stem: "torso_clothes_longsleeve", color: "black" },
        shoes: { stem: "feet_boots_basic", color: "brown" },
        hat: { stem: "hat_helmet_xeon", color: "steel" },
        hair: { stem: "hair_afro", color: "blonde" },
      },
    });
    expect(legacy).toEqual(canonical);
  });

  it("carries marker_body only when set", () => {
    expect(appearanceForDerive({ ...base, layers: {}, markerBody: "undead" })).toHaveProperty(
      "marker_body",
      "undead",
    );
    expect(appearanceForDerive({ ...base, layers: {} })).not.toHaveProperty("marker_body");
  });
});
