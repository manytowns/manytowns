import assert from "node:assert/strict";
import { test } from "node:test";
import { moteAt, type Swarm } from "../src/shared/motes.ts";

const SWARM: Swarm = {
  density: 100,
  drift: [20, -40],
  sway: 10,
  lives: [2.5, 6],
  glow: [0.1, 0.4, 1],
};
const BLOCK = [900, 600] as const;
const all = (seconds: number) =>
  Array.from({ length: 200 }, (_, one) => moteAt(SWARM, one, seconds, BLOCK));

test("they light up and go out one by one, never in batches", () => {
  const shines = Array.from({ length: 300 }, (_, at) =>
    all(1000 + at / 10).reduce((sum, { shine }) => sum + shine, 0),
  );
  const usual = shines.reduce((sum, one) => sum + one) / shines.length;
  for (const shine of shines) assert.ok(Math.abs(shine - usual) < usual * 0.2, `${shine} ${usual}`);
});

test("one only jumps to another place while it is dark", () => {
  for (let one = 0; one < 50; one++) {
    let before = moteAt(SWARM, one, 1000, BLOCK);
    for (let at = 1; at < 1200; at++) {
      const now = moteAt(SWARM, one, 1000 + at / 60, BLOCK);
      const moved = Math.hypot(now.x - before.x, now.y - before.y);
      if (moved > 3) assert.ok(before.shine < 0.03 && now.shine < 0.08);
      before = now;
    }
  }
});

test("they are spread over the whole place", () => {
  const quarters = [0, 0, 0, 0];
  for (const { x, y } of all(5000)) quarters[(x > 450 ? 1 : 0) + (y > 300 ? 2 : 0)]!++;
  for (const count of quarters) assert.ok(count > 25, quarters.join(" "));
});
