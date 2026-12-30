/**
 * What the engine dresses people from who have no look of their own (appearance-generator.ts): who
 * lives in a town, what they wear for what they do, and which colors go together. A person is 30
 * dots wide, so each has one thing to be known by, and the rest is quiet.
 */

export type Frame = "male" | "female" | "muscular" | "teen";
export type Head = "man" | "woman" | "teen";

export interface Kind {
  head: Head;
  frame: Frame;
}

/** Drawn from evenly, so somebody who is here twice comes up twice as often. */
export const KINDS: readonly Kind[] = [
  ...Array<Kind>(9).fill({ head: "woman", frame: "female" }),
  ...Array<Kind>(7).fill({ head: "man", frame: "male" }),
  ...Array<Kind>(2).fill({ head: "man", frame: "muscular" }),
  ...Array<Kind>(2).fill({ head: "teen", frame: "teen" }),
];

export const NATURAL_SKINS = ["light", "amber", "olive", "bronze", "brown", "black"] as const;

// ---- Colors ----

type Brightness = "light" | "middle" | "dark";
const BRIGHTNESS: Readonly<Record<string, Brightness>> = Object.fromEntries(
  (
    [
      ["light", "white sky yellow slate tan orange"],
      ["middle", "teal pink lavender gray blue walnut bluegray green"],
      ["dark", "leather red rose brown navy maroon charcoal purple forest black"],
    ] as const
  ).flatMap(([brightness, colors]) => colors.split(" ").map((color) => [color, brightness])),
);

/** The one strong color somebody has, on top or on the head. */
export const STRONG = ["teal", "maroon", "yellow", "blue", "forest", "orange", "purple", "red"];
export const SHIRT_WHITE = ["white", "slate"];
/** For players, who choose how much they want to stand out. */
export const CALM = ["white", "slate", "tan", "forest", "maroon", "navy", "bluegray", "walnut"];
const QUIET = ["charcoal", "brown", "navy", "gray", "walnut", "tan", "bluegray", "slate"];
const SHOES = ["brown", "black", "charcoal", "leather", "gray"];

/** Cloth that can't be told from the skin beside it, so that people look bare from afar. */
const CLOTH_LIKE_SKIN: Readonly<Record<string, readonly string[]>> = {
  amber: ["yellow"],
  olive: ["orange", "tan", "yellow"],
  bronze: ["walnut", "leather", "pink"],
  brown: ["walnut", "leather", "brown", "rose", "slate"],
  black: ["black", "charcoal", "leather", "brown", "walnut"],
};
const BLACKS = ["black", "charcoal"];
/** Colors that are one color at this size. */
const ALIKE = [
  BLACKS,
  ["brown", "leather", "rose"],
  ["maroon", "red", "rose"],
  ["slate", "tan"],
  ["gray", "bluegray"],
];

export const clothFor = (colors: readonly string[], skin: string): string[] =>
  colors.filter((color) => !CLOTH_LIKE_SKIN[skin]?.includes(color));

/** Trousers and skirts in another brightness than the top, or somebody is one block. */
export const quietBeside = (top: string | undefined, skin: string): string[] =>
  clothFor(QUIET, skin).filter((color) => !top || BRIGHTNESS[color] !== BRIGHTNESS[top]);

export const shoesBelow = (legs: string | undefined, skin: string): string[] =>
  SHOES.filter(
    (color) =>
      // Black ones never look bare: there are trousers above them.
      (BLACKS.includes(color) || clothFor([color], skin).length > 0) &&
      (!legs || !ALIKE.some((one) => one.includes(color) && one.includes(legs))),
  );

// ---- Hair ----

// Raven is left out: this small it is blue.
const DARK_HAIR = ["black", "black", "dark brown", "chestnut"];
const HAIR_COLORS: Readonly<Record<string, readonly string[]>> = {
  light: ["blonde", "sandy", "ginger", "redhead", "light brown", "chestnut", "dark brown", "black"],
  amber: ["ginger", "light brown", "chestnut", "dark brown", "black", "sandy"],
  olive: [...DARK_HAIR, "light brown"],
  bronze: [...DARK_HAIR, "redhead"],
  brown: DARK_HAIR,
  black: ["black", "black", "dark brown"],
};
export const GRAY_HAIR = ["gray", "white", "white"];
export const DYED_HAIR = ["blue", "pink", "green", "violet"];
/** In any other color these look like knitted caps. */
const DARK_ONLY = /cornrows|dreadlocks|twists|flat_top|natural|afro|curly_short2/;
export const hairColorsFor = (skin: string, style: string): readonly string[] => {
  const colors = HAIR_COLORS[skin] ?? DARK_HAIR;
  return DARK_ONLY.test(style)
    ? colors.filter((color) => ["black", "dark brown"].includes(color))
    : colors;
};

const hair = (names: string): string[] => names.split(" ").map((name) => `hair_${name}`);

export const HAIR: Readonly<Record<Head, readonly string[]>> = {
  man: hair(
    "afro bedhead buzzcut cornrows curly_short2 curtains dreadlocks_long dreadlocks_short " +
      "flat_top_fade high_and_tight jewfro mop natural parted parted2 parted3 " +
      "parted_side_bangs2 plain ponytail twists_fade",
  ),
  woman: hair(
    "afro bangs bangs_bun bob bob_side_part braid2 cornrows curly_long curly_short curly_short2 " +
      "dreadlocks_long dreadlocks_short half_up high_ponytail lob long long_center_part natural " +
      "page pixie ponytail shoulderl swoop_side topknot_short twists_straight wavy",
  ),
  teen: hair(
    "afro bangs bedhead bob bunches cornrows curly_short2 curtains dreadlocks_short " +
      "flat_top_fade high_ponytail jewfro mop parted ponytail twists_fade",
  ),
};
/** For old men. */
export const BALDING = Array<string>(6).fill("hair_balding");
/** Anything else sticks out at the top of a hat. */
export const UNDER_HATS = hair(
  "bangs_bun bob buzzcut cornrows dreadlocks_long long plain ponytail",
);
/** Lies so flat that people look bald when it is about as dark as their skin. */
const FLAT = hair("buzzcut cornrows high_and_tight natural parted2");
export const hairSeenOn = (styles: readonly string[], skin: string): readonly string[] =>
  skin === "black" ? styles.filter((stem) => !FLAT.includes(stem)) : styles;

const PALE = ["light", "amber"];
export const eyesFor = (skin: string): readonly string[] =>
  PALE.includes(skin) ? ["blue", "brown", "gray", "green"] : ["brown"];

// ---- Heads ----

export const HEADS: Readonly<Record<Head, readonly string[]>> = {
  // Most have the head that comes with their body.
  man: ["", "", "", "", "heads_human_male_plump", "heads_human_male_gaunt"],
  woman: [""],
  teen: [""],
};
export const OLD_HEADS: Readonly<Record<Head, readonly string[]>> = {
  man: ["heads_human_male_elderly", "heads_human_male_plump"],
  woman: ["heads_human_female_elderly"],
  teen: [""],
};
export const BEARDS: readonly string[] = [
  "beards_beard",
  "beards_medium",
  "beards_trimmed",
  "beards_walrus",
  "beards_chevron",
];
export const OLD_BEARDS: readonly string[] = ["beards_winter", "beards_medium", "beards_walrus"];
export const GLASSES: readonly string[] = ["facial_glasses", "facial_glasses_round"];

// ---- Outfits ----

/** One thing somebody wears: any of these parts, in any of these colors. */
export interface Piece {
  parts: readonly string[];
  /** "strong" and "quiet" follow the person; "same" is the strong color again. */
  colors: "strong" | "quiet" | "same" | readonly string[];
}

export interface Outfit {
  id: string;
  /** How often, beside the others. */
  often: number;
  heads: readonly Head[];
  /** Says nothing about what they do, so a new player can start in it. */
  isEveryday?: true;
  /** Drawn for a man's body only. A woman who wears it has that body under her own head. */
  isMensCut?: true;
  top: Piece;
  below: Piece;
  over?: readonly Piece[];
  hat?: Piece;
  /** Out of ten. Missing: always. */
  hatOften?: number;
  glassesOften?: number;
}

const ANYBODY = ["man", "woman", "teen"] as const;
const GROWN = ["man", "woman"] as const;
const LONG_SLEEVES = ["torso_clothes_longsleeve", "torso_clothes_longsleeve2_buttoned"];
const SHORT_SLEEVES = [
  "torso_clothes_shortsleeve",
  "torso_clothes_shortsleeve_polo",
  "torso_clothes_tshirt",
  "torso_clothes_tshirt_buttoned",
];
const TROUSERS = ["legs_pants", "legs_cuffed", "legs_pants2"];
const LONG_SKIRTS = ["legs_skirt_straight", "legs_skirts_plain"];

export const OUTFITS: readonly Outfit[] = [
  {
    ...{ id: "neighbor", often: 5, heads: ANYBODY, isEveryday: true },
    top: { parts: [...SHORT_SLEEVES, ...LONG_SLEEVES], colors: "strong" },
    below: { parts: TROUSERS, colors: "quiet" },
  },
  {
    ...{ id: "summer", often: 2, heads: ANYBODY, isEveryday: true },
    top: { parts: SHORT_SLEEVES, colors: "strong" },
    below: { parts: ["legs_shorts"], colors: "quiet" },
  },
  {
    ...{ id: "braces", often: 2, heads: ANYBODY, isEveryday: true },
    top: { parts: LONG_SLEEVES, colors: SHIRT_WHITE },
    below: { parts: ["legs_pants"], colors: "quiet" },
    over: [{ parts: ["torso_aprons_suspenders"], colors: "strong" }],
  },
  {
    ...{ id: "long skirt", often: 4, heads: ["woman"], isEveryday: true },
    top: { parts: ["torso_clothes_blouse_longsleeve", ...LONG_SLEEVES], colors: "strong" },
    below: { parts: LONG_SKIRTS, colors: "quiet" },
  },
  {
    ...{ id: "headscarf", often: 2, heads: ["woman"] },
    top: { parts: LONG_SLEEVES, colors: SHIRT_WHITE },
    below: { parts: LONG_SKIRTS, colors: "same" },
    hat: { parts: ["hat_hood_hijab"], colors: "strong" },
  },
  {
    ...{ id: "smith", often: 2, heads: GROWN },
    top: { parts: LONG_SLEEVES, colors: SHIRT_WHITE },
    below: { parts: ["legs_pants"], colors: ["charcoal", "gray", "navy"] },
    over: [
      { parts: ["torso_aprons_apron"], colors: ["leather", "brown"] },
      { parts: ["arms_gloves"], colors: ["black", "charcoal"] },
    ],
  },
  {
    ...{ id: "shopkeeper", often: 3, heads: GROWN },
    top: { parts: [...LONG_SLEEVES, "torso_clothes_shortsleeve_polo"], colors: SHIRT_WHITE },
    below: { parts: TROUSERS, colors: ["charcoal", "brown", "navy"] },
    over: [{ parts: ["torso_aprons_apron"], colors: "strong" }],
  },
  {
    ...{ id: "cook", often: 2, heads: ANYBODY },
    top: { parts: ["torso_clothes_shortsleeve", ...LONG_SLEEVES], colors: "strong" },
    below: { parts: ["legs_pants"], colors: ["charcoal", "brown", "navy"] },
    over: [{ parts: ["torso_aprons_apron"], colors: ["white"] }],
    hat: { parts: ["hat_bandana2"], colors: ["white"] },
  },
  {
    ...{ id: "farmer", often: 4, heads: ANYBODY },
    top: { parts: ["torso_clothes_shortsleeve", ...LONG_SLEEVES], colors: "strong" },
    below: { parts: ["legs_pants"], colors: "quiet" },
    over: [{ parts: ["torso_aprons_overalls"], colors: "quiet" }],
    hat: { parts: ["hat_cap_bonnie"], colors: ["tan", "walnut", "brown"] },
    hatOften: 3,
  },
  {
    ...{ id: "gardener", often: 2, heads: ANYBODY },
    top: { parts: SHORT_SLEEVES, colors: SHIRT_WHITE },
    below: { parts: TROUSERS, colors: ["forest", "walnut", "brown", "navy"] },
    hat: { parts: ["hat_bandana2", "hat_bandana_pirate"], colors: "strong" },
  },
  {
    ...{ id: "clerk", often: 3, heads: GROWN, isMensCut: true },
    top: { parts: ["torso_clothes_longsleeve2_buttoned"], colors: ["white"] },
    below: { parts: ["legs_formal"], colors: ["charcoal", "navy", "gray"] },
    over: [{ parts: ["torso_clothes_vest", "torso_clothes_vest_open"], colors: "strong" }],
    glassesOften: 3,
  },
  {
    ...{ id: "ranger", often: 2, heads: GROWN, isMensCut: true },
    top: { parts: LONG_SLEEVES, colors: ["white"] },
    below: { parts: ["legs_pants"], colors: ["charcoal", "navy", "brown", "forest"] },
    over: [{ parts: ["torso_jacket_collared"], colors: ["tan", "walnut", "leather"] }],
    hat: { parts: ["hat_cap_bonnie"], colors: ["forest", "brown", "maroon"] },
  },
  {
    ...{ id: "carrier", often: 2, heads: GROWN },
    top: { parts: LONG_SLEEVES, colors: "strong" },
    below: { parts: ["legs_pants"], colors: "quiet" },
    over: [
      { parts: ["backpack_squarepack", "backpack"], colors: ["leather"] },
      { parts: ["backpack_straps"], colors: ["leather"] },
      { parts: ["neck_scarf"], colors: ["white", "brown"] },
    ],
  },
  {
    ...{ id: "well off", often: 1, heads: GROWN, isMensCut: true },
    top: { parts: ["torso_clothes_longsleeve2_buttoned"], colors: ["white"] },
    below: { parts: ["legs_formal"], colors: ["charcoal", "gray"] },
    over: [{ parts: ["torso_jacket_frock"], colors: ["maroon", "navy", "forest", "purple"] }],
    hat: { parts: ["hat_formal_bowler"], colors: ["black", "charcoal", "brown"] },
    hatOften: 6,
  },
];

export const SHOE_PARTS: readonly string[] = [
  "feet_shoes_basic",
  "feet_shoes_revised",
  "feet_boots_basic",
];

/** For special occasions. Nobody is given it who didn't ask. */
export const COSTUME = /armour|hoofs|_fur$|_robe$|_legion$|_hose$|tanktop$|shorts_short$|ghillies/;
