import assert from "node:assert/strict";
import { test } from "node:test";
import { due } from "./due.mjs";

const HOUR = 60 * 60 * 1000;
const now = 1000 * HOUR;
const timing = { daysBetween: 1, longestWaitInDays: 3, enoughToGo: 3 };
const isDue = (hoursSinceVersion, ...hoursWaited) =>
  due({
    now,
    lastVersion: now - hoursSinceVersion * HOUR,
    waitingSince: hoursWaited.map((hours) => now - hours * HOUR),
    timing,
  }).due;

test("nothing goes out when there is nothing to fix", () => assert.equal(isDue(500), false));
test("one fix waits for more", () => assert.equal(isDue(100, 20), false));
test("no fix waits longer than it may, asked once a day", () => {
  assert.equal(isDue(100, 47), false);
  assert.equal(isDue(100, 49), true);
});
test("enough fixes go at once", () => assert.equal(isDue(100, 1, 2, 3), true));
test("never two in a day", () => assert.equal(isDue(23, 1, 2, 3, 4), false));
