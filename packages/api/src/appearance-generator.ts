import type { AvatarAssetOverlay } from "./asset-registry/types.ts";
import {
  BALDING,
  BEARDS,
  CALM,
  clothFor,
  COSTUME,
  DYED_HAIR,
  eyesFor,
  GLASSES,
  GRAY_HAIR,
  HAIR,
  hairColorsFor,
  hairSeenOn,
  HEADS,
  KINDS,
  NATURAL_SKINS,
  OLD_BEARDS,
  OLD_HEADS,
  OUTFITS,
  quietBeside,
  SHOE_PARTS,
  shoesBelow,
  STRONG,
  UNDER_HATS,
  type Frame,
  type Kind,
  type Outfit,
  type Piece,
} from "./appearance-wardrobe.ts";
import { wearersOf, type AvatarLayerSelectionPolicy } from "./lpc-catalog.ts";

/**
 * "npc" is somebody of the town: they are dressed for what they do. "starter" is what a player begins
 * with: everyday clothes in calm colors, since they choose the rest themselves.
 */
export type AppearancePolicy = "npc" | "starter";

export const GENERATED_APPEARANCE_SLOTS = [
  "eye_color",
  "hair",
  "clothes",
  "legs",
  "shoes",
] as const;

export type GeneratedAppearanceSlot = (typeof GENERATED_APPEARANCE_SLOTS)[number];

/**
 * The immutable catalog facts needed by generation. The stem is the enclosing
 * record key, matching `overlayAvatarCatalog`'s output.
 */
export interface SelectableCatalogProjectionItem {
  typeName: string;
  variants: readonly string[];
  supportedBodyTypes: readonly string[];
  matchBodyColor: boolean;
  /** The game brought it. It is as likely as what the engine would pick. */
  isOwn?: true;
}

export type SelectableCatalogProjection = Readonly<Record<string, SelectableCatalogProjectionItem>>;

export interface GeneratedAppearanceLayer {
  stem: string;
  color: string;
}

/** By the kind of part. Besides the five everybody has: an apron, a hat, a beard and so on. */
export type GeneratedAppearanceLayers = Partial<
  Record<GeneratedAppearanceSlot, GeneratedAppearanceLayer>
> &
  Record<string, GeneratedAppearanceLayer | undefined>;

export type GeneratedAppearanceBodyBase = "human" | "zombie" | "skeleton";

export interface GeneratedAppearanceLook {
  bodyBase: GeneratedAppearanceBodyBase;
  /** Missing: any skin people have. */
  skinTint?: string;
  paletteClass: string;
  markerBody: string | null;
  /** The game gives them a head of its own, so no beard, glasses or other head goes on it. */
  hasOwnHead?: boolean;
}

/** Structurally compatible with `CharacterAppearanceValues`. */
export interface GeneratedCharacterAppearanceValues {
  bodyBase: GeneratedAppearanceBodyBase;
  bodyType: string;
  skinTint: string;
  layers: GeneratedAppearanceLayers;
  paletteClass: string;
  matchesPhysrep: false;
  markerBody: string | null;
}

export interface GenerateAppearanceInput {
  /** Stable character identity. Never pass a wall-clock or request nonce. */
  seed: string;
  policy: AppearancePolicy;
  /** Missing: anybody. */
  bodyType?: string;
  look: GeneratedAppearanceLook;
  selectable: SelectableCatalogProjection;
}

/**
 * Reduce registry overlays through the creator's current selection policy.
 * Keeping this projection explicit makes the generator independent of registry
 * policy details while ensuring callers do not maintain a second allow-list.
 */
export function selectableCatalogProjection(
  overlays: Readonly<Record<string, AvatarAssetOverlay>>,
  policy: Pick<AvatarLayerSelectionPolicy, "isSelectable">,
): SelectableCatalogProjection {
  return Object.fromEntries(
    Object.entries(overlays)
      .filter(([stem, overlay]) => policy.isSelectable(stem, overlay.catalogItem))
      .sort(([left], [right]) => lexical(left, right))
      .map(([stem, overlay]) => [
        stem,
        {
          typeName: overlay.catalogItem.typeName,
          variants: [...overlay.catalogItem.variants],
          supportedBodyTypes: wearersOf(overlay.catalogItem),
          matchBodyColor: overlay.catalogItem.matchBodyColor,
          ...(overlay.catalogItem.isOwn && { isOwn: true as const }),
        },
      ]),
  );
}

/**
 * Report required slots omitted because their current selectable/body-compatible
 * pool was empty. Callers own the logging surface; generation remains pure.
 */
export function omittedRequiredAppearanceSlots(
  layers: Readonly<Record<string, unknown>>,
): GeneratedAppearanceSlot[] {
  return GENERATED_APPEARANCE_SLOTS.filter((slot) => !layers[slot]);
}

const lexical = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

/** FNV-1a followed by an avalanche, all in defined 32-bit integer operations. */
function hashSeed(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/** One deterministic Mulberry32 sample for an independent named stream. */
function streamIndex(seed: string, stream: string, size: number): number {
  let value = (hashSeed(`${seed}\u0000${stream}`) + 0x6d2b79f5) | 0;
  value = Math.imul(value ^ (value >>> 15), value | 1);
  value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
  const sample = ((value ^ (value >>> 14)) >>> 0) / 0x1_0000_0000;
  return Math.floor(sample * size);
}

/** Decides for one person, each question by itself: another answer to one changes no other. */
class Chance {
  constructor(private readonly seed: string) {}

  pick<T>(question: string, from: readonly T[]): T | undefined {
    return from[streamIndex(this.seed, question, from.length)];
  }

  outOfTen(question: string, often: number): boolean {
    return streamIndex(this.seed, question, 10) < often;
  }
}

/** The parts this person can put on. */
class Wardrobe {
  constructor(
    private readonly selectable: SelectableCatalogProjection,
    private readonly bodyType: string,
    private readonly skin: string,
    private readonly chance: Chance,
  ) {}

  private canWear(stem: string): boolean {
    const item = this.selectable[stem];
    return !!item?.supportedBodyTypes.includes(this.bodyType) && this.colorsOf(stem).length > 0;
  }

  private colorsOf(stem: string): string[] {
    const { variants, matchBodyColor } = this.selectable[stem]!;
    const colors = [...new Set(variants.filter(Boolean))].sort(lexical);
    return matchBodyColor ? colors.filter((color) => color === this.skin) : colors;
  }

  comesIn(stem: string, colors: readonly string[]): boolean {
    return this.canWear(stem) && this.colorsOf(stem).some((color) => colors.includes(color));
  }

  /** One of these parts, or nothing. A game's own of a kind everybody needs are always among them. */
  part(
    question: string,
    wanted: readonly string[],
    slot?: GeneratedAppearanceSlot,
  ): string | undefined {
    const known = wanted.filter((stem) => this.canWear(stem));
    if (!slot) return this.chance.pick(question, known);
    const all = Object.keys(this.selectable)
      .filter((stem) => this.selectable[stem]!.typeName === slot && this.canWear(stem))
      .sort(lexical);
    const good = [
      ...new Set([
        ...known.filter((stem) => all.includes(stem)),
        ...all.filter((stem) => this.selectable[stem]!.isOwn),
      ]),
    ];
    const plain = all.filter((stem) => !COSTUME.test(stem));
    const from = [good, plain, all].find((stems) => stems.length > 0);
    return from && this.chance.pick(question, from);
  }

  /** The part in one of these colors, or in any it has where it has none of them. */
  inColor(question: string, stem: string, wanted: readonly string[]): GeneratedAppearanceLayer {
    const has = this.colorsOf(stem);
    const good = wanted.filter((color) => has.includes(color));
    return { stem, color: this.chance.pick(question, good.length > 0 ? good : has)! };
  }

  kindOf(stem: string): string {
    return this.selectable[stem]!.typeName;
  }
}

function kindFor(chance: Chance, bodyType: string | undefined): Kind {
  const kinds = KINDS.filter(({ frame }) => !bodyType || frame === bodyType);
  return chance.pick("kind", kinds) ?? { head: "woman", frame: (bodyType ?? "female") as Frame };
}

const WOMANS_HEAD = "heads_human_female";

/** Somebody from the wardrobe, the same for the same seed as long as the catalog is the same. */
export function generateAppearance(
  input: GenerateAppearanceInput,
): GeneratedCharacterAppearanceValues {
  const { look, policy, selectable } = input;
  const chance = new Chance(input.seed);
  const { head, frame } = kindFor(chance, input.bodyType);
  const skin = look.skinTint ?? chance.pick("skin", NATURAL_SKINS)!;
  const isPlainPerson = look.bodyBase === "human" && !look.hasOwnHead;

  const canPutOn = (stem: string) => !!selectable[stem];
  const fits = ({ heads, isEveryday, isMensCut, top, below, over = [] }: Outfit): boolean =>
    heads.includes(head) &&
    (policy === "npc" || !!isEveryday) &&
    // A woman gets the body it is drawn for only when nobody has said which body she has.
    (!isMensCut || head === "man" || (!input.bodyType && isPlainPerson && canPutOn(WOMANS_HEAD))) &&
    [top, below, ...over].every(({ parts }) => parts.some(canPutOn));
  const outfits = OUTFITS.filter(fits).flatMap((one) => Array<Outfit>(one.often).fill(one));
  const outfit = chance.pick("outfit", outfits) ?? OUTFITS.find(({ id }) => id === "neighbor")!;
  const isBorrowed = !!outfit.isMensCut && head === "woman";
  const bodyType = isBorrowed ? "male" : (input.bodyType ?? frame);

  const wardrobe = new Wardrobe(selectable, bodyType, skin, chance);
  const layers: GeneratedAppearanceLayers = {};
  const strong = chance.pick("strong", clothFor(policy === "npc" ? STRONG : CALM, skin))!;
  let shownOnTop: string | undefined;
  const wear = (question: string, piece: Piece, slot?: GeneratedAppearanceSlot) => {
    const colors =
      piece.colors === "strong" || piece.colors === "same"
        ? [strong]
        : piece.colors === "quiet"
          ? quietBeside(shownOnTop, skin)
          : clothFor(piece.colors, skin);
    // Not every part comes in every color.
    const inThem = piece.parts.filter((part) => wardrobe.comesIn(part, colors));
    const stem = wardrobe.part(question, inThem.length > 0 ? inThem : piece.parts, slot);
    if (!stem) return;
    const worn = wardrobe.inColor(`${question} color`, stem, colors);
    layers[wardrobe.kindOf(stem)] = worn;
    return worn;
  };

  const top = wear("clothes", outfit.top, "clothes");
  shownOnTop = top?.color;
  const below = wear("legs", outfit.below, "legs");
  outfit.over?.forEach((piece, at) => wear(`over ${at}`, piece));
  const shoes = wardrobe.part("shoes", SHOE_PARTS, "shoes");
  // Boots go over a long skirt, and make trousers of it.
  const isLongSkirt = !!below && /skirt/.test(below.stem);
  const shoe =
    shoes && isLongSkirt
      ? (wardrobe.part("shoes", SHOE_PARTS.slice(0, 2), "shoes") ?? shoes)
      : shoes;
  // Overalls hide the trousers.
  const legs = layers.overalls?.stem.endsWith("_overalls") ? layers.overalls : below;
  if (shoe) layers.shoes = wardrobe.inColor("shoes color", shoe, shoesBelow(legs?.color, skin));

  const hasHat =
    isPlainPerson && !!outfit.hat && chance.outOfTen("hat", outfit.hatOften ?? 10)
      ? !!wear("hat", outfit.hat)
      : false;

  const isOld = policy === "npc" && isPlainPerson && head !== "teen" && chance.outOfTen("old", 2);
  const isDyed =
    !isOld && policy === "npc" && chance.outOfTen("dyed", 1) && chance.outOfTen("very dyed", 4);
  const styles = hairSeenOn(isOld && head === "man" ? [...HAIR.man, ...BALDING] : HAIR[head], skin);
  const style = wardrobe.part(
    "hair",
    hasHat ? UNDER_HATS.filter((stem) => HAIR[head].includes(stem)) : styles,
    "hair",
  );
  const hairColors = isOld ? GRAY_HAIR : isDyed ? DYED_HAIR : hairColorsFor(skin, style ?? "");
  if (style) layers.hair = wardrobe.inColor("hair color", style, hairColors);

  const eyes = wardrobe.part("eyes", ["eye_color"], "eye_color");
  if (eyes) layers.eye_color = wardrobe.inColor("eyes color", eyes, eyesFor(skin));

  if (isPlainPerson) {
    const heads = (isOld ? OLD_HEADS : HEADS)[head];
    const other = chance.pick("head", heads) || (isBorrowed ? WOMANS_HEAD : "");
    const face = other && wardrobe.part("head", [other]);
    if (face) layers.head = wardrobe.inColor("head", face, [skin]);
    if (head === "man" && chance.outOfTen("beard", isOld ? 6 : 3)) {
      const beard = wardrobe.part("beard", isOld ? OLD_BEARDS : BEARDS);
      const color = layers.hair && !isDyed ? [layers.hair.color] : hairColorsFor(skin, "");
      if (beard) layers[wardrobe.kindOf(beard)] = wardrobe.inColor("beard color", beard, color);
    }
    if (chance.outOfTen("glasses", isOld ? 4 : (outfit.glassesOften ?? 1))) {
      wear("glasses", { parts: GLASSES, colors: ["black", "charcoal", "gold"] });
    }
  }

  return {
    bodyBase: look.bodyBase,
    bodyType,
    skinTint: skin,
    layers,
    paletteClass: look.paletteClass,
    matchesPhysrep: false,
    markerBody: look.markerBody,
  };
}
