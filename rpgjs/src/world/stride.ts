import type { Point } from "./room";

/** From one footprint to the next, along the way. */
const STEP_PX = 15;
/** Each foot falls this far beside the middle. */
const ASIDE_PX = 4;
/** Further than this in one look nobody walked: a door, or a script put them there. */
const JUMP_PX = 64;
/** Between walking, 180 pixels a second, and running, 450. */
const RUNS_FROM = 280;

/** "falling" goes down to the right, or back up it; "rising" is the other slant. */
export type Way = "across" | "along" | "falling" | "rising";
/** Halfway between straight and a full slant. */
const SLANTS_FROM = Math.tan(Math.PI / 8);

export interface Step extends Point {
  /** Between their feet. */
  middle: Point;
  way: Way;
  isRunning: boolean;
}
export interface Stride {
  at: Point;
  time: number;
  /** Walked since the last footprint. */
  since: number;
  /** The last footprint, or where they set out. From one look to the next is too short to tell a way. */
  from: Point;
  /** Pixels a millisecond, evened out: others' places come in by fits and starts. */
  speed: number;
  isLeft: boolean;
}

const wayOf = (x: number, y: number): Way => {
  const [across, along] = [Math.abs(x), Math.abs(y)];
  if (along < across * SLANTS_FROM) return "across";
  if (across < along * SLANTS_FROM) return "along";
  return x > 0 === y > 0 ? "falling" : "rising";
};

/** They still run a moment after the last place we heard of. */
const STILL_RUNS_MS = 150;
export const isRunning = ({ speed, time }: Stride, now: number): boolean =>
  speed > RUNS_FROM / 1000 && now - time < STILL_RUNS_MS;

/** The same walk, put right by this much (client/settle.ts): neither a step nor a run. */
export const shiftedStride = (one: Stride, { x, y }: Point): Stride => ({
  ...one,
  at: { x: one.at.x + x, y: one.at.y + y },
  from: { x: one.from.x + x, y: one.from.y + y },
});

/** Where they are now, and the footprints they made on the way. */
export function stride(before: Stride | undefined, at: Point, time: number): [Stride, Step[]] {
  const now = { at, time, since: 0, from: at, speed: 0, isLeft: before?.isLeft ?? false };
  if (!before) return [now, []];
  const [x, y] = [at.x - before.at.x, at.y - before.at.y];
  const length = Math.hypot(x, y);
  if (length > JUMP_PX) return [now, []];
  // Places come in now and then, not with every frame: the time of the last one stays.
  if (length === 0) return [before, []];
  const steps: Step[] = [];
  const pace = length / Math.max(1, time - before.time);
  const speed = before.speed * 0.7 + pace * 0.3;
  const runs = speed > RUNS_FROM / 1000;
  let { isLeft } = now;
  let { from } = before;
  let along = STEP_PX - before.since;
  for (; along <= length; along += STEP_PX) {
    const side = isLeft ? -ASIDE_PX : ASIDE_PX;
    const middle = {
      x: before.at.x + (x * along) / length,
      y: before.at.y + (y * along) / length,
    };
    const [right, down] = [middle.x - from.x, middle.y - from.y];
    const far = Math.hypot(right, down) || 1;
    steps.push({
      x: middle.x - (down * side) / far,
      y: middle.y + (right * side) / far,
      middle,
      way: wayOf(right, down),
      isRunning: runs,
    });
    from = middle;
    isLeft = !isLeft;
  }
  return [{ ...now, speed, since: length - along + STEP_PX, from, isLeft }, steps];
}
