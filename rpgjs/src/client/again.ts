/** Coming back by itself after the connection was lost, to where the player stood. */
import type { Point } from "../world/room";

const KEY = "manytowns-lost";
const LEFT_KEY = "manytowns-left";
/** Whoever is away longer comes in by the door. */
const REMEMBERED_MS = 10 * 60_000;
/** Unless they went to another world: an evening there, and they are back at the door they took. */
const AWAY_MS = 12 * 60 * 60_000;
/** Losing it this often in a row is no accident, so then they decide. */
const MOST_TRIES = 3;
const SAME_TROUBLE_MS = 60_000;
const WAITS_MS = [1000, 2000, 4000, 8000];

interface Lost extends Point {
  room: string;
  at: number;
  tries: number;
  isAway?: boolean;
}
function read(): Lost | undefined {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

let isTrying: boolean | undefined;
/** False when it keeps going wrong. Otherwise the page loads again once the game answers. */
export function comeBack(room: string, at: Point): boolean {
  // RPG-JS tells it again each time its own tries fail.
  return (isTrying ??= startTrying(room, at));
}
function startTrying(room: string, { x, y, z }: Point): boolean {
  const before = read();
  const now = Date.now();
  const tries = before && now - before.at < SAME_TROUBLE_MS ? before.tries + 1 : 1;
  sessionStorage.setItem(KEY, JSON.stringify({ room, x, y, z, at: now, tries } satisfies Lost));
  if (tries > MOST_TRIES) return false;
  void (async () => {
    for (let go = 0; ; go++) {
      await new Promise((next) => setTimeout(next, WAITS_MS[go] ?? WAITS_MS.at(-1)));
      const isThere = await fetch("/iframe_api.js", { method: "HEAD", cache: "no-store" }).then(
        ({ ok }) => ok,
        () => false,
      );
      if (isThere) return location.reload();
    }
  })();
  return true;
}

/** The same room once more, from the start, at the same spot. */
export function loadAgain(room: string, { x, y, z }: Point): void {
  sessionStorage.setItem(KEY, JSON.stringify({ room, x, y, z, at: Date.now(), tries: 0 }));
  location.reload();
}

/** They leave for another world, and may come back to this room in the same tab. */
export function rememberSpot(room: string, { x, y, z }: Point): void {
  const note: Lost = { room, x, y, z, at: Date.now(), tries: 0, isAway: true };
  sessionStorage.setItem(KEY, JSON.stringify(note));
}

/**
 * The page goes, and its line with it. The server may not notice when the connection was bad, so the
 * next page in this tab names the ticket. Not kept any sooner: a copy of the tab gets a copy of this,
 * and would end the visit of a page that is still open.
 */
export const leaveTicket = (ticket: string): void => sessionStorage.setItem(LEFT_KEY, ticket);
export function ticketLeft(): string | undefined {
  try {
    return sessionStorage.getItem(LEFT_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Where they stood in this room when the connection was lost. Told once. */
export function placeBefore(room: string): Point | undefined {
  const lost = read();
  if (!lost || lost.room !== room || Date.now() - lost.at > (lost.isAway ? AWAY_MS : REMEMBERED_MS))
    return undefined;
  sessionStorage.setItem(KEY, JSON.stringify({ ...lost, room: "" }));
  return { x: lost.x, y: lost.y, z: lost.z ?? 0 };
}
