import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readTheme } from "../src/index.ts";

const MANYTOWNS = fileURLToPath(new URL("../manytowns", import.meta.url));

/** The deck of a game with this deck.json and these pictures. */
function deck(json?: object, pictures: string[] = []) {
  const game = mkdtempSync(join(tmpdir(), "look-"));
  writeFileSync(join(game, "theme.json"), "{}");
  mkdirSync(join(game, "tarot"));
  if (json) writeFileSync(join(game, "tarot", "deck.json"), JSON.stringify(json));
  for (const file of pictures) writeFileSync(join(game, "tarot", file), "x");
  return readTheme(MANYTOWNS, game).tarot;
}
const mill = (n: number) => ({ id: `mill-${n}`, name: `Mill ${n}` });
const mills = (n: number) => Array.from({ length: n }, (_, i) => mill(i));
const one = [{ id: "one", name: "One", places: [{ name: "Here", at: [0, 0] }] }];

test("a look without a deck has ours", () => {
  const ours = readTheme(MANYTOWNS).tarot;
  assert.equal(ours.cards.length, 78);
  assert.deepEqual(deck(), ours);
});

test("a look can change some cards, and keeps the pictures that still fit", () => {
  const { cards, back } = deck(
    { changes: { emperor: { name: "The Miller" }, sun: { hint: "a dry summer" } } },
    ["card-back.png", "moon.webp"],
  );
  const card = (id: string) => cards.find((one) => one.id === id)!;
  assert.equal(back, "tarot/card-back.png");
  assert.equal(card("moon").picture, "tarot/moon.webp");
  // The name is on our picture, so the picture goes.
  assert.deepEqual([card("emperor").name, card("emperor").picture], ["The Miller", undefined]);
  assert.deepEqual([card("sun").hint, card("sun").picture], ["a dry summer", "tarot/sun.webp"]);
});

test("a look can bring a whole deck, with nothing of ours in it", () => {
  const cards = [...mills(11), { id: "sun", name: "A sun of their own" }];
  const { cards: found, back, spreads } = deck({ cards, spreads: one }, ["mill-3.webp"]);
  assert.equal(found.length, 12);
  assert.equal(back, undefined);
  assert.equal(found[3]!.picture, "tarot/mill-3.webp");
  assert.equal(found[11]!.picture, undefined);
  assert.deepEqual(spreads, one);
  assert.ok(deck({ cards: mills(10) }).spreads.length > 1);
});

test("a mistake in a deck stops the server, and says what it is", () => {
  for (const [json, about] of [
    [[], /not a deck/u],
    [{ card: [] }, /"card"/u],
    [{ cards: mills(9) }, /10 to 100/u],
    [{ cards: mills(101) }, /10 to 100/u],
    [{ cards: [...mills(10), mill(1)] }, /two cards called "mill-1"/u],
    [{ cards: [...mills(10), { id: "Old Mill", name: "x" }] }, /small letters/u],
    [{ cards: [...mills(10), { id: "old-mill" }] }, /needs a name/u],
    [{ cards: [...mills(10), { ...mill(11), picture: "x.png" }] }, /"picture"/u],
    [{ cards: mills(10), changes: {} }, /not both/u],
    [{ changes: { mill: { name: "x" } } }, /no card called "mill"/u],
    [{ changes: { sun: { name: "" } } }, /name of "sun"/u],
    [{ spreads: [] }, /spreads/u],
    [{ spreads: [...one, ...one] }, /two spreads/u],
    [{ spreads: [{ ...one[0], places: [{ name: "x", at: [7, 0] }] }] }, /0 to 6/u],
    [{ spreads: [{ ...one[0], places: Array(11).fill(one[0]!.places[0]) }] }, /up to 10/u],
    [{ isPixelArt: 1 }, /isPixelArt/u],
  ] as const) {
    assert.throws(() => deck(json), about, JSON.stringify(json).slice(0, 80));
  }
  assert.throws(() => deck({}, ["emporer.png"]), /emporer/u);
  assert.throws(() => deck({}, ["sun.png", "sun.webp"]), /two pictures/u);
});
