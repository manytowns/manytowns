import assert from "node:assert/strict";
import { test } from "node:test";
import { paceOf, RUN } from "../src/world/pace.ts";

test("nobody is faster than running, and nonsense is walking", () => {
  assert.equal(paceOf(0.5), 0.5);
  assert.equal(paceOf(50), RUN);
  for (const odd of [0, -1, NaN, "2", null, undefined]) assert.equal(paceOf(odd), 1);
});
