import assert from "node:assert/strict";
import { test } from "node:test";
import { settle } from "../src/client/settle.ts";

function someone(from = 0) {
  const pictures: (() => void)[] = [];
  const one = { x: from, step: 7, isHeld: false };
  const settling = settle({
    lastStep: () => one.step,
    at: () => (one.isHeld ? undefined : { x: one.x, y: 0 }),
    put: ({ x }) => void (one.x = Math.round(x)),
    furthest: 30,
    nextPicture: (go) => void pictures.push(go),
  });
  const draw = (count: number) => {
    for (; count && pictures.length; count--) pictures.shift()!();
  };
  return { one, settling, draw };
}

test("whoever stands is moved to where the server has them, bit by bit", () => {
  for (const to of [22, -22, 2, 29]) {
    const { one, settling, draw } = someone();
    settling.stands({ frame: 7, x: to, y: 0 });
    assert.ok(Math.abs(one.x) <= 6, `starts with ${one.x}`);
    draw(30);
    assert.ok(Math.abs(one.x - to) <= 1, `${one.x} instead of ${to}`);
  }
});

test("a new step, or being put elsewhere, ends it", () => {
  const { one, settling, draw } = someone();
  settling.stands({ frame: 7, x: 20, y: 0 });
  const { x } = one;
  one.step = 8;
  draw(9);
  assert.equal(one.x, x);
  settling.stands({ frame: 7, x: 20, y: 0 });
  assert.equal(one.x, x);
  settling.forget();
  settling.stands({ frame: 8, x: 20, y: 0 });
  assert.equal(one.x, x);
  one.step = 9;
  settling.stands({ frame: 9, x: 20, y: 0 });
  assert.notEqual(one.x, x);
});

test("nobody is moved far, or while something else moves them", () => {
  const { one, settling, draw } = someone();
  settling.stands({ frame: 7, x: 31, y: 0 });
  one.isHeld = true;
  settling.stands({ frame: 7, x: 20, y: 0 });
  draw(9);
  assert.equal(one.x, 0);
});
