import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import { bankChoices, bankResult, type BankReader } from "../src/chat/rp-bank-game.ts";
import { SYMBOLS, WORDS, type AnchorView } from "../src/chat/rp-crown-and-anchor.ts";
import { PLAIN_SETUP, type Setup } from "../src/chat/rp-table-games.ts";
import { isComputer } from "../src/game-tables/computers.ts";
import { crownAndAnchor, MOST_BET, type AnchorState } from "../src/game-tables/crown-and-anchor.ts";
import type { TableAction } from "../src/game-tables/table-game.ts";

const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });
const act = (t: AnchorState, id: string, move: TableAction, spare = Infinity) =>
  crownAndAnchor.act(t, id, { game: t.rounds, ...move }, spare);
const view = (t: AnchorState, id: string | null) => crownAndAnchor.view(t, id) as AnchorView;
const on = (bets: Partial<Record<(typeof SYMBOLS)[number], number>>): number[] =>
  SYMBOLS.map((symbol) => bets[symbol] ?? 0);
const chips = (t: AnchorState): number[] => t.seats.map((seat) => seat.chips);
const reader: BankReader = {
  picked: on({}),
  stakes: { kind: "fun", text: null },
  rules: {},
};

function seated(ids: string[], setup: Partial<Setup> = {}): AnchorState {
  const t = crownAndAnchor.create({ ...PLAIN_SETUP, ...setup });
  for (const id of ids) crownAndAnchor.sit(t, person(id), Infinity);
  return t;
}
const house = { rules: { turns: false } };

describe("a round of crown and anchor", () => {
  it("pays each symbol by how often it shows, and takes the rest", () => {
    // Real dice, so that every way they can fall comes by; the sums are worked out again here.
    for (let round = 0; round < 200; round += 1) {
      const t = seated(["a", "b"]);
      act(t, "a", { do: "deal" });
      expect(t.bank).toBe("a");
      const bets = on({ crown: 2, heart: 1, club: 3 });
      act(t, "b", { do: "bet", bets });
      expect(t.dice).toHaveLength(3);
      const won = bets
        .map((bet, i) => {
          const hits = t.dice.filter((die) => die === i).length;
          return hits ? bet * hits : -bet;
        })
        .reduce((sum, one) => sum + one, 0);
      expect(chips(t)).toEqual([50 - won, 50 + won]);
      expect(t.seats.map((seat) => seat.won ?? 0)).toEqual([0 - won, won]);
    }
  });

  it("passes the bank on, and waits for every bet", () => {
    const t = seated(["a", "b", "c"]);
    act(t, "c", { do: "deal" });
    expect(crownAndAnchor.turn(t).waitingOn).toEqual(["b", "c"]);
    const { step } = t;
    act(t, "c", { do: "bet", bets: on({ anchor: 1 }) });
    // Nobody loses what they were putting down because somebody else was quicker.
    expect(t.step).toBe(step);
    expect(t.dice).toEqual([]);
    act(t, "b", { do: "bet", bets: on({}) });
    expect(t.dice).toHaveLength(3);
    expect(t.seats[1]!.won).toBeNull();
    act(t, "a", { do: "deal" });
    expect(t.bank).toBe("b");
  });

  it("throws nothing when nobody bets", () => {
    const t = seated(["a"], house);
    act(t, "a", { do: "deal" });
    act(t, "a", { do: "bet", bets: on({}) });
    expect([t.phase, t.dice]).toEqual(["between", []]);
    expect(bankResult(view(t, "a"), WORDS).title).toBe("Nobody bet");
  });

  it("holds bets to what the bank can pay when all three dice show it", () => {
    const t = seated(["a", "b", "c"]);
    t.seats[0]!.chips = 20;
    act(t, "a", { do: "deal" });
    expect(view(t, "b").me!.most).toBe(3);
    expect(() => act(t, "b", { do: "bet", bets: on({ crown: 4 }) })).toThrow("up to 3");
    act(t, "b", { do: "bet", bets: on({ crown: 3 }) });
    act(t, "c", { do: "bet", bets: on({ crown: 3 }) });
    expect(Math.min(...chips(t))).toBeGreaterThanOrEqual(0);
  });

  it("refuses bets that make no sense, come late or come from the bank", () => {
    const t = seated(["a", "b"]);
    act(t, "a", { do: "deal" });
    for (const bets of [
      undefined,
      [1],
      [1, 0, 0, 0, 0, -1],
      [0.5, 0, 0, 0, 0, 0],
      ["1", 0, 0, 0, 0, 0],
    ])
      expect(() => act(t, "b", { do: "bet", bets })).toThrow();
    expect(() => act(t, "b", { do: "bet", bets: on({ crown: MOST_BET + 1 }) })).toThrow();
    expect(() => act(t, "a", { do: "bet", bets: on({ crown: 1 }) })).toThrow("moved on");
    expect(() => act(t, "b", { do: "bet", bets: on({ crown: 1 }), game: 0 })).toThrow("moved on");
  });

  it("gives bets back when the bank leaves, and sits out whoever is too slow", () => {
    const t = seated(["a", "b", "c"]);
    act(t, "a", { do: "deal" });
    act(t, "b", { do: "bet", bets: on({ crown: 5 }) });
    crownAndAnchor.leave(t, "a");
    expect([t.phase, ...chips(t)]).toEqual(["between", 50, 50, 50]);
    act(t, "b", { do: "deal" });
    crownAndAnchor.timeOut(t, "c");
    expect(t.phase).toBe("between");
    expect(t.seats[2]).toMatchObject({ away: true, chips: 50 });
    expect(view(t, "b").canDeal).toBe(false);
    act(t, "c", { do: "back" });
    expect(view(t, "b").canDeal).toBe(true);
  });

  it("lets one person play against the computer's bank, where nothing is at stake", () => {
    const t = seated(["a"], house);
    act(t, "a", { do: "deal" });
    expect(view(t, "a").bank).toEqual({ id: "computer-bank", name: "The computer" });
    act(t, "a", { do: "bet", bets: on({ crown: 1 }) });
    expect(t.dice).toHaveLength(3);
    expect(view(seated(["a"]), "a").canDeal).toBe(false);
  });

  it("keeps every chip on the table through any play", () => {
    for (let game = 0; game < 30; game += 1) {
      const t = seated(["a", "b"], { computers: game % 4 });
      for (let round = 0; round < 40; round += 1) {
        const me = view(t, "a");
        if (!me.canDeal) {
          const broke = t.seats.find((seat) => !isComputer(seat.id) && seat.chips === 0);
          act(t, (broke ?? t.seats[0]!).id, { do: "buy" });
          continue;
        }
        act(t, "a", { do: "deal" });
        for (const id of crownAndAnchor.turn(t).waitingOn) {
          const bets = on({});
          bets[randomInt(6)]! += randomInt(view(t, id).me!.most + 1);
          act(t, id, { do: "bet", bets });
        }
        expect(t.phase).toBe("between");
        expect(Math.min(...chips(t))).toBeGreaterThanOrEqual(0);
        const won = t.seats.reduce((sum, seat) => sum + (seat.won ?? 0), 0);
        expect(won).toBe(0);
      }
    }
  });
});

describe("the crown and anchor screen", () => {
  it("bets what was put down, or the same as last time", () => {
    const t = seated(["a"], house);
    act(t, "a", { do: "deal" });
    const labels = (picked: number[], last?: number[]) =>
      bankChoices(view(t, "a"), { ...reader, picked }, WORDS, last).buttons.map(
        ({ label }) => label,
      );
    expect(labels(on({}))).toEqual(["Sit this one out"]);
    expect(labels([])).toEqual(["Sit this one out"]);
    expect(labels(on({}), on({ crown: 2 }))).toEqual(["Same as last time (2)", "Sit this one out"]);
    expect(labels(on({ crown: 2, club: 1 }))).toEqual(["Bet 3", "Take them back"]);
    expect(labels(on({}), on({ crown: MOST_BET + 1 }))).toEqual(["Sit this one out"]);
  });
});
