import assert from "node:assert/strict";
import { test } from "node:test";
import { type Offer, offerNow, type Turn } from "../src/client/offers.ts";

const offer = (message: string, turn: Turn = "usual", x?: number): Offer => ({
  message,
  turn,
  act() {},
  ...(x !== undefined && { at: () => ({ x, y: 0 }) }),
});
const says = (offers: Offer[], x = 0) => offerNow(offers, { x, y: 0 })?.message;

test("the nearest comes first, whichever was offered last", () => {
  const [cup, table] = [offer("cup", "usual", 10), offer("table", "usual", 60)];
  assert.equal(says([cup, table]), "cup");
  assert.equal(says([table, cup]), "cup");
  assert.equal(says([cup, table], 50), "table");
});

test("what is offered all over a shop makes way for all else in it", () => {
  const shop = offer("shop", "everywhere");
  assert.equal(says([offer("cup", "usual", 40), shop]), "cup");
  assert.equal(says([offer("seat", "last"), shop]), "seat");
  assert.equal(says([shop]), "shop");
  assert.equal(says([offer("let go", "first"), offer("cup", "usual", 0)]), "let go");
});

test("without a place the newest comes first", () => {
  const cup = offer("cup", "usual", 1);
  assert.equal(says([cup, offer("somebody knocks")]), "somebody knocks");
  assert.equal(says([offer("somebody knocks"), cup]), "cup");
  assert.equal(offerNow([offer("a"), offer("b")], undefined)?.message, "b");
  assert.equal(says([]), undefined);
});

test("an area that went away counts for nothing", () => {
  const gone: Offer = { ...offer("gone"), at: () => undefined };
  assert.equal(says([gone, offer("cup", "usual", 500)]), "cup");
});
