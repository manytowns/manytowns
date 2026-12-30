import { describe, expect, it } from "vitest";
import type { CharacterAppearanceValues } from "./player-management/appearance.ts";
import {
  GENERATED_APPEARANCE_SLOTS,
  generateAppearance,
  omittedRequiredAppearanceSlots,
  selectableCatalogProjection,
  type GeneratedAppearanceSlot,
  type GeneratedCharacterAppearanceValues,
  type SelectableCatalogProjection,
  type SelectableCatalogProjectionItem,
} from "./appearance-generator.ts";
import { CALM, COSTUME, NATURAL_SKINS } from "./appearance-wardrobe.ts";
import type { AvatarAssetOverlay } from "./asset-registry/types.ts";
import { getCatalog, wearersOf } from "./lpc-catalog.ts";

const ALL_BODY_TYPES = ["male", "female", "muscular", "teen"] as const;
const look = {
  bodyBase: "zombie" as const,
  skinTint: "olive",
  paletteClass: "toxic_twilight",
  markerBody: "marker_zombie",
};

function item(
  typeName: string,
  variants: readonly string[],
  supportedBodyTypes: readonly string[] = ALL_BODY_TYPES,
  matchBodyColor = false,
): SelectableCatalogProjectionItem {
  return { typeName, variants, supportedBodyTypes, matchBodyColor };
}

function fullProjection(): SelectableCatalogProjection {
  return {
    eye_b: item("eye_color", ["brown", "green", "purple"]),
    eye_a: item("eye_color", ["blue", "gray"]),
    hair_b: item("hair", ["black", "blue", "chestnut", "pink"]),
    hair_a: item("hair", ["ash", "green", "raven", "white"]),
    clothes_b: item("clothes", ["black", "brown", "pink", "red"]),
    clothes_a: item("clothes", ["gray", "purple", "tan"]),
    legs_b: item("legs", ["brown", "navy", "slate"]),
    legs_a: item("legs", ["charcoal", "orange", "walnut"]),
    shoes_b: item("shoes", ["black", "blue", "leather"]),
    shoes_a: item("shoes", ["gray", "rose", "tan"]),
    ignored_hat: item("hat", ["black"]),
  };
}

function generated(
  seed: string,
  policy: "npc" | "starter" = "npc",
  selectable: SelectableCatalogProjection = fullProjection(),
  bodyType = "male",
): GeneratedCharacterAppearanceValues {
  return generateAppearance({ seed, policy, bodyType, look, selectable });
}

function assertSelectionsBelongToProjection(
  appearance: GeneratedCharacterAppearanceValues,
  projection: SelectableCatalogProjection,
): void {
  for (const [slot, selection] of Object.entries(appearance.layers)) {
    if (!selection) continue;
    const projected = projection[selection.stem];
    expect(projected, selection.stem).toBeDefined();
    expect(projected!.typeName).toBe(slot);
    expect(projected!.supportedBodyTypes).toContain(appearance.bodyType);
    expect(projected!.variants).toContain(selection.color);
  }
}

describe("generated default appearance", () => {
  it("is byte-identical for one character id and varies across character ids", () => {
    const first = generated("11111111-1111-4111-8111-111111111111");
    const repeated = generated("11111111-1111-4111-8111-111111111111");
    const different = generated("22222222-2222-4222-8222-222222222222");

    expect(JSON.stringify(repeated.layers)).toBe(JSON.stringify(first.layers));
    expect(different.layers).not.toEqual(first.layers);
  });

  it("emits only selectable, body-compatible stems and their own colors", () => {
    const projection = fullProjection();
    for (let index = 0; index < 50; index += 1) {
      assertSelectionsBelongToProjection(
        generated(`catalog-check-${index}`, "npc", projection),
        projection,
      );
    }
  });

  it("adapts overlays through the creator selection policy", () => {
    const overlay = (typeName: string, variants: string[]) =>
      ({
        catalogItem: {
          typeName,
          variants,
          supportedBodyTypes: ["male"],
          matchBodyColor: false,
        },
      }) as AvatarAssetOverlay;
    const overlays = {
      allowed_hair: overlay("hair", ["black"]),
      disabled_hair: overlay("hair", ["pink"]),
    };
    const projection = selectableCatalogProjection(overlays, {
      isSelectable: (stem) => stem === "allowed_hair",
    });

    expect(projection).toEqual({
      allowed_hair: {
        typeName: "hair",
        variants: ["black"],
        // Clothes for a man's body fit a muscular one.
        supportedBodyTypes: ["male", "muscular"],
        matchBodyColor: false,
      },
    });
    expect(generated("adapter", "npc", projection).layers.hair).toEqual({
      stem: "allowed_hair",
      color: "black",
    });
  });

  it("takes any color of a part that has none of the wanted ones", () => {
    const fallbackOnly = {
      hair_fallback: item("hair", ["teal"]),
      clothes_fallback: item("clothes", ["cerulean"]),
      legs_fallback: item("legs", ["steel"]),
      shoes_fallback: item("shoes", ["bronze"]),
    };
    for (const policy of ["npc", "starter"] as const) {
      expect(generated("fallback", policy, fallbackOnly).layers).toEqual({
        hair: { stem: "hair_fallback", color: "teal" },
        clothes: { stem: "clothes_fallback", color: "cerulean" },
        legs: { stem: "legs_fallback", color: "steel" },
        shoes: { stem: "shoes_fallback", color: "bronze" },
      });
    }
  });

  it("respects every body type currently offered by the creator", () => {
    const projection: Record<string, SelectableCatalogProjectionItem> = {};
    for (const slot of GENERATED_APPEARANCE_SLOTS) {
      for (const bodyType of ALL_BODY_TYPES) {
        projection[`${slot}_${bodyType}`] = item(slot, ["black"], [bodyType]);
      }
    }
    projection.incompatible_clothes = item("clothes", ["red"], ["pregnant"]);

    for (const bodyType of ALL_BODY_TYPES) {
      const appearance = generated(`body-${bodyType}`, "npc", projection, bodyType);
      expect(new Set(Object.keys(appearance.layers))).toEqual(new Set(GENERATED_APPEARANCE_SLOTS));
      for (const slot of GENERATED_APPEARANCE_SLOTS) {
        expect(appearance.layers[slot]!.stem).toBe(`${slot}_${bodyType}`);
      }
      assertSelectionsBelongToProjection(appearance, projection);
    }
  });

  it("preserves look fields, uses its tint for body-matched items, and never claims physrep", () => {
    const allowedTints = ["amber", "olive", "brown"];
    const projection = {
      body_matched_hair: item("hair", allowedTints, ["male"], true),
    };
    const npc = generated("look-npc", "npc", projection);
    const starter = generated("look-starter", "starter", projection);

    const compatible: CharacterAppearanceValues = npc;
    expect(compatible).toBe(npc);
    expect(npc).toMatchObject({
      bodyBase: look.bodyBase,
      bodyType: "male",
      skinTint: look.skinTint,
      paletteClass: look.paletteClass,
      markerBody: look.markerBody,
      matchesPhysrep: false,
    });
    expect(allowedTints).toContain(npc.skinTint);
    expect(npc.layers.hair?.color).toBe(look.skinTint);
    expect(starter.matchesPhysrep).toBe(false);
    expect(starter.layers.hair?.color).toBe(look.skinTint);
  });

  it("omits empty or invalid slot pools and exposes the omissions for caller logging", () => {
    const invalidProjection = {
      wrong_type: item("hat", ["black"], ["male"]),
      wrong_body: item("clothes", ["black"], ["female"]),
      no_variants: item("legs", [], ["male"]),
      body_tint_unavailable: item("shoes", ["amber"], ["male"], true),
      valid_hair: item("hair", ["black"], ["male"]),
    };
    const appearance = generated("empty-pools", "npc", invalidProjection);

    expect(appearance.layers).toEqual({ hair: { stem: "valid_hair", color: "black" } });
    expect(omittedRequiredAppearanceSlots(appearance.layers)).toEqual([
      "eye_color",
      "clothes",
      "legs",
      "shoes",
    ]);
    expect(appearance.layers).not.toHaveProperty("body");
  });

  it("sorts candidates and isolates each slot's seed streams", () => {
    const projection = fullProjection();
    const reversed = Object.fromEntries(Object.entries(projection).reverse());
    const complete = generated("stable-streams", "npc", projection);
    const reordered = generated("stable-streams", "npc", reversed);
    expect(reordered.layers).toEqual(complete.layers);

    const withoutEye = Object.fromEntries(
      Object.entries(projection).filter(([, projected]) => projected.typeName !== "eye_color"),
    );
    const omitted = generated("stable-streams", "npc", withoutEye);
    expect(omitted.layers.eye_color).toBeUndefined();
    for (const slot of ["hair", "clothes", "legs", "shoes"] as GeneratedAppearanceSlot[]) {
      expect(omitted.layers[slot]).toEqual(complete.layers[slot]);
    }
  });
});

describe("people from the whole library", () => {
  const library = Object.fromEntries(
    Object.entries(getCatalog().items).map(([stem, one]) => [
      stem,
      {
        typeName: one.typeName,
        variants: one.variants,
        supportedBodyTypes: wearersOf(one),
        matchBodyColor: one.matchBodyColor,
      },
    ]),
  );
  const anybody = { bodyBase: "human", paletteClass: "plain", markerBody: null } as const;
  const crowd = (policy: "npc" | "starter", bodyType?: string) =>
    Array.from({ length: 300 }, (_, index) =>
      generateAppearance({
        ...{ seed: `somebody-${index}`, policy, look: anybody, selectable: library },
        ...(bodyType && { bodyType }),
      }),
    );
  const stems = (people: GeneratedCharacterAppearanceValues[]) =>
    people.flatMap(({ layers }) => Object.values(layers).map((worn) => worn!.stem));

  it("has every skin and every body, and nobody in a costume", () => {
    const people = [...crowd("npc"), ...crowd("starter")];
    expect(new Set(people.map(({ skinTint }) => skinTint))).toEqual(new Set(NATURAL_SKINS));
    expect(new Set(people.map(({ bodyType }) => bodyType))).toEqual(new Set(ALL_BODY_TYPES));
    expect(stems(people).filter((stem) => COSTUME.test(stem))).toEqual([]);
    for (const one of people) {
      assertSelectionsBelongToProjection(one, library);
      expect(omittedRequiredAppearanceSlots(one.layers)).toEqual([]);
    }
  });

  it("gives townspeople a trade, and players everyday clothes in calm colors", () => {
    const signs = ["torso_aprons_apron", "torso_aprons_overalls", "hat_cap_bonnie"];
    expect(stems(crowd("npc"))).toEqual(expect.arrayContaining(signs));
    const players = crowd("starter");
    for (const sign of signs) expect(stems(players)).not.toContain(sign);
    for (const { layers } of players) expect(CALM).toContain(layers.clothes!.color);
  });

  it("puts no top on anybody that is nearly the color of the trousers", () => {
    for (const { layers } of crowd("starter")) {
      expect(layers.legs!.color).not.toBe(layers.clothes!.color);
    }
  });

  it("keeps the body and the skin that were asked for", () => {
    for (const bodyType of ALL_BODY_TYPES) {
      for (const one of crowd("npc", bodyType)) expect(one.bodyType).toBe(bodyType);
    }
  });

  it("leaves a head of the game's own, and the undead, without beards, hats and other heads", () => {
    const kinds = ["head", "beard", "mustache", "hat", "bandana", "facial_eyes"];
    for (const other of [{ hasOwnHead: true }, { bodyBase: "zombie" as const }]) {
      for (let index = 0; index < 100; index += 1) {
        const { layers } = generateAppearance({
          ...{ seed: `other-${index}`, policy: "npc", selectable: library },
          look: { ...anybody, skinTint: "olive", ...other },
        });
        for (const kind of kinds) expect(layers).not.toHaveProperty(kind);
      }
    }
  });

  it("uses clothes a game brought beside the library's", () => {
    const own = { ...item("clothes", ["red"]), isOwn: true as const };
    const worn = Array.from(
      { length: 200 },
      (_, index) =>
        generateAppearance({
          ...{ seed: `own-${index}`, policy: "npc", look: anybody },
          selectable: { ...library, mytown_coat: own },
        }).layers.clothes!.stem,
    );
    expect(worn).toContain("mytown_coat");
    expect(new Set(worn).size).toBeGreaterThan(5);
  });
});
