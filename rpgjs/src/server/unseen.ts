/**
 * Who a game hides from others in the room. What a browser isn't to know it isn't sent: neither the
 * figure nor where it is, the name, what they do, or that they came and went.
 */

/** What somebody shows of themselves while hidden, to whoever sees them anyway. Only our server says so. */
export const UNSEEN = "unseen";
/** Whoever loses the connection comes back within this, and must not be given away by it. */
const COMES_BACK_MS = 15_000;
/** Who a note came from, for whoever may not know. No player has this id. */
export const SOMEBODY = "p0";

export interface Hiding {
  /** From these only, or from everybody but these. Themselves and staff always see them. */
  from?: readonly string[];
  seenBy?: readonly string[];
  forMs: number;
}
interface Hidden extends Hiding {
  until: number;
  /** They are out of the room, and seen again if they stay away until then. */
  away?: number;
  /** On their way through a door: over as soon as they are out. */
  leaves?: boolean;
}
export interface Viewer {
  uuid: string;
  isStaff: boolean;
}

const keyOf = (room: string, uuid: string) => `${room}\0${uuid}`;

export function hidings(now: () => number = Date.now) {
  const rooms = new Map<string, Map<string, Hidden>>();
  const at = (room: string, uuid: string) => {
    const hidden = rooms.get(room)?.get(uuid);
    return hidden && Math.min(hidden.until, hidden.away ?? hidden.until) > now()
      ? hidden
      : undefined;
  };
  function end(room: string, uuid: string): boolean {
    const inside = rooms.get(room);
    const was = !!inside?.delete(uuid);
    if (!inside?.size) rooms.delete(room);
    return was;
  }
  const isFrom = ({ from, seenBy }: Hidden, viewer: string) =>
    seenBy ? !seenBy.includes(viewer) : !!from?.includes(viewer);
  return {
    hide(room: string, uuid: string, how: Hiding): void {
      const inside = rooms.get(room) ?? new Map<string, Hidden>();
      rooms.set(room, inside.set(uuid, { ...how, until: now() + how.forMs }));
    },
    end,
    /** A placed figure left in a new room keeps the same hiding and deadline. */
    copy(room: string, uuid: string, to: string, called = uuid): void {
      const hidden = at(room, uuid);
      if (!hidden) return;
      const inside = rooms.get(to) ?? new Map<string, Hidden>();
      rooms.set(to, inside.set(called, { ...hidden, away: undefined, leaves: undefined }));
    },
    /** A townsfolk source may have left its room while its placed copies still stand. */
    copySource(uuid: string, to: string, called: string): void {
      for (const room of rooms.keys()) {
        const hidden = at(room, uuid);
        if (!hidden) continue;
        const inside = rooms.get(to) ?? new Map<string, Hidden>();
        rooms.set(to, inside.set(called, { ...hidden, away: undefined, leaves: undefined }));
        return;
      }
    },
    isIn: (room: string): boolean => rooms.has(room),
    isHidden: (room: string, uuid: string): boolean => !!at(room, uuid),
    /** Whether this viewer may not know that they are there. */
    isFrom(room: string, viewer: Viewer | undefined, uuid: string): boolean {
      const hidden = at(room, uuid);
      if (!hidden || viewer?.isStaff || viewer?.uuid === uuid) return false;
      return !viewer || isFrom(hidden, viewer.uuid);
    },
    /** Everybody this one can't see. Staff are not asked about here: they see all. */
    from: (room: string, viewer: string): string[] =>
      [...(rooms.get(room) ?? [])].flatMap(([uuid, hidden]) =>
        uuid !== viewer && !!at(room, uuid) && isFrom(hidden, viewer) ? [uuid] : [],
      ),
    goesThroughDoor(room: string, uuid: string): void {
      const hidden = at(room, uuid);
      if (hidden) hidden.leaves = true;
    },
    left(room: string, uuid: string): void {
      const hidden = at(room, uuid);
      if (!hidden) return;
      if (hidden.leaves) end(room, uuid);
      else hidden.away = now() + COMES_BACK_MS;
    },
    came(room: string, uuid: string): void {
      const hidden = at(room, uuid);
      if (hidden) delete hidden.away;
    },
    /** Whose time is up in this room. They are seen again from the next look on, not before. */
    over(room: string): string[] {
      const gone = [...(rooms.get(room) ?? [])].filter(
        ([, { until, away = until }]) => Math.min(until, away) <= now(),
      );
      for (const [uuid] of gone) end(room, uuid);
      return gone.map(([uuid]) => uuid);
    },
  };
}
export type Hidings = ReturnType<typeof hidings>;

interface Packet {
  type: string;
  value?: any;
  /** What RPG-JS made happen to somebody, by where they are in what it sends. */
  events?: Record<string, unknown>;
}
/** One browser, as far as this matters. */
export interface Sees {
  /** Ids of the players it may not know of. */
  hidden: ReadonlySet<string>;
  /** Their uuids. */
  hiddenUuids: ReadonlySet<string>;
  /** Who it was told is here. None before it was told of the room. */
  knows?: Set<string>;
}

/** The things somebody does that show where they are. */
const DOES = ["said", "emoted", "shows", "call"];
const without = <T>(all: Record<string, T>, gone: ReadonlySet<string>): Record<string, T> =>
  Object.fromEntries(Object.entries(all).filter(([id]) => !gone.has(id)));

/** What RPG-JS adds to every sync packet, whatever it is about. */
const ALWAYS_THERE = ["timestamp", "ack"];
/** What RPG-JS made of a sync packet, without anything about somebody hidden but that they are gone. */
function stillSeen(hidden: ReadonlySet<string>, asked: Packet, made: Packet): Packet | null {
  if (!made.value || typeof made.value !== "object") return made;
  const value = { ...made.value };
  for (const kind of ["players", "events"]) {
    if (!value[kind]) continue;
    value[kind] = Object.fromEntries(
      Object.entries(value[kind]).filter(([id, one]) => one === "$delete" || !hidden.has(id)),
    );
    if (!Object.keys(value[kind]).length) delete value[kind];
  }
  // A packet with nothing left in it, each time somebody hidden moves or goes, would give them away too.
  const wasAboutSomebody = [asked.value?.players, asked.value?.events, asked.events].some(
    (all) => Object.keys(all ?? {}).length > 0,
  );
  const isEmpty = !made.events && Object.keys(value).every((key) => ALWAYS_THERE.includes(key));
  return wasAboutSomebody && isEmpty ? null : { ...made, value };
}

/**
 * Everything a room says goes through here, once for each browser.
 *
 * RPG-JS keeps who each browser has, and only passes on that somebody is gone to one that had them.
 * So it has to hear who is hidden first: told afterwards, a browser would hear of the leaving of
 * somebody it never knew.
 */
export function keepUnseen<Person>(
  map: { interceptorPacket(person: Person | undefined, packet: any, conn: unknown): any },
  seesOf: (person: Person) => Sees,
  /** This browser was now told who is in the room. */
  knowsNow: (person: Person, ids: Set<string>) => void,
): void {
  const send = map.interceptorPacket.bind(map);
  map.interceptorPacket = (person, packet, conn) => {
    if (!person) return send(person, packet, conn);
    const sees = seesOf(person);
    const seen = asSeenBy(sees, packet);
    if (!seen) return null;
    if (seen.type === "room")
      knowsNow(person, new Set(seen.value.people.map(({ id }: { id: string }) => id)));
    const made = send(person, seen, conn);
    return made && seen.type === "sync" ? stillSeen(sees.hidden, packet, made) : made;
  };
}

/** The same packet as this browser may have it, or nothing. */
export function asSeenBy({ hidden, hiddenUuids, knows }: Sees, packet: Packet): Packet | null {
  const { type, value } = packet;
  if (type === "left") {
    const knew = knows?.delete(value.id);
    return knew || !hidden.has(value.id) ? packet : null;
  }
  if (type === "came") {
    if (hidden.has(value.id)) return null;
    knows?.add(value.id);
    return packet;
  }
  if (!hidden.size) return packet;
  if (type === "sync") {
    if (!value || typeof value !== "object") return packet;
    // RPG-JS only passes this on to a browser that has them.
    const gone = Object.fromEntries([...hidden].map((id) => [id, "$delete"]));
    const events =
      packet.events &&
      Object.fromEntries(
        Object.entries(packet.events).filter(
          ([path]) => !path.split(".").some((part) => hidden.has(part)),
        ),
      );
    const { events: _effects, ...rest } = packet;
    return {
      ...rest,
      value: {
        ...value,
        players: { ...value.players, ...gone },
        ...(value.events && { events: { ...without(value.events, hidden), ...gone } }),
      },
      // An empty list would say that something happened to somebody.
      ...(events && Object.keys(events).length > 0 && { events }),
    };
  }
  if (type === "user_disconnected") return hidden.has(value?.publicId) ? null : packet;
  if (DOES.includes(type)) return hidden.has(value?.id ?? value?.from) ? null : packet;
  if (type === "event")
    return hidden.has(value.from) ? { type, value: { ...value, from: SOMEBODY } } : packet;
  if (type === "fallen") return { type, value: without(value, hidden) };
  if (type === "busy") return { type, value: without(value, hiddenUuids) };
  if (type === "room")
    return {
      type,
      value: { ...value, people: value.people.filter(({ id }: { id: string }) => !hidden.has(id)) },
    };
  return packet;
}
