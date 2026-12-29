/** Which parts, skins and builds the game says fit a character (LookGuide in game/people.ts). */
import type { ServedAvatarCatalog } from "../../asset-registry/types.ts";
import type { LookGuide } from "../../game/people.ts";
import {
  getCatalog,
  isWearableBy,
  validateAppearanceLayers,
  wearersOf,
  type AvatarLayerSelectionPolicy,
  type CatalogItem,
  type RawSelection,
  type ValidatedLayers,
} from "../../lpc-catalog.ts";
import { appearancePredicateTags } from "../../appearance.ts";
import { EXTRA_TINTS } from "./appearance-values.ts";

const ANYBODYS_TINT = "amber";

const isSkin = (tint: string): boolean =>
  tint in (getCatalog().skins ?? {}) ||
  Object.values(getCatalog().items).some(
    ({ typeName, variants }) => typeName === "body" && variants.includes(tint),
  );

/** The skins somebody may pick, those that fit first. */
export function offeredTints(guide?: LookGuide): string[] {
  const { allowedTints, defaultTint, onlyAllowedTints } = guide ?? {};
  const others = [
    ...(defaultTint ? [defaultTint] : []),
    ...EXTRA_TINTS,
    ...(allowedTints ? [] : Object.keys(getCatalog().skins ?? {})),
  ];
  const tints = [...(allowedTints ?? []), ...(allowedTints && onlyAllowedTints ? [] : others)];
  return [...new Set(tints)].filter(isSkin);
}

/** What somebody gets who asks for a skin they can't have. */
export function tintInstead(guide?: LookGuide): string {
  const tints = offeredTints(guide);
  if (tints.includes(ANYBODYS_TINT)) return ANYBODYS_TINT;
  const { defaultTint } = guide ?? {};
  return defaultTint && tints.includes(defaultTint) ? defaultTint : (tints[0] ?? ANYBODYS_TINT);
}

export function isOffered(
  stem: string,
  item: Pick<CatalogItem, "typeName" | "onlyIfFits">,
  guide?: LookGuide,
): boolean {
  const rule = guide?.fits?.[item.typeName];
  return rule ? rule.parts.includes(stem) : !item.onlyIfFits;
}

export interface Look {
  bodyType: string;
  bodyBase: string;
  skinTint: string;
  layers: ValidatedLayers;
}

/**
 * The look with only what fits them, and the first part of every kind they need. The same object
 * when it fits as it is. A part they need is left out while nothing of its kind can be worn.
 */
export function fitted<L extends Look>(
  look: L,
  guide: LookGuide | undefined,
  policy: Pick<AvatarLayerSelectionPolicy, "isSelectable">,
): L {
  const { items } = getCatalog();
  const worn: RawSelection[] = Object.values(look.layers).filter(Boolean);
  const kept = worn.filter(({ stem }) => {
    const item = items[stem];
    return !item || isOffered(stem, item, guide);
  });
  const tags = new Set(appearancePredicateTags(look.bodyBase));
  const kinds = new Set<string>();
  const wear = ({ stem }: RawSelection) => {
    kinds.add(items[stem]!.typeName);
    for (const tag of items[stem]!.tags) tags.add(tag);
  };
  kept.filter(({ stem }) => items[stem]).forEach(wear);
  const added: RawSelection[] = [];
  const needed = Object.entries(guide?.fits ?? {}).filter(([, { isNeeded }]) => isNeeded);
  // One may need another first, such as a crest its head, in whatever order the game names them.
  for (let isDone = false; !isDone;) {
    isDone = true;
    for (const [kind, { parts }] of needed) {
      if (kinds.has(kind)) continue;
      const stem = parts.find((one) => {
        const item = items[one];
        return (
          item?.typeName === kind &&
          isWearableBy(item, look.bodyType) &&
          item.requiredTags.every((tag) => tags.has(tag)) &&
          policy.isSelectable(one, item)
        );
      });
      if (!stem) continue;
      added.push({ stem, color: items[stem]!.variants[0] ?? "" });
      wear(added.at(-1)!);
      isDone = false;
    }
  }
  const mayKeepSkin = !guide?.onlyAllowedTints || offeredTints(guide).includes(look.skinTint);
  if (kept.length === worn.length && added.length === 0 && mayKeepSkin) return look;
  const skinTint = mayKeepSkin ? look.skinTint : tintInstead(guide);
  return {
    ...look,
    skinTint,
    // What needed something that is gone goes with it.
    layers: validateAppearanceLayers(
      [...kept, ...added],
      look.bodyType,
      skinTint,
      undefined,
      appearancePredicateTags(look.bodyBase),
    ),
  };
}

/** What the look editor shows for this character: nothing that doesn't fit, and which kinds they need. */
export function offeredCatalog(
  served: ServedAvatarCatalog,
  guide?: LookGuide,
): ServedAvatarCatalog & { needed: string[] } {
  const items = Object.fromEntries(
    Object.entries(served.items)
      .filter(([stem, item]) => isOffered(stem, item, guide))
      .map(([stem, item]) => [stem, { ...item, supportedBodyTypes: wearersOf(item) }]),
  );
  const categories = Object.fromEntries(
    Object.entries(served.categories)
      .map(
        ([kind, one]) =>
          [kind, { ...one, stems: one.stems.filter((stem) => items[stem]) }] as const,
      )
      .filter(([, { stems }]) => stems.length > 0),
  );
  const regions = Object.fromEntries(
    Object.entries(served.regions).map(([region, kinds]) => [
      region,
      kinds.filter((kind) =>
        categories[kind]?.stems.some((stem) => items[stem]!.region === region),
      ),
    ]),
  );
  return {
    ...served,
    counts: { ...served.counts, items: Object.keys(items).length },
    items,
    categories,
    regions,
    ...(served.builds
      ? {
          builds: Object.fromEntries(
            Object.entries(served.builds).filter(([build]) => items[build]),
          ),
        }
      : {}),
    needed: Object.entries(guide?.fits ?? {})
      .filter(([kind, { isNeeded }]) => isNeeded && categories[kind])
      .map(([kind]) => kind),
  };
}
