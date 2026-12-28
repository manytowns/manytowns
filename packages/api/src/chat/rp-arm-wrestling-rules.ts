/**
 * Arm wrestling, for the page and the server (game-tables/arm-wrestling.ts): how the arms move.
 *
 * Whoever pushes moves the arms and loses breath; whoever only braces gets it back. A tired arm
 * is a weak one, pushing or not, so it pays to wait until the other one flags. Everything takes
 * seconds, so that a slow connection or a slow hand decides nothing. The server works it out from
 * when a push began and ended there; the page does the same in between, to keep the arms moving.
 */

/** How strong an arm is and how long it lasts, each from 0 to `MOST_MIGHT`. */
export interface Might {
  strength: number;
  stamina: number;
}
export const MOST_MIGHT = 3;
export const PLAIN_MIGHT: Might = { strength: 0, stamina: 0 };

/** What a game said about somebody's arm, kept to whole points within bounds. */
export function readMight({ strength, stamina }: Might): Might {
  const point = (value: number): number =>
    Math.min(MOST_MIGHT, Math.max(0, Math.round(value) || 0));
  return { strength: point(strength), stamina: point(stamina) };
}

export interface Arm extends Might {
  isPushing: boolean;
  /** From 1, fresh, to 0. */
  breath: number;
  /** Out of breath: can't push again before some of it is back. */
  isSpent: boolean;
}

/** `at` is 0 with the arms upright, 1 when the first one has won and -1 when the second has. */
export interface Arms {
  at: number;
  both: [Arm, Arm];
  /** What the grip slips by is drawn from this. Only the server has it. */
  luck?: number;
}

/** Whoever is ahead after this long has it. */
export const DECIDED_AFTER_S = 90;
/** One step of the reckoning. */
export const TICK_MS = 50;
/** How long a whole breath lasts while pushing, and how long it takes to come back. */
const LASTS_MS = 6_000;
const BACK_MS = 8_500;
/** With this much breath back, a spent arm can push again. */
const ENOUGH = 0.35;
/** What bracing is worth next to pushing. */
const BRACE = 0.45;
const SPENT = 0.12;
/** How far a push goes in a second, against nothing at all. */
const SPEED = 0.45;
/** How much harder it gets to push back from nearly down. */
const LEVER = 0.5;
/** How much a grip can slip, for or against, drawn again every half second. */
const SLIP = 0.5;
const SLIP_TICKS = 10;
/** What one point of strength or stamina adds. */
const STRONGER = 0.03;
const LONGER = 0.08;

export const freshArm = ({ strength, stamina }: Might): Arm => ({
  strength,
  stamina,
  isPushing: false,
  breath: 1,
  isSpent: false,
});

/** `behind` is how far this arm is bent back, from 0 to 1. */
function force({ isPushing, breath, isSpent, strength }: Arm, behind: number): number {
  const might = (0.4 + 0.6 * breath) * (1 + STRONGER * strength) * (1 - LEVER * behind);
  return isSpent ? SPENT : isPushing ? might : might * BRACE;
}

function breathe(arm: Arm): void {
  const lasts = LASTS_MS * (1 + LONGER * arm.stamina);
  arm.breath += arm.isPushing ? -TICK_MS / lasts : TICK_MS / BACK_MS;
  if (arm.breath <= 0) Object.assign(arm, { breath: 0, isPushing: false, isSpent: true });
  if (arm.breath >= ENOUGH) arm.isSpent = false;
  arm.breath = Math.min(1, arm.breath);
}

export const isDown = ({ at }: Arms): boolean => Math.abs(at) >= 1;

/** Draws the next slip, from -1 to 1. The same luck always draws the same, so the server can look ahead. */
function slip(arms: Arms): number {
  if (arms.luck === undefined) return 0;
  const draw = Math.sin(Math.floor(arms.luck / SLIP_TICKS) * 12.9898) * 43_758.5453;
  arms.luck += 1;
  return (draw - Math.floor(draw)) * 2 - 1;
}

/** One tick further. */
export function tick(arms: Arms): void {
  const [one, other] = arms.both;
  const pull =
    force(one, Math.max(0, -arms.at)) - force(other, Math.max(0, arms.at)) + SLIP * slip(arms);
  arms.at += (pull * SPEED * TICK_MS) / 1_000;
  if (isDown(arms)) arms.at = Math.sign(arms.at);
  breathe(one);
  breathe(other);
}

export function push(arm: Arm, isOn: boolean): void {
  arm.isPushing = isOn && !arm.isSpent;
}

/** What can be seen of somebody's breath: 0 fresh, 1 working, 2 straining, 3 shaking or spent. */
export const strainOf = ({ breath, isSpent }: Pick<Arm, "breath" | "isSpent">): number =>
  isSpent || breath < 0.2 ? 3 : breath < 0.45 ? 2 : breath < 0.75 ? 1 : 0;
/** About how much breath that is, to keep the arms moving on the page. */
export const BREATH_AT = [0.88, 0.6, 0.33, 0.1] as const;
