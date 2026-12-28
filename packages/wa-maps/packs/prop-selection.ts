import type { Prefab } from "../src/builder.ts";
import { deriveMasterKey, forkPrng } from "../src/spec/prng.ts";
import { PROPS, PROP_SEMANTICS, type PropSemanticMetadata } from "./prop-prefabs.ts";

type PropClass = NonNullable<Prefab["class"]>;

export interface PromotedPropQuery {
  /** Any listed promoted runtime pack may match. */
  packNames?: readonly string[];
  /** Any listed class may match. Omit to accept every class. */
  classes?: readonly PropClass[];
  /** Every listed semantic role must be present. */
  semanticRoles?: readonly string[];
  /** Every listed zone tag must be present. */
  zoneTags?: readonly string[];
  /** Every listed terrain tag must be present. */
  terrainTags?: readonly string[];
  /** Every listed placement anchor must be present. */
  placementAnchors?: readonly string[];
  excludeNames?: readonly string[];
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  minFootprintRows?: number;
  maxFootprintRows?: number;
}

export interface PromotedPropMatch {
  name: string;
  prefab: Prefab;
  semantics: PropSemanticMetadata;
}

function includesAll(haystack: readonly string[], needles: readonly string[] | undefined): boolean {
  return needles?.every((needle) => haystack.includes(needle)) ?? true;
}

function inRange(value: number, min: number | undefined, max: number | undefined): boolean {
  return (min === undefined || value >= min) && (max === undefined || value <= max);
}

/**
 * Return owner-promoted props matching a semantic and geometry query. Results
 * are always sorted by catalog name so generated output does not depend on
 * object insertion order.
 */
export function findPromotedProps(query: PromotedPropQuery = {}): PromotedPropMatch[] {
  const excluded = new Set(query.excludeNames ?? []);

  return Object.entries(PROP_SEMANTICS)
    .filter(([name, semantics]) => {
      const prefab = PROPS[name]!;
      return (
        !excluded.has(name) &&
        (query.packNames === undefined || query.packNames.includes(prefab.pack)) &&
        (query.classes === undefined || query.classes.includes(semantics.class)) &&
        includesAll(semantics.semanticRoles, query.semanticRoles) &&
        includesAll(semantics.zoneTags, query.zoneTags) &&
        includesAll(semantics.terrainTags, query.terrainTags) &&
        includesAll(semantics.placementAnchors, query.placementAnchors) &&
        inRange(prefab.w, query.minWidth, query.maxWidth) &&
        inRange(prefab.h, query.minHeight, query.maxHeight) &&
        inRange(prefab.footprintRows, query.minFootprintRows, query.maxFootprintRows)
      );
    })
    .map(([name, semantics]) => ({ name, prefab: PROPS[name]!, semantics }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** Pick one matching prop using the repository's stable PRNG contract. */
export function pickPromotedProp(query: PromotedPropQuery, choiceKey: string): PromotedPropMatch {
  const matches = findPromotedProps(query);
  if (matches.length === 0) {
    throw new Error(`no promoted props match query for choice "${choiceKey}"`);
  }

  const masterKey = deriveMasterKey(choiceKey, "promoted-prop-selection");
  const random = forkPrng(masterKey, ["candidate-set", ...matches.map(({ name }) => name)]);
  return matches[Number(random.uniformBelow(BigInt(matches.length)))]!;
}
