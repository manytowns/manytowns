import assert from "node:assert/strict";
import { test } from "node:test";
import { framed, freeOf, isInside, movedBy, outBy, rightOf } from "../src/client/framing.ts";

const phone = { width: 390, height: 664 };
const bar = { x: 20, y: 4, width: 350, height: 50 };
const card = { x: 8, y: 456, width: 374, height: 200 };
/** Eleven squares each way, and a figure's height. */
const reach = { x: 320, y: 320, width: 352, height: 384 };

test("what lies across the top and the bottom counts, not what is in a corner", () => {
  assert.deepEqual(freeOf(phone, [bar, card]), { x: 0, y: 54, width: 390, height: 402 });
  assert.equal(freeOf(phone, [{ x: 12, y: 563, width: 128, height: 89 }]).height, 664);
  assert.equal(freeOf(phone, [{ x: 0, y: 0, ...phone }]).height, 664);
  // The sizes of a DOMRect are not its own, so it can't be spread.
  const rect = Object.create({ width: 390, height: 664 });
  assert.equal(
    freeOf(rect, [
      { ...bar, height: 330 },
      { ...card, y: 340 },
    ]).height,
    664,
  );
});

test("the view zooms out until all of it fits, in the middle of what is free", () => {
  const free = freeOf(phone, [bar, card]);
  const { zoom, middle } = framed(reach, free, phone, 1.5);
  assert.equal(zoom, 1);
  const y = (reach.y - middle.y) * zoom + phone.height / 2;
  const x = (reach.x - middle.x) * zoom + phone.width / 2;
  assert.ok(isInside({ x, y, width: reach.width, height: reach.height }, free, 0));
  assert.equal(y + reach.height / 2, free.y + free.height / 2);
});

test("it stays on the map, except for what a page would cover", () => {
  const free = freeOf(phone, [bar, card]);
  const world = { width: 1600, height: 1600 };
  const middleOf = (y: number) =>
    framed({ x: 600, y, width: 352, height: 300 }, free, phone, 1, world).middle.y;
  // Near the top it stops at the edge; at the bottom it goes as far past it as the card needs.
  assert.equal(middleOf(100), 332);
  assert.equal(middleOf(1300), 1600 - 456 + 332);
  assert.equal(middleOf(1080), 1600 - 332);
  const small = { width: 200, height: 200 };
  const spot = { x: 100, y: 100, width: 0, height: 0 };
  assert.deepEqual(framed(spot, free, phone, 1, small).middle, { x: 100, y: 100 });
});

test("it never comes nearer than usual, nor so far that squares can't be pressed", () => {
  const free = freeOf(phone, [bar, card]);
  assert.equal(framed({ x: 0, y: 0, width: 64, height: 64 }, free, phone, 1.5).zoom, 1.5);
  assert.equal(framed({ x: 0, y: 0, width: 3000, height: 64 }, free, phone, 1.5).zoom, 0.75);
});

test("moved by hand, the view stops where the map's edge comes to the edge of what is free", () => {
  const free = freeOf(phone, [bar, card]);
  const world = { width: 1600, height: 1600 };
  const go = (x: number, y: number, by: { x: number; y: number }, zoom = 1) =>
    movedBy({ x, y }, by, free, phone, zoom, world);
  assert.deepEqual(go(800, 800, { x: 30, y: -20 }), { x: 830, y: 780 });
  // As far as a spot in each corner may bring it.
  const farthest = (x: number, y: number) =>
    framed({ x, y, width: 0, height: 0 }, free, phone, 1, world).middle;
  assert.deepEqual(go(800, 800, { x: -5000, y: -5000 }), { x: 195, y: 332 - 54 });
  assert.deepEqual(go(800, 800, { x: 5000, y: 5000 }), { x: 1405, y: 1600 + 332 - 456 });
  assert.ok(farthest(0, 0).y >= 332 - 54 && farthest(1600, 1600).y <= 1600 + 332 - 456);
  // Nearer, the pages over it cover less of the map.
  assert.equal(go(800, 800, { x: 0, y: -5000 }, 2).y, (332 - 54) / 2);
});

test("a view that is further out already doesn't jump, and a small map stays put", () => {
  const free = freeOf(phone, [bar, card]);
  const world = { width: 1600, height: 1600 };
  const out = { x: 800, y: 1500 };
  const go = (y: number) => movedBy(out, { x: 0, y }, free, phone, 1, world).y;
  assert.equal(go(10), 1500);
  assert.equal(go(-10), 1490);
  const small = { width: 200, height: 200 };
  const middle = framed({ x: 100, y: 100, width: 0, height: 0 }, free, phone, 1, small).middle;
  assert.deepEqual(movedBy(middle, { x: 90, y: -90 }, free, phone, 1, small), middle);
});

test("a page along the left takes its part of what is free, and one across the screen doesn't", () => {
  const screen = { x: 0, y: 60, width: 1280, height: 660 };
  const panel = { x: 8, y: 72, width: 320, height: 640 };
  assert.deepEqual(rightOf(panel, screen), { x: 328, y: 60, width: 952, height: 660 });
  assert.deepEqual(rightOf({ x: 0, y: 500, width: 1280, height: 220 }, screen), screen);
  assert.deepEqual(rightOf({ x: 0, y: 0, width: 0, height: 0 }, screen), screen);
});

test("what lies under a page comes out from under it, by no more than that", () => {
  const free = freeOf(phone, [bar, card]);
  const thing = { width: 48, height: 96 };
  assert.deepEqual(outBy({ x: 100, y: 200, ...thing }, free), { x: 0, y: 0 });
  assert.deepEqual(outBy({ x: 100, y: 400, ...thing }, free), { x: 0, y: 40 });
  assert.deepEqual(outBy({ x: -10, y: 20, ...thing }, free), { x: -10, y: -34 });
  assert.deepEqual(outBy({ x: 380, y: 200, ...thing }, free), { x: 38, y: 0 });
  // Too big for it: from its beginning on.
  assert.deepEqual(outBy({ x: 40, y: 100, width: 900, height: 96 }, free), { x: 40, y: 0 });
});
