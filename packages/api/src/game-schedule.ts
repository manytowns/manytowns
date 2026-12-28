/**
 * The rules of a hosted game's schedule: what is on when, which lobby door each
 * module is behind, and what staff should look at. Pure, so the tests need no clock
 * or database; game-host.ts reads and writes the rows.
 *
 * A module does not own a door. It keeps the one it has for as long as it can, so
 * the doors work with any schedule and change while the game runs.
 */
import { MODULE_DOOR_COUNT } from "./world-registry.ts";

const MINUTE = 60_000;
/** A module's room opens this long before it starts. */
export const GATHER_MS = 15 * MINUTE;
/** A module that nobody ends is taken for finished this long after its time is up. */
export const FORGOTTEN_MS = 60 * MINUTE;
/** How long a module is taken to last when staff have not said. */
export const USUAL_LENGTH_MS = 120 * MINUTE;

export interface ScheduleItem {
  id: string;
  kind: "module" | "scene" | "social" | "break" | "meeting";
  name: string;
  startsAt: Date | null;
  endsAt: Date | null;
  endedAt: Date | null;
  cancelledAt: Date | null;
  door: number | null;
  doorPinned: boolean;
  runner: { id: string; name: string } | null;
  players: ReadonlyArray<{ playerId: string; name: string }>;
}

export type ItemState =
  /** Its time is not known yet. */
  | "unset"
  | "later"
  /** Its room is open and people are coming in. */
  | "gathering"
  | "on"
  | "over"
  | "cancelled";

/** What tells how a row stands. */
type Timed = Pick<ScheduleItem, "kind" | "startsAt" | "endsAt" | "endedAt" | "cancelledAt">;

/** A module and a private meeting each take a room behind a lobby door. */
export const hasRoom = ({ kind }: Pick<ScheduleItem, "kind">): boolean =>
  kind === "module" || kind === "meeting";

const end = (item: Timed): number =>
  item.endsAt?.getTime() ?? item.startsAt!.getTime() + USUAL_LENGTH_MS;

export function stateOf(item: Timed, now: Date): ItemState {
  if (item.endedAt) return "over";
  if (item.cancelledAt) return "cancelled";
  if (!item.startsAt) return "unset";
  const at = now.getTime();
  const start = item.startsAt.getTime();
  if (at >= end(item) + (item.kind === "module" ? FORGOTTEN_MS : 0)) return "over";
  if (at >= start) return "on";
  return hasRoom(item) && at >= start - GATHER_MS ? "gathering" : "later";
}

export const isOpen = (state: ItemState): boolean => state === "gathering" || state === "on";
const isAhead = (state: ItemState): boolean => state === "later" || isOpen(state);

/** A module that is running late keeps its room, and its people, a while longer. */
function busyUntil(item: ScheduleItem, now: Date): number {
  return stateOf(item, now) === "on" ? Math.max(end(item), now.getTime() + GATHER_MS) : end(item);
}

function overlap(a: ScheduleItem, b: ScheduleItem, now: Date, early: number): boolean {
  return (
    a.startsAt!.getTime() - early < busyUntil(b, now) &&
    b.startsAt!.getTime() - early < busyUntil(a, now)
  );
}

const roomsAhead = <T extends ScheduleItem>(items: readonly T[], now: Date): T[] =>
  items.filter((item) => hasRoom(item) && isAhead(stateOf(item, now)));

/**
 * The door of every module and meeting still to come, or null when they are all busy.
 * Modules being played are placed first and never move; then the doors staff picked.
 */
export function assignDoors(
  items: readonly ScheduleItem[],
  now: Date,
  doorCount = MODULE_DOOR_COUNT,
): Map<string, number | null> {
  const rank = (item: ScheduleItem) =>
    isOpen(stateOf(item, now)) && item.door ? 0 : item.doorPinned ? 1 : 2;
  const waiting = roomsAhead(items, now).sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.startsAt!.getTime() - b.startsAt!.getTime() ||
      a.id.localeCompare(b.id),
  );
  const every = Array.from({ length: doorCount }, (_, index) => index + 1);
  const placed: Array<{ item: ScheduleItem; door: number }> = [];
  const doors = new Map<string, number | null>();
  for (const item of waiting) {
    const isFree = (door: number) =>
      !placed.some((other) => other.door === door && overlap(other.item, item, now, GATHER_MS));
    const wanted = item.door && item.door <= doorCount ? [item.door, ...every] : every;
    const door = wanted.find(isFree) ?? null;
    if (door) placed.push({ item, door });
    doors.set(item.id, door);
  }
  return doors;
}

/** The module a door leads to now: the one being played there, else the next. */
export function behindDoor<T extends ScheduleItem>(
  items: readonly T[],
  door: number,
  now: Date,
): T | undefined {
  return roomsAhead(items, now)
    .filter((item) => item.door === door)
    .sort((a, b) => a.startsAt!.getTime() - b.startsAt!.getTime())[0];
}

/** What staff should sort out, in plain sentences. */
export function troubles(items: readonly ScheduleItem[], now: Date): string[] {
  const found: string[] = [];
  for (const item of items) {
    if (item.kind === "module" && stateOf(item, now) === "unset") {
      found.push(`${item.name} needs a start time.`);
    }
  }
  const ahead = roomsAhead(items, now);
  ahead.forEach((item, index) => {
    if (!item.door) {
      found.push(
        `${item.name} has no door. All ${MODULE_DOOR_COUNT} are busy then, so move it or another module.`,
      );
    }
    if (item.kind === "meeting") return;
    if (!item.runner) found.push(`${item.name} has no runner.`);
    for (const other of ahead.slice(index + 1)) {
      if (other.kind === "meeting" || !overlap(item, other, now, 0)) continue;
      const both = `${item.name} and ${other.name} at the same time.`;
      if (item.runner && item.runner.id === other.runner?.id) {
        found.push(`${item.runner.name} is running ${both}`);
      }
      for (const player of item.players) {
        if (other.players.some(({ playerId }) => playerId === player.playerId)) {
          found.push(`${player.name} is in ${both}`);
        }
      }
    }
  });
  return found;
}

/** Everything that moves with an item: it alone, or what comes after it as well. */
export function movesWith<T extends ScheduleItem>(
  items: readonly T[],
  item: T,
  until: Date | null,
  now: Date,
): T[] {
  if (!item.startsAt || !until) return [item];
  const from = item.startsAt.getTime();
  return items.filter(
    (other) =>
      other === item ||
      (other.startsAt !== null &&
        other.startsAt.getTime() >= from &&
        other.startsAt.getTime() < until.getTime() &&
        ["later", "gathering"].includes(stateOf(other, now))),
  );
}
