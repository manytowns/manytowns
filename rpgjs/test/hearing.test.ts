import assert from "node:assert/strict";
import { test } from "node:test";
import { hearingIn } from "../src/client/hearing.ts";

// Two rooms with a shut door between them, in the third column. Places are a figure's middle.
const rows = ["....", "##D#", "...."].join("");
const map = {
  width: 4,
  height: 3,
  walls: Uint8Array.from(rows, (one) => Number(one === "#")),
  doors: Int16Array.from(rows, (one) => (one === "D" ? 0 : -1)),
};
const door = { gain: 0.25, cutoff: 500 };
const hearing = hearingIn({ walls: () => map, muffler: () => door });
const me = { x: 80, y: 0 };

test("a sound in the same room comes straight, and one behind the door through it", () => {
  assert.deepEqual(hearing.wayFrom(me, { x: 16, y: 0 })?.doors, []);
  assert.deepEqual(hearing.wayFrom(me, { x: 80, y: 64 })?.doors, [door]);
});

test("a place counts by the feet of whoever would stand there", () => {
  assert.equal(hearing.isInWall({ x: 16, y: 17 }), true);
  assert.equal(hearing.isInWall({ x: 16, y: 15 }), false);
});
