/**
 * Embers, fireflies and other points of light in the air. Each has a life of its own: it lights up
 * somewhere, drifts, goes out, and comes back in another place. client/weather.ts draws them.
 */
import { chance } from "./weather.ts";

export interface Swarm {
  /** How many there are to a million map pixels, the dark ones included. */
  readonly density: number;
  /** Map pixels a second. */
  readonly drift: readonly [x: number, y: number];
  /** How far they swing from side to side, in map pixels. */
  readonly sway: number;
  /** The shortest and the longest life, in seconds. */
  readonly lives: readonly [number, number];
  /** Which part of its life it takes to light up, and from which part on it is out: 0 to 1. */
  readonly glow: readonly [lit: number, fades: number, out: number];
}

export interface Mote {
  readonly x: number;
  readonly y: number;
  /** 0 to 1. */
  readonly shine: number;
}

/** Where one of them is in a block of that size, `seconds` in. */
export function moteAt(
  { drift, sway, lives: [shortest, longest], glow: [lit, fades, out] }: Swarm,
  one: number,
  seconds: number,
  [width, height]: readonly [number, number],
): Mote {
  const life = shortest + (longest - shortest) * chance(one * 31 + 1);
  const lived = seconds / life + chance(one * 31 + 2);
  const round = Math.floor(lived);
  const age = lived - round;
  // Every life starts somewhere else.
  const luck = (which: number) => chance((round * 4099 + one) * 31 + which);
  const pace = 0.6 + 0.8 * luck(3);
  const swing = Math.sin(age * life * (0.7 + luck(4)) + luck(5) * 6.28) * sway;
  return {
    x: luck(6) * width + drift[0] * pace * age * life + swing,
    y: luck(7) * height + drift[1] * pace * age * life + swing * 0.3,
    shine: Math.max(0, Math.min(1, age / lit, (out - age) / (out - fades))),
  };
}
