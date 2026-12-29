/** Decks of cards that a game brings, for whoever starts a table to pick from. */
import { afterEach, describe, expect, it } from "vitest";
import { cardName } from "../src/chat/rp-playing-cards.ts";
import { GAMES, gameKind, readSetup } from "../src/chat/rp-table-games.ts";
import {
  decksToPick,
  inDeck,
  named,
  pictureOf,
  PLAIN_LOOK,
  setTableLook,
  useDeck,
  type TableLook,
} from "../src/chat/rp-table-look.ts";
import { setupOf, whatToSend, type Chosen } from "../src/chat/rp-table-start.ts";

const LOOK: TableLook = {
  ...PLAIN_LOOK,
  pictures: { "card-back": "/own.png", "card-king": "/king.png", "die-1": "/die.png" },
  names: { spades: "swords", crown: "dragon" },
  decks: {
    roses: {
      title: "Roses",
      pictures: { "card-back": "/roses.png" },
      names: { hearts: "roses" },
      isPixelArt: false,
    },
    plain: { title: "Plain", pictures: {}, names: {}, isPixelArt: false },
  },
};

describe("decks of cards", () => {
  afterEach(() => setTableLook(PLAIN_LOOK));

  it("takes cards and suits from the deck, and the rest from the look", () => {
    setTableLook(LOOK);
    expect([pictureOf("card-back"), cardName("Ks")]).toEqual(["/own.png", "king of swords"]);
    inDeck("roses", () => {
      expect(pictureOf("card-back")).toBe("/roses.png");
      // A deck is whole in itself: a king of another deck would stick out.
      expect(pictureOf("card-king-hearts", "card-king")).toBeUndefined();
      expect([cardName("Kh"), cardName("Ks")]).toEqual(["king of roses", "king of spades"]);
      expect([pictureOf("die-1"), named("crown")]).toEqual(["/die.png", "dragon"]);
    });
    expect(inDeck("plain", () => pictureOf("card-back"))).toBeUndefined();
    expect(cardName("Kh")).toBe("king of hearts");
  });

  it("goes on with the usual cards when a deck is gone", () => {
    setTableLook(LOOK);
    for (const gone of ["lilies", "constructor", undefined]) {
      useDeck("roses");
      useDeck(gone);
      expect(pictureOf("card-back"), gone).toBe("/own.png");
    }
  });

  it("asks only where there is something to pick", () => {
    setTableLook({ ...LOOK, decks: {} });
    expect(decksToPick()).toEqual([]);
    setTableLook(LOOK);
    expect(decksToPick().map(({ title }) => title)).toEqual(["The usual", "Roses", "Plain"]);
    setTableLook({ ...PLAIN_LOOK, decks: { roses: LOOK.decks.roses! } });
    expect(decksToPick().map(({ title }) => title)).toEqual(["Plain", "Roses"]);
  });

  it("lets a game of cards start with a deck the game has, and nothing else", () => {
    setTableLook(LOOK);
    const cards = GAMES.filter(({ usesCards }) => usesCards).map(({ id }) => id);
    expect(cards.toSorted()).toEqual(["draw-poker", "hearts-game", "holdem", "twenty-one"]);
    const holdem = gameKind("holdem")!;
    expect(readSetup(holdem, "fun", { deck: "roses" })!.deck).toBe("roses");
    expect(readSetup(holdem, "fun", {})).not.toHaveProperty("deck");
    for (const deck of ["lilies", "constructor", "", 1, null]) {
      expect(readSetup(holdem, "fun", { deck }), String(deck)).toBeNull();
    }
    expect(readSetup(gameKind("chess")!, "fun", { deck: "roses" })).toBeNull();
  });

  it("keeps the deck from one game of cards to the next, and off the others", () => {
    const chosen: Chosen = { game: "holdem", worth: "fun", setups: {}, deck: "roses" };
    const sent = () => (whatToSend(chosen, "", "") as { setup: object }).setup;
    expect(sent()).toMatchObject({ deck: "roses" });
    chosen.game = "chess";
    expect(sent()).not.toHaveProperty("deck");
    chosen.game = "twenty-one";
    expect(sent()).toMatchObject({ deck: "roses" });
    expect(setupOf(chosen, "twenty-one")).not.toHaveProperty("deck");
  });
});
