import assert from "node:assert/strict";
import { test } from "node:test";
import { STEP_MS, steadyTime } from "../src/client/steady.ts";

/** The steps each frame walks, as RPG-JS counts them out of what it is given. */
function stepsOf(frames: number[]): number[] {
  const time = steadyTime();
  let left = 0.001;
  return frames.map((now) => {
    left += time(now);
    let steps = 0;
    for (; left >= STEP_MS; left -= STEP_MS) steps++;
    return steps;
  });
}
/** A screen's beat, with every frame a little early or late. */
const screen = (rate: number, count: number) =>
  Array.from({ length: count }, (_, at) => (at * 1000) / rate + Math.sin(at * 2.3) * 0.6);

test("on a screen of 60 pictures a second every one is a step further", () => {
  assert.deepEqual(new Set(stepsOf(screen(60, 600)).slice(1)), new Set([1]));
});
test("on one of 120 every second one is", () => {
  const steps = stepsOf(screen(120, 600)).slice(1);
  assert.ok(steps.every((one, at) => one + (steps[at + 1] ?? 1 - one) === 1));
});
test("a picture that comes late walks what was missed", () => {
  const at = [0, 1, 2, 4, 5, 8].map((beat) => beat * STEP_MS);
  assert.deepEqual(stepsOf(at), [0, 1, 1, 2, 1, 3]);
});
test("nobody walks slower or faster for it, whatever the screen", () => {
  for (const rate of [48, 59.94, 60, 61, 75, 90, 120, 144]) {
    const walked = stepsOf(screen(rate, rate * 20)).reduce((sum, one) => sum + one, 0);
    assert.ok(Math.abs(walked - 1200) <= 3, `${rate}: ${walked}`);
  }
});
test("coming back to a tab doesn't walk the time away", () => {
  assert.ok(stepsOf([0, 60_000]).at(-1)! <= 6);
});
