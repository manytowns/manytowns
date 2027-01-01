/** One set of limits for the game server and its staff controls. */
export const FIGURE_LIMITS = { owner: 8, room: 16, awayMs: 15 * 60_000 } as const;
/** Issued by room authentication to staff and game moderators. */
export const FIGURE_DIRECTOR_TAG = "npc-director";
export const canDirectFigures = (tags: readonly string[]): boolean =>
  tags.includes("admin") || tags.includes(FIGURE_DIRECTOR_TAG);
