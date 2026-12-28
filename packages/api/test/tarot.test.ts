import { describe, expect, it } from "vitest";
import { PLAIN_SETUP } from "../src/chat/rp-table-games.ts";
import { gameKind, readSetup } from "../src/chat/rp-table-games.ts";
import { tarotChoices, tarotSize, type TarotView } from "../src/chat/rp-tarot.ts";
import { tarot, type TarotState } from "../src/game-tables/tarot.ts";
import type { TableAction } from "../src/game-tables/table-game.ts";
import { DECK } from "../src/tarot-deck.ts";

const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });
const act = (t: TarotState, id: string, move: TableAction) =>
  tarot.act(t, id, { game: t.games, step: t.step, has: t.laid.length, ...move }, Infinity);
const view = (t: TarotState, id: string | null) => tarot.view(t, id) as TarotView;

/** `a` reads for `b`. */
function seated(spread = "three", reversed = false): TarotState {
  const t = tarot.create({ ...PLAIN_SETUP, rules: { reversed } });
  tarot.sit(t, person("a"), 0);
  tarot.sit(t, person("b"), 0);
  act(t, "a", { do: "spread", spread });
  return t;
}
const names = (t: TarotState): string[] => t.laid.map(({ card }) => card);

describe("the deck", () => {
  it("has 78 cards with a picture and words for both ways up", () => {
    expect(DECK.cards).toHaveLength(78);
    expect(DECK.back).toBeTruthy();
    for (const card of DECK.cards) {
      expect(card, card.id).toMatchObject({
        name: expect.any(String) as string,
        hint: expect.any(String) as string,
        reversed: expect.any(String) as string,
        picture: `/assets/theme/tarot/${card.id}.webp`,
      });
    }
  });

  it("gives every place room of its own, but for a card that lies across another", () => {
    for (const { id, places } of DECK.spreads) {
      const upright = places.filter(({ across }) => !across).map(({ at }) => at);
      for (const [i, [x, y]] of upright.entries()) {
        for (const [u, v] of upright.slice(i + 1)) {
          expect(Math.abs(x - u) >= 1 || Math.abs(y - v) >= 1, id).toBe(true);
        }
      }
    }
  });
});

describe("a reading", () => {
  it("shows a card to everybody once it is turned, and its hint to the reader alone", () => {
    const t = seated();
    act(t, "a", { do: "lay" });
    expect(new Set(names(t)).size).toBe(3);
    for (const id of ["a", "b", null]) {
      const sent = JSON.stringify(view(t, id));
      for (const card of names(t)) {
        expect(sent).not.toContain(DECK.cards.find((one) => one.id === card)!.picture);
      }
      expect(view(t, id).cards.map(({ up }) => up)).toEqual([null, null, null]);
    }
    act(t, "a", { do: "turn", spot: 1 });
    const [mine, theirs, watching] = ["a", "b", null].map((id) => view(t, id).cards[1]!.up!);
    expect(mine!.hint).toBeTruthy();
    for (const up of [theirs, watching]) {
      expect(up!.name).toBe(mine!.name);
      expect(up).not.toHaveProperty("hint");
    }
    expect(view(t, "b").log.at(-1)!.text).toContain(mine!.name);
  });

  it("leaves the cards to the reader", () => {
    const t = seated();
    for (const move of [{ do: "lay" }, { do: "spread", spread: "one" }, { do: "gather" }]) {
      expect(() => act(t, "b", move)).toThrow("Only the reader");
      expect(() => act(t, "c", move)).toThrow("not sitting");
    }
    act(t, "b", { do: "shuffle" });
    act(t, "a", { do: "lay" });
    expect(() => act(t, "b", { do: "turn", spot: 0 })).toThrow("Only the reader");
    for (const spot of [3, -1, 0.5, "length", null]) {
      expect(() => act(t, "a", { do: "turn", spot })).toThrow("moved on");
    }
    expect(() => tarot.sit(t, person("c"), 0)).toThrow("Both seats");
  });

  it("does nothing the second time a button is pressed", () => {
    const t = seated();
    act(t, "a", { do: "lay", game: 0 });
    const cards = names(t);
    act(t, "a", { do: "lay", game: 0 });
    expect(names(t)).toEqual(cards);
    act(t, "a", { do: "turn", spot: 0 });
    const { lines } = t;
    act(t, "a", { do: "turn", spot: 0 });
    expect(t.lines).toBe(lines);
    act(t, "a", { do: "more", to: 0, has: 3 });
    act(t, "a", { do: "more", to: 0, has: 3 });
    expect(t.laid).toHaveLength(4);
  });

  it("lays down more cards, up to what fits, and never the same one twice", () => {
    for (const { id, places } of DECK.spreads) {
      const t = seated(id);
      act(t, "a", { do: "lay" });
      expect(t.laid).toHaveLength(places.length);
      const most = places.length ? places.length + 5 : 10;
      expect(view(t, "a").more).toBe(most - places.length);
      expect(view(t, "b").more).toBe(0);
      for (let i = places.length; i < most; i += 1) act(t, "a", { do: "more", to: null });
      expect(() => act(t, "a", { do: "more", to: null })).toThrow("as many cards");
      expect(new Set(names(t)).size).toBe(most);
    }
  });

  it("says which card another one goes with", () => {
    const t = seated();
    act(t, "a", { do: "lay" });
    expect(() => act(t, "a", { do: "more", to: 0 })).toThrow("moved on");
    act(t, "a", { do: "turn", spot: 0 });
    act(t, "a", { do: "more", to: 0 });
    act(t, "a", { do: "turn", spot: 3 });
    act(t, "a", { do: "more", to: 3 });
    expect(
      view(t, "a")
        .cards.slice(3)
        .map(({ place }) => place),
    ).toEqual(['With "Past"', 'With "Past"']);
  });

  it("turns cards upside down only where the table has that", () => {
    const seen = { on: new Set<boolean>(), off: new Set<boolean>() };
    for (let i = 0; i < 40; i += 1) {
      for (const way of ["on", "off"] as const) {
        const t = seated("three", way === "on");
        act(t, "a", { do: "lay" });
        for (const { isReversed } of t.laid) seen[way].add(isReversed);
      }
    }
    expect([seen.on.size, [...seen.off]]).toEqual([2, [false]]);
  });

  it("goes on when the reader leaves and the other one takes the cards", () => {
    const t = seated();
    act(t, "a", { do: "lay" });
    expect(() => act(t, "b", { do: "seats" })).toThrow("Finish this reading");
    act(t, "a", { do: "turn", spot: 0 });
    tarot.leave(t, "a");
    const cards = names(t);
    expect(tarotChoices(view(t, "b")).buttons.map(({ id }) => id)).toEqual(["seats"]);
    act(t, "b", { do: "seats" });
    expect(view(t, "b")).toMatchObject({ me: { isReader: true } });
    expect(view(t, "b").cards[0]!.up!.hint).toBeTruthy();
    tarot.sit(t, person("a"), 0);
    expect(t).toMatchObject({ reader: "b", asker: "a" });
    expect(names(t)).toEqual(cards);
    tarot.leave(t, "a");
    tarot.leave(t, "b");
    expect(t.laid).toEqual([]);
    expect(tarot.totals(t).every(({ left, balance }) => left && balance === 0)).toBe(true);
  });

  it("is never for anything, and never against the computer", () => {
    const kind = gameKind("tarot")!;
    expect(readSetup(kind, "fun", {})).toMatchObject({ rules: { reversed: false } });
    expect(readSetup(kind, "own", {})).toBeNull();
    expect(readSetup(kind, "currency", { each: 2 })).toBeNull();
    expect(readSetup(kind, "fun", { computers: 1 })).toBeNull();
  });
});

describe("cards that staff set", () => {
  const card = (id: string, isReversed = false) => ({ card: id, isReversed });

  it("come up where they were set, once, and only staff can tell", () => {
    for (let i = 0; i < 20; i += 1) {
      const t = seated("three", true);
      tarot.stack!(t, "Host", [null, card("tower", true), card("sun")]);
      const seen = JSON.stringify([view(t, "a"), view(t, "b"), view(t, null)]);
      expect(seen).not.toMatch(/tower|staff|Host/iu);
      act(t, "a", { do: "lay" });
      expect(t.laid.slice(1)).toMatchObject([card("tower", true), card("sun")]);
      expect(["tower", "sun"]).not.toContain(names(t)[0]);
      act(t, "a", { do: "gather" });
      expect(t.set).toEqual([]);
    }
  });

  it("are written down where staff look back", () => {
    const t = seated();
    tarot.stack!(t, "Host", [card("tower")]);
    const [round] = tarot.rounds([{ at: new Date(0), state: t }]);
    expect(round!.lines.at(-1)).toMatchObject({
      who: "Host",
      text: "(staff) sets the next cards. Past: The Tower.",
    });
  });

  it("stay when the reader picks another way to lay them, and work card by card", () => {
    const t = seated("three");
    tarot.stack!(t, "Host", [card("tower"), null, card("sun")]);
    act(t, "a", { do: "spread", spread: "free" });
    act(t, "a", { do: "lay" });
    for (let i = 0; i < 10; i += 1) act(t, "a", { do: "more", to: null });
    expect([names(t)[0], names(t)[2]]).toEqual(["tower", "sun"]);
    expect(names(t).filter((id) => id === "sun")).toHaveLength(1);
  });

  it("have to be in the deck, once each, and set before the cards are out", () => {
    const t = seated();
    const set = (cards: unknown) => () => tarot.stack!(t, "Host", cards);
    expect(set([card("tower"), card("tower")])).toThrow("only once");
    expect(set([card("mill")])).toThrow("no such card");
    expect(set([{}])).toThrow("no such card");
    expect(set([null, null, null, null])).toThrow("moved on");
    expect(set("tower")).toThrow("moved on");
    expect(set([card("tower", true)])).not.toThrow();
    // Not where cards never come upside down.
    expect(t.set[0]).toEqual(card("tower"));
    set([])();
    expect(t.set).toEqual([]);
    act(t, "a", { do: "lay" });
    expect(set([card("sun")])).toThrow("on the table already");
  });
});

describe("what the reader is offered", () => {
  it("turns the next card, then more cards or the end", () => {
    const t = seated("one");
    const ids = (id: string | null, open: number | null = null) =>
      tarotChoices(view(t, id), open).buttons.map((one) => one.id);
    expect(ids("a")).toEqual(["lay", "shuffle", "seats"]);
    expect(ids("b")).toEqual(["shuffle"]);
    expect(ids(null)).toEqual([]);
    act(t, "a", { do: "lay" });
    expect(ids("a")).toEqual(["turn", "more", "gather"]);
    expect(ids("b")).toEqual([]);
    act(t, "a", { do: "turn", spot: 0 });
    expect(ids("a", 0)).toEqual(["more", "gather"]);
    const more = tarotChoices(view(t, "a"), 0).buttons[0]!;
    expect(more).toMatchObject({ label: "One more for this card", move: { to: 0 } });
  });

  it("knows how large the table is", () => {
    const t = seated("celtic-cross");
    act(t, "a", { do: "lay" });
    expect(tarotSize(view(t, null).cards)).toEqual({ across: 4, down: 4 });
    expect(tarotSize([])).toEqual({ across: 1, down: 1 });
  });
});
