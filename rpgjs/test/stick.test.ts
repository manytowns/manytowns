import assert from "node:assert/strict";
import { test } from "node:test";
import { wayOf } from "../src/client/stick.ts";
import { type Facing, facingOf } from "../src/world/facing.ts";

const at = (angle: number) => wayOf({ angle, power: 1 })!;

test("the stick walks the way it is pushed, and as fast at a slant", () => {
  const upRight = at(45);
  assert.ok(upRight.x > 0 && upRight.y < 0);
  for (const angle of [0, 30, 45, 200, 315]) {
    const { x, y } = at(angle);
    assert.ok(Math.abs(Math.hypot(x, y) - 1) < 1e-9);
  }
  assert.equal(wayOf({ angle: 45, power: 0.05 }), undefined);
});

test("a thumb a little off still walks straight on", () => {
  for (const angle of [352, 0, 8]) assert.ok(Math.abs(at(angle).y) < 1e-9 && at(angle).x === 1);
  assert.ok(at(15).y < -0.2);
});

test("people face the way they mostly walk", () => {
  assert.deepEqual(
    [10, 80, 170, 260].map((angle) => facingOf(at(angle))),
    ["right", "up", "left", "down"],
  );
});

test("a thumb that trembles at a slant doesn't turn them to and fro", () => {
  for (const middle of [45, 135, 225, 315]) {
    let faces: Facing | undefined;
    const seen = [-4, 8, -8, 4].map((off) => (faces = facingOf(at(middle + off), faces)));
    assert.equal(new Set(seen).size, 1);
  }
  assert.equal(facingOf(at(60), "right"), "up");
  assert.equal(facingOf(at(180), "right"), "left");
});
