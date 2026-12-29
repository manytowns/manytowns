import assert from "node:assert/strict";
import { test } from "node:test";
import { LINE_PX, lifts } from "../src/client/crowd.ts";

const at = (x: number, y: number, width = 80, lines = 1) => ({ x, y, width, lines });

test("names that can be read stay where they are", () => {
  const up = lifts(
    new Map([
      ["ann", at(0, 0)],
      ["ben", at(100, 0)],
      ["cat", at(0, 60)],
    ]),
  );
  assert.deepEqual([...up.values()], [0, 0, 0]);
});

test("of two on each other the one behind goes up", () => {
  const up = lifts(
    new Map([
      ["behind", at(10, 95)],
      ["front", at(0, 100)],
    ]),
  );
  assert.equal(up.get("front"), 0);
  assert.equal(up.get("behind"), 95 - (100 - LINE_PX));
});

test("three in one spot stand in three lines, and nobody's name goes far off", () => {
  const names = new Map(Array.from({ length: 8 }, (_, i) => [i, at(i, 0)] as const));
  const up = [...lifts(names).values()].sort((a, b) => a - b);
  assert.deepEqual(new Set(up), new Set([0, LINE_PX, 2 * LINE_PX, 3 * LINE_PX]));
});

test("a word over a name can be read too, whoever stands in front", () => {
  const front = lifts(
    new Map([
      ["behind", at(10, 95)],
      ["unseen", at(0, 100, 80, 2)],
    ]),
  );
  assert.equal(front.get("behind"), 95 - (100 - 2 * LINE_PX));
  const behind = lifts(
    new Map([
      ["unseen", at(10, 95, 80, 2)],
      ["front", at(0, 70)],
    ]),
  );
  assert.equal(behind.get("unseen"), 0);
  assert.equal(behind.get("front"), 70 - (95 - 2 * LINE_PX));
});
