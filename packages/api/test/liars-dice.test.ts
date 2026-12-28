import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  bidReady,
  liarsChoices,
  liarsDues,
  liarsHeadline,
  type LiarsReader,
  type LiarsView,
} from "../src/chat/rp-liars-dice.ts";
import { bidName, isHigher, leastOf } from "../src/chat/rp-liars-dice-rules.ts";
import { PLAIN_SETUP, type Setup } from "../src/chat/rp-table-games.ts";
import { isComputer } from "../src/game-tables/computers.ts";
import { chanceOf, chooseBid } from "../src/game-tables/liars-dice-computer.ts";
import { liarsDice, type LiarsState } from "../src/game-tables/liars-dice.ts";
import type { TableAction } from "../src/game-tables/table-game.ts";

const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });
const act = (t: LiarsState, id: string, move: TableAction, spare = Infinity) =>
  liarsDice.act(t, id, { game: t.games, step: t.step, ...move }, spare);
const turn = (t: LiarsState): string => t.players[t.turn]!.id;
const view = (t: LiarsState, id: string | null) => liarsDice.view(t, id) as LiarsView;
const bid = (t: LiarsState, count: number, face: number) =>
  act(t, turn(t), { do: "bid", count, face });
const reader: LiarsReader = {
  picked: [],
  mode: null,
  stakes: { kind: "fun", text: null },
  rules: {},
};

function seated(ids: string[], setup: Partial<Setup> = {}): LiarsState {
  const t = liarsDice.create({ ...PLAIN_SETUP, ...setup });
  for (const id of ids) liarsDice.sit(t, person(id), Infinity);
  return t;
}
/** A game with these dice under the cups, and the first one to bid. */
function playing(hands: Record<string, number[]>, setup: Partial<Setup> = {}): LiarsState {
  const ids = Object.keys(hands);
  const t = seated(ids, setup);
  act(t, ids[0]!, { do: "start" });
  t.players.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  t.turn = 0;
  for (const player of t.players) player.dice = [...hands[player.id]!];
  return t;
}

describe("bids in liar's dice", () => {
  it("only go up: more dice, or as many of a higher number", () => {
    const last = { count: 3, face: 4 };
    expect(isHigher({ count: 3, face: 5 }, last)).toBe(true);
    expect(isHigher({ count: 4, face: 1 }, last)).toBe(true);
    expect(isHigher(last, last)).toBe(false);
    expect(isHigher({ count: 2, face: 6 }, last)).toBe(false);
    for (const face of [1, 2, 3, 4, 5, 6]) {
      const count = leastOf(face, last);
      expect(isHigher({ count, face }, last)).toBe(true);
      expect(isHigher({ count: count - 1, face }, last)).toBe(false);
    }
    expect([bidName({ count: 1, face: 6 }), bidName({ count: 2, face: 6 })]).toEqual([
      "1 six",
      "2 sixes",
    ]);
  });

  it("are refused when they aren't higher, make no sense or come from somebody else", () => {
    const t = playing({ a: [2, 2, 3], b: [4, 4, 5] });
    expect(() => act(t, "a", { do: "call" })).toThrow("no bid");
    expect(() => act(t, "b", { do: "bid", count: 1, face: 2 })).toThrow("moved on");
    bid(t, 2, 4);
    for (const [count, face] of [
      [2, 4],
      [2, 3],
      [1, 6],
      [7, 2],
      [3, 7],
      [3, 0],
      [2.5, 5],
      ["3", 5],
    ]) {
      expect(() => act(t, "b", { do: "bid", count, face }), `${count} ${face}`).toThrow();
    }
    const { step } = t;
    bid(t, 2, 5);
    expect(() => act(t, "a", { do: "call", step })).toThrow("moved on");
  });
});

describe("a game of liar's dice", () => {
  it("costs the bidder a die when the bid was a lie, and the caller when it was true", () => {
    const lie = playing({ a: [2, 2, 3], b: [4, 4, 5] });
    bid(lie, 3, 2);
    act(lie, "b", { do: "call" });
    expect(lie.shown).toMatchObject({ count: 2, loser: "a", caller: "b" });
    act(lie, "b", { do: "next" });
    expect(lie.players.map(({ dice }) => dice.length)).toEqual([2, 3]);
    expect(turn(lie)).toBe("a");

    const isTrue = playing({ a: [2, 2, 3], b: [4, 1, 5] });
    bid(isTrue, 3, 2);
    act(isTrue, "b", { do: "call" });
    expect(isTrue.shown).toMatchObject({ count: 3, loser: "b" });
  });

  it("counts ones as every number, unless the table says otherwise or the bid is on ones", () => {
    const count = (face: number, wild: boolean) => {
      const t = playing({ a: [1, 1, 3], b: [3, 1, 5] }, { rules: { wild } });
      bid(t, 1, face);
      act(t, "b", { do: "call" });
      return t.shown!.count;
    };
    expect([count(3, true), count(3, false), count(1, true)]).toEqual([5, 2, 3]);
  });

  it("never sends anybody the others' dice before the cups come up", () => {
    const t = playing({ a: [2, 2, 3], b: [4, 4, 5], c: [6, 6, 6] });
    bid(t, 1, 6);
    for (const id of ["a", "b", "c", null]) {
      for (const seat of view(t, id).seats) {
        if (seat.id === id) expect(seat.dice).toHaveLength(3);
        else expect(seat.dice).toBe(3);
      }
    }
    act(t, "b", { do: "call" });
    expect(view(t, null).seats.map(({ dice }) => dice)).toEqual([
      [2, 2, 3],
      [4, 4, 5],
      [6, 6, 6],
    ]);
    // Staff can look back at the dice; the table's own lines leave them out.
    expect(t.log.some(({ text }) => text === "has 6 6 6.")).toBe(true);
    expect(view(t, "a").log.some(({ text }) => text.startsWith("has "))).toBe(false);
  });

  it("is won by the last one with dice, and the others each owe the winner", () => {
    const t = playing({ a: [2], b: [4], c: [5] }, { each: 3 });
    bid(t, 1, 6);
    act(t, "b", { do: "call" });
    act(t, "c", { do: "next" });
    expect(t.phase).toBe("bidding");
    expect(turn(t)).toBe("b");
    t.players[1]!.dice = [4];
    t.players[2]!.dice = [5];
    bid(t, 1, 5);
    act(t, "c", { do: "call" });
    act(t, "a", { do: "next" });
    expect([t.phase, t.winner]).toEqual(["between", "b"]);
    expect(liarsDice.totals(t).map(({ balance }) => balance)).toEqual([-3, 6, -3]);
    expect(liarsDues(view(t, "a"), { kind: "currency", text: null, each: 3 })).toContain(
      "You owe B 3 local currency",
    );
  });

  it("throws again when somebody leaves, who still owes once they had a turn", () => {
    const t = playing({ a: [2, 3], b: [4, 4], c: [5, 5] }, { each: 2 });
    bid(t, 1, 6);
    liarsDice.leave(t, "a");
    expect([t.phase, t.bid, turn(t)]).toEqual(["bidding", null, "b"]);
    expect(liarsDice.totals(t).find(({ id }) => id === "a")!.balance).toBe(-2);
    liarsDice.leave(t, "c");
    expect(t.winner).toBe("b");
    // C never had a turn in it, so it cost them nothing.
    expect(liarsDice.totals(t).map(({ balance }) => balance)).toEqual([-2, 2, 0]);
  });

  it("plays on for whoever ran out of time, and waits when nobody is there", () => {
    const t = playing({ a: [2, 3], b: [4, 4] });
    liarsDice.timeOut(t, "a");
    expect(t.bid).toEqual({ count: 1, face: 3 });
    expect(view(t, "a").me!.away).toBe(true);
    liarsDice.timeOut(t, "b");
    expect(liarsDice.turn(t).waitingOn).toEqual([]);
    expect(view(t, "a").isPaused).toBe(true);
    act(t, "a", { do: "back" });
    expect(liarsDice.turn(t).waitingOn).not.toEqual([]);
  });
});

describe("the computer at liar's dice", () => {
  it("knows its chances", () => {
    expect(chanceOf(0, 5, 1 / 6)).toBe(1);
    expect(chanceOf(1, 1, 1 / 6)).toBeCloseTo(1 / 6);
    expect(chanceOf(1, 2, 0.5)).toBeCloseTo(0.75);
    expect(chanceOf(3, 2, 0.5)).toBe(0);
  });

  it("calls what can't be true, and never what it holds itself", () => {
    for (const hard of [true, false]) {
      const base = { dice: [2, 2, 2], others: 2, isWild: false, hard };
      for (let i = 0; i < 50; i += 1) {
        expect(chooseBid({ ...base, bid: { count: 5, face: 6 } })).toBeNull();
        expect(chooseBid({ ...base, bid: { count: 2, face: 2 } })).not.toBeNull();
      }
    }
  });

  it.each([true, false])("plays to the end with people who do anything (hard: %s)", (hard) => {
    for (let round = 0; round < 40; round += 1) {
      const t = seated(["a"], { computers: 1 + (round % 3), hard, rules: { dice: 3 } });
      if (round % 2) liarsDice.sit(t, person("b"), Infinity);
      let moves = 0;
      for (; t.phase !== "between" && moves < 500; moves += 1) {
        const [who] = liarsDice.turn(t).waitingOn;
        if (t.phase === "shown" || isComputer(who!)) liarsDice.timeOut(t, who!);
        else if (t.bid && randomInt(3) === 0) act(t, who!, { do: "call" });
        else {
          const ready = bidReady(view(t, who!), []);
          act(t, who!, ready ? { do: "bid", ...ready } : { do: "call" });
        }
        const faces = t.players.flatMap(({ dice }) => dice);
        expect(faces.every((die) => die >= 1 && die <= 6)).toBe(true);
      }
      expect(moves).toBeLessThan(500);
      expect(t.winner).not.toBeNull();
    }
  });
});

describe("the liar's dice screen", () => {
  it("offers the lowest bid that can be made, and none when there is none", () => {
    const t = playing({ a: [2, 3], b: [4, 4] });
    const first = liarsChoices(view(t, "a"), reader);
    expect(first.buttons.map(({ label }) => label)).toEqual(["Bid 1 two"]);
    bid(t, 2, 6);
    const next = liarsChoices(view(t, "b"), reader);
    expect(next.buttons.map(({ label }) => label)).toEqual(["Bid 3 twos", '"Liar!"']);
    expect(liarsChoices(view(t, "b"), { ...reader, picked: [4, 5] }).buttons[0]!.move).toEqual({
      do: "bid",
      step: t.step,
      count: 4,
      face: 5,
    });
    bid(t, 4, 6);
    const last = liarsChoices(view(t, "a"), reader);
    expect(last.buttons).toMatchObject([{ id: "call", main: true }]);
    expect(liarsHeadline(view(t, "a"))).toEqual({
      title: "4 sixes",
      line: "bid by B, of 4 dice in all",
    });
  });

  it("says how a call went", () => {
    const t = playing({ a: [2, 3], b: [4, 4] });
    bid(t, 2, 6);
    act(t, "b", { do: "call" });
    expect(liarsHeadline(view(t, "a"))).toEqual({
      title: "There are none",
      line: "The bid was 2 sixes. That was a lie, so you lose a die.",
    });
    expect(liarsHeadline(view(t, "b")).line).toContain("A loses a die");
  });
});
