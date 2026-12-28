import assert from "node:assert/strict";
import { test } from "node:test";
import { reached, withShut } from "../src/world/reach.ts";
import { readHand, reachOf } from "../src/server/reach.ts";

// Two rooms with a way through between them, in the third column.
const rows = ["....", "##.#", "...."].join("");
const open = {
  width: 4,
  height: 3,
  walls: Uint8Array.from(rows, (one) => Number(one === "#")),
  doors: new Int16Array(rows.length).fill(-1),
};
const shut = withShut(open, [{ x: 64, y: 32, width: 32, height: 32 }]);
/** Feet in the third square of the top row. */
const me = { x: 80, y: 0 };

test("a hand goes as far as an arm, round no corner and through no wall", () => {
  assert.equal(reached(open, me, { x: 10, y: 16 }), "ok");
  assert.equal(reached(open, me, { x: 80, y: 80 }), "ok");
  assert.equal(reached(open, me, { x: 16, y: 80 }), "wall");
  assert.equal(reached(open, me, { x: 16, y: 40 }), "wall");
  assert.equal(reached(open, { x: 240, y: 0 }, { x: 80, y: 16 }), "far");
  assert.equal(reached(open, me, { x: 80, y: -20 }), "wall");
});

test("a shut door is in the way, but not for whoever stands in it", () => {
  assert.equal(reached(shut, me, { x: 80, y: 80 }), "wall");
  assert.equal(reached(shut, me, { x: 80, y: 48 }), "wall");
  assert.equal(reached(shut, { x: 80, y: 32 }, { x: 80, y: 80 }), "ok");
});

test("only whoever is here has a hand", () => {
  const hand = { room: "https://play.example/~/a.wam", who: ["me", "a@b.c"], at: { x: 80, y: 80 } };
  const inside = { walls: open, people: [{ uuid: "a@b.c", at: me }] };
  assert.equal(reachOf(hand, inside), "ok");
  assert.equal(reachOf({ ...hand, who: ["you"] }, inside), "far");
  assert.equal(reachOf(hand, undefined), "far");
  assert.deepEqual(readHand(hand), hand);
  for (const odd of [undefined, {}, { ...hand, room: "here" }, { ...hand, at: { x: "1", y: 2 } }])
    assert.equal(readHand(odd), null);
});
