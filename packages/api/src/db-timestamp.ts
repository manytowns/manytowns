/**
 * Coerce a database-clock value into a Date, or null if it is neither shape.
 *
 * Raw SQL fragments (`sql<Date>\`clock_timestamp()\``) bypass drizzle's column
 * mapping, so the driver may hand back a string where mapped columns yield
 * Date — and which one arrives differs between environments. An
 * instanceof-only guard on such a value refused every prod summon as
 * "clock-unavailable" while the suites stayed green (the third occurrence of
 * this trap, after player-management/moderation.ts and
 * plot-claim-lifecycle.ts).
 */
export function coerceDbTimestamp(value: unknown): Date | null {
  const parsed = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  return parsed !== null && Number.isFinite(parsed.valueOf()) ? parsed : null;
}
