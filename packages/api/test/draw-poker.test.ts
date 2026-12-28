import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PokerView } from "../src/chat/rp-game-table.ts";
import {
  compareScores,
  describeHand,
  drawPoker,
  scoreHand,
  shuffledDeck,
  type PokerState,
} from "../src/game-tables/draw-poker.ts";
import { settleUp } from "../src/game-tables/live-tables.ts";
import { TableError } from "../src/game-tables/table-game.ts";

const hand = (cards: string): string[] => cards.split(" ");
const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });

function seated(...ids: string[]): PokerState {
  const table = drawPoker.create();
  for (const id of ids) drawPoker.sit(table, person(id), Infinity);
  return table;
}
const act = (t: PokerState, id: string, move: Record<string, unknown> & { do: string }) =>
  drawPoker.act(t, id, { step: t.step, ...move }, Infinity);
const seat = (t: PokerState, id: string) => t.seats.find((one) => one.id === id)!;
const turn = (t: PokerState) => drawPoker.turn(t).waitingOn[0]!;
const chipsInPlay = (t: PokerState) =>
  t.seats.reduce((sum, { chips, total }) => sum + chips + (t.phase === "between" ? 0 : total), 0);
/** Everybody checks or calls and keeps their cards until the hand is over. */
function playOut(t: PokerState): void {
  while (t.phase !== "between") {
    act(t, turn(t), t.phase === "draw" ? { do: "draw", cards: [] } : { do: "bet", raise: 0 });
  }
}

describe("poker hands", () => {
  it("ranks every kind of hand, and an ace low in a straight", () => {
    const inOrder = [
      "As Kd 9h 7c 2s",
      "2s 2d 9h 7c 4s",
      "As Ad 9h 7c 2s",
      "3s 3d 2h 2c As",
      "2s 2d 2h 7c 4s",
      "As 2d 3h 4c 5s",
      "2s 3d 4h 5c 6s",
      "2s 4s 6s 8s Ts",
      "2s 2d 2h 3c 3s",
      "2s 2d 2h 2c 3s",
      "As 2s 3s 4s 5s",
      "Ts Js Qs Ks As",
    ].map((cards) => scoreHand(hand(cards)));
    for (let i = 1; i < inOrder.length; i += 1) {
      expect(compareScores(inOrder[i]!, inOrder[i - 1]!)).toBeGreaterThan(0);
    }
  });

  it("goes by the next cards when the pairs match, and shares when all do", () => {
    const pair = scoreHand(hand("9s 9d Ah 5c 2s"));
    expect(compareScores(pair, scoreHand(hand("9h 9c Kh Qc Js")))).toBeGreaterThan(0);
    expect(compareScores(pair, scoreHand(hand("9h 9c Ad 5s 2d")))).toBe(0);
  });

  it("names them in words", () => {
    expect(describeHand(hand("6s 6d 9h 7c 2s"))).toBe("a pair of sixes");
    expect(describeHand(hand("Ks Kd Kh 2c 2s"))).toBe("a full house, kings over twos");
    expect(describeHand(hand("As 2d 3h 4c 5s"))).toBe("a straight to the five");
    expect(describeHand(hand("As Kd 3h 4c 5s"))).toBe("ace high");
  });

  it("deals from a full deck", () => {
    expect(new Set(shuffledDeck()).size).toBe(52);
  });
});

describe("a hand of five-card draw", () => {
  it("takes an ante, then bets, draws and bets again, in turn from the dealer's left", () => {
    const t = seated("a", "b", "c");
    act(t, "a", { do: "deal" });
    expect([t.phase, turn(t)]).toEqual(["bet1", "b"]);
    expect(t.seats.map(({ chips }) => chips)).toEqual([19, 19, 19]);
    act(t, "b", { do: "bet", raise: 0 });
    act(t, "c", { do: "bet", raise: 3 });
    act(t, "a", { do: "fold" });
    // The raise comes back round to whoever had checked.
    expect(turn(t)).toBe("b");
    act(t, "b", { do: "bet", raise: 0 });
    expect([t.phase, turn(t)]).toEqual(["draw", "b"]);
    const before = [...seat(t, "b").hand];
    act(t, "b", { do: "draw", cards: [0, 4] });
    expect(seat(t, "b").hand.slice(1, 4)).toEqual(before.slice(1, 4));
    expect(seat(t, "b").hand[0]).not.toBe(before[0]);
    act(t, "c", { do: "draw", cards: [] });
    expect(t.phase).toBe("bet2");
    seat(t, "b").hand = hand("As Ad 9h 7c 2s");
    seat(t, "c").hand = hand("Ks Kd 9s 7d 2d");
    playOut(t);
    expect(t.won).toEqual({ b: 9 });
    expect(t.seats.map(({ chips }) => chips)).toEqual([19, 25, 16]);
    act(t, "c", { do: "deal" });
    expect(t.seats[t.dealer]!.id).toBe("b");
  });

  it("gives the pot to the last one in without showing their cards", () => {
    const t = seated("a", "b");
    act(t, "a", { do: "deal" });
    act(t, "b", { do: "fold" });
    expect(t.won).toEqual({ a: 2 });
    const view = drawPoker.view(t, "b") as PokerView;
    expect(view.seats.find(({ id }) => id === "a")!.cards).toBe(5);
    expect(JSON.stringify(view)).not.toContain(seat(t, "a").hand[0]);
  });

  it("never lets somebody win more from another player than they put in", () => {
    const t = seated("a", "b", "c");
    seat(t, "b").chips = 5;
    act(t, "a", { do: "deal" });
    act(t, "b", { do: "bet", raise: 99 });
    act(t, "c", { do: "bet", raise: 6 });
    act(t, "a", { do: "bet", raise: 0 });
    seat(t, "b").hand = hand("As Ad Ah 7c 2s");
    seat(t, "c").hand = hand("Ks Kd 9s 7d 2d");
    seat(t, "a").hand = hand("Qs Qd 9h 8d 3d");
    playOut(t);
    // Five from each of the three, and the six more that only two of them put in.
    expect(t.won).toEqual({ b: 15, c: 12 });
  });

  it("shares a pot, the odd chip going left of the dealer", () => {
    const t = seated("a", "b", "c");
    act(t, "a", { do: "deal" });
    act(t, "b", { do: "bet", raise: 0 });
    act(t, "c", { do: "bet", raise: 0 });
    act(t, "a", { do: "bet", raise: 0 });
    seat(t, "a").hand = hand("As Ad 9h 7c 2s");
    seat(t, "b").hand = hand("3s 4d 9s 7d 2d");
    seat(t, "c").hand = hand("Ah Ac 9c 7s 2h");
    playOut(t);
    expect(t.won).toEqual({ c: 2, a: 1 });
  });

  it("refuses moves that aren't theirs, are too late or make no sense", () => {
    const t = seated("a", "b");
    expect(() => act(t, "z", { do: "deal" })).toThrow(TableError);
    act(t, "a", { do: "deal" });
    expect(() => act(t, "a", { do: "bet", raise: 0 })).toThrow("moved on");
    expect(() => act(t, "b", { do: "bet", raise: 0, step: t.step - 1 })).toThrow("moved on");
    expect(() => act(t, "b", { do: "draw", cards: [] })).toThrow("time to bet");
    for (const raise of [-1, 1.5, "3", null, NaN]) {
      expect(() => act(t, "b", { do: "bet", raise })).toThrow("whole number");
    }
    act(t, "b", { do: "bet", raise: 0 });
    act(t, "a", { do: "bet", raise: 0 });
    for (const cards of [[0, 0], [5], [-1], ["0"], [0, 1, 2, 3]]) {
      expect(() => act(t, "b", { do: "draw", cards })).toThrow(TableError);
    }
    expect(() => act(t, "b", { do: "deal" })).toThrow("hand going on");
    expect(() => act(t, "b", { do: "buy" })).toThrow("still have chips");
  });
});

describe("coming and going", () => {
  it("folds somebody who leaves, and gives them their chips back when they return", () => {
    const t = seated("a", "b", "c");
    act(t, "a", { do: "deal" });
    drawPoker.leave(t, "b");
    expect(turn(t)).toBe("c");
    act(t, "c", { do: "bet", raise: 0 });
    drawPoker.leave(t, "c");
    expect(t.won).toEqual({ a: 3 });
    drawPoker.sit(t, person("b"), 0);
    expect(seat(t, "b")).toMatchObject({ chips: 19, bought: 20, left: false });
  });

  it("passes the turns of somebody who ran out of time until they are back", () => {
    const t = seated("a", "b", "c");
    act(t, "a", { do: "deal" });
    drawPoker.timeOut(t, "b");
    act(t, "c", { do: "bet", raise: 0 });
    act(t, "a", { do: "bet", raise: 0 });
    // The draw starts with b, who isn't there.
    expect([t.phase, turn(t)]).toEqual(["draw", "c"]);
    playOut(t);
    act(t, "a", { do: "deal" });
    expect(seat(t, "b").in).toBe(false);
    drawPoker.act(t, "b", { do: "back" }, 0);
    playOut(t);
    act(t, "a", { do: "deal" });
    expect(seat(t, "b").in).toBe(true);
  });

  it("folds for them when there is a bet to call", () => {
    const t = seated("a", "b", "c");
    act(t, "a", { do: "deal" });
    act(t, "b", { do: "bet", raise: 2 });
    drawPoker.timeOut(t, "c");
    expect(seat(t, "c").in).toBe(false);
  });

  it("sells no more chips than somebody can pay for, and seats five", () => {
    const t = seated("a", "b", "c", "d");
    drawPoker.sit(t, person("e"), 7);
    expect(seat(t, "e").chips).toBe(7);
    expect(() => drawPoker.sit(t, person("f"), 20)).toThrow("taken");
    seat(t, "e").chips = 0;
    expect(() => drawPoker.act(t, "e", { do: "buy" }, 0)).toThrow("already in play");
    drawPoker.act(t, "e", { do: "buy" }, 3);
    expect(seat(t, "e")).toMatchObject({ chips: 3, bought: 10 });
    drawPoker.leave(t, "a");
    drawPoker.sit(t, person("f"), 20);
    expect(t.seats).toHaveLength(6);
  });

  it("keeps every chip and card straight through random play", () => {
    for (let game = 0; game < 150; game += 1) {
      const ids = ["a", "b", "c", "d", "e"].slice(0, 2 + randomInt(4));
      const t = seated(...ids);
      let bought = ids.length * 20;
      for (let step = 0; step < 120; step += 1) {
        const id = ids[randomInt(ids.length)]!;
        if (t.phase === "between") {
          const one = seat(t, id);
          if (one.left) drawPoker.sit(t, person(id), 20);
          else if (one.chips === 0) {
            act(t, id, { do: "buy" });
            bought += 20;
          } else if (drawPoker.view(t, id) && (drawPoker.view(t, id) as PokerView).canDeal) {
            act(t, id, { do: "deal" });
          }
        } else {
          const cards = t.seats.flatMap(({ hand: held }) => held).concat(t.deck);
          expect(new Set(cards).size).toBe(cards.length);
          const luck = randomInt(12);
          const now = turn(t);
          if (luck === 0 && !seat(t, id).left) drawPoker.leave(t, id);
          else if (luck === 1) drawPoker.timeOut(t, now);
          else if (t.phase === "draw") {
            act(t, now, { do: "draw", cards: [0, 1, 2].slice(randomInt(4)) });
          } else if (luck < 4) act(t, now, { do: "fold" });
          else act(t, now, { do: "bet", raise: luck > 9 ? randomInt(25) : 0 });
        }
        expect(chipsInPlay(t)).toBe(bought);
        expect(t.seats.every(({ chips }) => chips >= 0)).toBe(true);
      }
    }
  });
});

describe("settling up", () => {
  it("names who owes whom, and it always comes out even", () => {
    expect(
      settleUp([
        { name: "Ash", balance: 14 },
        { name: "Mercy", balance: -9 },
        { name: "Tobin", balance: -6 },
        { name: "Wren", balance: 1 },
        { name: "Odd", balance: 0 },
      ]),
    ).toEqual([
      { from: "Mercy", to: "Ash", chips: 9 },
      { from: "Tobin", to: "Ash", chips: 5 },
      { from: "Tobin", to: "Wren", chips: 1 },
    ]);
  });
});
