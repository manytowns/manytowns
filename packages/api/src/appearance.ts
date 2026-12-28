/**
 * Shared shaping of a character_appearance row into the lpc2woka `build_sheet`
 * appearance JSON ({ body_type, body_base, skin, ...layers }). Used by the
 * viewer (derive-on-save) and the avatar-token internal endpoint (avatar-service
 * cold-start self-heal). Keeping it in one place means the on-save derive and
 * the lazy derive can never drift.
 */
export interface AppearanceRow {
  bodyType: string;
  bodyBase: string;
  skinTint: string;
  layers: unknown;
  markerBody?: string | null;
}

export type DeriveAppearance = {
  body_type: string;
  body_base: string;
  skin: string;
  marker_body?: string;
  /** typeName-keyed wardrobe map: { <typeName>: {stem, color} | null } (Increment 2). */
  layers: Record<string, unknown>;
};

/**
 * Functional tags supplied by the selected body rather than a wardrobe layer.
 * Keep this identical to the creator's client-side predicate model so an item
 * accepted by the UI remains accepted by save, preview, and lazy derive.
 */
export function appearancePredicateTags(bodyBase: string): string[] {
  const tags = new Set<string>();
  if (bodyBase) tags.add(bodyBase);
  if (bodyBase === "human") tags.add("human");
  tags.add("adult");
  return [...tags];
}

/**
 * Legacy fixed-slot keys → canonical ULPC type_names. Applied at derive time so
 * the shipped rows ({torso,legs,feet,hair}) and full-catalog rows ({clothes,legs,
 * shoes,hair,hat,…}) produce the SAME derive shape — no destructive DB migration.
 */
const LAYER_ALIAS: Record<string, string> = {
  torso: "clothes",
  feet: "shoes",
  headwear: "hat",
};

export function appearanceForDerive(row: AppearanceRow): DeriveAppearance {
  // Nest the wardrobe under `layers` (typeName-keyed), normalize legacy slot keys,
  // and drop null selections. lpc2woka.appearance_parts iterates this map; using the
  // ONE canonical shape everywhere keeps the appearance hash stable across the eager
  // derive, the lazy self-heal, and the preview path (the Increment-1 stale-PNG guard).
  const layers: Record<string, unknown> = {};
  const src = (row.layers as Record<string, unknown> | null | undefined) ?? {};
  for (const [key, val] of Object.entries(src)) {
    if (val == null) continue;
    layers[LAYER_ALIAS[key] ?? key] = val;
  }
  return {
    body_type: row.bodyType,
    body_base: row.bodyBase,
    skin: row.skinTint,
    // marker_body (undead pack) replaces body+head at derive time when set.
    ...(row.markerBody ? { marker_body: row.markerBody } : {}),
    layers,
  };
}
