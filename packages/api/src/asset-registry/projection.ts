import { isWearableBy, type CatalogItem } from "../lpc-catalog.ts";
import { avatarAuthorityPolicyCacheComponent, avatarPolicyCacheComponent } from "./oracle.ts";
import { overlayAvatarCatalog } from "./policy.ts";
import type {
  AvatarAssetOverlay,
  AvatarAssetTier,
  AvatarCatalog,
  AvatarProjectionReason,
  AvatarRegistryRecord,
  EffectiveAvatarProjection,
  StoredAvatarLayer,
  StoredAvatarLayers,
} from "./types.ts";

/** What anybody has on. Of anything else, no other part is like the one that isn't there. */
const WORN_BY_ALL = new Set(["clothes", "legs", "shoes", "hair"]);

const lexical = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

export function resolveAvatarLayerColor(
  source: Pick<CatalogItem, "matchBodyColor" | "variants">,
  requestedColor: string,
  skinTint: string,
): string {
  if (source.matchBodyColor) return skinTint;
  if (source.variants.includes(requestedColor)) return requestedColor;
  return source.variants[0] ?? "";
}

export interface EffectiveAvatarProjectionOptions {
  catalog: AvatarCatalog;
  registryRows: readonly AvatarRegistryRecord[];
  authority: AvatarAssetTier;
  storedLayers: StoredAvatarLayers;
  bodyType: string;
  skinTint: string;
  /** Non-layer predicate providers, if the caller has any. */
  baseTags?: readonly string[];
}

interface RequestedSlot {
  inputSlot: string;
  slot: string;
  selection: StoredAvatarLayer;
  overlay: AvatarAssetOverlay | null;
  originalRegion: string | null;
  originalReason: AvatarProjectionReason | null;
}

interface Candidate {
  stem: string;
  overlay: AvatarAssetOverlay;
  color: string;
  original: boolean;
}

function predicateValid(candidate: Candidate, providedTags: ReadonlySet<string>): boolean {
  const registry = candidate.overlay.registry!;
  const withCandidate = new Set(providedTags);
  for (const tag of registry.sourceTags) withCandidate.add(tag);
  return registry.requiredTags.every((tag) => withCandidate.has(tag));
}

function addSourceTags(candidate: Candidate, providedTags: Set<string>): void {
  for (const tag of candidate.overlay.registry!.sourceTags) providedTags.add(tag);
}

function requestedSlots(
  storedLayers: StoredAvatarLayers,
  overlays: Record<string, AvatarAssetOverlay>,
  registryRows: readonly AvatarRegistryRecord[],
  bodyType: string,
): { requests: RequestedSlot[]; collisions: RequestedSlot[] } {
  const registry = new Map(registryRows.map((row) => [row.manifestKey, row]));
  const grouped = new Map<string, RequestedSlot[]>();
  for (const [inputSlot, selection] of Object.entries(storedLayers)) {
    if (!selection) continue;
    const overlay = overlays[selection.stem] ?? null;
    const row = overlay?.registry ?? registry.get(selection.stem) ?? null;
    const source = overlay?.catalogItem;
    const slot = source?.typeName ?? row?.typeName ?? inputSlot;
    let originalReason: AvatarProjectionReason | null = null;
    if (!source) originalReason = "unknown-source";
    else if (!isWearableBy(source, bodyType)) originalReason = "body-incompatible";
    else if (!overlay.decision.selectable) originalReason = overlay.decision.reason;
    const request: RequestedSlot = {
      inputSlot,
      slot,
      selection,
      overlay,
      originalRegion:
        overlay?.presentationCategory ?? row?.presentationCategory ?? source?.region ?? null,
      originalReason,
    };
    const entries = grouped.get(slot) ?? [];
    entries.push(request);
    grouped.set(slot, entries);
  }

  const requests: RequestedSlot[] = [];
  const collisions: RequestedSlot[] = [];
  for (const [slot, entries] of [...grouped.entries()].sort(([left], [right]) =>
    lexical(left, right),
  )) {
    entries.sort((left, right) => {
      // A correctly keyed saved selection wins over a malformed alias/collision.
      const leftExact = left.inputSlot === slot ? 0 : 1;
      const rightExact = right.inputSlot === slot ? 0 : 1;
      return (
        leftExact - rightExact ||
        lexical(left.inputSlot, right.inputSlot) ||
        lexical(left.selection.stem, right.selection.stem)
      );
    });
    requests.push(entries[0]!);
    collisions.push(...entries.slice(1));
  }
  return { requests, collisions };
}

function candidateLists(
  requests: readonly RequestedSlot[],
  actorOverlays: Record<string, AvatarAssetOverlay>,
  publicOverlays: Record<string, AvatarAssetOverlay>,
  bodyType: string,
  skinTint: string,
): Map<string, Candidate[]> {
  const publicFallbacks = Object.values(publicOverlays).filter(
    (overlay) =>
      overlay.registry !== null &&
      overlay.decision.selectable &&
      isWearableBy(overlay.catalogItem, bodyType),
  );
  const result = new Map<string, Candidate[]>();
  for (const request of requests) {
    const candidates: Candidate[] = [];
    const original = actorOverlays[request.selection.stem];
    if (
      original?.registry &&
      original.decision.selectable &&
      original.catalogItem.typeName === request.slot &&
      isWearableBy(original.catalogItem, bodyType)
    ) {
      candidates.push({
        stem: request.selection.stem,
        overlay: original,
        color: resolveAvatarLayerColor(original.catalogItem, request.selection.color, skinTint),
        original: true,
      });
    }

    const { overlay: wanted, slot } = request;
    // Nobody gets a stranger's head for one of a game's own that this world doesn't have now.
    const hasStandIn = (wanted && !wanted.catalogItem.isOwn) || WORN_BY_ALL.has(slot);
    // Somebody in clothes drawn for their own body only ever gets others drawn for it.
    const mayBorrow =
      wanted &&
      !wanted.catalogItem.supportedBodyTypes.includes(bodyType) &&
      isWearableBy(wanted.catalogItem, bodyType);
    const fallbacks = (hasStandIn ? publicFallbacks : [])
      .filter(
        (overlay) =>
          (mayBorrow || overlay.catalogItem.supportedBodyTypes.includes(bodyType)) &&
          !overlay.catalogItem.isOwn &&
          overlay.manifestKey !== request.selection.stem &&
          overlay.catalogItem.typeName === request.slot,
      )
      .sort((left, right) => {
        const leftRegion = left.presentationCategory === request.originalRegion ? 0 : 1;
        const rightRegion = right.presentationCategory === request.originalRegion ? 0 : 1;
        return leftRegion - rightRegion || lexical(left.manifestKey, right.manifestKey);
      });
    for (const fallback of fallbacks) {
      candidates.push({
        stem: fallback.manifestKey,
        overlay: fallback,
        color: resolveAvatarLayerColor(fallback.catalogItem, request.selection.color, skinTint),
        original: false,
      });
    }
    result.set(request.slot, candidates);
  }
  return result;
}

/**
 * Compute a reversible render projection. The saved selection remains untouched;
 * disabled/retired/denied layers receive a deterministic public fallback.
 */
export function projectEffectiveAvatarLayers(
  options: EffectiveAvatarProjectionOptions,
): EffectiveAvatarProjection {
  const actorOverlays = overlayAvatarCatalog(
    options.catalog,
    options.registryRows,
    options.authority,
  );
  const publicOverlays = overlayAvatarCatalog(options.catalog, options.registryRows, "public");
  const { requests, collisions } = requestedSlots(
    options.storedLayers,
    actorOverlays,
    options.registryRows,
    options.bodyType,
  );
  const candidates = candidateLists(
    requests,
    actorOverlays,
    publicOverlays,
    options.bodyType,
    options.skinTint,
  );
  const providedTags = new Set(options.baseTags ?? []);
  const selected = new Map<string, Candidate>();
  const unresolved = new Set(requests.map((request) => request.slot));

  // Preserve valid requested selections first. After each fallback provider is
  // selected, retry every original before choosing another fallback: the newly
  // provided immutable tags may make a dependent original valid. Selecting one
  // fallback per pass keeps original preservation ahead of replacement.
  while (unresolved.size > 0) {
    let originalProgressed = true;
    while (originalProgressed) {
      originalProgressed = false;
      for (const request of requests) {
        if (!unresolved.has(request.slot)) continue;
        const original = candidates.get(request.slot)?.find((candidate) => candidate.original);
        if (!original || !predicateValid(original, providedTags)) continue;
        selected.set(request.slot, original);
        unresolved.delete(request.slot);
        addSourceTags(original, providedTags);
        originalProgressed = true;
      }
    }

    let fallbackSelected = false;
    for (const request of requests) {
      if (!unresolved.has(request.slot)) continue;
      const fallback = candidates
        .get(request.slot)
        ?.find((candidate) => !candidate.original && predicateValid(candidate, providedTags));
      if (!fallback) continue;
      selected.set(request.slot, fallback);
      unresolved.delete(request.slot);
      addSourceTags(fallback, providedTags);
      fallbackSelected = true;
      break;
    }
    if (!fallbackSelected) break;
  }

  const layers: EffectiveAvatarProjection["layers"] = {};
  const replacements: EffectiveAvatarProjection["replacements"] = [];
  const dropped: EffectiveAvatarProjection["dropped"] = collisions.map((request) => ({
    slot: request.slot,
    requestedStem: request.selection.stem,
    reason: "slot-mismatch",
  }));
  for (const request of requests) {
    const effective = selected.get(request.slot);
    if (!effective) {
      dropped.push({
        slot: request.slot,
        requestedStem: request.selection.stem,
        reason: request.originalReason ?? "predicate-unsatisfied",
      });
      continue;
    }
    layers[request.slot] = { stem: effective.stem, color: effective.color };
    if (!effective.original) {
      replacements.push({
        slot: request.slot,
        requestedStem: request.selection.stem,
        effectiveStem: effective.stem,
        reason: request.originalReason ?? "predicate-unsatisfied",
      });
    }
  }
  replacements.sort((a, b) => lexical(a.slot, b.slot));
  dropped.sort((a, b) => lexical(a.slot, b.slot) || lexical(a.requestedStem, b.requestedStem));
  return {
    layers,
    replacements,
    dropped,
    policyCacheComponent: avatarAuthorityPolicyCacheComponent(
      avatarPolicyCacheComponent(options.catalog, options.registryRows),
      options.authority,
    ),
  };
}
