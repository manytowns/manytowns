import {
  getCatalog,
  isWearableBy,
  validateAppearanceLayers,
  type AvatarLayerSelectionPolicy,
  type CatalogItem,
  type ValidatedLayers,
  type RawSelection,
} from "../../lpc-catalog.ts";
import {
  avatarPolicyReasonLabel,
  overlayAvatarCatalog,
  projectEffectiveAvatarLayers,
  type AvatarAssetOverlay,
  type AvatarAssetTier,
  type AvatarRegistryRecord,
} from "../../asset-registry/index.ts";
import type { LookGuide } from "../../game/people.ts";
import { appearancePredicateTags } from "../../appearance.ts";
import {
  generateAppearance,
  omittedRequiredAppearanceSlots,
  selectableCatalogProjection,
  type AppearancePolicy,
  type GeneratedAppearanceSlot,
} from "../../appearance-generator.ts";
import type { CharacterAppearanceValues } from "../../player-management/appearance.ts";
import { normalizeFrameType } from "./appearance-values.ts";
import { fitted, isOffered, offeredTints, tintInstead } from "./creator-fit.ts";

export interface CreatorItemPreviewQuery {
  stem?: string;
  bodyType?: string;
  color?: string;
  skinTint?: string;
  size?: string;
}

export interface ValidatedItemPreviewInput {
  stem: string;
  bodyType: NonNullable<ReturnType<typeof normalizeFrameType>>;
  color: string;
  skinTint: string;
  size: number;
}

export class AppearanceInputError extends Error {}

export function creatorSelectionPolicy(
  overlays: Record<string, AvatarAssetOverlay>,
  storedLayers?: unknown,
): AvatarLayerSelectionPolicy {
  const storedSelection = (item: CatalogItem): RawSelection | undefined => {
    if (!storedLayers || typeof storedLayers !== "object" || Array.isArray(storedLayers)) {
      return undefined;
    }
    const layers = storedLayers as Record<string, unknown>;
    const legacyKey =
      item.typeName === "clothes"
        ? "torso"
        : item.typeName === "shoes"
          ? "feet"
          : item.typeName === "hat"
            ? "headwear"
            : undefined;
    const selection = layers[item.typeName] ?? (legacyKey ? layers[legacyKey] : undefined);
    if (!selection || typeof selection !== "object" || Array.isArray(selection)) return undefined;
    const value = selection as Record<string, unknown>;
    return typeof value.stem === "string" && typeof value.color === "string"
      ? { stem: value.stem, color: value.color }
      : undefined;
  };
  return {
    isSelectable: (stem) => overlays[stem]?.decision.selectable === true,
    isGrandfathered: (selection, item) => {
      const existing = storedSelection(item);
      return existing?.stem === selection.stem && existing.color === selection.color;
    },
    reason: (stem) => {
      const decision = overlays[stem]?.decision;
      return decision && !decision.selectable
        ? avatarPolicyReasonLabel(decision.reason)
        : undefined;
    },
  };
}

export interface MaterializeGeneratedAppearanceInput {
  seed: string;
  policy: AppearancePolicy;
  /** Missing: anybody. */
  bodyType?: string;
  /** Missing: what the game's guide says, or any skin people have. */
  skinTint?: string;
  lookGuide?: LookGuide;
  registryRows: readonly AvatarRegistryRecord[];
  authority: AvatarAssetTier;
  /** Worn instead of rolled clothes and hair. Refused if any piece can't be chosen now. */
  layers?: Readonly<ValidatedLayers>;
  onOmittedSlot?: (slot: GeneratedAppearanceSlot) => void;
}

/** The skin the game names for them, or nothing where any will do. */
function generatedSkinTint(lookGuide?: LookGuide): string | undefined {
  if (!lookGuide) return undefined;
  const { allowedTints, defaultTint, bodyBase } = lookGuide;
  const offered = offeredTints(lookGuide);
  if (!allowedTints) {
    if (defaultTint && offered.includes(defaultTint)) return defaultTint;
    return (bodyBase ?? "human") === "human" ? undefined : tintInstead(lookGuide);
  }
  const allowed = allowedTints.filter((tint) => offered.includes(tint));
  if (defaultTint && allowed.includes(defaultTint)) return defaultTint;
  if (allowed.length > 0) return allowed[0]!;
  throw new AppearanceInputError("None of the skin that fits is in the catalog");
}

/**
 * Feed a generated roll through the creator's strict input and effective-layer
 * projection before either commit point can expose it.
 */
export function materializeGeneratedAppearance(
  input: MaterializeGeneratedAppearanceInput,
): CharacterAppearanceValues {
  const catalog = getCatalog();
  const overlays = overlayAvatarCatalog(catalog, input.registryRows, input.authority);
  const selectionPolicy = creatorSelectionPolicy(overlays);
  const skinTint = input.skinTint ?? generatedSkinTint(input.lookGuide);
  const generated = generateAppearance({
    seed: input.seed,
    policy: input.policy,
    ...(input.bodyType && { bodyType: input.bodyType }),
    look: {
      bodyBase: input.lookGuide?.bodyBase ?? "human",
      ...(skinTint && { skinTint }),
      ...(input.lookGuide?.fits?.head && { hasOwnHead: true }),
      paletteClass: input.lookGuide?.paletteClass ?? "wasteland_grime",
      markerBody: input.lookGuide?.markerBody ?? null,
    },
    selectable: selectableCatalogProjection(overlays, {
      isSelectable: (stem, item) =>
        selectionPolicy.isSelectable(stem, item) && isOffered(stem, item, input.lookGuide),
    }),
  });
  const normalized = appearanceInputFromForm(
    {
      bodyType: generated.bodyType,
      skinTint: generated.skinTint,
      layers: input.layers ?? generated.layers,
      show_markers: generated.markerBody ? "on" : "",
    },
    input.lookGuide,
    selectionPolicy,
  );
  const effectiveLayers = projectEffectiveAvatarLayers({
    catalog,
    registryRows: input.registryRows,
    authority: input.authority,
    storedLayers: normalized.layers,
    bodyType: normalized.bodyType,
    skinTint: normalized.skinTint,
    baseTags: appearancePredicateTags(normalized.bodyBase),
  }).layers;
  for (const slot of omittedRequiredAppearanceSlots(effectiveLayers)) {
    input.onOmittedSlot?.(slot);
  }
  return {
    bodyBase: normalized.bodyBase,
    bodyType: normalized.bodyType,
    skinTint: normalized.skinTint,
    layers: effectiveLayers,
    paletteClass: generated.paletteClass,
    matchesPhysrep: false,
    markerBody: normalized.markerBody,
  };
}

/**
 * Normalize untrusted form or JSON input through the generated catalog allow-list.
 * Save and live preview share this function so their accepted appearance cannot drift.
 */
export function appearanceInputFromForm(
  body: Record<string, unknown>,
  lookGuide: LookGuide | undefined,
  policy?: AvatarLayerSelectionPolicy,
  /** What can be picked for a kind they need, where `policy` doesn't say. */
  isSelectable: AvatarLayerSelectionPolicy["isSelectable"] = policy?.isSelectable ?? (() => true),
) {
  const s = (value: unknown) => (typeof value === "string" ? value : "");
  const requestedFrame = s(body.bodyType);
  const bodyType = requestedFrame ? normalizeFrameType(requestedFrame) : "male";
  if (!bodyType) throw new AppearanceInputError("Unsupported frame");
  const requestedSkinTint = s(body.skinTint);
  const skinTint = offeredTints(lookGuide).includes(requestedSkinTint)
    ? requestedSkinTint
    : tintInstead(lookGuide);

  // Collect raw (stem,color) selections from EITHER the JSON `layers` map (the
  // SPA) OR the legacy *_stem/*_color urlencoded fields (the current form).
  const raw: RawSelection[] = [];
  const jsonLayers = body.layers;
  if (jsonLayers && typeof jsonLayers === "object") {
    for (const selection of Object.values(jsonLayers as Record<string, unknown>)) {
      if (selection && typeof selection === "object" && "stem" in selection) {
        const stem = s((selection as Record<string, unknown>).stem);
        if (stem) {
          raw.push({
            stem,
            color: s((selection as Record<string, unknown>).color),
          });
        }
      }
    }
  } else {
    for (const slot of ["torso", "legs", "feet", "hair"]) {
      const stem = s(body[`${slot}_stem`]);
      if (stem && stem !== "none") {
        raw.push({ stem, color: s(body[`${slot}_color`]) });
      }
    }
  }

  if (policy) {
    for (const selection of raw) {
      const item = getCatalog().items[selection.stem];
      if (
        item &&
        !policy.isSelectable(selection.stem, item) &&
        !policy.isGrandfathered?.(selection, item)
      ) {
        const reason = policy.reason?.(selection.stem, item);
        throw new AppearanceInputError(
          reason ? `${item.name} is unavailable: ${reason}.` : `${item.name} is unavailable.`,
        );
      }
    }
  }

  const bodyBase = lookGuide?.bodyBase ?? "human";

  // The security boundary: every stem is validated against the catalog and its
  // category is derived from the item, never trusted from the client.
  const asked = validateAppearanceLayers(
    raw,
    bodyType,
    skinTint,
    policy,
    appearancePredicateTags(bodyBase),
  );
  const { layers } = fitted({ bodyType, bodyBase, skinTint, layers: asked }, lookGuide, {
    isSelectable,
  });

  const matchesPhysrep = !lookGuide?.allowedTints || lookGuide.allowedTints.includes(skinTint);
  const markerBody =
    s(body.show_markers) === "on" && lookGuide?.markerBody ? lookGuide.markerBody : null;
  return { bodyType, bodyBase, skinTint, layers, markerBody, matchesPhysrep };
}

/**
 * Reduce an untrusted thumbnail request to the only fields the internal avatar
 * service accepts. Returning null guarantees no request or token forwarding.
 */
export function validatedItemPreviewInput(
  query: CreatorItemPreviewQuery,
  policy?: AvatarLayerSelectionPolicy,
  lookGuide?: LookGuide,
): ValidatedItemPreviewInput | null {
  const stem = query.stem ?? "";
  const bodyType = normalizeFrameType(query.bodyType) ?? "male";
  const item = getCatalog().items[stem];
  if (!item || !isWearableBy(item, bodyType)) return null;
  if (policy && !policy.isSelectable(stem, item)) return null;

  const skinTint = offeredTints(lookGuide).includes(query.skinTint ?? "")
    ? query.skinTint!
    : "light";
  const requestedColor = query.color ?? "";
  const color = item.matchBodyColor
    ? skinTint
    : item.variants.includes(requestedColor)
      ? requestedColor
      : (item.variants[0] ?? "");
  const size = Math.max(24, Math.min(96, Number(query.size ?? 44) || 44));
  return { stem, bodyType, color, skinTint, size };
}
