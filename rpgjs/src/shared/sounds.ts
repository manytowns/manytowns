/**
 * The sounds of a room itself: its doors, whatever burns or hums in it, and how it echoes.
 *
 * The choices only; client/sounds.ts plays them.
 */

/** Doors inside a map, and what each sounds like. The API's list is in packages/db/src/schema/engine/doors.ts. */
export type DoorSound = "wood" | "creaky" | "metal" | "silent";
export type DoorNoise = "open" | "shut" | "knock" | "rattle";

/** The room script asks for a door's noise as a property of this "layer"; no map has such a layer. */
export const SOUNDS_LAYER = "manytowns-sounds";

export const isDoorSound = (value: unknown): value is DoorSound =>
  value === "wood" || value === "creaky" || value === "metal" || value === "silent";

/** File names under /static/sounds/manytowns, without the ending. */
export function doorNoiseFile(sound: DoorSound, noise: DoorNoise): string | undefined {
  if (noise === "knock" || noise === "rattle")
    return `${noise}-${sound === "metal" ? "metal" : "wood"}`;
  // A silent door still answers to a knock.
  return sound === "silent" ? undefined : `${sound}-${noise}`;
}

export interface NoiseAsked {
  /** The area the door is known by. */
  readonly area: string;
  readonly sound: DoorSound;
  readonly noise: DoorNoise;
}

export function parseNoise(value: unknown): NoiseAsked | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const { area, sound, noise } = JSON.parse(value) as Record<string, unknown>;
    if (typeof area !== "string" || !isDoorSound(sound)) return undefined;
    if (noise !== "open" && noise !== "shut" && noise !== "knock" && noise !== "rattle")
      return undefined;
    return { area, sound, noise };
  } catch {
    return undefined;
  }
}

export interface Hum {
  readonly file: "fire" | "tavern" | "generator";
  /** How long the recording runs before it repeats, in seconds. Its file goes on a little longer. */
  readonly loops: number;
  readonly volume: number;
  /** How far past its own edge it can be heard, in cells. */
  readonly carries: number;
}

export const FIRE: Hum = { file: "fire", loops: 20, volume: 0.3, carries: 6 };
export const GENERATOR: Hum = { file: "generator", loops: 12, volume: 0.22, carries: 9 };
const TAVERN: Hum = { file: "tavern", loops: 30, volume: 0.16, carries: 7 };

/** A radio set, or the area that stands for one. What it plays comes from the API: client/radio.ts. */
export const RADIO: Pick<Hum, "volume" | "carries"> = { volume: 0.35, carries: 12 };
export const RADIO_AREA = "sound-radio";

/** Areas anybody who draws a map can lay over a place, by name. */
const HUMS: Readonly<Record<string, Hum>> = {
  "sound-fire": FIRE,
  "sound-generator": GENERATOR,
  "sound-tavern": TAVERN,
};

export interface Echo {
  /** How long it rings, in seconds. */
  readonly seconds: number;
  readonly loudness: number;
  /** What its walls leave of the high sounds. */
  readonly cutoff: number;
}

const ECHOES: Readonly<Record<string, Echo>> = {
  "echo-hall": { seconds: 1.1, loudness: 0.22, cutoff: 5000 },
  "echo-chapel": { seconds: 2.6, loudness: 0.3, cutoff: 4000 },
  "echo-mine": { seconds: 1.8, loudness: 0.38, cutoff: 2200 },
};

/** "sound-fire-2" is one more "sound-fire". */
const unnumbered = (name: string): string => name.replace(/-\d+$/u, "");

const own = <T>(table: Readonly<Record<string, T>>, name: string): T | undefined =>
  Object.hasOwn(table, name) ? table[name] : undefined;

export const areaHum = (name: string): Hum | undefined => own(HUMS, unnumbered(name));
export const areaEcho = (name: string): Echo | undefined => own(ECHOES, unnumbered(name));

export const isRadioArea = (name: string): boolean => unnumbered(name) === RADIO_AREA;

export const isSoundArea = (name: string): boolean =>
  isRadioArea(name) || areaHum(name) !== undefined || areaEcho(name) !== undefined;
