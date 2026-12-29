/** How often every room asks our own server who is busy in it. */
const EVERY_MS = 5_000;

/** What stands over the names of the busy ones, by their uuid without an NPC's mark. */
export type Busy = Record<string, string>;
type Ask = (address: string) => Promise<{ uuid: string; says: string }[] | null>;
interface Room {
  broadcast(what: string, value: unknown): void;
}
interface Here {
  address: string;
  people: Set<string>;
  busy: Busy;
  isLooking: boolean;
  isStale: boolean;
  /** The game has nothing that makes people busy, so there is no use in asking again. */
  isNever: boolean;
}

/** Who is in the middle of something the game settles, such as a duel. */
export function mindBusy(everyMs = EVERY_MS) {
  const rooms = new Map<Room, Here>();
  let ask: Ask = async () => null;

  /** One look at a time; news that comes meanwhile asks for one more. */
  async function look(map: Room, here: Here): Promise<void> {
    here.isStale = true;
    if (here.isLooking || here.isNever) return;
    here.isLooking = true;
    try {
      while (here.isStale) {
        here.isStale = false;
        const found = await ask(here.address);
        here.isNever = found === null;
        const pairs = (found ?? []).map(({ uuid, says }) => [uuid, says] as const);
        const busy = Object.fromEntries(pairs.sort(([a], [b]) => (a < b ? -1 : 1)));
        if (JSON.stringify(busy) === JSON.stringify(here.busy)) continue;
        here.busy = busy;
        map.broadcast("busy", busy);
      }
    } catch (error) {
      // As they were when we last knew.
      console.error("Could not look who is busy", error);
    } finally {
      here.isLooking = false;
    }
  }
  setInterval(() => {
    for (const [map, here] of rooms) void look(map, here);
  }, everyMs).unref();

  return {
    askWith(how: Ask): void {
      ask = how;
    },
    look(map: Room): void {
      const here = rooms.get(map);
      if (here) void look(map, here);
    },
    /** Once more, for a browser that didn't know of all of them. */
    tell(map: Room, player: { emit(what: string, value: unknown): void }): void {
      player.emit("busy", rooms.get(map)?.busy ?? {});
    },
    join(
      map: Room,
      address: string,
      player: { id: string; emit(what: string, value: unknown): void },
    ): void {
      const here: Here = rooms.get(map) ?? {
        ...{ address, people: new Set(), busy: {} },
        ...{ isLooking: false, isStale: false, isNever: false },
      };
      rooms.set(map, here);
      here.people.add(player.id);
      player.emit("busy", here.busy);
      void look(map, here);
    },
    leave(map: Room, id: string): void {
      const here = rooms.get(map);
      here?.people.delete(id);
      if (!here?.people.size) rooms.delete(map);
    },
  };
}
