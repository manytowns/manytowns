import assert from "node:assert/strict";
import { test } from "node:test";
import { ease, litFrom, type Walls } from "../src/shared/dark.ts";

/** "#" is a wall, "+" a shut door. */
function room(...rows: string[]): Walls {
  const all = [...rows.join("")];
  return {
    width: rows[0]!.length,
    height: rows.length,
    walls: all.map((one) => (one === "#" ? 1 : 0)),
    doors: all.map((one) => (one === "+" ? 0 : -1)),
  };
}
const reached = (walls: Walls, x: number, y: number, reach: number) =>
  new Set(
    litFrom(walls, x, y, reach).map((at) => `${at % walls.width},${Math.floor(at / walls.width)}`),
  );

test("light is round, and stays inside the map", () => {
  const lit = reached(room(".....", ".....", "....."), 0, 0, 2);
  assert.ok(lit.has("2,0") && lit.has("1,1") && lit.has("0,2"));
  assert.ok(!lit.has("2,2") && !lit.has("3,0"));
  assert.equal(lit.size, 6);
});

test("a wall and a shut door are lit, and nothing behind them is", () => {
  for (const between of ["#", "+"]) {
    const lit = reached(room(`..${between}..`), 0, 0, 5);
    assert.deepEqual([...lit], ["0,0", "1,0", "2,0"]);
  }
});

test("somebody beside a doorway sees through it at a slant", () => {
  const lit = reached(room("....", "#.##", "....", "...."), 1, 0, 4);
  assert.ok(lit.has("1,2") && lit.has("1,3"));
  assert.ok(!lit.has("3,2"));
});

test("a square opens and shuts little by little, and then rests", () => {
  const shown = new Map([[1, 1]]);
  assert.equal(ease(shown, new Set([2]), 0.5), true);
  assert.deepEqual([shown.get(1), shown.get(2)], [0.5, 0.5]);
  assert.equal(ease(shown, new Set([2]), 0.5), false);
  assert.deepEqual([...shown], [[2, 1]]);
});

test("a light that has just come is there at once", () => {
  const shown = new Map<number, number>();
  assert.equal(ease(shown, new Set([1, 2]), 1), false);
  assert.deepEqual([...shown.values()], [1, 1]);
});
