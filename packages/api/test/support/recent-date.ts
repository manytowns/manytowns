const DAY_MS = 86_400_000;
const ANCHOR_DAY = Date.parse("2026-08-12T00:00:00.000Z");
const SHIFT_MS = Math.floor((Date.now() - ANCHOR_DAY) / DAY_MS) * DAY_MS;

/**
 * Move a scripted timestamp by whole days so that 2026-08-12 lands on today (UTC).
 * Whisper retention is judged by the database clock, so a literal date turns into
 * an expired whisper 30 days later. Time of day and spacing are preserved.
 */
export function recentDate(scripted: string): Date {
  return new Date(Date.parse(scripted) + SHIFT_MS);
}
