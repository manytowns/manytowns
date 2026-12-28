/**
 * What the sky is doing where a town's chapter plays, for the weather the game draws there.
 *
 * It comes from the airports nearby, through the National Weather Service: free for any purpose, with
 * no key. Only an airport's code is ever sent. The game shows it and never counts it: the weather
 * that makes a fight harder is the Guide's own (scenes/smoke.ts).
 */
import { and, eq, inArray, schema, type Db } from "@manytowns/db";
import type { Places, WeatherPlace } from "./game/rooms.ts";
import { moduleDoorOf } from "./world-registry.ts";
import { townOf } from "./registry/town.ts";

/** The kinds a real sky can have. rpgjs/src/shared/weather.ts draws them, and has more. */
export type RealWeather =
  "clear" | "overcast" | "drizzle" | "rain" | "storm" | "snow" | "fog" | "wind" | "dust";

const TTL_MS = 10 * 60_000;
/** After a failure: soon enough to recover, rare enough not to hammer. */
const RETRY_MS = 2 * 60_000;
const TIMEOUT_MS = 5_000;
/** They report once an hour, some a little late. An older one says nothing about now. */
const FRESH_MS = 2 * 60 * 60_000;

const WET = new Set(["rain", "rain_showers", "freezing_rain", "unknown"]);
const DAMP = new Set(["drizzle", "freezing_drizzle", "freezing_spray"]);
const WHITE = new Set([
  "snow",
  "snow_showers",
  "snow_grains",
  "snow_pellets",
  "ice_pellets",
  "ice_crystals",
  "blowing_snow",
]);
const DUSTY = new Set(["dust", "dust_storm", "dust_whirls", "blowing_dust", "sand", "sand_storm"]);
/** Kilometres an hour, steady or in gusts: enough to tear leaves along. */
const WINDY = 30;
const GUSTY = 45;
/** Metres. Mist you can see a mile through is only a grey day. */
const THICK_FOG = 1600;

interface Reading {
  kind: RealWeather;
  at: Date;
}

const numberIn = (value: unknown): number | undefined => {
  const found = (value as { value?: unknown } | null)?.value;
  return typeof found === "number" ? found : undefined;
};

/** One airport's report; undefined when it is old, or says nothing about the sky. */
export function readReport(report: unknown, now: Date): Reading | undefined {
  const said = (report as { properties?: Record<string, unknown> } | null)?.properties;
  if (!said) return undefined;
  const at = new Date(String(said.timestamp));
  if (!(now.getTime() - at.getTime() < FRESH_MS)) return undefined;

  const falling = (Array.isArray(said.presentWeather) ? said.presentWeather : []).filter(
    (one) => one?.weather && !one.inVicinity,
  ) as { weather: string; intensity?: string | null }[];
  const has = (kinds: ReadonlySet<string>) => falling.some(({ weather }) => kinds.has(weather));
  const clouds = Array.isArray(said.cloudLayers) ? said.cloudLayers : [];
  const visibility = numberIn(said.visibility) ?? Infinity;

  const kind = (): RealWeather | undefined => {
    if (has(new Set(["thunderstorms"]))) return "storm";
    if (has(WHITE)) return "snow";
    if (has(WET)) {
      const isLight = falling.every(
        ({ weather, intensity }) => !WET.has(weather) || intensity === "light",
      );
      return isLight ? "drizzle" : "rain";
    }
    if (has(DAMP)) return "drizzle";
    if (has(DUSTY)) return "dust";
    if (has(new Set(["fog", "fog_mist", "mist"])) && visibility < THICK_FOG) return "fog";
    if ((numberIn(said.windSpeed) ?? 0) >= WINDY || (numberIn(said.windGust) ?? 0) >= GUSTY)
      return "wind";
    if (clouds.some(({ amount }) => ["BKN", "OVC", "VV"].includes(amount))) return "overcast";
    // An airport whose cloud gauge is out sends no clouds at all, which is not a clear sky.
    return clouds.length > 0 ? "clear" : undefined;
  };
  const found = kind();
  return found && { kind: found, at };
}

export interface TownWeather {
  /** The room this town is out of doors in. */
  town: string;
  /** What staff read on their screen, such as "Boston, MA". Null when the game names no place. */
  place: string | null;
  /** The room is no part of the town, so its weather isn't heard there: one modules are run in. */
  isElsewhere: boolean;
  /** Null while no airport nearby has said anything lately. */
  real: { kind: RealWeather; at: string } | null;
}

export function createTownWeather(
  db: Db,
  /** Where each town's sky is (`Places.weather`). */
  places: Readonly<Record<string, WeatherPlace>>,
  {
    town: main,
    lounge,
    fetchImpl = globalThis.fetch,
    now = () => new Date(),
  }: Partial<Pick<Places, "town" | "lounge">> & {
    fetchImpl?: typeof fetch;
    now?: () => Date;
  } = {},
) {
  const known = new Map<
    WeatherPlace,
    { reading?: Reading; askAt: number; asking?: Promise<void> }
  >();

  async function ask(place: WeatherPlace): Promise<Reading | undefined> {
    for (const station of place.stations) {
      try {
        const answer = await fetchImpl(
          `https://api.weather.gov/stations/${station}/observations/latest`,
          {
            headers: { "user-agent": "town-weather/1.0", accept: "application/geo+json" },
            signal: AbortSignal.timeout(TIMEOUT_MS),
          },
        );
        const reading = answer.ok ? readReport(await answer.json(), now()) : undefined;
        if (reading) return reading;
      } catch {
        // The next one along may answer.
      }
    }
    return undefined;
  }

  async function skyOver(place: WeatherPlace): Promise<Reading | undefined> {
    const one = known.get(place) ?? { askAt: 0 };
    known.set(place, one);
    if (now().getTime() >= one.askAt) {
      one.asking ??= ask(place)
        .then((reading) => {
          if (reading) one.reading = reading;
          one.askAt = now().getTime() + (reading ? TTL_MS : RETRY_MS);
        })
        .finally(() => (one.asking = undefined));
      await one.asking;
    }
    // An outage keeps the last sky for as long as it could still be true.
    const { reading } = one;
    return reading && now().getTime() - reading.at.getTime() < FRESH_MS ? reading : undefined;
  }

  /** The outdoors of the town a room is in. */
  async function outsideOf(path: string): Promise<string | undefined> {
    if (Object.hasOwn(places, path)) return path;
    // Whoever is in a module came from the town its door is in, or else from where all arrive.
    if (moduleDoorOf(path)) return (lounge && (await outsideOf(lounge))) ?? main;
    const town = await townOf(db, path);
    if (Object.hasOwn(places, town)) return town;
    if (town === path) return undefined;
    const { rooms } = schema;
    const outside = await db
      .select({ path: rooms.path })
      .from(rooms)
      .where(and(inArray(rooms.path, Object.keys(places)), eq(rooms.hubId, town)));
    // Two towns in one group: nobody can tell which one this room is in.
    return outside.length === 1 ? outside[0]!.path : undefined;
  }

  return async function weatherAt(path: string): Promise<TownWeather | null> {
    const town = await outsideOf(path);
    if (!town) return null;
    // A module's town may have no real weather. Staff can still pick its hour and its weather.
    const place = Object.hasOwn(places, town) ? places[town] : undefined;
    const sky = place && (await skyOver(place));
    return {
      town,
      place: place?.name ?? null,
      isElsewhere: moduleDoorOf(path) !== null,
      real: sky ? { kind: sky.kind, at: sky.at.toISOString() } : null,
    };
  };
}
