/**
 * The dartboard, for the page and the server (game-tables/darts.ts): what a dart counts for, and
 * where it lands.
 *
 * The aim loops around the point somebody picked, and comes back through it from another side each
 * time. Pressing holds it where it is, and builds up power. Letting go throws: too little power lands low, too much lands high. The page sends both moments, counted on
 * the player's own screen, so a slow connection costs nobody anything. Luck has the last word: a
 * page that always hits both moments throws like a good player, and no better.
 */

/** Clockwise from the top. */
export const NUMBERS = [
  20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5,
] as const;
export const BULL = 25;
/** Where each ring ends, from the middle, with the edge of the board at 100. Wider than on a real
 * board, so that they can be seen and touched on a phone. */
export const RINGS = { bull: 5.5, outer: 13, treble: [54, 64], double: [90, 100] } as const;
export const DARTS = 3;

/** A part of the board: a number once, twice or three times. The bull is 25, or 25 twice. */
export interface Spot {
  number: number;
  times: number;
}
export interface Point {
  x: number;
  y: number;
}

/** The board with its numbers reaches this far from the middle; nobody aims further off. */
export const EDGE = 121;

const SLICE = (2 * Math.PI) / NUMBERS.length;
const TIMES = ["", "", "double ", "treble "] as const;

export const worth = ({ number, times }: Spot): number => number * times;

/** What it is called: "treble 20", "19", "the bull". */
export function spotName({ number, times }: Spot): string {
  if (times === 0) return "nothing";
  if (number === BULL) return times === 2 ? "the bull" : "the outer bull";
  return `${TIMES[times]}${number}`;
}

/** What lies under a point; off the board counts for nothing. */
export function spotAt({ x, y }: Point): Spot {
  const far = Math.hypot(x, y);
  if (far <= RINGS.outer) return { number: BULL, times: far <= RINGS.bull ? 2 : 1 };
  const turn = (Math.atan2(x, -y) + 2 * Math.PI + SLICE / 2) % (2 * Math.PI);
  const number = NUMBERS[Math.floor(turn / SLICE) % NUMBERS.length]!;
  if (far > RINGS.double[1]) return { number, times: 0 };
  const isIn = ([from, to]: readonly [number, number]) => far >= from && far <= to;
  return { number, times: isIn(RINGS.treble) ? 3 : isIn(RINGS.double) ? 2 : 1 };
}

/** The middle of a part, for whoever wants to hit it. */
export function middleOf({ number, times }: Spot): Point {
  if (number === BULL) return { x: 0, y: 0 };
  const [from, to] =
    times === 3 ? RINGS.treble : times === 2 ? RINGS.double : [RINGS.treble[1], RINGS.double[0]];
  const far = (from + to) / 2;
  const turn = NUMBERS.indexOf(number as 20) * SLICE;
  return { x: Math.sin(turn) * far, y: -Math.cos(turn) * far };
}

/** How long the aim takes for two loops. It is back in the middle twice in that time. */
export const SWAY_MS = 2_600;
/** How far a loop goes out, and how wide it is. */
const SWAY = 21;
const WIDE = 8;
/** The loops go around as well, so many times slower. */
const AROUND = 3.7;
/** How long the power takes to fill up; then it falls again as fast. */
export const FILL_MS = 1_300;
/** How far off a dart goes when the power is all wrong. */
const PULL = 95;
/** Even a throw without a fault lands this far off at most. */
const SCATTER = 13;
/** The same for a throw that isn't timed: about what most people manage when they time it. */
const EVEN_SCATTER = 19;

/** How a dart was thrown: when it was pressed and for how long, or null when it wasn't timed. */
export type Throw = { at: number; held: number } | null;

/** How far the aim is from the point it loops around after so long. */
export function swayAt(ms: number): Point {
  const turn = (ms / SWAY_MS) * 2 * Math.PI;
  const [out, aside] = [SWAY * Math.sin(turn), WIDE * Math.sin(2 * turn)];
  const [cos, sin] = [Math.cos(turn / AROUND), Math.sin(turn / AROUND)];
  return { x: out * cos - aside * sin, y: out * sin + aside * cos };
}

/** How full the power is after holding so long, from 0 to 1. */
export const powerAfter = (ms: number): number => 1 - Math.abs(1 - ((ms / FILL_MS) % 2));

/** Where a dart lands. `mark` is the right power; `far` and `turn` are luck, from 0 to 1. */
export function landing(aim: Point, thrown: Throw, mark: number, far: number, turn: number): Point {
  const off = far * (thrown ? SCATTER : EVEN_SCATTER);
  const sway = thrown ? swayAt(thrown.at) : { x: 0, y: 0 };
  const drop = thrown ? (mark - powerAfter(thrown.held)) * PULL : 0;
  return {
    x: aim.x + sway.x + off * Math.cos(turn * 2 * Math.PI),
    y: aim.y + sway.y + drop + off * Math.sin(turn * 2 * Math.PI),
  };
}

/** What is left after a dart, or null when it went over. */
export function leftAfter(left: number, spot: Spot, endsOnDouble: boolean): number | null {
  const next = left - worth(spot);
  if (!endsOnDouble) return next < 0 ? null : next;
  if (next === 0) return spot.times === 2 ? 0 : null;
  return next < 2 ? null : next;
}

/** A sensible part to aim at with so much left. */
export function goodAim(left: number, endsOnDouble: boolean): Spot {
  const single = (number: number): Spot => ({ number, times: 1 });
  // A treble 20 from 61 would leave 1, which no double finishes.
  if (left > 60 && !(endsOnDouble && left === 61)) return { number: 20, times: 3 };
  if (endsOnDouble) {
    if (left <= 40 && left % 2 === 0) return { number: left / 2, times: 2 };
    if (left === 50) return { number: BULL, times: 2 };
    // Down to an even number that a double finishes, best one that can be halved again.
    const ends = [32, 16, 40, 24, 36, 20, 8, 4, 2];
    const leave = ends.find((end) => left - end >= 1 && left - end <= 20);
    return single(leave ? left - leave : 20);
  }
  if (left <= 20) return single(left);
  if (left <= 40 && left % 2 === 0) return { number: left / 2, times: 2 };
  return single(left <= 40 ? left - 20 : 20);
}
