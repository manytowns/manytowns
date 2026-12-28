import type { AvatarAssetOverlay } from "./asset-registry/types.ts";
import type { AvatarLayerSelectionPolicy } from "./lpc-catalog.ts";

export type AppearancePolicy = "npc" | "starter";

export const GENERATED_APPEARANCE_SLOTS = [
  "eye_color",
  "hair",
  "clothes",
  "legs",
  "shoes",
] as const;

export type GeneratedAppearanceSlot = (typeof GENERATED_APPEARANCE_SLOTS)[number];

export const STARTER_DRAB_VARIANTS = [
  "black",
  "brown",
  "charcoal",
  "gray",
  "leather",
  "slate",
  "tan",
  "walnut",
] as const;

export const STARTER_NATURAL_HAIR_VARIANTS = [
  "blonde",
  "ash",
  "sandy",
  "chestnut",
  "light brown",
  "dark brown",
  "black",
  "raven",
  "dark gray",
  "gray",
  "white",
] as const;

const STARTER_DRAB_SET = new Set<string>(STARTER_DRAB_VARIANTS);
const STARTER_NATURAL_HAIR_SET = new Set<string>(STARTER_NATURAL_HAIR_VARIANTS);

/**
 * The immutable catalog facts needed by generation. The stem is the enclosing
 * record key, matching `overlayAvatarCatalog`'s output.
 */
export interface SelectableCatalogProjectionItem {
  typeName: string;
  variants: readonly string[];
  supportedBodyTypes: readonly string[];
  matchBodyColor: boolean;
}

export type SelectableCatalogProjection = Readonly<Record<string, SelectableCatalogProjectionItem>>;

export interface GeneratedAppearanceLayer {
  stem: string;
  color: string;
}

export type GeneratedAppearanceLayers = Partial<
  Record<GeneratedAppearanceSlot, GeneratedAppearanceLayer>
>;

export type GeneratedAppearanceBodyBase = "human" | "zombie" | "skeleton";

export interface GeneratedAppearanceLook {
  bodyBase: GeneratedAppearanceBodyBase;
  skinTint: string;
  paletteClass: string;
  markerBody: string | null;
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
  bodyType: string;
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
          supportedBodyTypes: [...overlay.catalogItem.supportedBodyTypes],
          matchBodyColor: overlay.catalogItem.matchBodyColor,
        },
      ]),
  );
}

/**
 * Report required slots omitted because their current selectable/body-compatible
 * pool was empty. Callers own the logging surface; generation remains pure.
 */
export function omittedRequiredAppearanceSlots(
  layers: Readonly<GeneratedAppearanceLayers>,
): GeneratedAppearanceSlot[] {
  return GENERATED_APPEARANCE_SLOTS.filter((slot) => !layers[slot]);
}

interface Candidate {
  stem: string;
  item: SelectableCatalogProjectionItem;
  variants: string[];
}

const lexical = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

function sortedUniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))].sort(lexical);
}

function candidatesForSlot(
  selectable: SelectableCatalogProjection,
  slot: GeneratedAppearanceSlot,
  bodyType: string,
  skinTint: string,
): Candidate[] {
  const candidates: Candidate[] = [];
  for (const [stem, item] of Object.entries(selectable)) {
    if (!stem || item.typeName !== slot || !item.supportedBodyTypes.includes(bodyType)) continue;
    const itemVariants = sortedUniqueStrings(item.variants);
    const variants = item.matchBodyColor
      ? itemVariants.includes(skinTint)
        ? [skinTint]
        : []
      : itemVariants;
    if (variants.length > 0) candidates.push({ stem, item, variants });
  }
  return candidates.sort((left, right) => lexical(left.stem, right.stem));
}

function policyVariants(
  candidate: Candidate,
  slot: GeneratedAppearanceSlot,
  policy: AppearancePolicy,
) {
  if (candidate.item.matchBodyColor || policy === "npc" || slot === "eye_color") {
    return candidate.variants;
  }
  const allowed = slot === "hair" ? STARTER_NATURAL_HAIR_SET : STARTER_DRAB_SET;
  const restricted = candidate.variants.filter((variant) => allowed.has(variant));
  // Fallback is deliberately per item: policy changes color vocabulary, not
  // which catalog item a seed selects.
  return restricted.length > 0 ? restricted : candidate.variants;
}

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
function streamIndex(seed: string, slot: GeneratedAppearanceSlot, stream: string, size: number) {
  let value = (hashSeed(`${seed}\u0000${slot}\u0000${stream}`) + 0x6d2b79f5) | 0;
  value = Math.imul(value ^ (value >>> 15), value | 1);
  value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
  const sample = ((value ^ (value >>> 14)) >>> 0) / 0x1_0000_0000;
  return Math.floor(sample * size);
}

/**
 * Generate the five stored default layers. Body pixels remain look-derived
 * compositor input and are intentionally not represented as a wardrobe layer.
 */
export function generateAppearance(
  input: GenerateAppearanceInput,
): GeneratedCharacterAppearanceValues {
  const layers: GeneratedAppearanceLayers = {};
  for (const slot of GENERATED_APPEARANCE_SLOTS) {
    const candidates = candidatesForSlot(
      input.selectable,
      slot,
      input.bodyType,
      input.look.skinTint,
    );
    if (candidates.length === 0) continue;
    const candidate = candidates[streamIndex(input.seed, slot, "item", candidates.length)]!;
    const variants = policyVariants(candidate, slot, input.policy);
    const color = variants[streamIndex(input.seed, slot, "color", variants.length)]!;
    layers[slot] = { stem: candidate.stem, color };
  }

  return {
    bodyBase: input.look.bodyBase,
    bodyType: input.bodyType,
    skinTint: input.look.skinTint,
    layers,
    paletteClass: input.look.paletteClass,
    matchesPhysrep: false,
    markerBody: input.look.markerBody,
  };
}
