import { randomBytes } from "node:crypto";
import type { Point } from "../world/room";

/** One tab of one person, from the moment they were let into a room. */
export interface Visit {
  /** What everybody else knows them by here. Not a bare number: RPG-JS sends those as a list. */
  id: string;
  who: string;
  /** As our own server and staff know them. Not for other players: it can be an email address. */
  account: string;
  /** As browsers know them. */
  uuid: string;
  name: string;
  /** Their figure, as an address on this site. */
  picture: string;
  tags: string[];
  /** What our own server knows them by in this room. */
  token: string;
  room: string;
  /** The same room, as its address. */
  address: string;
  at: Point;
  /** How the props stood in the map their browser was sent to read. */
  propsVersion: string;
  /** The ticket opens the room until then: for as long as they are inside. */
  until: number;
}

/** To load a room's pictures over a bad line. Whether they may come in is asked again after it. */
const TO_COME_IN_MS = 5 * 60_000;
/** Between one connection and the next into the same room. */
const TO_COME_BACK_MS = 10_000;

const visits = new Map<string, Visit>();
let last = 0;
/** Players and NPCs count together: scripts know people by the number alone. */
export const nextId = () => `p${++last}`;

/** A ticket opens one room. A door gives a new one, and they stay the same person. */
export function giveTicket(visit: Omit<Visit, "id" | "until">, before?: string) {
  const now = Date.now();
  for (const [ticket, { until }] of visits) if (now > until) visits.delete(ticket);
  const old = before ? useTicket(before) : undefined;
  const ticket = randomBytes(24).toString("base64url");
  const id = old?.who === visit.who ? old.id : nextId();
  visits.set(ticket, { ...visit, id, until: now + TO_COME_IN_MS });
  return { ticket, id };
}

/** Somebody removed can't come back on a ticket they still hold. The next one is asked for again. */
export function forgetTickets(account: string): void {
  for (const [ticket, visit] of visits) if (visit.account === account) visits.delete(ticket);
}

/** Somebody was let into this room and may still be on the way. */
export const isExpected = (room: string): boolean =>
  [...visits.values()].some((visit) => visit.room === room && Date.now() <= visit.until);

export function useTicket(ticket: unknown): Visit | undefined {
  const visit = visits.get(String(ticket));
  return visit && Date.now() <= visit.until ? visit : undefined;
}

const setEnd = (id: string, room: string, until: number) => {
  for (const visit of visits.values())
    if (visit.id === id && visit.room === room) visit.until = until;
};
export const cameIn = (id: string, room: string) => setEnd(id, room, Infinity);
/** Or a ticket kept from before would get them past a door that was locked since. */
export const wentOut = (id: string, room: string) => setEnd(id, room, Date.now() + TO_COME_BACK_MS);
