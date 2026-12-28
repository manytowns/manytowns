/**
 * RPG-JS walks people in the rhythm of their own browser, one of its steps for each of ours. When
 * their line falters the steps come late, and from then on all of them are walked that much late, also
 * in later walks: everybody else sees them further and further behind. Here they make it up again.
 */
import { RUN, WALK } from "../world/pace.ts";
import type { Point } from "../world/room.ts";

/** Steps that lie waiting all this time, in steps of a sixtieth of a second, are more than it takes. */
const WATCH = 30;
/** So many may wait, for a line that is a little uneven. */
const SPARE = 1;
const STEP_MS = 1000 / 60;
/** RPG-JS slows everybody by a fifth in each step, before it moves them. */
const SLOWED = 0.8;
/** How far a body gets in one step, in times its velocity. */
const PER_STEP = SLOWED / 60;
/** Nobody glides on further than this, in pixels. Whoever did was put somewhere else. */
const FURTHEST_GLIDE = 32;

interface Step {
  tick?: number;
  frame: number;
  timestamp?: number;
}
interface Walker {
  id: string;
  /** What their browser sent. More than one can be of the same step. */
  pendingInputs: Step[];
  /** 0 once they stand still. */
  lastProcessedInputTs: number;
  /** When their browser took the last step we walked, by its own clock. */
  lastProcessedClientInputTs?: number;
  /** Which of their steps came last, and which of ours that was: the next ones are counted from it. */
  lastProcessedInputTick: number | null;
  lastProcessedInputServerTick: number | null;
}
interface Body {
  velocity: Point;
  maxLinearVelocity: number;
  setVelocity(to: Point): void;
}
interface Steps {
  process(walker: Walker, controls?: unknown): Promise<unknown>;
}
interface Room {
  getTick(): number;
  getBody(id: string): Body | undefined;
  getBodyPosition(id: string, from: "top-left"): Point | undefined;
}
interface Late {
  /** How many steps their line cost them so far. They never make up more. */
  behind: number;
  /** The fewest steps that waited since we began to watch, and for how long that is. */
  fewest: number;
  watched: number;
  toMakeUp: number;
  /**
   * Where they were after their last step, and after each of ours in which they only glided on. What
   * they still have to take back is off it already.
   */
  trail: Point[];
  /** How much further they glided than on their own screen. The next steps are that much shorter. */
  tooFar: Point;
  /** How fast they glide on after a step that we made longer or shorter. */
  after?: Point;
}

/**
 * How many steps their browser took from one to the next. It counts them itself, but when it is put
 * right it walks its last steps again and counts those twice, so its clock has the last word.
 */
function between(from: { tick: number; timestamp?: number }, to: Step): number {
  const counted = (to.tick ?? from.tick) - from.tick;
  if (!from.timestamp || !to.timestamp) return counted;
  const passed = Math.round((to.timestamp - from.timestamp) / STEP_MS);
  return counted > passed + 3 ? Math.max(1, passed) : counted;
}
function waiting(steps: Step[]): number {
  let sum = 0;
  steps.forEach((step, at) => {
    const last = steps[at - 1];
    if (last?.tick !== undefined) sum += between({ ...last, tick: last.tick }, step);
  });
  return sum;
}
const isMoving = ({ x, y }: Point) => x !== 0 || y !== 0;

/** Sets them off, less what they went too far, and as fast as `after` in the step that follows. */
function go(body: Body, late: Late, to: Point, after = to): void {
  let speed = { x: to.x, y: to.y };
  if (isMoving(late.tooFar)) {
    const far = Math.hypot(late.tooFar.x, late.tooFar.y);
    const share = Math.min(1, (Math.hypot(to.x, to.y) * PER_STEP) / far);
    const back = { x: late.tooFar.x * share, y: late.tooFar.y * share };
    speed = { x: to.x - back.x / PER_STEP, y: to.y - back.y / PER_STEP };
    late.tooFar = { x: late.tooFar.x - back.x, y: late.tooFar.y - back.y };
  } else if (to === after) return;
  late.after = { x: after.x * SLOWED, y: after.y * SLOWED };
  body.maxLinearVelocity = 2 * WALK * RUN * 50;
  body.setVelocity(speed);
}

export function keepUp(steps: Steps, room: Room): void {
  const process = steps.process.bind(steps);
  const lateness = new WeakMap<Walker, Late>();

  /** Whether their next step comes only after one more in which they glide on. */
  function isDueNext(walker: Walker): boolean {
    const [next] = walker.pendingInputs;
    const { lastProcessedInputTick: tick, lastProcessedInputServerTick: ours } = walker;
    if (!next || tick === null || ours === null || !walker.lastProcessedInputTs) return false;
    const gap = between({ tick, timestamp: walker.lastProcessedClientInputTs }, next);
    return gap > 1 && room.getTick() - ours === gap - 1;
  }

  /** Walks their next step if it is due, and says how many steps their browser took to it. */
  async function step(walker: Walker, controls: unknown): Promise<[unknown, number | undefined]> {
    const next = walker.pendingInputs[0];
    const { lastProcessedInputTick: tick, lastProcessedClientInputTs: timestamp } = walker;
    if (next?.tick === undefined || tick === null)
      return [await process(walker, controls), undefined];
    const gap = between({ tick, timestamp }, next);
    if (gap > 0) walker.lastProcessedInputTick = next.tick - gap;
    // Who stood still sets off at once, however late their last walk was.
    if (!walker.lastProcessedInputTs)
      walker.lastProcessedInputServerTick = Math.min(
        walker.lastProcessedInputServerTick ?? Infinity,
        room.getTick() - gap,
      );
    const done = await process(walker, controls);
    const isTaken = gap > 0 && walker.lastProcessedInputTick === next.tick;
    return [done, isTaken ? gap : undefined];
  }

  steps.process = async (walker, controls) => {
    const body = room.getBody(walker.id);
    const at = room.getBodyPosition(walker.id, "top-left");
    if (!body || !at) return process(walker, controls);
    let late = lateness.get(walker);
    if (!late || walker.lastProcessedInputTick === null) {
      late = {
        behind: 0,
        fewest: Infinity,
        watched: 0,
        toMakeUp: 0,
        trail: [],
        tooFar: { x: 0, y: 0 },
      };
      lateness.set(walker, late);
    }
    if (late.after) body.setVelocity(late.after);
    late.after = undefined;
    if (walker.lastProcessedInputTs)
      late.trail.push({ x: at.x - late.tooFar.x, y: at.y - late.tooFar.y });

    walker.pendingInputs.sort((a, b) => a.frame - b.frame);
    const waits = waiting(walker.pendingInputs);
    late.fewest = Math.min(late.fewest, waits);
    if (++late.watched >= WATCH) {
      late.toMakeUp = Math.max(0, late.fewest - SPARE);
      Object.assign(late, { fewest: Infinity, watched: 0 });
    }
    // At the end of a walk less may wait than there was to make up.
    if (waits <= SPARE) late.toMakeUp = 0;

    const lastOfOurs = walker.lastProcessedInputServerTick;
    const glide = { x: body.velocity.x * PER_STEP, y: body.velocity.y * PER_STEP };
    const isEarly = isDueNext(walker) && late.toMakeUp > 0 && late.behind > 0;
    if (isEarly) walker.lastProcessedInputServerTick!--;
    const [done, gap] = await step(walker, controls);
    if (gap === undefined || lastOfOurs === null) {
      if (isMoving(late.tooFar) && walker.lastProcessedInputTs) go(body, late, body.velocity);
      return done;
    }
    late.behind = Math.max(0, late.behind + room.getTick() - lastOfOurs - gap);

    // Their own screen glides on as well, but only until their next step.
    const last = late.trail.at(-1);
    const should = late.trail[Math.min(gap, late.trail.length) - 1];
    late.trail = [];
    if (last && should && Math.hypot(last.x - should.x, last.y - should.y) < FURTHEST_GLIDE) {
      late.tooFar.x += last.x - should.x;
      late.tooFar.y += last.y - should.y;
    }

    // A browser that draws slowly glides between its steps. Taken early, a step has that in it as well.
    if (isEarly) {
      late.toMakeUp--;
      late.tooFar = { x: late.tooFar.x - glide.x, y: late.tooFar.y - glide.y };
    }

    let to = { x: body.velocity.x, y: body.velocity.y };
    let after = to;
    const [next] = walker.pendingInputs;
    const taken = {
      tick: walker.lastProcessedInputTick!,
      timestamp: walker.lastProcessedClientInputTs,
    };
    // Two steps in one, until they aren't behind any more.
    if (!isEarly && late.toMakeUp && late.behind && next && between(taken, next) === 1) {
      walker.lastProcessedInputServerTick!--;
      if ((await step(walker, controls))[1]) {
        late.toMakeUp--;
        late.behind--;
        after = { x: body.velocity.x, y: body.velocity.y };
        to = { x: to.x + after.x, y: to.y + after.y };
      }
    }
    go(body, late, to, after);
    return done;
  };
}
