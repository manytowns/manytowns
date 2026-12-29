import assert from "node:assert/strict";
import { test } from "node:test";
import { dotsPerPixel } from "../src/client/sharp.ts";

test("the town is drawn as fine as the screen is, within reason", () => {
  assert.equal(dotsPerPixel(1), 1);
  assert.equal(dotsPerPixel(1.25), 1.25);
  assert.equal(dotsPerPixel(3), 3);
  assert.equal(dotsPerPixel(4), 3);
  // A page zoomed out is never drawn coarser than before.
  assert.equal(dotsPerPixel(0.5), 1);
  assert.equal(dotsPerPixel(NaN), 1);
});
