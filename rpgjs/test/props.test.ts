import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fitsIn,
  homesOf,
  inHome,
  nudged,
  pressedProp,
  onTop,
  spotFor,
  standsIn,
  topUnder,
} from "../src/world/props.ts";

test("solid props fill whole squares, others stand a quarter of one apart", () => {
  const size = { width: 64, height: 32 };
  assert.deepEqual(spotFor({ x: 100, y: 90 }, size, true), { x: 64, y: 64 });
  assert.deepEqual(spotFor({ x: 100, y: 90 }, size, false), { x: 72, y: 72 });
});

test("what would start outside a home starts inside it, on its squares", () => {
  const home = { x: 64, y: 64, width: 96, height: 128 };
  assert.deepEqual(inHome(home, { x: 150, y: 170, width: 32, height: 48 }, false), {
    x: 128,
    y: 144,
  });
  assert.deepEqual(inHome(home, { x: 0, y: 300, width: 64, height: 40 }, true), { x: 64, y: 128 });
  assert.deepEqual(inHome(home, { x: 70, y: 70, width: 200, height: 40 }, true), { x: 64, y: 70 });
});

test("an arrow moves a solid thing by a square, and others by a quarter of one", () => {
  const at = { x: 64, y: 70 };
  assert.deepEqual(nudged(at, { x: 1, y: 0 }, true), { x: 96, y: 70 });
  assert.deepEqual(nudged(at, { x: 0, y: -1 }, false), { x: 64, y: 62 });
});

test("a press takes what is in front, and pressed again what is behind it", () => {
  const box = (id: string, y: number, height: number) => ({
    id,
    x: 0,
    y,
    width: 32,
    height,
    depth: y + height,
  });
  const placed = [box("rug", 0, 40), box("table", 10, 60), box("far", 200, 10)];
  const at = { x: 5, y: 20 };
  assert.equal(pressedProp(placed, at)?.id, "table");
  assert.equal(pressedProp(placed, at, "table")?.id, "rug");
  assert.equal(pressedProp(placed, at, "rug")?.id, "table");
  assert.equal(pressedProp(placed, { x: 5, y: 100 }), undefined);
});

test("a home is the plot with the player's own name on it", () => {
  const plot = (id: string, ownerId: string | null) => ({
    id,
    name: id,
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    properties: [{ type: "personalAreaPropertyData", ownerId }],
  });
  const areas = [plot("mine", "me"), plot("theirs", "you"), plot("free", null)] as any;
  assert.deepEqual(homesOf({ areas }, "me"), [areas[0]]);
});

test("a small thing stands on the table its foot is over, not on a chair or the floor", () => {
  const prop = (prefab: string, x: number, y: number, height = 32) => ({
    prefab,
    x,
    y,
    width: 32,
    height,
  });
  const [table, chair, far] = [
    prop("mt:authored-revised-seats-lights:CARD_TABLE_DARK", 0, 0, 64),
    prop("mt:authored-revised-seats-lights:PLANK_CHAIR_S", 64, 0),
    prop("mt:containers:CRATE_DARKOAK_B", 200, 0),
  ];
  const candle = (x: number, y: number) =>
    prop("mt:authored-revised-seats-lights:TABLE_CANDLE_LIT_A", x, y);
  const placed = [table, chair, far] as const;
  assert.equal(topUnder(candle(0, 8), placed), table);
  assert.equal(topUnder(candle(200, 0), placed), far);
  assert.equal(topUnder(candle(64, 0), placed), undefined);
  // Held by its middle over the legs, with its foot in front of them.
  assert.equal(topUnder(candle(0, 40), placed), table);
  assert.equal(topUnder(candle(0, 60), placed), undefined);
  // Let go over its legs, it goes up onto the top. Off the table it stays where it is.
  assert.deepEqual(onTop(candle(0, 32), placed), { x: 0, y: 4 });
  assert.deepEqual(onTop(candle(0, -8), placed), { x: 0, y: -8 });
  assert.deepEqual(onTop(candle(64, 32), placed), { x: 64, y: 32 });
  // Let go at its very edge, it stands in from it.
  const width = table.width;
  assert.equal(onTop(candle(width - 16, 20), placed).x, width - 12 - 16);
  assert.equal(onTop(candle(-16, 20), placed).x, 12 - 16);
  // A lamp made for a table is no table.
  assert.equal(topUnder(table, [candle(0, 32)]), undefined);
});

test("tall things stand against the back wall, and flat ones stay on the floor", () => {
  const home = { x: 0, y: 128, width: 320, height: 224 };
  const at = (y: number, height: number) => ({ x: 0, y, width: 32, height });
  const solid = (rows: number) => ({
    collisionGrid: Array.from({ length: rows }, (_, row) => [row === rows - 1 ? 1 : 0]),
  });
  const fits = (prefab: string, y: number, height: number, isSolid = true) =>
    fitsIn(home, at(y, height), prefab, (isSolid ? solid(height / 32) : {}) as never);
  assert.ok(fits("mt:reviewed-interior:WOOD_BOOKSHELF", 96, 64));
  assert.ok(!fits("mt:reviewed-interior:WOOD_BOOKSHELF", 64, 64));
  assert.ok(!fits("mt:reviewed-interior:WOOD_BOOKSHELF", 320, 64));
  const bed = "mt:authored-domestic-furnishings:BED_SINGLE_BROWN_VERTICAL";
  assert.ok(fits(bed, 96, 96) && !fits(bed, 64, 96));
  assert.ok(!fits("mt:authored-domestic-furnishings:RUG_VINE_RUST", 96, 64, false));
  // A candle on a table that stands there.
  assert.ok(fits("mt:authored-revised-seats-lights:TABLE_CANDLE_LIT_A", 100, 32, false));
  assert.ok(standsIn(home, at(96, 64)));
  assert.ok(!standsIn(home, at(64, 64)));
});
