/**
 * What the player's and the staff's view of a hosted game share: how a time, a day
 * and a place are written. Pure, and served to the browser with both screens.
 */
export type ItemState = "unset" | "later" | "gathering" | "on" | "over" | "cancelled";

export interface Timed {
  startsAt: string | null;
  endsAt: string | null;
}

/** "2:30 to 4:30 PM", in the reader's own time; the half is said once when it is shared. */
export function clockRange({ startsAt, endsAt }: Timed): string {
  if (!startsAt) return "No time yet";
  const clock = (iso: string) =>
    new Date(iso)
      .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
      .replace(/\u202f/gu, " ");
  const start = clock(startsAt);
  if (!endsAt) return start;
  const end = clock(endsAt);
  return `${start.slice(-2) === end.slice(-2) ? start.slice(0, -3) : start} to ${end}`;
}

/** The reader's own calendar day, as a key that sorts. */
export function dayKey(iso: string): string {
  const date = new Date(iso);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export const dayName = (key: string): string =>
  new Date(`${key}T12:00`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
  });

/** Items by day, in order; the ones with no time yet come last under their own heading. */
export function byDay<T extends Timed>(items: readonly T[]): Array<{ day: string; items: T[] }> {
  const days = new Map<string, T[]>();
  for (const item of items) {
    const key = item.startsAt ? dayKey(item.startsAt) : "";
    days.set(key, [...(days.get(key) ?? []), item]);
  }
  return [...days]
    .sort(([a], [b]) => (a || "9").localeCompare(b || "9"))
    .map(([key, list]) => ({ day: key ? dayName(key) : "No time yet", items: list }));
}

/** "in 10 min", "in 2 h 5 min", or the day when it is further off. */
export function untilStart(startsAt: string, now: number): string {
  const minutes = Math.ceil((Date.parse(startsAt) - now) / 60_000);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  if (minutes < 12 * 60) {
    const rest = minutes % 60;
    return `in ${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
  }
  return `on ${dayName(dayKey(startsAt))}`;
}

export function placeOf(item: { kind: string; door: number | null; place: string | null }): string {
  if (item.kind === "module") return item.door ? `Door ${item.door}` : "No door yet";
  if (item.kind === "meeting") return item.door ? `Private, door ${item.door}` : "Private";
  return item.place ?? "";
}

/** The game's days in the reader's own calendar. */
export function gameDays({ startsAt, endsAt }: { startsAt: string; endsAt: string }): string[] {
  const days: string[] = [];
  const last = dayKey(endsAt);
  const day = new Date(startsAt);
  day.setHours(12, 0, 0, 0);
  while (dayKey(day.toISOString()) <= last && days.length < 14) {
    days.push(dayKey(day.toISOString()));
    day.setDate(day.getDate() + 1);
  }
  return days;
}
