/** A game's own character parts, beside the library's: the list, what fits whom, and the registry. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  avatarManifestFromCatalog,
  avatarPolicyCacheComponent,
  overlayAvatarCatalog,
  planAvatarManifestActivation,
  projectEffectiveAvatarLayers,
  projectServedAvatarCatalog,
  seedAvatarRegistryRecord,
} from "../src/asset-registry/index.ts";
import { creditsHtml } from "../src/credits.ts";
import type { LookGuide } from "../src/game/people.ts";
import {
  getCatalog,
  useGameCharacters,
  type GameCharacterParts,
  type ValidatedLayers,
} from "../src/lpc-catalog.ts";
import {
  fitted,
  offeredCatalog,
  offeredTints,
  tintInstead,
} from "../src/routes/viewer/creator-fit.ts";
import {
  appearanceInputFromForm,
  creatorSelectionPolicy,
  materializeGeneratedAppearance,
  validatedItemPreviewInput,
} from "../src/routes/viewer/creator-input.ts";
import { figureMarks } from "../src/woka.ts";

const ADULTS = ["male", "female", "muscular", "pregnant", "teen"];
const part = (typeName: string, name: string, more = {}) => ({
  typeName,
  name,
  variants: ["ash", "white"],
  matchBodyColor: false,
  tags: [],
  requiredTags: [],
  path: ["hair", typeName, name],
  region: "hair",
  supportedBodyTypes: ADULTS,
  forcesShareAlike: false,
  zBands: [120],
  onlyIfFits: true,
  ...more,
});
const parts: GameCharacterParts = {
  kinds: { mytown_crest: { label: "Crest", region: "hair" } },
  items: {
    mytown_head: part("head", "Long head", {
      variants: ["light", "mytown_moss"],
      matchBodyColor: true,
      tags: ["long"],
      region: "face",
    }),
    mytown_crest_low: part("mytown_crest", "Low crest", { requiredTags: ["long"] }),
    mytown_crest_high: part("mytown_crest", "High crest", { requiredTags: ["long"] }),
    mytown_small: part("build", "Small", {
      variants: ["light"],
      matchBodyColor: true,
      region: "body",
      zBands: [0],
    }),
    mytown_cap: part("hat", "Cap", { region: "headwear", onlyIfFits: false }),
  },
  swatches: { mytown_crest_low: { ash: "#5a5046", white: "#fafafa" } },
  skins: {
    mytown_moss: { label: "Moss", shades: ["#1", "#2", "#3", "#4", "#a4d08e", "#6"] },
  },
  builds: { mytown_small: { legs: -5, trunk: -2, arms: 1 } },
  digests: { mytown_head: "a" },
  definitions: {
    mytown_head: {
      credits: [
        { authors: ["Ada"], licenses: ["CC-BY-SA 4.0"], urls: ["https://example.com/ada"] },
      ],
    },
  },
};
const guide: LookGuide = {
  allowedTints: ["mytown_moss"],
  onlyAllowedTints: true,
  fits: {
    head: { parts: ["mytown_head"], isNeeded: true },
    mytown_crest: { parts: ["mytown_crest_high", "mytown_crest_low"], isNeeded: true },
    build: { parts: ["mytown_small"] },
    hair: { parts: [] },
  },
};
const library = getCatalog();
const rowsOf = (catalog = getCatalog()) =>
  avatarManifestFromCatalog(catalog).map((one) => seedAvatarRegistryRecord(one, "baseline"));
const policyNow = () =>
  creatorSelectionPolicy(overlayAvatarCatalog(getCatalog(), rowsOf(), "public"));
const picked = (...stems: string[]) => ({
  bodyType: "male",
  skinTint: "mytown_moss",
  layers: Object.fromEntries(stems.map((stem) => [stem, { stem, color: "ash" }])),
});

beforeEach(() => useGameCharacters(parts));
afterEach(() => useGameCharacters(undefined));

describe("the list", () => {
  it("has the game's parts beside the library's, which stay as they were", () => {
    const catalog = getCatalog();
    expect(Object.keys(catalog.items)).toHaveLength(Object.keys(library.items).length + 5);
    expect(catalog.categories.mytown_crest).toMatchObject({ label: "Crest", region: "hair" });
    expect(catalog.categories.build!.label).toBe("Build");
    expect(catalog.regions.hair).toContain("mytown_crest");
    expect(catalog.swatches.body!.mytown_moss).toBe("#a4d08e");
    expect(library.items.mytown_head).toBeUndefined();
    expect(library.categories.head!.stems).not.toContain("mytown_head");
    useGameCharacters(undefined);
    expect(getCatalog()).toBe(library);
  });

  it("refuses a name the library has", () => {
    const items = { heads_human_male: parts.items.mytown_head! };
    expect(() => useGameCharacters({ ...parts, items })).toThrow("heads_human_male");
  });

  it("names who drew them on the credits page", () => {
    expect(creditsHtml([])).toContain(
      '<a href="https://example.com/ada">Ada</a> (<a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>)',
    );
    useGameCharacters(undefined);
    expect(creditsHtml([])).not.toContain("of this game");
  });

  it("changes the address of a picture only for a game that has some", () => {
    const rows = rowsOf(library);
    const before = avatarPolicyCacheComponent(library, rows);
    const now = avatarPolicyCacheComponent(getCatalog(), rows);
    useGameCharacters({ ...parts, digests: { mytown_head: "b" } });
    expect(avatarPolicyCacheComponent(getCatalog(), rows)).not.toBe(now);
    expect(avatarPolicyCacheComponent({ ...library }, rows)).toBe(before);
  });

  it("tells the game how high the head of a build is", () => {
    expect(figureMarks({ layers: { build: { stem: "mytown_small", color: "" } } })).toEqual({
      build: "-5.-2",
    });
    expect(figureMarks({ layers: { build: { stem: "gone", color: "" } } })).toEqual({});
  });

  it("tells the game how large somebody of a build is", () => {
    const usual = { legs: 0, trunk: 0, arms: 0 };
    const builds = {
      mytown_giant: { ...usual, width: 130, height: 140, head: 85 },
      mytown_wide: { ...usual, width: 110 },
    };
    useGameCharacters({ ...parts, builds });
    const marks = (stem: string) => figureMarks({ layers: { build: { stem, color: "" } } });
    expect(marks("mytown_giant")).toEqual({ build: "0.0", size: "130.140", head: "85" });
    expect(marks("mytown_wide")).toEqual({ build: "0.0", size: "110.100" });
  });
});

describe("what fits whom", () => {
  it("starts somebody new with what they need", () => {
    const look = materializeGeneratedAppearance({
      seed: "somebody",
      policy: "starter",
      bodyType: "female",
      lookGuide: guide,
      registryRows: rowsOf(),
      authority: "public",
    });
    expect(look.skinTint).toBe("mytown_moss");
    const layers = look.layers as ValidatedLayers;
    expect(layers.head).toEqual({ stem: "mytown_head", color: "mytown_moss" });
    expect(layers.mytown_crest!.stem).toBe("mytown_crest_high");
    expect(look.layers).not.toHaveProperty("hair");
    expect(layers.clothes).toBeDefined();
  });

  it("saves nothing else, whatever is asked for", () => {
    const look = appearanceInputFromForm(
      {
        ...picked("hair_plain", "heads_wolf_male", "mytown_crest_low", "mytown_small"),
        skinTint: "light",
      },
      guide,
      policyNow(),
    );
    expect(look.skinTint).toBe("mytown_moss");
    expect(look.layers).toEqual({
      head: { stem: "mytown_head", color: "mytown_moss" },
      mytown_crest: { stem: "mytown_crest_high", color: "ash" },
      build: { stem: "mytown_small", color: "mytown_moss" },
    });
    const kept = appearanceInputFromForm(
      picked("mytown_head", "mytown_crest_low"),
      guide,
      policyNow(),
    );
    expect(kept.layers.mytown_crest!.stem).toBe("mytown_crest_low");
  });

  it("keeps what is meant for some from everybody else", () => {
    const look = appearanceInputFromForm(
      picked("mytown_head", "mytown_cap"),
      undefined,
      policyNow(),
    );
    expect(Object.keys(look.layers)).toEqual(["hat"]);
  });

  it("leaves a look that fits as it is", () => {
    const look = { bodyType: "male", bodyBase: "human", skinTint: "light", layers: {} };
    expect(fitted(look, undefined, policyNow())).toBe(look);
    expect(fitted(look, { allowedTints: ["olive"] }, policyNow())).toBe(look);
    expect(fitted(look, guide, policyNow())).not.toBe(look);
  });

  it("takes what needed a part that is gone along with it", () => {
    const layers = {
      head: { stem: "mytown_head", color: "" },
      mytown_crest: { stem: "mytown_crest_low", color: "ash" },
    };
    const look = { bodyType: "male", bodyBase: "human", skinTint: "light", layers };
    const fits = { mytown_crest: { parts: ["mytown_crest_low"] } };
    expect(fitted(look, { fits }, policyNow()).layers).toEqual({});
  });

  it("asks for nothing that staff took down", () => {
    const rows = rowsOf().map((row) =>
      row.manifestKey === "mytown_head" ? { ...row, availabilityState: "disabled" as const } : row,
    );
    const policy = creatorSelectionPolicy(overlayAvatarCatalog(getCatalog(), rows, "public"));
    expect(appearanceInputFromForm(picked(), guide, policy).layers).toEqual({});
  });

  it("offers the skins that fit, and the game's own to anybody nobody has a word on", () => {
    expect(offeredTints(guide)).toEqual(["mytown_moss"]);
    expect(offeredTints()).toEqual([
      ...["light", "amber", "brown", "black", "bronze", "olive"],
      "mytown_moss",
    ]);
    expect(offeredTints({ allowedTints: ["olive"] })).not.toContain("mytown_moss");
    expect(offeredTints({ allowedTints: ["olive"] })).toContain("light");
    expect(tintInstead()).toBe("amber");
    expect(tintInstead(guide)).toBe("mytown_moss");
  });

  it("shows the look editor only what fits, and what they need", () => {
    const served = projectServedAvatarCatalog(getCatalog(), rowsOf(), "public");
    const offered = offeredCatalog(served, guide);
    expect(offered.categories.head!.stems).toEqual(["mytown_head"]);
    expect(offered.categories).not.toHaveProperty("hair");
    expect(offered.regions.hair).not.toContain("hair");
    expect(offered.needed).toEqual(["head", "mytown_crest"]);
    expect(offered.skins).toEqual({ mytown_moss: "Moss" });
    expect(offered.builds).toEqual(parts.builds);
    const others = offeredCatalog(served);
    expect(others.items).not.toHaveProperty("mytown_head");
    expect(others.categories).not.toHaveProperty("mytown_crest");
    expect(others.items).toHaveProperty("mytown_cap");
    expect(others.needed).toEqual([]);
    expect(others.builds).toEqual({});
    const own = Object.values(others.items).find(({ isOwn }) => isOwn)!;
    expect(own.supportedBodyTypes).toEqual(ADULTS);
  });

  it("draws the picture of a build in their skin", () => {
    expect(
      validatedItemPreviewInput(
        { stem: "mytown_small", bodyType: "male", skinTint: "mytown_moss" },
        policyNow(),
        guide,
      ),
    ).toMatchObject({ color: "mytown_moss", skinTint: "mytown_moss" });
  });
});

describe("the registry", () => {
  it("lets a game's part in at once, and a new one of the library's waits as before", () => {
    const { mytown_head, hair_plain } = getCatalog().items;
    const catalog = { ...library, items: { mytown_head: mytown_head!, hair_plain: hair_plain! } };
    const plan = planAvatarManifestActivation(
      avatarManifestFromCatalog(catalog),
      rowsOf(library).filter(({ manifestKey }) => manifestKey === "hat_formal_crown"),
      "incremental",
    );
    expect(plan.toCreate.map((row) => [row.manifestKey, row.availabilityState])).toEqual([
      ["hair_plain", "draft"],
      ["mytown_head", "live"],
    ]);
  });
});

describe("a look from elsewhere", () => {
  const layers = {
    head: { stem: "othertown_head", color: "" },
    build: { stem: "othertown_tall", color: "" },
    clothes: { stem: "othertown_coat", color: "red" },
  };
  it("gets clothes for those it doesn't know, and nobody else's head or build", () => {
    const { layers: seen, dropped } = projectEffectiveAvatarLayers({
      catalog: getCatalog(),
      registryRows: rowsOf(),
      authority: "public",
      storedLayers: layers,
      bodyType: "male",
      skinTint: "light",
      baseTags: ["human", "adult"],
    });
    expect(Object.keys(seen)).toEqual(["clothes"]);
    expect(dropped.map(({ slot }) => slot)).toEqual(["build", "head"]);
  });

  it("never puts a game's part in the place of one of the library's", () => {
    const { layers: seen } = projectEffectiveAvatarLayers({
      catalog: getCatalog(),
      registryRows: rowsOf().map((row) =>
        row.typeName === "hat" && row.manifestKey !== "mytown_cap"
          ? { ...row, availabilityState: "disabled" as const }
          : row,
      ),
      authority: "public",
      storedLayers: { hat: { stem: "hat_formal_crown", color: "gold" } },
      bodyType: "male",
      skinTint: "light",
    });
    expect(seen).toEqual({});
  });
});
