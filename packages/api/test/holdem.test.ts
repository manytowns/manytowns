import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import { choices, type PokerView } from "../src/chat/rp-game-table.ts";
import { PLAIN_SETUP, type Setup } from "../src/chat/rp-table-games.ts";
import { isComputer } from "../src/game-tables/computers.ts";
import {
  compareScores,
  describeHand,
  holdem,
  scoreBest,
  scoreHand,
  type PokerState,
} from "../src/game-tables/draw-poker.ts";
import type { TableAction } from "../src/game-tables/table-game.ts";

const hand = (cards: string): string[] => cards.split(" ");
const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });
const act = (t: PokerState, id: string, move: TableAction) =>
  holdem.act(t, id, { step: t.step, ...move }, Infinity);
const seat = (t: PokerState, id: string) => t.seats.find((one) => one.id === id)!;
const turn = (t: PokerState) => holdem.turn(t).waitingOn[0]!;
const view = (t: PokerState, id: string | null) => holdem.view(t, id) as PokerView;
const chips = (t: PokerState) => t.seats.map((one) => one.chips);
function seated(ids: string[], setup: Partial<Setup> = {}): PokerState {
  const t = holdem.create({ ...PLAIN_SETUP, ...setup });
  for (const id of ids) holdem.sit(t, person(id), Infinity);
  return t;
}
const check = (t: PokerState) => act(t, turn(t), { do: "bet", raise: 0 });

describe("the best five of seven cards", () => {
  it("uses the hand, the table or both", () => {
    expect(describeHand(hand("As Ad Kh Kc 2s 2d 9c"))).toBe("two pairs, aces and kings");
    expect(describeHand(hand("2s 3d Th Jh Qh Kh Ah"))).toBe("a straight flush");
    expect(describeHand(hand("As 2d 3h 4c 5s Kd Kc"))).toBe("a straight to the five");
    expect(describeHand(hand("As Kd"))).toBe("ace high");
    expect(describeHand(hand("9s 9d"))).toBe("a pair of nines");
  });

  it("is never worse than any five of them", () => {
    const cards = hand("As Ad Kh Kc 2s 2d 9c");
    for (let i = 0; i < 200; i += 1) {
      const five = cards.toSorted(() => randomInt(3) - 1).slice(0, 5);
      expect(compareScores(scoreBest(cards), scoreHand(five))).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("a hand of Texas hold'em", () => {
  it("has two people put in the first chips, and opens the table in three steps", () => {
    const t = seated(["a", "b", "c", "d"]);
    act(t, "a", { do: "deal" });
    expect(t.seats[t.dealer]!.id).toBe("a");
    expect(chips(t).toSorted()).toEqual([48, 49, 50, 50]);
    expect([seat(t, "b").total, seat(t, "c").total]).toEqual([1, 2]);
    expect(turn(t)).toBe("d");
    expect(
      view(t, "a").seats.map(({ cards }) => (Array.isArray(cards) ? cards.length : cards)),
    ).toEqual([2, 2, 2, 2]);
    for (const who of ["d", "a", "b"]) {
      expect(turn(t)).toBe(who);
      check(t);
    }
    // Whoever put in 2 has matched it, but can still raise.
    expect([t.phase, turn(t)]).toEqual(["bet1", "c"]);
    check(t);
    expect([t.phase, t.board!.length, turn(t)]).toEqual(["flop", 3, "b"]);
    for (let i = 0; i < 4; i += 1) check(t);
    expect([t.phase, t.board!.length]).toEqual(["turn", 4]);
    for (let i = 0; i < 4; i += 1) check(t);
    expect([t.phase, t.board!.length]).toEqual(["river", 5]);
    for (let i = 0; i < 4; i += 1) check(t);
    expect(t.phase).toBe("between");
    expect(Object.values(t.won).reduce((sum, won) => sum + won, 0)).toBe(8);
    expect(view(t, "a").board).toHaveLength(5);
  });

  it("starts with the dealer when only two play", () => {
    const t = seated(["a", "b"]);
    act(t, "a", { do: "deal" });
    const dealer = t.seats[t.dealer]!;
    expect([dealer.total, turn(t)]).toEqual([1, dealer.id]);
    check(t);
    check(t);
    expect([t.phase, turn(t) === dealer.id]).toEqual(["flop", false]);
  });

  it("shares the pot when the best hand lies on the table", () => {
    const t = seated(["a", "b"]);
    act(t, "a", { do: "deal" });
    check(t);
    check(t);
    while (t.phase !== "river") check(t);
    t.board = hand("Th Jh Qh Kh Ah");
    check(t);
    check(t);
    expect(chips(t)).toEqual([50, 50]);
  });

  it("opens the rest of the table when nobody can bet any more", () => {
    const t = seated(["a", "b"]);
    act(t, "a", { do: "deal" });
    act(t, turn(t), { do: "bet", raise: 100 });
    check(t);
    expect([t.phase, t.board!.length]).toEqual(["between", 5]);
    expect(t.shown).toBe(true);
  });

  it("never sends anybody the others' cards or the ones to come", () => {
    const t = seated(["a", "b", "c"]);
    act(t, "a", { do: "deal" });
    for (const id of ["a", null]) {
      const sent = JSON.stringify(view(t, id));
      for (const card of [...t.deck, ...seat(t, "b").hand, ...seat(t, "c").hand]) {
        expect(sent).not.toContain(`"${card}"`);
      }
    }
  });

  it("shows staff what everybody held, with the cards on the table", () => {
    const t = seated(["a", "b"]);
    act(t, "a", { do: "deal" });
    act(t, turn(t), { do: "bet", raise: 100 });
    check(t);
    const [hand1] = holdem.rounds([{ at: new Date(), state: t }]);
    expect(hand1!.held.map(({ name, cards }) => [name, cards.length])).toEqual([
      ["On the table", 5],
      ["A", 2],
      ["B", 2],
    ]);
  });

  it("has no draw", () => {
    const t = seated(["a", "b"]);
    act(t, "a", { do: "deal" });
    expect(() => act(t, turn(t), { do: "draw", cards: [0] })).toThrow();
    expect(holdem.bend).toBeUndefined();
    const labels = choices(view(t, turn(t)), [], { kind: "fun", text: null }).buttons.map(
      ({ label }) => label,
    );
    expect(labels).toEqual(["Fold", "Call 1", "Raise 2", "Raise 5", "Raise 10", "All in (49)"]);
  });

  it("keeps every chip and card straight through random play", () => {
    for (let game = 0; game < 60; game += 1) {
      const ids = ["a", "b", "c", "d"].slice(0, 2 + randomInt(3));
      const t = seated(ids);
      let bought = ids.length * 50;
      for (let step = 0; step < 150; step += 1) {
        const id = ids[randomInt(ids.length)]!;
        const luck = randomInt(14);
        if (t.phase === "between") {
          if (seat(t, id).left) holdem.sit(t, person(id), Infinity);
          else if (seat(t, id).chips === 0) {
            act(t, id, { do: "buy" });
            bought += 50;
          } else if (view(t, id).canDeal) act(t, id, { do: "deal" });
          else act(t, id, { do: "back" });
        } else {
          const cards = [...t.deck, ...t.board!, ...t.seats.flatMap((one) => one.hand)];
          expect(new Set(cards).size).toBe(52);
          const now = turn(t);
          if (luck === 0 && !seat(t, id).left) holdem.leave(t, id);
          else if (luck === 1) holdem.timeOut(t, now);
          else if (luck < 4) act(t, now, { do: "fold" });
          else act(t, now, { do: "bet", raise: luck > 10 ? randomInt(60) : 0 });
        }
        const out = t.phase === "between" ? 0 : t.seats.reduce((sum, one) => sum + one.total, 0);
        expect(chips(t).reduce((sum, one) => sum + one, out)).toBe(bought);
        expect(Math.min(...chips(t))).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it.each([true, false])("is played by the computer (hard: %s)", (hard) => {
    const t = seated(["a"], { computers: 3, hard });
    const phases = new Set<string>();
    let slowest = 0;
    for (let hands = 0; hands < 12; hands += 1) {
      if (seat(t, "a").chips === 0) act(t, "a", { do: "buy" });
      act(t, "a", { do: "deal" });
      for (let step = 0; t.phase !== "between" && step < 200; step += 1) {
        phases.add(t.phase);
        if (!isComputer(turn(t))) check(t);
        else {
          const start = performance.now();
          holdem.timeOut(t, turn(t));
          slowest = Math.max(slowest, performance.now() - start);
        }
      }
      expect(t.phase).toBe("between");
    }
    expect(phases).toContain("river");
    expect(slowest).toBeLessThan(400);
  });
});
