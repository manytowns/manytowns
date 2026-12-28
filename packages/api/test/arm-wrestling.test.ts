import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  armHeadline,
  cueFor,
  isSameBout,
  lookOf,
  type ArmView,
} from "../src/chat/rp-arm-wrestling.ts";
import {
  freshArm,
  isDown,
  PLAIN_MIGHT,
  push,
  readMight,
  tick,
  TICK_MS,
  type Arms,
  type Might,
} from "../src/chat/rp-arm-wrestling-rules.ts";
import { PLAIN_SETUP, type Setup } from "../src/chat/rp-table-games.ts";
import { armWrestling, type ArmState } from "../src/game-tables/arm-wrestling.ts";

const person = (id: string, might?: Might) => ({
  id,
  name: id.toUpperCase(),
  face: null,
  ...(might ? { might } : {}),
});
const act = (t: ArmState, id: string, move: { do: string } & Record<string, unknown>) =>
  armWrestling.act(t, id, { game: t.games, ...move }, Infinity);
const view = (t: ArmState, id: string | null) => armWrestling.view(t, id) as ArmView;
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

function playing(ids: string[], setup: Partial<Setup> = {}, might?: Might): ArmState {
  const t = armWrestling.create({ ...PLAIN_SETUP, ...setup });
  for (const [i, id] of ids.entries()) {
    armWrestling.sit(t, person(id, i === 0 ? might : undefined), Infinity);
  }
  if (!t.isOn) act(t, ids[0]!, { do: "start" });
  return t;
}
/** Lets time pass the way the table does: it is looked at again when something is due. */
function pass(t: ArmState, ms: number): void {
  const end = Date.now() + ms;
  while (t.isOn) {
    const { ms: wait } = armWrestling.turn(t);
    if (Date.now() + wait! > end) break;
    later(wait!);
    armWrestling.timeOut(t, "");
  }
  vi.setSystemTime(end);
}
const begin = (t: ArmState) => pass(t, armWrestling.turn(t).ms! + TICK_MS);

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 }));
afterEach(() => void vi.useRealTimers());

describe("two arms", () => {
  /** One keeps pushing; the other does what `wants` says. The first one's luck is even. */
  function bout(wants: (arms: Arms) => boolean, luck: number, mights = [PLAIN_MIGHT, PLAIN_MIGHT]) {
    const arms: Arms = { at: 0, both: [freshArm(mights[0]!), freshArm(mights[1]!)], luck };
    for (let i = 0; i < 1_800 && !isDown(arms); i += 1) {
      if (i % 8 === 0) {
        push(arms.both[0], wants(arms));
        push(arms.both[1], true);
      }
      tick(arms);
    }
    return arms.at;
  }

  it("reward waiting until the other one tires over pushing without a pause", () => {
    const waits = ({ both: [mine] }: Arms) => mine.breath > (mine.isPushing ? 0.6 : 0.85);
    const won = Array.from({ length: 200 }, (_, i) => bout(waits, i * 997)).filter((at) => at > 0);
    expect(won.length).toBeGreaterThan(170);
  });

  it("give strength a say without letting it decide", () => {
    const wins = (strength: number) =>
      Array.from({ length: 400 }, (_, i) =>
        bout(() => true, i * 997, [{ strength, stamina: 0 }, PLAIN_MIGHT]),
      ).filter((at) => at > 0).length / 400;
    expect(wins(3)).toBeGreaterThan(wins(0));
    expect(wins(3)).toBeLessThan(0.97);
  });

  it("run out of breath, and can't push before some of it is back", () => {
    const arms: Arms = { at: 0, both: [freshArm(PLAIN_MIGHT), freshArm(PLAIN_MIGHT)] };
    push(arms.both[0], true);
    push(arms.both[1], true);
    while (!arms.both[0].isSpent) tick(arms);
    expect(arms.both[0].isPushing).toBe(false);
    push(arms.both[0], true);
    expect(arms.both[0].isPushing).toBe(false);
    for (let i = 0; i < 80; i += 1) tick(arms);
    push(arms.both[0], true);
    expect(arms.both[0].isPushing).toBe(true);
  });

  it("come with advice that fits how both are doing", () => {
    const arm = (breath: number, isPushing = false, isSpent = false) => ({
      ...freshArm(PLAIN_MIGHT),
      breath,
      isPushing,
      isSpent,
    });
    expect(cueFor(arm(0.6), arm(0.1, true))).toBe("They're tired. Push now!");
    expect(cueFor(arm(0.2, true), arm(0.8))).toContain("Let go!");
    expect(cueFor(arm(0.5), arm(0.8, true))).toBe("Get your breath back.");
    expect(cueFor(arm(0.2, false, true), arm(0.1))).toContain("out of breath");
  });

  it("take whatever a game says about them within bounds", () => {
    expect(readMight({ strength: 9, stamina: -2 })).toEqual({ strength: 3, stamina: 0 });
    expect(readMight({ strength: Number.NaN, stamina: 1.4 })).toEqual({ strength: 0, stamina: 1 });
  });
});

describe("a game of arm wrestling", () => {
  it("starts after a moment, and goes to whoever pushes against nobody", () => {
    const t = playing(["a", "b"]);
    expect(t.stage).toBe("ready");
    act(t, "a", { do: "push", on: true });
    later(2_000);
    expect(view(t, "a")).toMatchObject({ stage: "ready", at: 0 });
    expect(t.arms.both[0].breath).toBe(1);
    begin(t);
    // Held before it began, so it counts from the start.
    expect(t.arms.both[0].isPushing).toBe(true);
    expect(t.stage).toBe("on");
    const pushes = () => {
      act(t, "a", { do: "push", on: true });
      pass(t, 4_000);
      act(t, "a", { do: "push", on: false });
      pass(t, 5_000);
    };
    for (let i = 0; i < 30 && t.isOn; i += 1) pushes();
    expect([t.isOn, t.winner, t.players[0]!.pins]).toEqual([false, "a", 2]);
    expect(armWrestling.ended(t)).toEqual({ round: 1, players: ["a", "b"], winners: ["a"] });
    expect(view(t, "a").at).toBe(1);
    expect(view(t, "b").at).toBe(-1);
    expect(armHeadline(view(t, "b"), 2).title).toBe("A wins");
  });

  it("shows each their own side first, and everybody's breath", () => {
    const t = playing(["a", "b"]);
    begin(t);
    act(t, "a", { do: "push", on: true });
    later(2_500);
    const [mine, theirs, watching] = [view(t, "a"), view(t, "b"), view(t, null)];
    expect([mine.sides, theirs.sides, watching.sides]).toEqual([
      ["a", "b"],
      ["b", "a"],
      ["a", "b"],
    ]);
    expect(mine.at).toBeCloseTo(-theirs.at);
    const has = (one: ArmView, id: string) => one.seats.find((seat) => seat.id === id)!.has!;
    expect(has(mine, "a").breath).toBeLessThan(0.7);
    expect(has(mine, "b").breath).toBe(1);
    expect(has(theirs, "a").breath).toBe(has(mine, "a").breath);
    expect(lookOf(has(theirs, "a"))).toBe("Breathing hard");
    // Looking changes nothing.
    expect(t.arms.both[0].breath).toBe(1);
    expect(isSameBout(mine, view(t, "a"))).toBe(true);
  });

  it("comes out the same however often somebody looks", () => {
    const t = playing(["a", "b"], { rules: { pins: 1 } });
    begin(t);
    act(t, "a", { do: "push", on: true });
    const often = structuredClone(t);
    const started = Date.now();
    pass(t, 20_000);
    vi.setSystemTime(started);
    for (let i = 0; i < 40; i += 1) {
      pass(often, 500);
      view(often, "b");
    }
    expect(often.arms.at).toBeCloseTo(t.arms.at);
    expect(often.winner).toBe(t.winner);
  });

  it("doesn't count when nobody pushes", () => {
    const t = playing(["a", "b"], { each: 5 });
    pass(t, 120_000);
    expect([t.isOn, t.winner]).toEqual([false, null]);
    expect(armWrestling.ended(t)!.players).toEqual([]);
    expect(armWrestling.totals(t).map(({ balance }) => balance)).toEqual([0, 0]);
  });

  it("is won by whoever stays, and seats two", () => {
    const t = playing(["a", "b"], { each: 5 });
    expect(() => armWrestling.sit(t, person("c"), Infinity)).toThrow("Every seat");
    begin(t);
    act(t, "b", { do: "push", on: true });
    armWrestling.leave(t, "b");
    expect([t.isOn, t.winner]).toEqual([false, "a"]);
    expect(armWrestling.totals(t).map(({ balance }) => balance)).toEqual([5, -5]);
    armWrestling.sit(t, person("c"), Infinity);
    act(t, "a", { do: "again" });
    expect([t.isOn, t.games]).toEqual([true, 2]);
  });

  it("shows what a game says about an arm to everybody", () => {
    const t = playing(["a", "b"], {}, { strength: 2, stamina: 1 });
    expect(view(t, "b").seats[0]!.has).toMatchObject({ strength: 2, stamina: 1 });
    expect(view(t, "b").seats[1]!.has).toMatchObject({ strength: 0, stamina: 0 });
  });

  it("is won by a computer when only that one pushes", () => {
    const t = playing(["a"], { computers: 1, hard: true });
    pass(t, 400_000);
    expect([t.isOn, t.winner]).toEqual([false, "computer-1"]);
  });

  it("can be won from an easy computer by pushing all the time", () => {
    let won = 0;
    for (let i = 0; i < 60; i += 1) {
      const t = playing(["a"], { computers: 1, rules: { pins: 1 } });
      begin(t);
      while (t.isOn) {
        const { has } = view(t, "a").seats[0]!;
        if (!has!.isPushing && !has!.isSpent) act(t, "a", { do: "push", on: true });
        pass(t, 300);
      }
      won += Number(t.winner === "a");
    }
    expect(won).toBeGreaterThan(30);
  });

  it("can be played against a computer, who gets tired as well", () => {
    for (const hard of [false, true]) {
      const t = playing(["a"], { computers: 1, hard });
      begin(t);
      let isTired = false;
      for (let i = 0; i < 600 && t.isOn; i += 1) {
        const { has } = view(t, "a").seats[0]!;
        const isOn = has!.isPushing ? has!.breath! > 0.3 : has!.breath! > 0.85;
        if (t.stage === "on" && isOn !== has!.isPushing) act(t, "a", { do: "push", on: isOn });
        pass(t, 300);
        isTired ||= t.arms.both[1].breath < 0.6;
      }
      expect([t.isOn, isTired]).toEqual([false, true]);
      expect(t.winner).not.toBeNull();
    }
  });
});
