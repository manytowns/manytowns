import { FEET_OFFSET_PX } from "./room-map.js";
import { NavigationError, type BotContext, type WorldPoint } from "./bot-context.js";

/**
 * The town's clock and lamps, as an NPC that tends them sees them. Names, values
 * and the sun follow the game client's.
 */
export const TOWN_CLOCK_VARIABLE = "townClock";
export const LIGHT_SWITCHES_VARIABLE = "lightSwitches";
/** The tag the game server asks of whoever changes either of them. */
export const LIGHT_KEEPER_TAG = "lightkeeper";
/** Sun's height, in degrees, where day ends: some ten minutes before sunset. */
const DAY_ALTITUDE = 1;
const LOOK_INTERVAL_MS = 2_000;
const TILE_PX = 32;

const TOWN_LATITUDE = 39.9;
const TOWN_LONGITUDE = -74.5;
const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
const RAD = Math.PI / 180;

/** How often a waiting keeper sees whether staff have added or moved a lamp. */
const RECOUNT_INTERVAL_MS = 60_000;

/** A room's shared variables. */
export interface TownVariables {
  read(name: string): unknown;
  write(name: string, value: unknown): void;
}

/** What a room offers an NPC who looks after it. */
export interface Town extends TownVariables {
  /** The room's lamps in walking order from where the NPC stands, read afresh. */
  lampRound(): Promise<readonly TendedLight[]>;
}

export interface TendedLight {
  /** The light's name in `lightSwitches`: its map cell, or a placed prop's id. */
  light: string;
  /** Where to stand to reach it, in pixels; null when nobody can. */
  stand: WorldPoint | null;
}

export interface TendLightsOptions {
  /** How long each one takes. */
  pauseMs: number;
  /** After this long the rest switch by themselves, so a town is never half lit. */
  finishWithinMs: number;
  speed?: number;
  /** Called as a round begins, for a line of speech. */
  onSetOff?: (lighting: boolean) => Promise<void>;
  now?: () => number;
}

type Switches = Record<string, unknown>;

/**
 * Keeps the room's lamps right for the hour until stopped: waiting where the NPC
 * already stands while they are, and out on one round when they are not. A lamp
 * burns unless it is switched off, so lighting one takes its switch away. A choice
 * staff make for all lamps outranks the round: the keeper takes its own switches
 * off and leaves the lamps alone meanwhile. A keeper who goes off duty does the
 * same, so no lamp is left dark all night.
 */
export async function tendLights(
  context: BotContext,
  options: TendLightsOptions,
  signal: AbortSignal,
): Promise<void> {
  const { town } = context;
  if (!town) {
    throw new Error(
      "Tending lights needs the room's own lights, which a test browser cannot reach.",
    );
  }
  const now = options.now ?? Date.now;
  let lights = await town.lampRound();
  let countedAt = now();
  const position = await context.getPosition();
  const home = { x: position.x, y: position.y + FEET_OFFSET_PX };
  const switches = (): Record<string, unknown> => {
    const value = town.read(LIGHT_SWITCHES_VARIABLE);
    return typeof value === "object" && value !== null ? { ...value } : {};
  };
  const isNight = (): boolean =>
    sunAltitude(townTime(now(), town.read(TOWN_CLOCK_VARIABLE))) < DAY_ALTITUDE;
  const staffHoldThem = (): boolean => {
    const { lamp, all } = switches();
    return [lamp, all].some((choice) => choice === "on" || choice === "off");
  };
  const wrong = (burn: boolean, among: readonly TendedLight[] = lights): TendedLight[] => {
    const current = switches();
    return among.filter(({ light }) => (current[light] !== "off") !== burn);
  };
  const change = (burn: boolean, among?: readonly TendedLight[]): void => {
    const due = wrong(burn, among);
    if (due.length === 0) return;
    const next = switches();
    for (const { light } of due) {
      if (burn) delete next[light];
      else next[light] = "off";
    }
    town.write(LIGHT_SWITCHES_VARIABLE, next);
  };
  const walkTo = async (name: string, spot: WorldPoint, timeoutMs?: number): Promise<void> => {
    try {
      const waypoint = { name, ...spot, unit: "pixel" as const };
      const { speed } = options;
      await context.moveTo(waypoint, { speed, timeoutMs, maxAttempts: 1 }, signal);
    } catch (error) {
      if (error instanceof NavigationError && error.reason !== "unreachable") throw error;
      // Something stands in the way. The lamp still has to change.
      context.checkpoint("navigation:recovery-skipped", { waypoint: name, error: String(error) });
    }
  };
  const goHome = async (): Promise<void> => {
    // The last step is southward, so the keeper waits facing the camera.
    await walkTo("home", { x: home.x, y: home.y - TILE_PX });
    if (!signal.aborted) await walkTo("home", home);
  };
  const makeRound = async (burn: boolean): Promise<void> => {
    // Staff may take the lamps, or move the clock, while the keeper is out.
    const called = () => signal.aborted || staffHoldThem() || isNight() !== burn;
    const deadline = now() + options.finishWithinMs;
    lights = await town.lampRound();
    await options.onSetOff?.(burn);
    for (const light of wrong(burn)) {
      const left = deadline - now();
      if (called() || left <= 0 || !light.stand) break;
      await walkTo(`light ${light.light}`, light.stand, left);
      if (called()) break;
      await context.wait(options.pauseMs, signal);
      if (!called()) change(burn, [light]);
    }
    if (!called()) change(burn);
  };

  signal.addEventListener("abort", () => change(true), { once: true });
  while (!signal.aborted) {
    if (staffHoldThem()) {
      change(true);
    } else if (wrong(isNight()).length > 0) {
      await makeRound(isNight());
      if (!signal.aborted && (staffHoldThem() || wrong(isNight()).length === 0)) await goHome();
    } else if (now() - countedAt > RECOUNT_INTERVAL_MS) {
      lights = await town.lampRound();
      countedAt = now();
    }
    await context.wait(LOOK_INTERVAL_MS, signal);
  }
}

const townClock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "numeric",
  minute: "numeric",
  hourCycle: "h23",
});

/** The moment the town shows: now, or the hour staff hold it at. */
export function townTime(now: number, clock: unknown): number {
  const held = typeof clock === "string" ? /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(clock) : null;
  if (!held) return now;
  const parts = townClock.formatToParts(now);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const minutes = read("hour") * 60 + read("minute") + (now % MINUTE_MS) / MINUTE_MS;
  const asked = Number(held[1]) * 60 + Number(held[2]);
  const ahead = (asked - minutes + DAY_MINUTES * 1.5) % DAY_MINUTES;
  return now + (ahead - DAY_MINUTES / 2) * MINUTE_MS;
}

/** Degrees above the town's horizon (Astronomical Almanac, low precision). */
export function sunAltitude(time: number): number {
  const days = time / 86_400_000 - 10_957.5;
  const anomaly = (357.528 + 0.9856003 * days) * RAD;
  const longitude =
    (280.46 + 0.9856474 * days + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD;
  const tilt = 23.439 * RAD;
  const declination = Math.asin(Math.sin(tilt) * Math.sin(longitude));
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(longitude), Math.cos(longitude)) / RAD;
  const sidereal = (18.697374558 + 24.06570982441908 * days) * 15;
  const hourAngle = sidereal + TOWN_LONGITUDE - ascension;
  const latitude = TOWN_LATITUDE * RAD;
  return (
    Math.asin(
      Math.sin(latitude) * Math.sin(declination) +
        Math.cos(latitude) * Math.cos(declination) * Math.cos(hourAngle * RAD),
    ) / RAD
  );
}
