// Body types the SPA offers + skin tints the validator accepts; item availability
// is gated per-item against the catalog (Increment 2 — the curated arrays that fed
// the old 5-slot form were removed with it, replaced by lpc-catalog.json).
export const PLAYER_FRAME_TYPES = ["male", "female", "muscular", "teen"] as const;
const FRAME_LABELS: Record<(typeof PLAYER_FRAME_TYPES)[number], string> = {
  male: "Classic frame",
  female: "Curved frame",
  muscular: "Power frame",
  teen: "Slim frame",
};

export const EXTRA_TINTS = ["light", "amber", "brown", "black", "bronze", "olive"];

export function normalizeFrameType(value: unknown): (typeof PLAYER_FRAME_TYPES)[number] | null {
  return PLAYER_FRAME_TYPES.includes(value as (typeof PLAYER_FRAME_TYPES)[number])
    ? (value as (typeof PLAYER_FRAME_TYPES)[number])
    : null;
}

export function frameLabel(value: string | null | undefined): string {
  return value && value in FRAME_LABELS
    ? FRAME_LABELS[value as (typeof PLAYER_FRAME_TYPES)[number]]
    : FRAME_LABELS.male;
}
