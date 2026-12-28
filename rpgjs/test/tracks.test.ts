import assert from "node:assert/strict";
import { test } from "node:test";
import { soilOf } from "../src/world/soil.ts";
import { isRunning, shiftedStride, type Step, type Stride, stride } from "../src/world/stride.ts";

test("the ground's colour says what it is", () => {
  assert.equal(soilOf([128, 108, 88]), "earth");
  assert.equal(soilOf([184, 170, 140]), "earth");
  assert.equal(soilOf([74, 104, 64]), "grass");
  assert.equal(soilOf([68, 108, 116]), "water");
  assert.equal(soilOf([80, 62, 56]), "stone");
});

/** Walks along x and says what footprints that makes. */
function walk(speed: number, ms: number, from = 0, every = 16): Step[] {
  const steps: Step[] = [];
  let now: Stride | undefined;
  for (let time = 0; time <= ms; time += every) {
    const [next, made] = stride(now, { x: from + (speed * time) / 1000, y: 50 }, time);
    now = next;
    steps.push(...made);
  }
  return steps;
}

test("feet fall left and right by turns, and running shows", () => {
  const steps = walk(180, 1000);
  assert.ok(steps.length >= 9 && steps.length <= 12, String(steps.length));
  assert.deepEqual(new Set(steps.map(({ y }) => y)), new Set([46, 54]));
  assert.notEqual(steps[0]!.y, steps[1]!.y);
  assert.ok(steps.every(({ way, isRunning }) => way === "across" && !isRunning));
  // A slow computer sees them seldom, and draws as many.
  assert.equal(walk(180, 960, 0, 96).length, walk(180, 960).length);
  // From the third step: the first looks alone say little about a speed.
  const ran = walk(450, 500).slice(2);
  assert.ok(ran.length > 5 && ran.every(({ isRunning }) => isRunning));
});

test("somebody runs until a moment after their last place came in", () => {
  let now: Stride | undefined;
  for (let time = 0; time <= 500; time += 16) [now] = stride(now, { x: time * 0.45, y: 0 }, time);
  assert.ok(isRunning(now!, 550));
  assert.ok(!isRunning(now!, 900));
});

test("nobody seems to run while their screen eases them to where they stand", () => {
  let now: Stride | undefined;
  let [x, time] = [0, 0];
  for (; time < 800; time += 16)
    [now] = stride(now, { x: (x = Math.round(time * 0.18)), y: 0 }, time);
  time += 80;
  for (let left = 30; left > 1; left *= 0.8, time += 16) {
    [now] = stride(now, { x: (x += left * 0.2), y: 0 }, time);
    assert.ok(!isRunning(now, time));
  }
});

test("nobody leaves a track by standing, or by being put somewhere else", () => {
  const [stood] = stride(undefined, { x: 0, y: 0 }, 0);
  assert.equal(stride(stood, { x: 0, y: 0 }, 5000)[1].length, 0);
  assert.equal(stride(stood, { x: 400, y: 0 }, 16)[1].length, 0);
});

test("prints lie the way somebody walks, at a slant too", () => {
  const ways = (angle: number) => {
    const turn = (angle * Math.PI) / 180;
    const seen: Step[] = [];
    let now: Stride | undefined;
    for (let time = 0; time <= 1500; time += 16) {
      // Places come in whole pixels.
      const [x, y] = [Math.cos(turn), Math.sin(turn)].map((part) => Math.round(part * time * 0.18));
      const [next, made] = stride(now, { x: x!, y: y! }, time);
      now = next;
      seen.push(...made);
    }
    assert.ok(seen.length > 12);
    return [...new Set(seen.map(({ way }) => way))];
  };
  for (const [angle, way] of [
    [0, "across"],
    [10, "across"],
    [45, "falling"],
    [90, "along"],
    [135, "rising"],
    [225, "falling"],
    [315, "rising"],
  ] as const)
    assert.deepEqual(ways(angle), [way], String(angle));
});

test("being put right where they stand leaves no footprints, and is no run", () => {
  const slide = (isTold: boolean) => {
    let [now] = stride(undefined, { x: 0, y: 50 }, 0);
    let [x, steps] = [0, 0];
    for (let time = 16; time <= 320; time += 16) {
      const by = { x: 5, y: 0 };
      x += by.x;
      if (isTold) now = shiftedStride(now, by);
      const [next, made] = stride(now, { x, y: 50 }, time);
      now = next;
      steps += made.length;
    }
    return { steps, runs: isRunning(now, 320) };
  };
  assert.deepEqual(slide(true), { steps: 0, runs: false });
  assert.ok(slide(false).steps > 0 && slide(false).runs);
});
