/**
 * How it looks out of doors in the town a room belongs to, for a page that draws its own picture of
 * outside: a room modules are run in has one light of its own, whatever the hour in town.
 */
import {
  lightAt,
  lightFrom,
  parseTownClock,
  sunAt,
  TOWN_CLOCK_VARIABLE,
  clockOffset,
} from "./room-light.ts";
import {
  isWeather,
  lightUnder,
  parseWeather,
  type Showing,
  WEATHER_NOW_VARIABLE,
} from "./weather.ts";

/** What the town's outdoors has now, in every other room of that town. Only the server writes it. */
export const OUTSIDE_VARIABLE = "outside";
export interface Outside {
  /** "real" or "20:30". */
  readonly clock: unknown;
  readonly weather: string;
}

/** Where the sun is at each: the same in every season. */
const SUNS = {
  day: { altitude: 40, hourAngle: 0 },
  dusk: { altitude: -3, hourAngle: 90 },
  night: { altitude: -20, hourAngle: 180 },
} as const;
export type Hour = keyof typeof SUNS;
const isHour = (value: unknown): value is Hour =>
  typeof value === "string" && Object.hasOwn(SUNS, value);

/** The same bounds as the lamps: all lit at -5 degrees, all out at 4. */
const hourOf = (altitude: number): Hour =>
  altitude >= 4 ? "day" : altitude > -5 ? "dusk" : "night";

export interface SkyOutside {
  readonly tint: readonly [number, number, number];
  readonly lamps: number;
  readonly weather: Showing;
  readonly hour: Hour;
}

/** `asked` may name an hour and a weather to show in place of the town's own. */
export function skyOutside(
  remembered: (name: string) => unknown,
  asked: unknown,
  now: number,
): SkyOutside {
  // The town's outdoors itself has both under their own names.
  const { clock, weather } = (remembered(OUTSIDE_VARIABLE) ?? {
    clock: remembered(TOWN_CLOCK_VARIABLE),
    weather: remembered(WEATHER_NOW_VARIABLE),
  }) as Outside;
  const wanted = Object(asked) as { hour?: unknown; weather?: unknown };
  const time = now + clockOffset(now, parseTownClock(clock));
  const hour = isHour(wanted.hour) ? wanted.hour : hourOf(sunAt(time).altitude);
  const light = isHour(wanted.hour) ? lightFrom(SUNS[wanted.hour]) : lightAt(time);
  const kind = isWeather(wanted.weather) ? wanted.weather : parseWeather(weather);
  const showing: Showing = [[kind, 1]];
  const { sky, lamps } = lightUnder(light, showing);
  return { tint: [...sky], lamps, weather: showing, hour };
}
