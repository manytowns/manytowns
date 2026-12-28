/**
 * The weather in a town: which kinds there are, what each does to the light, and how it comes and
 * goes. It is there to be looked at and listened to. It never changes a roll; what makes a fight
 * harder is set by the Guide in the fight itself.
 *
 * The choices and the arithmetic only. client/weather.ts draws it, client/weather-sound.ts plays it
 * and server/weather.ts keeps it.
 */
import type { LightState, Rgb } from "./room-light.ts";

/** What staff picked: "real", or one of the kinds. The outdoors of a town has it. */
export const TOWN_WEATHER_VARIABLE = "townWeather";
/** What the sky really does there, for the staff's screen. Only the server writes it. */
export const REAL_WEATHER_VARIABLE = "realWeather";
/** The kind to show, or to hear through the walls. Only the server writes it. */
export const WEATHER_NOW_VARIABLE = "weatherNow";
export const REAL_WEATHER = "real";

export interface Sky {
  /** The daylight is multiplied by this. */
  readonly tint: Rgb;
  /** How much of the sun it takes away, and with it the shadows: 0 to 1. */
  readonly cover: number;
  /** How far the windows think it is evening, 0 to 1. */
  readonly lamps: number;
}

const CLEAR: Sky = { tint: [255, 255, 255], cover: 0, lamps: 0 };

export const SKIES = {
  clear: CLEAR,
  overcast: { tint: [218, 222, 230], cover: 0.75, lamps: 0 },
  drizzle: { tint: [204, 211, 222], cover: 0.85, lamps: 0.3 },
  rain: { tint: [180, 190, 208], cover: 1, lamps: 0.5 },
  storm: { tint: [136, 146, 174], cover: 1, lamps: 0.85 },
  snow: { tint: [222, 229, 242], cover: 0.8, lamps: 0.3 },
  fog: { tint: [222, 226, 228], cover: 1, lamps: 0.5 },
  wind: { tint: [244, 243, 238], cover: 0.25, lamps: 0 },
  ash: { tint: [196, 184, 178], cover: 0.9, lamps: 0.5 },
  dust: { tint: [240, 206, 156], cover: 0.8, lamps: 0.4 },
  embers: { tint: [216, 164, 140], cover: 0.8, lamps: 0.6 },
  greenfog: { tint: [190, 206, 160], cover: 1, lamps: 0.6 },
  fireflies: CLEAR,
} as const satisfies Record<string, Sky>;
export type Weather = keyof typeof SKIES;

export const isWeather = (value: unknown): value is Weather =>
  typeof value === "string" && Object.hasOwn(SKIES, value);
/** Anything we don't know is a clear sky. */
export const parseWeather = (value: unknown): Weather => (isWeather(value) ? value : "clear");

/** The kinds that keep the dust down. */
export const isWet = (kind: Weather): boolean =>
  kind === "drizzle" || kind === "rain" || kind === "storm" || kind === "snow";

/** How strongly each kind shows now. More than one while the weather turns. */
export type Showing = readonly (readonly [kind: Weather, strength: number])[];

const hundredths = (value: number) => Math.round(value * 100) / 100;

/** The light of that hour under this sky. Rounded, so that two that look alike compare equal. */
export function lightUnder(light: LightState, showing: Showing): LightState {
  let { sky, lamps } = light;
  let sun = 1;
  for (const [kind, strength] of showing) {
    const { tint, cover, lamps: evening } = SKIES[kind];
    const part = (at: 0 | 1 | 2) => Math.round(sky[at] * (1 - strength * (1 - tint[at] / 255)));
    sky = [part(0), part(1), part(2)];
    lamps = Math.max(lamps, evening * strength);
    sun *= 1 - cover * strength;
  }
  const { shadows } = light;
  return {
    sky,
    lamps: hundredths(lamps),
    ...(shadows && {
      shadows: {
        am: hundredths(shadows.am * sun),
        // Under a grey sky a faint shade still seats things on the ground, as it does at night.
        noon: hundredths(Math.max(shadows.noon * sun, 0.45 * (1 - sun))),
        pm: hundredths(shadows.pm * sun),
      },
    }),
  };
}

/** How long one weather takes to give way to the next. */
const TURN_MS = 6000;

/** The weather going from one kind to another, on one person's screen. */
export class Turning {
  private readonly strengths = new Map<Weather, number>();
  private lookedAt: number | undefined;

  look(kind: Weather, now: number): Showing {
    // The first look is how it is on arrival, not a change to watch.
    const step = this.lookedAt === undefined ? 1 : (now - this.lookedAt) / TURN_MS;
    this.lookedAt = now;
    if (!this.strengths.has(kind)) this.strengths.set(kind, 0);
    for (const [one, strength] of this.strengths) {
      const next = one === kind ? strength + step : strength - step;
      if (next <= 0 && one !== kind) this.strengths.delete(one);
      else this.strengths.set(one, Math.min(1, Math.max(0, next)));
    }
    return this.showing();
  }
  showing = (): Showing => [...this.strengths];
  isTurning = (): boolean => [...this.strengths.values()].some((strength) => strength < 1);
}

/** Lightning may come once in each stretch of this length. */
const STRIKE_EVERY_MS = 22_000;
/** Some stretches pass without any. */
const STRIKES = 0.7;

/** A number from 0 to 1 that is always the same for `seed`. */
export function chance(seed: number): number {
  const mixed = Math.imul(seed ^ (seed >>> 15), 0x2c_1b_3c_6d);
  const again = Math.imul(mixed ^ (mixed >>> 12), 0x29_7a_2d_39);
  return ((again ^ (again >>> 15)) >>> 0) / 2 ** 32;
}

export interface Strike {
  readonly at: number;
  /** How many milliseconds later it is heard. */
  readonly thunder: number;
}

/** The last lightning before `now`, the same for everybody in town. */
export function lastStrike(now: number): Strike | undefined {
  const stretch = Math.floor(now / STRIKE_EVERY_MS);
  for (const one of [stretch, stretch - 1]) {
    if (chance(one) > STRIKES) continue;
    const at = Math.round((one + chance(one + 0.5e9) * 0.6) * STRIKE_EVERY_MS);
    if (at <= now) return { at, thunder: 1000 + Math.round(chance(one + 1e9) * 3000) };
  }
  return undefined;
}

const FLASH_MS = 900;
/** How bright the flash still is: one soft swell, never a flicker. */
export function flashAt(now: number): number {
  const strike = lastStrike(now);
  const gone = strike ? (now - strike.at) / FLASH_MS : 1;
  return gone >= 1 ? 0 : Math.min(gone / 0.15, 1) * (1 - gone);
}

const townDay = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "numeric",
  hour: "numeric",
  hourCycle: "h23",
});
/** A clear evening early in summer brings out the fireflies. */
export function isFireflyHour(now: number): boolean {
  const parts = townDay.formatToParts(now);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return [6, 7].includes(read("month")) && read("hour") >= 20;
}
