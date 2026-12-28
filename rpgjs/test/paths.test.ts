import assert from "node:assert/strict";
import { test } from "node:test";
import { findWay } from "../src/world/paths.ts";

const grid = ["....", ".##.", ".#..", "...#"].map((row) => [...row].map((c) => Number(c === "#")));

test("the way goes round a wall and not past its corner", () => {
  assert.deepEqual(findWay(grid, [0, 0], [3, 2]), [
    [1, 0],
    [2, 0],
    [3, 0],
    [3, 1],
    [3, 2],
  ]);
});

test("a spot nobody can stand on is walked up to", () => {
  assert.deepEqual(findWay(grid, [0, 0], [1, 2]).at(-1), [0, 2]);
  assert.deepEqual(findWay(grid, [0, 0], [0, 0]), []);
});
