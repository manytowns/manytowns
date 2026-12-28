import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cardName } from "../src/chat/rp-playing-cards.ts";
import { gameKind, houseLine, PLAIN_SETUP, readSetup } from "../src/chat/rp-table-games.ts";
import type { Setup } from "../src/chat/rp-table-games.ts";
import { whatToSend } from "../src/chat/rp-table-start.ts";
import { isNatural, total } from "../src/chat/rp-twenty-one-rules.ts";
import {
  isInRound,
  twentyOneChoices,
  twentyOneHow,
  twentyOneResult,
  type TwentyOneReader,
  type TwentyOneView,
} from "../src/chat/rp-twenty-one.ts";
import { isComputer } from "../src/game-tables/computers.ts";
import { TableError, type TableAction } from "../src/game-tables/table-game.ts";
import { twentyOne, type TwentyOneState } from "../src/game-tables/twenty-one.ts";
import { chooseMove } from "../src/game-tables/twenty-one-computer.ts";

const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });
const setup = (rules: Setup["rules"] = {}, more: Partial<Setup> = {}): Setup => ({
  ...PLAIN_SETUP,
  ...more,
  rules,
});
function seated(ids: string[], how = setup()): TwentyOneState {
  const t = twentyOne.create(how);
  for (const id of ids) twentyOne.sit(t, person(id), Infinity);
  return t;
}
const act = (t: TwentyOneState, id: string, move: TableAction, spare = Infinity) =>
  twentyOne.act(t, id, { game: t.rounds, step: t.step, ...move }, spare);
const view = (t: TwentyOneState, id: string | null) => twentyOne.view(t, id) as TwentyOneView;
const seat = (t: TwentyOneState, id: string) => t.seats.find((one) => one.id === id)!;
/** How the game this was made for words it. */
const CALL = "Sleight of Hand";
const withSkill = (left: number) => ({
  ...{ skill: "Quick Fingers", cost: "1 Luck", of: "Luck" },
  left,
});
const reader = (more: Partial<TwentyOneReader> = {}): TwentyOneReader => ({
  mode: null,
  bend: null,
  stakes: { kind: "fun", text: null },
  rules: {},
  ...more,
});
const labels = (t: TwentyOneState, id: string | null, more: Partial<TwentyOneReader> = {}) =>
  twentyOneChoices(view(t, id), reader({ rules: t.setup.rules, ...more })).buttons.map(
    ({ label }) => label,
  );

/**
 * A round that a deals, with these cards on top: one for each player and the dealer,
 * then their second ones, then whatever is taken.
 */
function dealt(ids: string[], cards: string, bets: Record<string, number>, how = setup()) {
  const t = seated(ids, how);
  act(t, ids[0]!, { do: "deal" });
  t.deck = [...cards.split(" "), ...t.deck.filter((card) => !cards.includes(card))];
  for (const [id, chips] of Object.entries(bets)) act(t, id, { do: "bet", chips });
  return t;
}

describe("what a hand of twenty-one is worth", () => {
  it.each([
    ["As Kd", 21, true],
    ["As Ad", 12, true],
    ["As 6d Th", 17, false],
    ["9s 9d 4h", 22, false],
    ["As 5d 5h", 21, true],
  ])("%s is %i", (hand, points, isSoft) => {
    expect(total(hand.split(" "))).toEqual({ points, isSoft });
  });
  it("tells 21 in two cards from any other", () => {
    expect(isNatural(["As", "Td"])).toBe(true);
    expect(isNatural(["As", "5d", "5h"])).toBe(false);
  });
});

describe("a round of twenty-one", () => {
  it("pays the winners from the dealer's chips and takes from the losers", () => {
    // b has 20, c has 13 and stops, the dealer has 18.
    const t = dealt(["a", "b", "c"], "Ts 7s 9d Kd 6h 9h", { c: 2, b: 5 });
    expect([t.phase, t.turn]).toEqual(["play", "b"]);
    act(t, "b", { do: "stand" });
    act(t, "c", { do: "stand" });
    expect([t.phase, t.turn]).toEqual(["dealer", "a"]);
    act(t, "a", { do: "stand" });
    expect(["a", "b", "c"].map((id) => seat(t, id).chips)).toEqual([17, 25, 18]);
    expect(twentyOneResult(view(t, "b"))).toMatchObject({
      title: "You win 5",
      why: "The dealer has 18",
    });
    expect(twentyOneResult(view(t, "a"))).toMatchObject({ title: "You lose 3", isLoss: true });
    // The deal goes on to the next one.
    act(t, "c", { do: "deal" });
    expect(t.dealer).toBe("b");
  });

  it("never shows anybody the dealer's second card before the dealer's turn", () => {
    const t = dealt(["a", "b"], "Ts 9d 6d 8h", { b: 2 });
    for (const id of ["a", "b", null]) {
      expect(view(t, id).dealerCards).toEqual(["9d", null]);
      expect(JSON.stringify(view(t, id))).not.toContain("8h");
    }
    act(t, "b", { do: "stand" });
    expect(view(t, "b").dealerCards).toEqual(["9d", "8h"]);
    expect(t.log.at(-1)).toEqual({ who: "A", text: "turns over the 8 of hearts." });
  });

  it("ends at once when the dealer has 21 in two cards, and ties only the same", () => {
    const t = dealt(["a", "b", "c"], "As Ts Ad Ks 9s Kd", { b: 3, c: 2 });
    expect(t.phase).toBe("between");
    expect(["a", "b", "c"].map((id) => seat(t, id).won)).toEqual([2, 0, -2]);
    expect(twentyOneResult(view(t, "b"))).toMatchObject({ title: "A tie" });
  });

  it("pays 21 in two cards double unless the table says otherwise", () => {
    for (const [natural, won] of [
      [true, 6],
      [false, 3],
    ] as const) {
      const t = dealt(["a", "b"], "As 9d Kd 8h", { b: 3 }, setup({ natural }));
      // Nothing the dealer draws can change it.
      expect([t.phase, seat(t, "b").won]).toEqual(["between", won]);
      expect(twentyOneResult(view(t, "b")).why).toBe("21 in two cards");
    }
  });

  it("goes over: the bet is lost, and the dealer needn't draw", () => {
    const t = dealt(["a", "b"], "Ts 9d 6d 2h Kc", { b: 4 });
    act(t, "b", { do: "hit" });
    expect(t.phase).toBe("between");
    expect(seat(t, "b").won).toBe(-4);
    expect(twentyOneResult(view(t, "b")).why).toBe("You went over");
  });

  it("makes the dealer draw up to 16 and stop at 17, or decide", () => {
    const t = dealt(["a", "b"], "Ts 9d 9s 3h 4c Kc", { b: 2 });
    act(t, "b", { do: "stand" });
    expect(labels(t, "a")).toEqual(["Take a card"]);
    expect(() => act(t, "a", { do: "stand" })).toThrow("has to take a card");
    act(t, "a", { do: "hit" });
    expect(labels(t, "a")).toEqual(["Take a card"]);
    act(t, "a", { do: "hit" });
    expect([t.phase, seat(t, "b").won]).toEqual(["between", 2]);
    const free = dealt(["a", "b"], "Ts 9d 9s 3h", { b: 2 }, setup({ stop17: false }));
    act(free, "b", { do: "stand" });
    expect(labels(free, "a")).toEqual(["Take a card", "Stop at 12"]);
    act(free, "a", { do: "stand" });
    expect(seat(free, "b").won).toBe(2);
  });

  it("doubles down for one card, and splits a pair into two hands", () => {
    const t = dealt(["a", "b"], "8s 6d 8h Kd 3s Ts 9c Tc", { b: 3 });
    expect(labels(t, "b")).toEqual([
      "Take a card",
      "Stop at 16",
      "Double down (bet 6, one card)",
      "Split the pair (3 on each)",
    ]);
    act(t, "b", { do: "split" });
    expect(seat(t, "b").hands.map(({ cards }) => cards)).toEqual([
      ["8s", "3s"],
      ["8h", "Ts"],
    ]);
    expect(labels(t, "b")).not.toContain("Split the pair (3 on each)");
    act(t, "b", { do: "double" });
    // The one card ended the first hand; the second one plays on.
    expect(seat(t, "b").hands[0]).toMatchObject({ bet: 6, done: "stand" });
    expect([t.turn, t.at]).toEqual(["b", 1]);
    act(t, "b", { do: "stand" });
    act(t, "a", { do: "hit" });
    expect(seat(t, "b").won).toBe(9);
    expect(twentyOneResult(view(t, "b"))).toMatchObject({
      title: "You win 9",
      why: "20 wins, 18 wins",
    });
    const plain = dealt(["a", "b"], "8s 6d 8h Kd", { b: 3 }, setup({ double: false }));
    expect(labels(plain, "b")).toEqual(["Take a card", "Stop at 16"]);
    expect(() => act(plain, "b", { do: "split" })).toThrow(TableError);
  });

  it("pays 21 in two cards after a split like any other win", () => {
    const t = dealt(["a", "b"], "As 9d Ah 8h Ks Kh", { b: 2 });
    act(t, "b", { do: "split" });
    // Both hands stop by themselves, and a longer hand doesn't lose to them for free.
    expect(seat(t, "b").hands.map(({ done }) => done)).toEqual(["stand", "stand"]);
    act(t, "a", { do: "stand" });
    expect(seat(t, "b").won).toBe(4);
  });

  it("holds bets to what the dealer can pay, and passes the deal on when that is nothing", () => {
    const t = seated(["a", "b", "c"]);
    seat(t, "a").chips = 13;
    act(t, "a", { do: "deal" });
    expect(view(t, "b").me!.most).toBe(3);
    expect(twentyOneChoices(view(t, "b"), reader()).say).toContain("up to 3");
    expect(() => act(t, "b", { do: "bet", chips: 4 })).toThrow("up to 3");
    expect(() => act(t, "a", { do: "bet", chips: 1 })).toThrow("moved on");
    act(t, "b", { do: "bet", chips: 0 });
    act(t, "c", { do: "bet", chips: 0 });
    expect(twentyOneResult(view(t, "b")).title).toBe("Nobody bet");
    seat(t, "b").chips = 3;
    act(t, "a", { do: "deal" });
    expect(t.dealer).toBe("c");
    act(t, "a", { do: "bet", chips: 0 });
    act(t, "b", { do: "bet", chips: 0 });
    for (const one of t.seats) one.chips = 3;
    expect(labels(t, "a")).toEqual(["Get 20 more"]);
    expect(() => act(t, "a", { do: "deal" })).toThrow("chips to deal");
    act(t, "a", { do: "buy" });
    act(t, "b", { do: "deal" });
    expect(t.dealer).toBe("a");
  });

  it("lets everybody bet at once, whatever order the bets arrive in", () => {
    const t = seated(["a", "b", "c"]);
    act(t, "a", { do: "deal" });
    const [step, game] = [t.step, t.rounds];
    expect(twentyOne.turn(t).waitingOn).toEqual(["b", "c"]);
    act(t, "c", { do: "bet", chips: 1, step, game });
    act(t, "b", { do: "bet", chips: 1, step, game });
    expect(t.phase).not.toBe("bet");
    // Both pressed "Next round".
    act(t, "b", { do: "deal", game: game - 1 });
    expect(t.rounds).toBe(game);
  });

  it("sits out whoever doesn't bet in time, and stops whoever doesn't play", () => {
    const t = dealt(["a", "b", "c"], "Ts 7s 9d Kd 6h 9h", {});
    for (const id of twentyOne.turn(t).waitingOn) twentyOne.timeOut(t, id);
    expect(t.phase).toBe("between");
    expect(labels(t, "b")).toEqual(["I'm back"]);
    expect(view(t, "a").canDeal).toBe(false);
    act(t, "b", { do: "back" });
    act(t, "a", { do: "deal" });
    expect(t.dealer).toBe("b");
    t.deck = ["Ts", "7s", "9d", "Kd", ...t.deck];
    act(t, "a", { do: "bet", chips: 2 });
    twentyOne.timeOut(t, "a");
    expect(seat(t, "a").hands[0]!.done).toBe("stand");
    // The dealer isn't there either, so the hand is played by the rule.
    twentyOne.timeOut(t, "b");
    expect(t.phase).toBe("between");
  });
});

describe("leaving a round of twenty-one", () => {
  it("still counts the bet once there are cards", () => {
    const t = dealt(["a", "b", "c"], "Ts 7s 9d 2d 6h 9h", { b: 2, c: 2 });
    expect(isInRound(view(t, "b"))).toBe(true);
    twentyOne.leave(t, "b");
    expect(t.turn).toBe("c");
    twentyOne.leave(t, "a");
    act(t, "c", { do: "stand" });
    expect(t.phase).toBe("between");
    expect([seat(t, "b").won, seat(t, "c").won, seat(t, "a").won]).toEqual([-2, -2, 4]);
  });

  it("costs nothing before there are cards, also for the others when the dealer goes", () => {
    const t = seated(["a", "b", "c", "d"]);
    act(t, "a", { do: "deal" });
    act(t, "b", { do: "bet", chips: 3 });
    expect(isInRound(view(t, "b"))).toBe(false);
    twentyOne.leave(t, "a");
    expect(t.phase).toBe("between");
    expect(twentyOneResult(view(t, "b"))).toMatchObject({ title: "Round stopped" });
    act(t, "b", { do: "deal" });
    act(t, "c", { do: "bet", chips: 1 });
    twentyOne.leave(t, "c");
    expect([seat(t, "c").chips, twentyOne.turn(t).waitingOn]).toEqual([20, ["d"]]);
  });
});

describe("Quick Fingers at twenty-one", () => {
  it("swaps one card for each card dealt, and can save a hand that went over", () => {
    const t = dealt(["a", "b"], "Ts 9d 6d 8h Kc 4s", {});
    act(t, "b", { do: "bet", chips: 3, hold: true });
    const bend = (card: number, step = t.step) =>
      twentyOne.bend!(t, "b", { do: "bend", card, step }, CALL);
    expect(labels(t, "b", { bend: withSkill(2) })).toContain("Quick Fingers (1 Luck)");
    expect(labels(t, "b", { bend: withSkill(0) })).not.toContain("Quick Fingers (1 Luck)");
    act(t, "b", { do: "hit", hold: true });
    expect(t.turn).toBe("b");
    expect(twentyOneChoices(view(t, "b"), reader({ bend: withSkill(2) })).say).toBe(
      "26 is over 21. You lose 3.",
    );
    expect(() => bend(7)).toThrow("Pick one");
    expect(() => bend(0, t.step - 1)).toThrow("moved on");
    bend(2);
    expect(seat(t, "b").hands[0]!.cards).toEqual(["Ts", "6d", "4s"]);
    expect(t.log.at(-1)!.text).toBe(
      `calls "Sleight of Hand" and swaps the ${cardName("Kc")} for the ${cardName("4s")}.`,
    );
    expect(() => bend(2)).toThrow("one card for each");
    expect(labels(t, "b", { bend: withSkill(1) })).toEqual(["Take a card", "Stop at 20"]);
  });

  it("works for the dealer too, and is in the rules only for who can use it", () => {
    const t = dealt(["a", "b"], "Ts 9d 9s Kh 2c", { b: 3 });
    act(t, "b", { do: "stand" });
    expect(labels(t, "a", { bend: withSkill(1) })).toEqual([
      "Stop at 19",
      "Quick Fingers (1 Luck)",
    ]);
    twentyOne.bend!(t, "a", { do: "bend", card: 1, step: t.step });
    expect(t.dealerCards).toEqual(["9d", "2c"]);
    expect(t.turn).toBe("a");
    expect(twentyOneHow({}, null).join()).not.toContain("Fingers");
    expect(twentyOneHow({}, withSkill(1)).join()).toContain("Fingers");
  });
});

describe("the computer at twenty-one", () => {
  it("deals for one person at a table for fun", () => {
    const t = seated(["a"], setup({ turns: false }));
    act(t, "a", { do: "deal" });
    expect(view(t, "a").dealer).toEqual({ id: "computer-dealer", name: "The computer" });
    act(t, "a", { do: "bet", chips: 5 });
    if (t.phase === "play") act(t, "a", { do: "stand" });
    while (t.phase !== "between") {
      const { waitingOn, ms } = twentyOne.turn(t);
      expect([waitingOn, ms]).toEqual([["computer-dealer"], 1_500]);
      twentyOne.timeOut(t, waitingOn[0]!);
    }
    expect(twentyOne.totals(t)).toHaveLength(1);
    const alone = seated(["a"]);
    expect(labels(alone, "a")).toEqual([]);
  });

  it("only deals where nothing is at stake", () => {
    const kind = gameKind("twenty-one")!;
    expect(readSetup(kind, "fun", { rules: { turns: false } })).not.toBeNull();
    expect(readSetup(kind, "own", { rules: { turns: false } })).toBeNull();
    const setups = { "twenty-one": setup({ turns: false, chips: 50 }) };
    const sent = whatToSend({ game: "twenty-one", worth: "own", setups }, "a pie", "");
    expect(sent).toMatchObject({ setup: { rules: { chips: 50 } } });
    expect(readSetup(kind, "own", (sent as { setup: Setup }).setup)).not.toBeNull();
    expect(houseLine("twenty-one", { rules: { turns: false, natural: false } })).toBe(
      "20 chips each, the computer deals",
    );
  });

  it("plays by the usual advice when it is hard", () => {
    const move = (cards: string, dealerShows: string, more = {}) =>
      chooseMove({
        cards: cards.split(" "),
        dealerShows,
        isDealer: false,
        canDouble: false,
        canSplit: false,
        hard: true,
        ...more,
      });
    expect(move("Ts 6s", "7d")).toBe("hit");
    expect(move("Ts 6s", "6d")).toBe("stand");
    expect(move("6s 5s", "9d", { canDouble: true })).toBe("double");
    expect(move("8s 8d", "Td", { canDouble: true, canSplit: true })).toBe("split");
    expect(move("As 7d", "9d")).toBe("hit");
    expect(move("Ts 6s", "7d", { isDealer: true })).toBe("hit");
  });

  it("keeps every chip on the table through any play, and nobody goes below zero", () => {
    for (let game = 0; game < 60; game += 1) {
      const natural = randomInt(2) > 0;
      const rules = { natural, stop17: randomInt(2) > 0, double: randomInt(3) > 0, chips: 10 };
      const t = seated(["a", "b", "c", "d", "e"].slice(0, 2 + randomInt(4)), setup(rules));
      const bank = () => t.seats.reduce((sum, { chips, bought }) => sum + chips - bought, 0);
      const people = () => t.seats.filter(({ left }) => !left);
      for (let step = 0; step < 300 && people().length > 1; step += 1) {
        const [id] = twentyOne.turn(t).waitingOn;
        const dice = randomInt(100);
        const try_ = (who: string, move: TableAction) => {
          const copy = structuredClone(t);
          try {
            if (move.do === "bend") twentyOne.bend!(copy, who, { step: t.step, ...move });
            else act(copy, who, move);
          } catch (error) {
            if (error instanceof TableError) return;
            throw error;
          }
          Object.assign(t, copy);
        };
        const anyone = people()[randomInt(people().length)]!.id;
        if (dice < 2) twentyOne.leave(t, anyone);
        else if (dice < 5 && id) twentyOne.timeOut(t, id);
        else if (!id) {
          try_(anyone, { do: "back" });
          try_(anyone, { do: "buy" });
          try_(anyone, { do: "deal" });
        } else if (t.phase === "bet") try_(id, { do: "bet", chips: randomInt(6), hold: dice > 50 });
        else {
          const moves = ["hit", "stand", "double", "split", "bend"];
          try_(id, { do: moves[randomInt(5)]!, card: randomInt(3), hold: dice > 50 });
        }
        expect(bank()).toBe(0);
        expect(t.seats.every(({ chips }) => chips >= 0)).toBe(true);
        for (const { id: who } of people()) {
          expect(() =>
            twentyOneChoices(view(t, who), reader({ bend: withSkill(1) })),
          ).not.toThrow();
        }
      }
      expect(JSON.parse(JSON.stringify(t))).toEqual(t);
    }
  });

  it("plays at a table by itself, gives up its seats and never runs dry", () => {
    const t = seated(["a"], setup({}, { computers: 3, hard: true }));
    expect(t.seats).toHaveLength(4);
    for (let round = 0; round < 80; round += 1) {
      if (seat(t, "a").chips === 0) act(t, "a", { do: "buy" });
      act(t, "a", { do: "deal" });
      for (let [id] = twentyOne.turn(t).waitingOn; id; [id] = twentyOne.turn(t).waitingOn) {
        if (isComputer(id)) twentyOne.timeOut(t, id);
        else if (t.phase === "bet") act(t, id, { do: "bet", chips: 1 });
        else act(t, id, { do: labels(t, id).includes("Take a card") ? "hit" : "stand" });
      }
    }
    twentyOne.sit(t, person("b"), Infinity);
    expect(t.seats.filter(({ id, left }) => isComputer(id) && !left)).toHaveLength(2);
    twentyOne.leave(t, "a");
    act(t, "b", { do: "deal" });
    twentyOne.leave(t, "b");
    expect(twentyOne.turn(t).waitingOn).toEqual([]);
  });
});
