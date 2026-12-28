/**
 * Which weather a town has: what staff picked, or else what our own server says the sky does there.
 * The rooms behind a town's doors have the same, to be heard through their walls.
 */
import {
  isFireflyHour,
  isWeather,
  REAL_WEATHER_VARIABLE,
  type Weather,
  WEATHER_NOW_VARIABLE,
} from "../shared/weather.ts";
import { OUTSIDE_VARIABLE, type Outside } from "../shared/outside.ts";
import { roomId } from "../world/room.ts";

/** Our server asks the real sky less often than this, and answers from what it knows. */
const ASK_EVERY_MS = 5 * 60_000;
const RETRY_MS = 30_000;

/** What packages/api/src/town-weather.ts answers. */
export interface TownSky {
  /** The room it is out of doors in, by its path among the maps. */
  town: string;
  /** Such as "Boston, MA". Null when the game names no place for it. */
  place: string | null;
  /** A room that modules are run in: people came from this town, but don't hear its rain. */
  isElsewhere?: boolean;
  real: { kind: string; at: string } | null;
}

export function townWeather(
  ask: (address: string) => Promise<TownSky | null>,
  {
    chosen,
    clock = () => undefined,
    tell,
    now = Date.now,
  }: {
    /** What staff picked in the room with this id, a town's outdoors. */
    chosen(town: string): unknown;
    /** The hour they picked there. */
    clock?(town: string): unknown;
    tell(room: string, name: string, value: unknown): void;
    now?: () => number;
  },
) {
  /** By the room's id. `sky` is null for a room in no town we know the place of. */
  const rooms = new Map<string, { address: string; askAt: number; sky?: TownSky | null }>();

  /** Which room keeps the choice for this one. A town without a place of its own keeps its own. */
  const townOf = (room: string): string => {
    const sky = rooms.get(room)?.sky;
    return sky ? roomId(sky.town) : room;
  };
  function tellRoom(room: string): void {
    const sky = rooms.get(room)?.sky;
    const picked = chosen(townOf(room));
    const real = isWeather(sky?.real?.kind) ? sky.real.kind : "clear";
    const kind: Weather =
      real === "clear" && sky?.place && isFireflyHour(now()) ? "fireflies" : real;
    const weather = isWeather(picked) ? picked : kind;
    if (sky && townOf(room) !== room) {
      const outside: Outside = { clock: clock(townOf(room)) ?? "real", weather };
      tell(room, OUTSIDE_VARIABLE, outside);
    }
    if (sky?.isElsewhere) return;
    if (sky) tell(room, REAL_WEATHER_VARIABLE, { place: sky.place, ...sky.real });
    // Rooms that are neither in a town nor out of doors have no weather at all.
    else if (picked === undefined) return;
    tell(room, WEATHER_NOW_VARIABLE, weather);
  }

  async function look(room: string): Promise<void> {
    const one = rooms.get(room);
    if (!one || now() < one.askAt) return;
    one.askAt = now() + RETRY_MS;
    try {
      // Without an answer the sky stays as it was.
      one.sky = await ask(one.address);
      one.askAt = now() + ASK_EVERY_MS;
    } finally {
      tellRoom(room);
    }
  }

  return {
    /** The first time somebody comes in, and each time after. */
    open(room: string, address: string): void {
      if (!rooms.has(room)) rooms.set(room, { address, askAt: 0 });
      look(room).catch((error) => console.error("No word of the weather:", error));
    },
    forget: (room: string): void => void rooms.delete(room),
    async lookAgain(isInUse: (room: string) => boolean): Promise<void> {
      for (const room of rooms.keys()) {
        if (!isInUse(room)) continue;
        await look(room).catch((error) => console.error("No word of the weather:", error));
      }
    },
    /** Staff picked another weather or hour in this town. */
    picked(town: string): void {
      for (const room of rooms.keys()) if (townOf(room) === town) tellRoom(room);
    },
  };
}
