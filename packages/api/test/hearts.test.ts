import { describe, expect, it } from "vitest";
import {
  cardsReady,
  heartsChoices,
  heartsHeadline,
  heartsHow,
  type HeartsView,
} from "../src/chat/rp-hearts.ts";
import { everyCard, worthOfAll } from "../src/chat/rp-hearts-rules.ts";
import { pointsDues, type PointsReader } from "../src/chat/rp-points-game.ts";
import { PLAIN_SETUP, type Setup } from "../src/chat/rp-table-games.ts";
import { isComputer } from "../src/game-tables/computers.ts";
import {
  hearts,
  heartsRules,
  legalCards,
  trickWinner,
  wayFor,
  type HeartsRound,
} from "../src/game-tables/hearts.ts";
import type { PointsState } from "../src/game-tables/points-game.ts";
import type { TableAction } from "../src/game-tables/table-game.ts";

type State = PointsState<HeartsRound>;
const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });
const act = (t: State, id: string, move: TableAction, spare = Infinity) =>
  hearts.act(t, id, { game: t.games, step: t.step, ...move }, spare);
const view = (t: State, id: string | null) => hearts.view(t, id) as HeartsView;
const reader: PointsReader = {
  picked: [],
  mode: null,
  stakes: { kind: "fun", text: null },
  rules: {},
};
const quiet = (): void => {};

function seated(ids: string[], setup: Partial<Setup> = {}): State {
  const t = hearts.create({ ...PLAIN_SETUP, ...setup });
  for (const id of ids) hearts.sit(t, person(id), Infinity);
  return t;
}
function playing(ids: string[], setup: Partial<Setup> = {}): State {
  const t = seated(ids, setup);
  act(t, ids[0]!, { do: "start" });
  return t;
}
/** A round in the middle of play, with these hands. */
function round(hands: Record<string, string[]>, more: Partial<HeartsRound> = {}): HeartsRound {
  const order = Object.keys(hands);
  return {
    turns: 0,
    order,
    hands,
    way: 0,
    isPassing: false,
    given: {},
    got: {},
    trick: [],
    turn: 0,
    tricks: 3,
    isBroken: false,
    taken: Object.fromEntries(order.map((id) => [id, []])),
    hasMoon: true,
    ...more,
  };
}
/** What somebody presses who does the first thing the screen offers. */
function pressFirst(t: State, id: string): void {
  const now = view(t, id);
  const isPassing = now.round!.isPassing;
  const first = now.round!.hand.indexOf(now.round!.legal[0]!);
  const picked = isPassing ? [0, 1, 2] : [first];
  const { buttons } = heartsChoices(now, { ...reader, picked });
  expect(buttons[0]!.off ?? false).toBe(false);
  hearts.act(t, id, buttons[0]!.move as TableAction, Infinity);
}

describe("the rules of hearts", () => {
  it("deals every card evenly to three, four or five", () => {
    for (const ids of [
      ["a", "b", "c"],
      ["a", "b", "c", "d"],
      ["a", "b", "c", "d", "e"],
    ]) {
      const { hands } = heartsRules.deal(ids, () => true, 1, null, quiet);
      const sizes = Object.values(hands).map((hand) => hand.length);
      expect(new Set(sizes)).toEqual(new Set([{ 3: 17, 4: 13, 5: 10 }[ids.length]]));
      const all = Object.values(hands).flat();
      expect(new Set(all).size).toBe(all.length);
      // Everything that counts is in the game.
      expect(worthOfAll(all)).toBe(26);
    }
    expect(everyCard()).toHaveLength(52);
  });

  it("passes left, right and across, and then not at all", () => {
    expect([1, 2, 3, 4, 5].map((hand) => wayFor(4, hand))).toEqual([1, 3, 2, 0, 1]);
    expect([1, 2, 3, 4].map((hand) => wayFor(3, hand))).toEqual([1, 2, 0, 1]);
  });

  it("follows suit, and keeps hearts back until they are broken", () => {
    const hands = { a: ["4c", "9h", "Qs"], b: ["2h", "3d"], c: ["5c", "6c"] };
    expect(legalCards(round(hands), "a")).toEqual(["4c", "Qs"]);
    expect(legalCards(round(hands, { isBroken: true }), "a")).toHaveLength(3);
    const led = { trick: [{ id: "a", card: "4c" }] };
    expect(legalCards(round(hands, led), "c")).toEqual(["5c", "6c"]);
    expect(legalCards(round(hands, led), "b")).toEqual(["2h", "3d"]);
    // Nothing that counts goes on the first trick, unless there is nothing else.
    expect(legalCards(round(hands, { ...led, tricks: 0 }), "b")).toEqual(["3d"]);
    expect(legalCards(round({ ...hands, b: ["2h"] }, { ...led, tricks: 0 }), "b")).toEqual(["2h"]);
    // Only hearts left: then one may be led.
    expect(legalCards(round({ a: ["9h"], b: ["2h"], c: ["5c"] }), "a")).toEqual(["9h"]);
  });

  it("gives the trick to the highest card of the suit that was led", () => {
    const trick = ["5d", "Ts", "Jd", "Ah"].map((card, i) => ({ id: "abcd"[i]!, card }));
    expect(trickWinner(trick)).toBe("c");
  });

  it("turns taking everything around", () => {
    const all = everyCard().filter((card) => card[1] === "h" || card === "Qs");
    const over = round({ a: [], b: [], c: [] }, { taken: { a: all, b: [], c: ["2c"] } });
    expect(heartsRules.points(over)).toEqual({ a: 0, b: 26, c: 26 });
    expect(heartsRules.points({ ...over, hasMoon: false })).toEqual({ a: 26, b: 0, c: 0 });
  });

  it("ends once somebody has enough, and plays on when the lowest are equal", () => {
    const points = (...all: number[]) =>
      all.map((one, i) => ({ id: "abc"[i]!, points: one, out: false }));
    expect(heartsRules.winner(points(49, 10, 20), 50)).toBeNull();
    expect(heartsRules.winner(points(50, 10, 20), 50)).toBe("b");
    expect(heartsRules.winner(points(50, 10, 10), 50)).toBeNull();
    // Whoever left can't win.
    const [a, b, c] = points(50, 10, 20);
    expect(heartsRules.winner([a!, { ...b!, out: true }, c!], 50)).toBe("c");
  });
});

describe("hearts at a table", () => {
  it("takes three, and says how many are missing", () => {
    const t = seated(["a"]);
    expect(heartsChoices(view(t, "a"), reader).say).toBe("Waiting for 2 more people to sit down.");
    hearts.sit(t, person("b"), Infinity);
    expect(heartsChoices(view(t, "a"), reader).say).toContain("somebody else");
    expect(() => act(t, "a", { do: "start" })).toThrow("three people");
    hearts.sit(t, person("c"), Infinity);
    expect(heartsChoices(view(t, "a"), reader).buttons[0]!.id).toBe("start");
  });

  it("fills up to four with the computer, and makes room for people", () => {
    const alone = seated(["a"], { computers: 3 });
    expect([alone.phase, alone.players.length]).toEqual(["playing", 4]);
    hearts.sit(alone, person("b"), Infinity);
    expect(heartsChoices(view(alone, "b"), reader).say).toBe("You play in the next game.");
    hearts.leave(alone, "b");
    expect(alone.phase).toBe("playing");
  });

  it("passes three cards at the same time, and shows nobody else's", () => {
    const t = playing(["a", "b", "c", "d"]);
    const before = structuredClone(t.round!.hands);
    const { step } = t;
    expect(() => act(t, "a", { do: "give", cards: before.a!.slice(0, 2) })).toThrow("three");
    expect(() => act(t, "a", { do: "give", cards: Array(3).fill(before.a![0]) })).toThrow("three");
    expect(() => act(t, "a", { do: "give", cards: before.b!.slice(0, 3) })).toThrow("three");
    act(t, "a", { do: "give", cards: before.a!.slice(0, 3) });
    // Whoever is still picking isn't disturbed.
    expect(t.step).toBe(step);
    expect(() => act(t, "a", { do: "give", cards: before.a!.slice(3, 6) })).toThrow("moved on");
    const others = JSON.stringify([view(t, "b"), view(t, null)]);
    for (const card of before.a!) expect(others).not.toContain(`"${card}"`);
    for (const id of ["b", "c", "d"]) act(t, id, { do: "give", cards: before[id]!.slice(0, 3) });
    expect(view(t, "b").round!.got.toSorted()).toEqual(before.a!.slice(0, 3).toSorted());
    expect(t.step).toBeGreaterThan(step);
    expect(t.round!.hands[view(t, "a").turn[0]!]).toContain("2c");
  });

  it.each([3, 4, 5])("is played to the end by %i people", (count) => {
    const ids = ["a", "b", "c", "d", "e"].slice(0, count);
    for (let game = 0; game < 4; game += 1) {
      const t = playing(ids, { rules: { goal: 25 } });
      for (let i = 0; t.phase !== "between" && i < 5_000; i += 1) {
        const taken = Object.values(t.round!.taken).flat();
        const all = [...taken, ...Object.values(t.round!.hands).flat()];
        const open = t.round!.trick.length % count ? t.round!.trick : [];
        expect(all.length + open.length).toBe(everyCard().length - { 3: 1, 4: 0, 5: 2 }[count]!);
        if (t.phase === "shown") {
          expect([26, 26 * (count - 1)]).toContain(
            t.players.reduce((sum, { gained }) => sum + gained!, 0),
          );
          act(t, "a", { do: "next" });
        } else for (const id of hearts.turn(t).waitingOn) pressFirst(t, id);
      }
      const lowest = Math.min(...t.players.map(({ points }) => points));
      expect(t.players.find(({ id }) => id === t.winner)!.points).toBe(lowest);
      expect(hearts.ended(t)!.players.toSorted()).toEqual(ids);
      expect(heartsHeadline(view(t, t.winner), 25).title).toBe("You win");
    }
  });

  it("is played well by the computer", () => {
    const points = { hard: 0, easy: 0 };
    // It takes about 0.71 of the points. With 300 games luck alone brought it over 0.8 once in 40 runs.
    for (let game = 0; game < 2000; game += 1) {
      const ids = ["a", "b", "c", "d"];
      const now = heartsRules.deal(ids, () => true, (game % 4) + 1, null, quiet);
      for (let [id] = heartsRules.waitingFor(now); id; [id] = heartsRules.waitingFor(now)) {
        heartsRules.play(now, id, id === "a" || id === "c", quiet);
      }
      const { a, b, c, d } = heartsRules.points(now);
      points.hard += a! + c!;
      points.easy += b! + d!;
    }
    expect(points.hard).toBeLessThan(points.easy * 0.8);
  });

  it("plays on for whoever is away or leaves, and waits when nobody is there", () => {
    const t = playing(["a", "b", "c"], { each: 2 });
    for (const id of ["a", "b", "c"]) pressFirst(t, id);
    const [first] = hearts.turn(t).waitingOn;
    expect(hearts.turn(t).ms).toBeUndefined();
    hearts.timeOut(t, first!);
    expect(view(t, first!).me!.away).toBe(true);
    const rest = ["a", "b", "c"].filter((id) => id !== first);
    hearts.leave(t, rest[0]!);
    expect(hearts.totals(t).find(({ id }) => id === rest[0])).toMatchObject({ balance: -2 });
    // The clock is short while the computer plays for them.
    for (let i = 0; hearts.turn(t).waitingOn[0] !== rest[1] && i < 9; i += 1) {
      expect(hearts.turn(t).ms).toBeLessThan(5_000);
      hearts.timeOut(t, hearts.turn(t).waitingOn[0]!);
    }
    hearts.timeOut(t, rest[1]!);
    expect(hearts.turn(t).waitingOn).toEqual([]);
    expect(heartsHeadline(view(t, null), 50).title).toBe("Waiting");
    const { step } = t;
    act(t, first!, { do: "back" });
    expect(t.step).toBeGreaterThan(step);
    expect(hearts.turn(t).waitingOn).not.toEqual([]);
    // The last one there has won.
    hearts.leave(t, first!);
    expect([t.phase, t.winner]).toEqual(["between", rest[1]]);
    expect(hearts.totals(t).reduce((sum, { balance }) => sum + balance, 0)).toBe(0);
    const stakes = { kind: "currency", text: null, each: 2, paid: true } as const;
    expect(pointsDues(view(t, rest[1]!), stakes)).toBe(
      "Everybody else owes you 2 local currency each. The game moves it by itself.",
    );
  });

  it("passes for whoever ran out of time, and goes on", () => {
    const t = playing(["a", "b", "c", "d"]);
    pressFirst(t, "a");
    for (const id of hearts.turn(t).waitingOn) hearts.timeOut(t, id);
    expect(t.round!.isPassing).toBe(false);
    expect(t.seats.filter(({ away }) => away)).toHaveLength(3);
  });

  it("stops without a winner when only computers are left", () => {
    const t = seated(["a"], { computers: 3 });
    hearts.leave(t, "a");
    expect([t.phase, t.winner]).toEqual(["between", null]);
    expect(hearts.ended(t)!.players).toEqual([]);
    expect(hearts.totals(t).every(({ id }) => !isComputer(id))).toBe(true);
  });

  it("asks for what can be lost before each game", () => {
    const t = hearts.create({ ...PLAIN_SETUP, each: 5 });
    expect(() => hearts.sit(t, person("a"), 4)).toThrow("need 5 in your bag");
  });

  it("offers the only card there is, and explains itself", () => {
    const t = playing(["a", "b", "c"]);
    for (const id of ["a", "b", "c"]) pressFirst(t, id);
    const [first] = hearts.turn(t).waitingOn;
    const now = view(t, first!);
    expect(cardsReady(now, [])).toEqual([now.round!.legal[0]]);
    expect(heartsChoices(now, reader)).toMatchObject({
      say: "You have the lowest club, so you start with it.",
      buttons: [{ off: false }],
    });
    expect(heartsHow({ moon: false }, reader.stakes).join(" ")).not.toContain("every point");
  });
});
