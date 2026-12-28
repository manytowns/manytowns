/**
 * RPG-JS walks people in steps of a sixtieth of a second, and works out how many are due from a clock
 * that knows only whole milliseconds. Two screens' worth of time is then now none, now two steps, and
 * the whole town is seen to jerk past. Here a frame that took about as long as its screen's own beat
 * counts as exactly that long.
 */
export const STEP_MS = 1000 / 60;
/** Screens show 60 or 120 pictures a second: half a step is the smallest beat. */
const BEAT_MS = STEP_MS / 2;
/** A frame this close to a beat, in parts of one, was meant to be on it. */
const NEAR = 0.2;
/** Coming back to a tab doesn't walk the time that was missed. */
const MOST_MS = 100;
const AHEAD_MS = 1;
/** Without a step to show, the picture still changes this often: for the weather, or a moving view. */
const LONGEST_MS = STEP_MS * 1.4;

/** Give it the time of every frame, and it says how many milliseconds to walk on. */
export function steadyTime() {
  let last: number | undefined;
  /** What was rounded away so far. It is made good once it is a whole beat. */
  let owed = 0;
  return (now: number): number => {
    // A moment ahead from the start, so that a step due on the dot isn't put off by a rounding.
    if (last === undefined) {
      last = now;
      return AHEAD_MS;
    }
    const passed = Math.min(MOST_MS, now - last);
    last = now;
    if (passed <= 0) return 0;
    const beats = Math.round(passed / BEAT_MS);
    if (beats === 0 || Math.abs(passed / BEAT_MS - beats) > NEAR) return passed;
    owed += passed - beats * BEAT_MS;
    const made = Math.trunc(owed / BEAT_MS) * BEAT_MS;
    owed -= made;
    return beats * BEAT_MS + made;
  };
}

/**
 * Has RPG-JS walk by it, and draw a picture only when somebody could have moved: a screen of 120
 * pictures a second would show each of ours twice, for twice the work.
 */
export function walkSteadily(engine: any): void {
  const time = steadyTime();
  const now = () => Number(document.timeline.currentTime ?? performance.now());
  let isStepped = false;
  let drawnAt = 0;
  engine.stepClientPhysicsTick = () => {
    const passed = time(now());
    if (!passed || !engine.predictionEnabled || !engine.sceneMap) return;
    const afterStep = () => {
      isStepped = true;
      engine.flushPendingPredictedStates();
    };
    engine.sceneMap.stepClientPhysics(passed, { afterStep });
  };
  const { renderer } = engine;
  const render = renderer.render.bind(renderer);
  renderer.render = (...what: unknown[]) => {
    if (!isStepped && now() - drawnAt < LONGEST_MS) return;
    isStepped = false;
    drawnAt = now();
    render(...what);
  };
}
