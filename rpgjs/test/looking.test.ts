import assert from "node:assert/strict";
import { test } from "node:test";
import { stepOf } from "../src/client/looking.ts";

test("keys move the view the way they point, as fast slantwise as straight on", () => {
  assert.deepEqual(stepOf(["right"], 25), { x: 12, y: 0 });
  assert.deepEqual(stepOf(["up"], 25), { x: 0, y: -12 });
  const { x, y } = stepOf(["down", "left"], 25);
  assert.ok(x < 0 && y > 0 && Math.abs(Math.hypot(x, y) - 12) < 1e-9);
});

test("two keys for one way count once, and opposite ones cancel out", () => {
  assert.deepEqual(stepOf(["left", "left"], 25), stepOf(["left"], 25));
  assert.deepEqual(stepOf(["left", "right"], 25), { x: 0, y: 0 });
});

test("a browser that was busy doesn't jump", () => {
  assert.deepEqual(stepOf(["right"], 5000), stepOf(["right"], 50));
});
