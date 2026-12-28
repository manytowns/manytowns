/**
 * The light in a room: what the sun is doing, which lamps are lit, and what both
 * do to the colours.
 *
 * The arithmetic only. client/room-light.ts draws the result, and the map build
 * (packages/wa-maps/src/light/room-light.ts) lists the lamps.
 */

/** Map property of a room that is lit this way. */
export const ROOM_LIGHT_PROPERTY = "roomLight";
/** Shared variable with the hour staff have picked: "real" or "20:30". */
export const TOWN_CLOCK_VARIABLE = "townClock";
/** What it says while the town follows the real clock. */
export const REAL_TIME = "real";
/**
 * Shared variable with the lights somebody has switched, as an object. A key is
 * one light (a compiled one by its map cell, "31,23"; a hand-placed one by its id
 * in the map editor), a kind of light, or "all"; the value is "on" or "off". The
 * closest key wins. A light with no key looks after itself: windows are lit after
 * dark, lamps and fires always burn.
 */
export const LIGHT_SWITCHES_VARIABLE = "lightSwitches";
/** The towns stand in the north-east; one spot keeps their clocks together. */
export const TOWN_TIME_ZONE = "America/New_York";
export const TOWN_LATITUDE = 39.9;
export const TOWN_LONGITUDE = -74.5;

/** How long the light takes to run to a new hour. */
export const CLOCK_CHANGE_MS = 6000;

const MINUTE = 60_000;
const DAY_MINUTES = 24 * 60;
const RAD = Math.PI / 180;
const TILE = 32;

export type Rgb = readonly [number, number, number];
export type LightKind = "window" | "lamp" | "fire";
/** Centre on the ground and reach, in map pixels. */
export type Pool = readonly [x: number, y: number, radius: number];

export interface RoomLight {
  /** Set for a room that ignores the clock: its colour with the lamps out. */
  readonly dim?: Rgb;
  /** Compiled lights, with the map cell that names each one. */
  readonly lights: readonly (readonly [
    x: number,
    y: number,
    radius: number,
    column: number,
    row: number,
    kind: LightKind,
  ])[];
  /** Each tile of a light's drawing, its unlit twin (0 for nothing), and how far
   * right and up it is from the light's own cell. */
  readonly tiles: readonly (readonly [
    lit: number,
    unlit: number,
    kind: LightKind,
    right: number,
    up: number,
  ])[];
  /** Hand-placed lights by prefab name. `across`: how many tiles right of its leftmost one. */
  readonly props: Readonly<
    Record<
      string,
      readonly [radius: number, kind: LightKind, unlit?: string | null, across?: number]
    >
  >;
  /** Cells lamplight does not reach: first, count. */
  readonly solid: readonly (readonly [first: number, count: number])[];
}

/** Read the map property; undefined for a room without one. The build writes it. */
export function parseRoomLight(value: unknown): RoomLight | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const light = JSON.parse(value) as RoomLight;
    const lists = [light.lights, light.tiles, light.solid];
    return lists.every(Array.isArray) && typeof light.props === "object" ? light : undefined;
  } catch {
    return undefined;
  }
}

export type LightSwitches = Readonly<Record<string, "on" | "off">>;

/** Scripts write this one, so anything that is not a switch is dropped. */
export function parseLightSwitches(value: unknown): LightSwitches {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([, position]) => position === "on" || position === "off"),
  );
}

/** Windows light up one after another through the dusk, not all at once. */
function windowIsLit(id: string, lamps: number): boolean {
  let hash = 7;
  for (const letter of id) hash = (hash * 31 + letter.charCodeAt(0)) % 9973;
  return lamps > 0.35 + 0.4 * ((hash % 101) / 100);
}

export function isLit(
  id: string,
  kind: LightKind,
  switches: LightSwitches,
  lamps: number,
): boolean {
  const position = switches[id] ?? switches[kind] ?? switches.all;
  if (position !== undefined) return position === "on";
  return kind !== "window" || windowIsLit(id, lamps);
}

/** Minutes past midnight for "20:30"; undefined (real time) for anything else. */
export function parseTownClock(value: unknown): number | undefined {
  const match = typeof value === "string" ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : undefined;
}

const townTime = new Intl.DateTimeFormat("en-US", {
  timeZone: TOWN_TIME_ZONE,
  hour: "numeric",
  minute: "numeric",
  hourCycle: "h23",
});

/** Minutes past midnight on the town's clocks. */
export function townMinutes(now: number): number {
  const parts = townTime.formatToParts(now);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return read("hour") * 60 + read("minute") + (now % MINUTE) / MINUTE;
}

/** Milliseconds from now to the asked hour, by the shorter way round the clock. */
export function clockOffset(now: number, asked: number | undefined): number {
  if (asked === undefined) return 0;
  const ahead = (asked - townMinutes(now) + DAY_MINUTES * 1.5) % DAY_MINUTES;
  return (ahead - DAY_MINUTES / 2) * MINUTE;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const smooth = (from: number, to: number, value: number) => {
  const t = clamp((value - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
};

/** The moment the room shows. A changed hour runs there instead of jumping. */
export class TownClock {
  private asked: number | undefined;
  private from = 0;
  private changedAt = -Infinity;
  private known = false;

  /** The staff's choice as last heard; undefined for real time. */
  public ask(minutes: number | undefined, now: number): void {
    if (this.known && minutes === this.asked) return;
    // The first word is the room's state on arrival, not a change to watch.
    if (this.known) {
      this.from = this.offset(now);
      this.changedAt = now;
    }
    this.known = true;
    this.asked = minutes;
  }

  public isRunning(now: number): boolean {
    return now - this.changedAt < CLOCK_CHANGE_MS;
  }

  public shown(now: number): number {
    return now + this.offset(now);
  }

  private offset(now: number): number {
    const target = clockOffset(now, this.asked);
    return mix(this.from, target, smooth(0, CLOCK_CHANGE_MS, now - this.changedAt));
  }
}

/** Where the sun stands, in degrees. `hourAngle` is 0 at noon, negative before it. */
export function sunAt(time: number): { altitude: number; hourAngle: number } {
  // Low-precision solar position (Astronomical Almanac), good to a tenth of a degree.
  const days = time / 86_400_000 - 10_957.5;
  const anomaly = (357.528 + 0.9856003 * days) * RAD;
  const longitude =
    (280.46 + 0.9856474 * days + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD;
  const tilt = 23.439 * RAD;
  const declination = Math.asin(Math.sin(tilt) * Math.sin(longitude));
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(longitude), Math.cos(longitude)) / RAD;
  const sidereal = (18.697374558 + 24.06570982441908 * days) * 15;
  const turn = (((sidereal + TOWN_LONGITUDE - ascension) % 360) + 540) % 360;
  const hourAngle = turn - 180;
  const latitude = TOWN_LATITUDE * RAD;
  const altitude =
    Math.asin(
      Math.sin(latitude) * Math.sin(declination) +
        Math.cos(latitude) * Math.cos(declination) * Math.cos(hourAngle * RAD),
    ) / RAD;
  return { altitude, hourAngle };
}

/** Sun altitude -> the colour the world is multiplied by. */
const SKY: readonly (readonly [altitude: number, colour: Rgb])[] = [
  [-14, [84, 96, 152]],
  [-8, [98, 104, 158]],
  [-4, [146, 130, 166]],
  [0, [216, 168, 154]],
  [4, [246, 214, 184]],
  [12, [255, 247, 234]],
  [25, [255, 255, 255]],
];

export function skyAt(altitude: number): Rgb {
  let [low, below] = SKY[0]!;
  if (altitude <= low) return below;
  for (const [high, above] of SKY) {
    if (altitude <= high) {
      const t = (altitude - low) / (high - low);
      return [
        Math.round(mix(below[0], above[0], t)),
        Math.round(mix(below[1], above[1], t)),
        Math.round(mix(below[2], above[2], t)),
      ];
    }
    [low, below] = [high, above];
  }
  return below;
}

export interface LightState {
  readonly sky: Rgb;
  /** 0 by day, 1 once it is dark. */
  readonly lamps: number;
  /** Strength of the three baked shadow layers. */
  readonly shadows?: { readonly am: number; readonly noon: number; readonly pm: number };
}

const hundredths = (value: number) => Math.round(value * 100) / 100;

/** Rounded, so that two moments that look alike compare equal. */
export const lightAt = (time: number): LightState => lightFrom(sunAt(time));

/** The light with the sun there. */
export function lightFrom({ altitude, hourAngle }: ReturnType<typeof sunAt>): LightState {
  const sun = smooth(-4, 8, altitude);
  // -1 with the sun low in the east, 1 with it low in the west.
  const side = clamp(hourAngle / 75, -1, 1);
  return {
    sky: skyAt(altitude),
    lamps: hundredths(1 - smooth(-5, 4, altitude)),
    shadows: {
      am: hundredths(Math.max(0, -side) * sun),
      // At night a faint shade still seats things on the ground.
      noon: hundredths((1 - Math.abs(side)) * sun + (1 - sun) * 0.45),
      pm: hundredths(Math.max(0, side) * sun),
    },
  };
}

/** How much of a pool's light is left at `reach` (0 at the lamp, 1 at the edge). */
export function poolFalloff(reach: number): number {
  return (1 - reach * reach) ** 2;
}

/** Pools reach a little past their radius because they fade to nothing. */
export const POOL_REACH = 1.25;

/** In map pixels. */
export interface Spot {
  readonly x: number;
  readonly y: number;
}

/** What a page asked about. It hears what is wrong with anything but a list of spots. */
export function spotsIn(asked: unknown): readonly Spot[] {
  const isSpot = (one: unknown): one is Spot => {
    const { x, y } = Object(one) as Partial<Spot>;
    return Number.isFinite(x) && Number.isFinite(y);
  };
  if (!Array.isArray(asked) || !asked.every(isSpot)) {
    throw new Error("lightOn needs a list of spots, such as [{ x: 320, y: 480 }]");
  }
  return asked;
}

/** The colour the light has at a spot: what `drawPool` paints there, one pool over the other. */
export function lightOn(
  spot: Spot,
  sky: Rgb,
  pools: readonly Pool[],
  lamplight: Rgb,
  strength: number,
): Rgb {
  let [red, green, blue] = sky;
  for (const [x, y, radius] of strength > 0 ? pools : []) {
    const reach = Math.hypot(spot.x - x, spot.y - y) / (radius * POOL_REACH);
    if (reach >= 1) continue;
    const share = strength * poolFalloff(reach);
    red = mix(red, lamplight[0], share);
    green = mix(green, lamplight[1], share);
    blue = mix(blue, lamplight[2], share);
  }
  return [Math.round(red), Math.round(green), Math.round(blue)];
}

/** The pool a hand-placed light throws: on the ground, at the foot of its picture. */
export function placedPool(
  box: { x: number; y: number; width: number; height: number },
  radius: number,
  /** In tiles from the leftmost one. Default: in the middle. */
  across?: number,
): Pool {
  const right = across === undefined ? box.width / 2 : (across + 0.5) * TILE;
  return [box.x + right, box.y + box.height - 16, radius];
}
