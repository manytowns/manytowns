import { describe, expect, it } from "vitest";
import {
  getCatalog,
  isWearableBy,
  validateAppearanceLayers,
  wearersOf,
} from "../src/lpc-catalog.ts";

describe("validateAppearanceLayers — catalog security boundary (Increment 2 P2)", () => {
  it("keeps valid selections, keyed by the item's server-derived typeName", () => {
    expect(
      validateAppearanceLayers(
        [
          { stem: "hair_afro", color: "blonde" },
          { stem: "torso_clothes_tshirt", color: "black" },
        ],
        "male",
        "light",
      ),
    ).toEqual({
      hair: { stem: "hair_afro", color: "blonde" },
      clothes: { stem: "torso_clothes_tshirt", color: "black" },
    });
  });

  it("drops path-traversal / unknown stems (the guard)", () => {
    const layers = validateAppearanceLayers(
      [
        { stem: "../../etc/passwd", color: "x" },
        { stem: "not_a_real_def", color: "y" },
        { stem: "hair_afro", color: "blonde" },
      ],
      "male",
      "light",
    );
    expect(Object.keys(layers)).toEqual(["hair"]);
  });

  it("drops items unsupported for the chosen body type", () => {
    // hair_afro supports 5 bodies but NOT child.
    expect(
      validateAppearanceLayers([{ stem: "hair_afro", color: "blonde" }], "child", "light"),
    ).toEqual({});
    expect(
      validateAppearanceLayers([{ stem: "hair_afro", color: "blonde" }], "male", "light"),
    ).toHaveProperty("hair");
  });

  it("lets a muscular body wear what was drawn for a male one", () => {
    const shirt = [{ stem: "torso_clothes_tshirt", color: "black" }];
    const { items } = getCatalog();
    expect(items.torso_clothes_tshirt!.supportedBodyTypes).not.toContain("muscular");
    expect(validateAppearanceLayers(shirt, "muscular", "light")).toHaveProperty("clothes");
    expect(validateAppearanceLayers(shirt, "child", "light")).toEqual({});
    expect(wearersOf(items.torso_clothes_tshirt!)).toContain("muscular");
    expect(wearersOf(items.body!)).toEqual(items.body!.supportedBodyTypes);
    const left = Object.values(items).filter(
      (item) => isWearableBy(item, "male") && !isWearableBy(item, "muscular"),
    );
    expect(left.map(({ typeName }) => typeName)).toEqual(["body", "body"]);
  });

  it("leaves it to a game which bodies its own parts are for", () => {
    const { torso_clothes_tshirt } = getCatalog().items;
    expect(isWearableBy({ ...torso_clothes_tshirt!, isOwn: true }, "muscular")).toBe(false);
  });

  it("falls back to a real variant for an off-palette color", () => {
    const l = validateAppearanceLayers(
      [{ stem: "hair_afro", color: "chartreuse_nonsense" }],
      "male",
      "light",
    );
    expect(getCatalog().items["hair_afro"]!.variants).toContain(l.hair!.color);
  });

  it("keeps templated face selections that the compositor can render", () => {
    const l = validateAppearanceLayers([{ stem: "eye_color", color: "blue" }], "male", "light");
    expect(l.eye_color).toEqual({ stem: "eye_color", color: "blue" });
    expect(getCatalog().items["eye_color"]!.supportedBodyTypes).toContain("teen");
  });

  it("locks match_body_color items to the skin tint", () => {
    const l = validateAppearanceLayers([{ stem: "body", color: "steel" }], "male", "amber");
    expect(l.body!.color).toBe("amber"); // skin tint, not the submitted "steel"
  });

  it("gates required_tags: overlay dropped without its provider, kept with it", () => {
    expect(
      validateAppearanceLayers([{ stem: "backpack_contents_ore", color: "coal" }], "male", "light"),
    ).toEqual({});
    const withProvider = validateAppearanceLayers(
      [
        { stem: "backpack_basket", color: "round" },
        { stem: "backpack_contents_ore", color: "coal" },
      ],
      "male",
      "light",
    );
    expect(withProvider).toHaveProperty("cargo");
    expect(withProvider).toHaveProperty("backpack");
  });

  it("accepts source predicates provided by the selected body base", () => {
    expect(
      validateAppearanceLayers([{ stem: "face_angry", color: "red" }], "male", "light", undefined, [
        "human",
        "adult",
      ]),
    ).toEqual({ expression: { stem: "face_angry", color: "light" } });
  });

  it("enforces one item per typeName (last wins)", () => {
    const l = validateAppearanceLayers(
      [
        { stem: "hair_afro", color: "blonde" },
        { stem: "hair_plain", color: "ash" },
      ],
      "male",
      "light",
    );
    expect(Object.keys(l)).toEqual(["hair"]);
    expect(l.hair!.stem).toBe("hair_plain");
  });
});

describe("catalog regions + swatches (Increment 2 P4)", () => {
  const catalog = getCatalog();

  it("does not expose definitions whose resolved walk sheets are missing", () => {
    expect(catalog.counts.droppedNoSheet).toBeGreaterThan(0);
    expect(catalog.items["hat_helmet_bascinet_pigface"]).toBeUndefined();
    expect(catalog.items["tail_dragon"]).toBeUndefined();
  });

  it("indexes 10 semantic rail regions, every category assigned", () => {
    const expected = [
      "body",
      "face",
      "hair",
      "headwear",
      "accessories",
      "torso",
      "outerwear",
      "legs",
      "feet",
      "gear",
    ];
    expect(Object.keys(catalog.regions).sort()).toEqual([...expected].sort());
    // every category belongs to exactly one indexed region
    const indexed = new Set(Object.values(catalog.regions).flat());
    for (const typeName of Object.keys(catalog.categories)) {
      expect(indexed.has(typeName)).toBe(true);
      expect(expected).toContain(catalog.categories[typeName]!.region);
    }
  });

  it("splits head into face/hair/headwear and lifts outerwear out of torso", () => {
    expect(catalog.items["hair_afro"]!.region).toBe("hair");
    expect(catalog.items["torso_clothes_tshirt"]!.region).toBe("torso");
    // a jacket is a torso-group asset but a distinct outerwear region
    const jacket = Object.values(catalog.items).find((i) => i.typeName === "jacket");
    expect(jacket?.region).toBe("outerwear");
    // ears are a head-group asset lifted into body (they are skin-matched form)
    const ears = Object.values(catalog.items).find((i) => i.typeName === "ears");
    expect(ears?.region).toBe("body");
  });

  it("serves sampled swatch hexes for color items, skipping skin-matched ones", () => {
    // a real color item resolves a well-formed hex for a known variant
    const shirt = catalog.swatches["torso_clothes_tshirt"];
    expect(shirt).toBeDefined();
    expect(shirt!.blue).toMatch(/^#[0-9a-f]{6}$/);
    // `body` is the one match_body_color def we DO sample — its variants are the skin
    // ramp the creator needs for the skin picker + skin-matched item cells.
    expect(catalog.swatches["body"]!.amber).toMatch(/^#[0-9a-f]{6}$/);
    // every OTHER match_body_color item is skipped (color is slaved to skin tint).
    const skinMatched = Object.keys(catalog.items).find(
      (k) => catalog.items[k]!.matchBodyColor && k !== "body",
    )!;
    expect(catalog.swatches[skinMatched]).toBeUndefined();
    // every emitted hex is well-formed
    for (const perVariant of Object.values(catalog.swatches)) {
      for (const hex of Object.values(perVariant)) {
        expect(hex).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });
});
