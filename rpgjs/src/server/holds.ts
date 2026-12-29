/** Who a game keeps where they stand, for a while. It ends by itself, and they can always end it. */
import type { Point } from "../world/room.ts";

/** What the browser of whoever is held is told. */
export interface HoldNote {
  /** Where the server has them, as RPG-JS counts it. */
  at: Point;
  /** What the game says of it, over the way to get loose. None when it is over. */
  says?: string;
}
export interface Hold {
  /** They stay here, also when they load the page again. */
  at: Point;
  says: string;
  until: number;
}

/** Whoever broke free isn't held again at once: a game that keeps asking would never let them go. */
export const FREE_MS = 5_000;

const keyOf = (room: string, uuid: string) => `${room}\0${uuid}`;

export function holding(now: () => number = Date.now) {
  const holds = new Map<string, Hold>();
  const free = new Map<string, number>();

  const of = (room: string, uuid: string): Hold | undefined => {
    const hold = holds.get(keyOf(room, uuid));
    return hold && hold.until > now() ? hold : undefined;
  };
  return {
    of,
    /** False when they only just broke free. */
    hold(room: string, uuid: string, { at, says, forMs }: Omit<Hold, "until"> & { forMs: number }) {
      const key = keyOf(room, uuid);
      if ((free.get(key) ?? 0) > now()) return false;
      holds.set(key, { at, says, until: now() + forMs });
      return true;
    },
    /** Something of ours moved them, such as whoever drags them, or they left the room. */
    moved(room: string, uuid: string, at: Point): void {
      const hold = of(room, uuid);
      if (hold) hold.at = at;
    },
    /** Whether they were held. */
    end: (room: string, uuid: string): boolean => holds.delete(keyOf(room, uuid)),
    breakFree(room: string, uuid: string): boolean {
      const wasHeld = holds.delete(keyOf(room, uuid));
      if (wasHeld) free.set(keyOf(room, uuid), now() + FREE_MS);
      return wasHeld;
    },
    /** Whose time is up in this room. They are told once. */
    over(room: string): string[] {
      for (const [key, until] of free) if (until <= now()) free.delete(key);
      const start = keyOf(room, "");
      const gone = [...holds].filter(([key, { until }]) => key.startsWith(start) && until <= now());
      for (const [key] of gone) holds.delete(key);
      return gone.map(([key]) => key.slice(start.length));
    },
  };
}
