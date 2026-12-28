import { randomInt } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  farkleChoices,
  farkleDues,
  farkleHow,
  onlyChoice,
  type FarkleReader,
  type FarkleView,
} from "../src/chat/rp-farkle.ts";
import { group, score, scoring, toggle } from "../src/chat/rp-farkle-rules.ts";
import { PLAIN_SETUP, type Setup } from "../src/chat/rp-table-games.ts";
import { isComputer } from "../src/game-tables/computers.ts";
import { farkle, type FarkleState } from "../src/game-tables/farkle.ts";
import type { TableAction } from "../src/game-tables/table-game.ts";

/** The dice are real ones, unless a test sets them: then they fall the same way every time. */
const fixed = vi.hoisted(() => ({ next: undefined as (() => number) | undefined }));
vi.mock("node:crypto", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:crypto")>();
  const randomInt = (low: number, high?: number): number => {
    const [from, to] = high === undefined ? [0, low] : [low, high];
    return fixed.next ? from + Math.floor(fixed.next() * (to - from)) : real.randomInt(from, to);
  };
  return { ...real, randomInt };
});
afterEach(() => {
  fixed.next = undefined;
});
/** Numbers from 0 up to 1 that look random and are the same for the same seed (mulberry32). */
function repeatable(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });
function seated(ids: string[], setup: Partial<Setup> = {}, spare = Infinity): FarkleState {
  const t = farkle.create({ ...PLAIN_SETUP, ...setup });
  for (const id of ids) farkle.sit(t, person(id), spare);
  return t;
}
const act = (t: FarkleState, id: string, move: TableAction, spare = Infinity) =>
  farkle.act(t, id, { game: t.games, step: t.step, ...move }, spare);
const turn = (t: FarkleState) => t.players[t.turn]!.id;
const points = (t: FarkleState, id: string) => t.players.find((one) => one.id === id)!.points;
const view = (t: FarkleState, id: string | null) => farkle.view(t, id) as FarkleView;
/** A game between these people, with the first one to throw first. */
function playing(ids: string[], setup: Partial<Setup> = {}): FarkleState {
  const t = seated(ids, setup);
  act(t, ids[0]!, { do: "start" });
  t.players.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  t.turn = 0;
  return t;
}
/** Throw, with these dice coming up. */
function throwing(t: FarkleState, dice: number[], picked: number[] = []): void {
  act(t, turn(t), { do: "throw", picked });
  t.dice = dice;
}
const keepOne = (t: FarkleState) => {
  throwing(t, [1, 2, 2, 3, 4, 6]);
  act(t, turn(t), { do: "keep", picked: [0] });
};

describe("what scores in Farkle", () => {
  it.each([
    [[1], 100],
    [[5], 50],
    [[1, 1, 5], 250],
    [[1, 1, 1], 1000],
    [[2, 2, 2], 200],
    [[6, 6, 6], 600],
    [[4, 4, 4, 4], 800],
    [[4, 4, 4, 4, 4], 1600],
    [[1, 2, 3, 4, 5, 6], 1500],
    [[2, 2, 3, 3, 6, 6], 1500],
    [[2, 2, 2, 2, 3, 3], 1500],
    [[1, 1, 1, 1, 5, 5], 2100],
    [[2], 0],
    [[1, 2], 0],
    [[], 0],
  ])("%j is worth %i", (dice, worth) => expect(score(dice)).toBe(worth));

  it("marks a die for scoring exactly when some set with it does", () => {
    for (let n = 0; n < 2_000; n += 1) {
      const dice = Array.from({ length: 1 + randomInt(6) }, () => randomInt(1, 7));
      const inSet = new Set<number>();
      for (let mask = 1; mask < 1 << dice.length; mask += 1) {
        const places = dice.map((_, i) => i).filter((i) => mask & (1 << i));
        if (score(places.map((i) => dice[i]!))) for (const i of places) inSet.add(i);
      }
      expect(new Set(scoring(dice))).toEqual(inSet);
      if (inSet.size > 0) expect(score(scoring(dice).map((i) => dice[i]!))).toBeGreaterThan(0);
      // However somebody taps, what is picked always scores.
      let picked: number[] = [];
      for (let tap = 0; tap < 8; tap += 1) {
        picked = toggle(dice, picked, randomInt(dice.length));
        if (picked.length) expect(score(picked.map((i) => dice[i]!))).toBeGreaterThan(0);
      }
    }
  });

  it("picks for the player when there is only one thing to set aside", () => {
    expect(onlyChoice([1, 2, 3, 3, 4, 6])).toEqual([0]);
    expect(onlyChoice([4, 4, 4, 2, 3, 3])).toEqual([0, 1, 2]);
    expect(onlyChoice([1, 5, 2, 3, 3, 4])).toEqual([]);
    expect(group([2, 3], 0)).toBeNull();
  });
});

describe("a game of Farkle", () => {
  it("adds up a turn, and gives all the dice back once every one scored", () => {
    const t = playing(["a", "b"]);
    throwing(t, [1, 5, 2, 3, 4, 4]);
    throwing(t, [2, 2, 2, 5, 5], [0]);
    expect([t.pot, t.aside]).toEqual([100, [1]]);
    act(t, "a", { do: "throw", picked: [0, 1, 2, 3, 4] });
    expect(t.pot).toBe(400);
    expect(t.dice).toHaveLength(6);
    expect(t.aside).toEqual([]);
    t.dice = [1, 1, 1, 2, 3, 4];
    act(t, "a", { do: "keep", picked: [0, 1, 2] });
    expect(points(t, "a")).toBe(1400);
    expect(turn(t)).toBe("b");
  });

  it("refuses what doesn't score, isn't theirs or comes too late", () => {
    const t = playing(["a", "b"]);
    expect(() => act(t, "b", { do: "throw" })).toThrow("moved on");
    expect(() => act(t, "a", { do: "keep" })).toThrow("nothing to keep");
    throwing(t, [1, 2, 2, 3, 4, 6]);
    for (const picked of [[], [1], [0, 1], [0, 0], [9], ["0"], "0"]) {
      expect(() => act(structuredClone(t), "a", { do: "keep", picked })).toThrow();
    }
    expect(() => act(t, "a", { do: "keep", picked: [0], step: t.step - 1 })).toThrow("moved on");
    expect(() => act(t, "a", { do: "pass" })).toThrow();
    expect(() => act(t, "z", { do: "throw" })).toThrow("not sitting");
  });

  it("loses the turn's points when nothing scores", () => {
    const t = playing(["a", "b"]);
    throwing(t, [1, 2, 2, 3, 4, 6]);
    throwing(t, [2, 3, 3, 4, 6], [0]);
    expect(view(t, "a").isBust).toBe(true);
    expect(() => act(t, "a", { do: "keep", picked: [] })).toThrow("Nothing scores");
    act(t, "a", { do: "pass" });
    expect([points(t, "a"), turn(t)]).toEqual([0, "b"]);
    expect(t.log.at(-1)).toMatchObject({ who: "A", text: "farkles and loses 100." });
  });

  it("gives everybody else one more turn, and a tie doesn't beat the leader", () => {
    const t = playing(["a", "b", "c"], { rules: { goal: 2_500 } });
    t.players[0]!.points = 2_400;
    t.players[1]!.points = 2_400;
    keepOne(t);
    expect(view(t, "b")).toMatchObject({ leader: "a", need: 101, best: 2_500 });
    throwing(t, [1, 2, 2, 3, 4, 6]);
    expect(() => act(t, "b", { do: "keep", picked: [0] })).toThrow("need 101");
    throwing(t, [2, 3, 3, 4, 6], [0]);
    act(t, "b", { do: "pass" });
    expect(t.phase).toBe("playing");
    throwing(t, [2, 2, 3, 4, 4, 6]);
    act(t, "c", { do: "pass" });
    expect(t).toMatchObject({ phase: "between", winner: "a" });
    expect(farkle.debts!(t)).toEqual([
      { from: "B", to: "A", chips: 1 },
      { from: "C", to: "A", chips: 1 },
    ]);
  });

  it("keeps to the house rules", () => {
    const t = playing(["a", "b"], { rules: { dice: 5, start: true, strikes: true } });
    act(t, "a", { do: "throw" });
    expect(t.dice).toHaveLength(5);
    t.dice = [1, 2, 3, 4, 6];
    expect(() => act(t, "a", { do: "keep", picked: [0] })).toThrow("need 500");
    t.players[0]!.points = 700;
    act(t, "a", { do: "keep", picked: [0] });
    t.turn = 0;
    for (const left of [800, 800, 300]) {
      throwing(t, [2, 3, 4, 6, 6]);
      act(t, "a", { do: "pass" });
      expect(points(t, "a")).toBe(left);
      t.turn = 0;
    }
    expect(t.players[0]!.farkles).toBe(0);
  });

  it("starts the next game with whoever comes after the last one to start", () => {
    const t = playing(["a", "b", "c"]);
    t.players[0]!.points = 9_000;
    keepOne(t);
    for (const id of ["b", "c"]) {
      throwing(t, [2, 2, 3, 4, 4, 6]);
      act(t, id, { do: "pass" });
    }
    farkle.sit(t, person("d"), 0);
    act(t, "a", { do: "again" });
    act(t, "c", { do: "again" });
    expect(t.phase).toBe("between");
    expect(view(t, "a").canStart).toBe(true);
    // B doesn't answer, so the others start without them.
    act(t, "c", { do: "start" });
    expect(t.players.map(({ id }) => id)).toEqual(["c", "d", "a"]);
    expect(view(t, "b").me).toMatchObject({ isPlaying: false, in: false });
  });
});

describe("coming to a game of Farkle, and going", () => {
  it("keeps the points of somebody who ran out of time, and passes their turns", () => {
    const t = playing(["a", "b", "c"]);
    throwing(t, [1, 5, 2, 3, 4, 4]);
    farkle.timeOut(t, "a");
    expect([points(t, "a"), turn(t)]).toEqual([150, "b"]);
    keepOne(t);
    keepOne(t);
    expect(turn(t)).toBe("b");
    act(t, "a", { do: "back" });
    keepOne(t);
    keepOne(t);
    expect(turn(t)).toBe("a");
  });

  it("waits when nobody is there, and goes on with whoever comes back", () => {
    const t = playing(["a", "b"]);
    farkle.timeOut(t, "a");
    farkle.timeOut(t, "b");
    expect(farkle.turn(t).waitingOn).toEqual([]);
    expect(view(t, null).isPaused).toBe(true);
    act(t, "b", { do: "back" });
    expect(farkle.turn(t).waitingOn).toEqual(["b"]);
  });

  it("only looks away from a farkle for a moment, without sending anybody away", () => {
    const t = playing(["a", "b"]);
    throwing(t, [2, 2, 3, 4, 4, 6]);
    expect(farkle.turn(t).ms).toBeLessThan(farkle.turnMs);
    farkle.timeOut(t, "a");
    expect([turn(t), t.seats[0]!.away]).toEqual(["b", false]);
  });

  it("still counts for somebody who leaves after throwing, but not before", () => {
    const pay = playing(["a", "b", "c"], { each: 3 });
    keepOne(pay);
    farkle.leave(pay, "c");
    farkle.leave(pay, "a");
    expect(pay).toMatchObject({ phase: "between", winner: "b" });
    const balances = (t: FarkleState) => farkle.totals(t).map(({ balance }) => balance);
    expect(balances(pay)).toEqual([-3, 3, 0]);

    const early = playing(["a", "b"], { each: 3 });
    farkle.leave(early, "a");
    expect(early.winner).toBeNull();
    expect(balances(early)).toEqual([0, 0]);
  });

  it("asks for what a game can cost, and counts a game somebody left as lost", () => {
    const t = playing(["a", "b", "c"], { each: 4 });
    expect(() => farkle.sit(t, person("d"), 3)).toThrow("need 4 local currency");
    const at = (id: string) => farkle.totals(t).find((one) => one.id === id)!;
    expect(at("a")).toMatchObject({ bought: 4, balance: 0 });
    keepOne(t);
    farkle.leave(t, "a");
    expect(at("a")).toMatchObject({ bought: 4, balance: -4, left: true });
    // Back at the table, the game they left and the next one are both spoken for.
    farkle.sit(t, person("a"), 4);
    expect(at("a").bought).toBe(8);
    farkle.stop!(t);
    expect(at("a").balance).toBe(0);
  });

  it("ends the last round when whoever started it has left", () => {
    const t = playing(["a", "b", "c"], { rules: { goal: 2_500 } });
    t.players[0]!.points = 2_400;
    keepOne(t);
    farkle.leave(t, "a");
    keepOne(t);
    expect(t.phase).toBe("playing");
    throwing(t, [5, 2, 2, 3, 4, 6]);
    expect(() => act(t, "c", { do: "keep", picked: [0] })).toThrow("need 101");
    t.dice = [2, 2, 3, 4, 4, 6];
    act(t, "c", { do: "pass" });
    expect(t.winner).toBe("b");
  });
});

describe("Quick Fingers on dice", () => {
  it("throws one die again, once a throw, and can save a farkle", () => {
    const t = playing(["a", "b"]);
    const bend = (id: string, die: unknown) =>
      farkle.bend!(t, id, { do: "bend", step: t.step, die }, "Sleight of Hand");
    expect(() => bend("a", 0)).toThrow("Pick a die");
    throwing(t, [2, 2, 3, 4, 4, 6]);
    expect(() => bend("b", 0)).toThrow("moved on");
    expect(() => bend("a", 6)).toThrow("Pick a die");
    bend("a", 0);
    expect(t.dice.slice(1)).toEqual([2, 3, 4, 4, 6]);
    expect(t.log.at(-1)!.text).toContain('calls "Sleight of Hand" and throws the 2 again.');
    expect(() => bend("a", 0)).toThrow("once each throw");
    t.dice[0] = 1;
    expect(view(t, "a").isBust).toBe(false);
    act(t, "a", { do: "throw", picked: [0] });
    expect(() => bend("a", 0)).not.toThrow();
  });
});

describe("computer players at Farkle", () => {
  it("start at once against one person, and give their seats to people", () => {
    const t = seated(["a"], { computers: 2 });
    expect(t.phase).toBe("playing");
    expect(t.players).toHaveLength(3);
    farkle.sit(t, person("b"), 0);
    expect(t.players).toHaveLength(3);
    farkle.stop!(t);
    act(t, "a", { do: "again" });
    expect(t.players.map(({ id }) => id).sort()).toEqual(["a", "b", "computer-1"]);
    expect(farkle.totals(t).map(({ id }) => id)).toEqual(["a", "b"]);
  });

  it("play whole games by themselves, and the hard one does better", () => {
    fixed.next = repeatable(1);
    let hardWins = 0;
    const GAMES = 120;
    for (let game = 0; game < GAMES; game += 1) {
      const t = playing(["a", "b"], { rules: { goal: 2_500, start: game % 2 === 0 } });
      t.players = [
        { ...t.players[0]!, id: "computer-1" },
        { ...t.players[1]!, id: "computer-2" },
      ];
      t.seats = [{ ...t.seats[0]!, in: false }];
      // Somebody has to be at the screen for the computer to go on.
      t.players.push({ ...t.players[0]!, id: "a", threw: false });
      for (let step = 0; t.phase === "playing" && step < 5_000; step += 1) {
        const id = turn(t);
        if (!isComputer(id)) {
          throwing(t, [2, 2, 3, 4, 4, 6]);
          act(t, id, { do: "pass" });
          continue;
        }
        t.setup.hard = id === "computer-1";
        farkle.timeOut(t, id);
        expect(t.aside.length + t.dice.length).toBeLessThanOrEqual(6);
      }
      expect(t.phase).toBe("between");
      if (t.winner === "computer-1") hardWins += 1;
    }
    expect(hardWins).toBeGreaterThan(GAMES / 2);
  });

  it("stop when the last person leaves", () => {
    const t = seated(["a"], { computers: 3 });
    farkle.leave(t, "a");
    expect(t.phase).toBe("between");
    expect(farkle.turn(t).waitingOn).toEqual([]);
  });
});

describe("Farkle at random", () => {
  it("holds together, whatever people do", () => {
    for (let game = 0; game < 60; game += 1) {
      const ids = ["a", "b", "c", "d", "e"].slice(0, 2 + randomInt(4));
      const each = randomInt(2) * 2;
      const rules = { goal: 2_500, dice: 5 + randomInt(2), strikes: randomInt(2) === 1 };
      const t = seated(ids, { each, rules, computers: each ? 0 : randomInt(4) });
      for (let step = 0; step < 250; step += 1) {
        const id = ids[randomInt(ids.length)]!;
        const seat = t.seats.find((one) => one.id === id)!;
        const luck = randomInt(40);
        if (seat.left) farkle.sit(t, person(id), 99);
        else if (luck === 0) farkle.leave(t, id);
        else if (luck === 1) act(t, id, { do: "back" });
        else if (t.phase === "between") {
          act(t, id, { do: "again" });
          if (t.phase === "between" && view(t, id).canStart) act(t, id, { do: "start" });
        } else {
          const [who] = farkle.turn(t).waitingOn;
          if (!who) act(t, id, { do: "back" });
          else if (luck < 5 || isComputer(who)) farkle.timeOut(t, who);
          else if (view(t, who).isBust) act(t, who, { do: "pass" });
          else {
            const picked = scoring(t.dice);
            const now = view(t, who);
            const total = t.pot + score(picked.map((i) => t.dice[i]!));
            const canKeep = total > 0 && total >= now.need;
            act(t, who, { do: canKeep && luck < 25 ? "keep" : "throw", picked });
          }
        }
        const totals = farkle.totals(t);
        expect(totals.every(({ bought }) => bought >= 0)).toBe(true);
        if (each && t.phase === "between") {
          expect(totals.reduce((sum, { balance }) => sum + balance, 0)).toBe(0);
        }
        expect(JSON.stringify(t).length).toBeLessThan(12_000);
        expect(view(t, id).log.every(({ staffOnly }) => !staffOnly)).toBe(true);
      }
    }
  });
});

describe("what the Farkle screen says", () => {
  const withSkill = (left: number) => ({
    ...{ skill: "Quick Fingers", cost: "1 Luck", of: "Luck" },
    left,
  });
  const reader = (more: Partial<FarkleReader> = {}): FarkleReader => ({
    picked: [],
    mode: null,
    bend: null,
    stakes: { kind: "fun", text: null },
    rules: {},
    ...more,
  });
  const labels = (t: FarkleState, id: string | null, more?: Partial<FarkleReader>) =>
    farkleChoices(view(t, id), reader(more)).buttons.map(({ label }) => label);

  it("offers what can be done now, and nothing to people who only watch", () => {
    const t = seated(["a"]);
    expect(farkleChoices(view(t, "a"), reader()).say).toContain("Waiting for somebody");
    expect(labels(t, null)).toEqual(["Sit down and play"]);
    farkle.sit(t, person("b"), 0);
    expect(labels(t, "b")).toEqual(["Start the game"]);

    const on = playing(["a", "b"]);
    expect(labels(on, "a")).toEqual(["Throw six dice"]);
    expect(labels(on, "b")).toEqual([]);
    expect(labels(on, null)).toEqual(["Sit down for the next game"]);
    throwing(on, [1, 5, 2, 3, 4, 4]);
    expect(labels(on, "a", { picked: [0] })).toEqual(["Throw the other 5", "Keep 100"]);
    expect(farkleChoices(view(on, "a"), reader({ picked: [0] })).say).toContain("1 time in 13");
    expect(labels(on, "a", { bend: withSkill(3) }).at(-1)).toBe("Quick Fingers (1 Luck)");
    expect(labels(on, "a", { bend: withSkill(0) })).toHaveLength(2);
    const change = farkleChoices(view(on, "a"), reader({ bend: withSkill(3), mode: { spot: 2 } }));
    expect(change.buttons[0]).toMatchObject({ path: "bend", move: { do: "bend", die: 2 } });
    expect(farkleHow({ dice: 5 }, reader().stakes, null).join(" ")).toContain("Throw five dice");
  });

  it("says who owes what", () => {
    const own = { kind: "own" as const, text: "a drink" };
    const pays = { kind: "currency" as const, text: null, each: 2 };
    const won = (ids: string[]) => {
      const t = playing(ids);
      Object.assign(t, { phase: "between", winner: "a" });
      return t;
    };
    const three = won(["a", "b", "c"]);
    expect(farkleDues(view(three, "a"), pays)).toContain("else owes you 2 local currency each.");
    expect(farkleDues(view(three, "b"), pays)).toContain("You owe A 2 local currency.");
    expect(farkleDues(view(won(["a", "b"]), "a"), own)).toBe("B owes you: a drink");
    expect(farkleDues(view(three, null), own)).toBe("The others owe A: a drink");
    expect(farkleDues(view(three, "b"), { kind: "fun", text: null })).toBe("");
  });
});
