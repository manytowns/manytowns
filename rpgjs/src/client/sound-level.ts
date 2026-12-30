/** A saved sound level, including browsers with storage disabled. */
export function readSoundLevel(value: string | null): number {
  if (value === null || value.trim() === "") return 1;
  const level = Number(value);
  return Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 1;
}
