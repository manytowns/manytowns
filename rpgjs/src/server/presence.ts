/** Who is in which room, by the room's address. */
export interface Seen {
  uuid: string;
  name: string;
  /** Tells them why and closes their connection. */
  remove(message: string): void;
}
type Told = (who: Seen) => void;

export function presence() {
  const rooms = new Map<string, Map<string, Seen>>();
  const watchers = new Map<string, Set<{ came: Told; left: Told }>>();
  return {
    came(room: string, id: string, who: Seen): void {
      const inside = rooms.get(room) ?? new Map<string, Seen>();
      rooms.set(room, inside.set(id, who));
      for (const { came } of watchers.get(room) ?? []) came(who);
    },
    left(room: string, id: string): void {
      const inside = rooms.get(room);
      const who = inside?.get(id);
      if (!inside || !who) return;
      inside.delete(id);
      if (!inside.size) rooms.delete(room);
      for (const { left } of watchers.get(room) ?? []) left(who);
    },
    counts: () => Object.fromEntries([...rooms].map(([room, inside]) => [room, inside.size])),
    /** Hears of everybody inside at once, and of everybody who comes and goes until it stops. */
    watch(room: string, came: Told, left: Told): () => void {
      const watcher = { came, left };
      const all = watchers.get(room) ?? new Set();
      watchers.set(room, all.add(watcher));
      rooms.get(room)?.forEach(came);
      return () => {
        all.delete(watcher);
        if (!all.size) watchers.delete(room);
      };
    },
    remove(room: string, uuid: string, message: string): void {
      for (const who of [...(rooms.get(room)?.values() ?? [])])
        if (who.uuid === uuid) who.remove(message);
    },
  };
}
export type Presence = ReturnType<typeof presence>;
