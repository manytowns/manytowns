import assert from "node:assert/strict";
import { test } from "node:test";
import { RpgCommonMap, RpgCommonPlayer } from "@rpgjs/common";
import { signal } from "@signe/reactive";
import { roundCorner } from "../src/world/corners.ts";
import { RUN, WALK } from "../src/world/pace.ts";
import { FEET, type Point, TILE } from "../src/world/room.ts";

const UP = { x: 0, y: -1 };
/** Somebody in the middle of a square, or this far beside it. */
const inSquare = (column: number, row: number, right = 0, down = 0): Point => ({
  x: (column + 0.5) * TILE - FEET.w / 2 + right,
  y: (row + 0.5) * TILE - FEET.h / 2 + down,
});
const solidIn = (rows: string[]) => (column: number, row: number) => rows[row]?.[column] !== ".";

/** Walks on RPG-JS's own ground, # for a wall, and says where they come to be. */
function walk(
  rows: string[],
  from: Point,
  way: Point,
  { steps = 60, pace = 1, helps = true } = {},
) {
  const map = new (RpgCommonMap as any)();
  Object.assign(map, { autoTickEnabled: false, players: signal({}), events: signal({}) });
  map.data.set({ width: rows[0]!.length * TILE, height: rows.length * TILE, hitboxes: [] });
  map.loadPhysic();
  const isSolid = solidIn(rows);
  const squares = rows.flatMap((line, y) => [...line].map((_, x) => [x, y] as const));
  map.replaceStreamedStaticHitboxes(
    "walls",
    squares
      .filter((square) => isSolid(...square))
      .map(([x, y]) => ({ x: x * TILE, y: y * TILE, width: TILE, height: TILE })),
  );
  const one = new (RpgCommonPlayer as any)();
  Object.assign(one, { id: "p1", speed: WALK * pace });
  one.hitbox.set({ ...FEET });
  one.x.set(from.x);
  one.y.set(from.y);
  map.players().p1 = one;
  map.createCharacterHitbox(one, "hero");
  map.getBody("p1").maxLinearVelocity = WALK * RUN * 50;
  const at = (): Point => map.getBodyPosition("p1", "top-left");
  for (let step = 0; step < steps; step++) {
    map.moveBody(one, "up", (helps && roundCorner(at(), way, isSolid)) || way);
    map.forceSingleTick();
  }
  return at();
}

const DOORWAY = ["......", "......", "##.###", "......", "......"];
const isThrough = ({ y }: Point) => y < 2 * TILE;

test("whoever stands a little beside a doorway gets through it, walking or running", () => {
  assert.ok(!isThrough(walk(DOORWAY, inSquare(2, 3, 14), UP, { helps: false })));
  for (const pace of [1, RUN])
    for (const right of [-17, -12, -8, 0, 8, 12, 17])
      assert.ok(isThrough(walk(DOORWAY, inSquare(2, 3, right), UP, { pace })), `${pace} ${right}`);
});
test("and through one at the side, whichever way they come", () => {
  const rows = ["..#..", "..#..", ".....", "..#..", "..#.."];
  for (const down of [-19, -12, 12, 19]) {
    assert.ok(walk(rows, inSquare(1, 2, 0, down), { x: 1, y: 0 }).x > 3 * TILE);
    assert.ok(walk(rows, inSquare(3, 2, 0, down), { x: -1, y: 0 }).x < 2 * TILE);
  }
});
test("a shut door and a wall stop them wherever they push", () => {
  const shut = DOORWAY.map((row) => row.replace("##.###", "######"));
  for (const pace of [1, RUN])
    for (let right = -30; right <= 30; right += 3)
      assert.ok(walk(shut, inSquare(2, 3, right), UP, { pace, steps: 90 }).y > 3 * TILE - 1);
});
test("somebody mostly at the wall stays there", () => {
  const from = inSquare(2, 3, 20);
  assert.ok(Math.abs(walk(DOORWAY, from, UP).x - from.x) < 1);
});
test("nobody is turned who walks at a slant, along a wall or in the open", () => {
  const turned = (at: Point, way: Point) => roundCorner(at, way, solidIn(DOORWAY));
  const held = { ...inSquare(2, 3, 14), y: 3 * TILE + 1 };
  assert.ok(turned(held, UP)!.x < 0);
  assert.equal(turned(held, { x: 0.7, y: -0.7 }), undefined);
  assert.equal(turned(held, { x: 1, y: 0 }), undefined);
  assert.equal(turned(held, { x: 0, y: 1 }), undefined);
  assert.equal(turned(inSquare(2, 4, 14), UP), undefined);
});
test("others see them face the way they push", () => {
  const { x, y } = roundCorner({ ...inSquare(2, 3, 14), y: 3 * TILE + 1 }, UP, solidIn(DOORWAY))!;
  assert.ok(Math.abs(x) < Math.abs(y));
});
