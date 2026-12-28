import { describe, expect, it } from "vitest";
import {
  dartsHeadline,
  suggested,
  type DartsReader,
  type DartsView,
} from "../src/chat/rp-darts.ts";
import {
  BULL,
  FILL_MS,
  goodAim,
  landing,
  leftAfter,
  middleOf,
  NUMBERS,
  spotAt,
  swayAt,
  SWAY_MS,
  worth,
  type Spot,
} from "../src/chat/rp-darts-rules.ts";
import { choicesAround, duesOf } from "../src/chat/rp-one-winner.ts";
import { PLAIN_SETUP, type Setup } from "../src/chat/rp-table-games.ts";
import { isComputer } from "../src/game-tables/computers.ts";
import { darts, type DartsState } from "../src/game-tables/darts.ts";

const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });
const act = (
  t: DartsState,
  id: string,
  move: { do: string } & Record<string, unknown>,
  spare = Infinity,
) => darts.act(t, id, { game: t.games, step: t.step, ...move }, spare);
const turn = (t: DartsState): string => t.players[t.turn]!.id;
const view = (t: DartsState, id: string | null) => darts.view(t, id) as DartsView;
const best = (t: DartsState) => ({ at: 0, held: t.mark * FILL_MS });
const reader: DartsReader = {
  mode: null,
  stakes: { kind: "fun", text: null },
  rules: {},
};

function playing(ids: string[], setup: Partial<Setup> = {}): DartsState {
  const t = darts.create({ ...PLAIN_SETUP, ...setup });
  for (const id of ids) darts.sit(t, person(id), Infinity);
  if (!t.isOn) act(t, ids[0]!, { do: "start" });
  t.players.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  t.turn = 0;
  return t;
}
/** Throws at the middle of a big part until it goes in, as if that took one dart. */
function hit(t: DartsState, spot: Spot): void {
  for (let tries = 0; tries < 2_000; tries += 1) {
    const copy = structuredClone(t);
    const id = turn(copy);
    act(copy, id, { do: "throw", ...middleOf(spot), ...best(copy) });
    const dart = copy.darts.at(-1) ?? copy.last!.darts.at(-1)!;
    if (dart.number !== spot.number || dart.times !== spot.times) continue;
    Object.assign(t, copy);
    return;
  }
  throw new Error("never hit");
}

const spots: Spot[] = [
  ...NUMBERS.flatMap((number) => [1, 2, 3].map((times) => ({ number, times }))),
  { number: BULL, times: 1 },
  { number: BULL, times: 2 },
];

describe("the dartboard", () => {
  it("has every part where it is aimed at", () => {
    for (const spot of spots) {
      if (spot.number !== BULL) expect(spotAt(middleOf(spot))).toEqual(spot);
    }
    expect(spotAt({ x: 0, y: 0 })).toEqual({ number: BULL, times: 2 });
    expect(spotAt({ x: 9, y: 0 })).toEqual({ number: BULL, times: 1 });
    expect(spotAt({ x: 101, y: 0 }).times).toBe(0);
  });

  it("takes a dart low with too little power, high with too much, and aside with the loop", () => {
    const middle = { x: 0, y: 0 };
    const at = (ms: number, power: number) =>
      landing(middle, { at: ms, held: power * FILL_MS }, 0.7, 0, 0);
    expect(at(0, 0.7).x).toBeCloseTo(0);
    expect(at(0, 0.7).y).toBeCloseTo(0);
    expect(at(0, 0.5).y).toBeGreaterThan(10);
    expect(at(0, 0.9).y).toBeLessThan(-10);
    expect(at(SWAY_MS / 4, 0.7).x).toBeGreaterThan(10);
    expect(at((SWAY_MS * 3) / 4, 0.7).x).toBeLessThan(-5);
  });

  it("loops the aim around the point, back through it from ever other sides", () => {
    const ways = Array.from({ length: 12 }, (_, i) => {
      const [on, past] = [swayAt((i * SWAY_MS) / 2), swayAt((i * SWAY_MS) / 2 + 100)];
      expect(Math.hypot(on.x, on.y)).toBeCloseTo(0);
      return Math.round(Math.atan2(past.y, past.x) * 10);
    });
    expect(new Set(ways).size).toBeGreaterThan(8);
    const far = Array.from({ length: 500 }, (_, i) => swayAt(i * 37));
    expect(Math.max(...far.map(({ x, y }) => Math.hypot(x, y)))).toBeLessThan(24);
    expect(Math.max(...far.map(({ y }) => Math.abs(y)))).toBeGreaterThan(15);
  });

  it("leaves luck the last word, however well it is thrown", () => {
    const treble = { number: 20, times: 3 };
    let hits = 0;
    const steps = 60;
    for (let far = 0; far < steps; far += 1) {
      for (let way = 0; way < steps; way += 1) {
        const point = landing(
          middleOf(treble),
          { at: 0, held: 0.7 * FILL_MS },
          0.7,
          far / steps,
          way / steps,
        );
        if (spotAt(point).times === 3) hits += 1;
      }
    }
    expect(hits / steps ** 2).toBeGreaterThan(0.4);
    expect(hits / steps ** 2).toBeLessThan(0.75);
  });

  it("counts down to exactly nothing", () => {
    expect(leftAfter(40, { number: 20, times: 1 }, false)).toBe(20);
    expect(leftAfter(20, { number: 20, times: 1 }, false)).toBe(0);
    expect(leftAfter(19, { number: 20, times: 1 }, false)).toBeNull();
    expect(leftAfter(20, { number: 20, times: 1 }, true)).toBeNull();
    expect(leftAfter(20, { number: 10, times: 2 }, true)).toBe(0);
    expect(leftAfter(50, { number: BULL, times: 2 }, true)).toBe(0);
    expect(leftAfter(21, { number: 20, times: 1 }, true)).toBeNull();
    expect(leftAfter(21, { number: 20, times: 0 }, true)).toBe(21);
  });

  it("suggests an aim that never goes over and always gets there", () => {
    for (const isDouble of [false, true]) {
      for (let from = isDouble ? 2 : 1; from <= 501; from += 1) {
        let left = from;
        let count = 0;
        while (left > 0) {
          const aim = goodAim(left, isDouble);
          expect(spots, `${left}`).toContainEqual(aim);
          const next = leftAfter(left, aim, isDouble);
          expect(next, `${left} ${isDouble}`).not.toBeNull();
          left = next!;
          count += 1;
          expect(count).toBeLessThan(15);
        }
      }
    }
  });
});

describe("a game of darts", () => {
  it("gives three darts a turn, and takes what they score off", () => {
    const t = playing(["a", "b"]);
    hit(t, { number: 20, times: 1 });
    hit(t, { number: 5, times: 1 });
    expect([turn(t), t.players[0]!.left]).toEqual(["a", 276]);
    hit(t, { number: 1, times: 1 });
    expect([turn(t), t.players[0]!.left]).toEqual(["b", 275]);
    expect(t.last!.darts.map(worth)).toEqual([20, 5, 1]);
    expect(dartsHeadline(view(t, "a"))).toEqual({ title: "B throws", line: "You scored 26." });
    expect(dartsHeadline(view(t, "b")).title).toBe("Your throw");
  });

  it("puts the turn back when somebody goes over, and ends at nothing", () => {
    const t = playing(["a", "b"]);
    t.players[0]!.left = t.before = 25;
    hit(t, { number: 6, times: 1 });
    hit(t, { number: 20, times: 1 });
    expect([turn(t), t.players[0]!.left, t.last!.isOver]).toEqual(["b", 25, true]);
    t.players[1]!.left = t.before = 6;
    hit(t, { number: 6, times: 1 });
    expect([t.isOn, t.winner]).toEqual([false, "b"]);
    expect(darts.ended(t)).toEqual({ round: 1, players: ["b", "a"], winners: ["b"] });
    expect(dartsHeadline(view(t, "b"))).toEqual({ title: "You win", line: "finishing on 6" });
    expect(darts.totals(t).map(({ balance }) => balance)).toEqual([0, 1]);
  });

  it("refuses throws out of turn, twice, at nothing or that make no sense", () => {
    const t = playing(["a", "b"]);
    const good = { do: "throw", x: 0, y: -77, at: 0, held: 900 };
    expect(() => act(t, "b", good)).toThrow("moved on");
    expect(() => act(t, "c", good)).toThrow("not sitting");
    for (const wrong of [{ x: 122 }, { y: "1" }, { x: Number.NaN }, { y: undefined }]) {
      expect(() => act(t, "a", { ...good, ...wrong })).toThrow("Aim at");
    }
    for (const wrong of [{ at: -1 }, { held: undefined }, { at: "0" }, { held: Infinity }]) {
      expect(() => act(t, "a", { ...good, ...wrong }), JSON.stringify(wrong)).toThrow("again");
    }
    const { step } = t;
    act(t, "a", good);
    expect(() => act(t, "a", { ...good, step })).toThrow("moved on");
    act(t, "a", { ...good, at: null, held: null });
    expect(t.darts).toHaveLength(2);
  });

  it("passes the turns of whoever isn't there, and waits when nobody is", () => {
    const t = playing(["a", "b"]);
    darts.timeOut(t, "a");
    expect([turn(t), t.seats[0]!.away]).toEqual(["b", true]);
    darts.timeOut(t, "b");
    expect(darts.turn(t).waitingOn).toEqual([]);
    const { step } = t;
    act(t, "a", { do: "back" });
    expect(turn(t)).toBe("a");
    expect(t.step).toBeGreaterThan(step);
    expect(darts.turn(t).waitingOn).toEqual(["a"]);
  });

  it("goes on without whoever leaves, who owes once they have thrown", () => {
    const t = playing(["a", "b", "c"], { each: 5 });
    hit(t, { number: 20, times: 1 });
    darts.leave(t, "a");
    expect(turn(t)).toBe("b");
    expect(darts.totals(t)[0]).toMatchObject({ balance: -5, bought: 5, left: true });
    // Never threw, so it costs nothing.
    darts.leave(t, "c");
    expect([t.isOn, t.winner]).toEqual([false, "b"]);
    expect(darts.totals(t).map(({ balance }) => balance)).toEqual([-5, 5, 0]);
    expect(duesOf(view(t, "b"), { kind: "currency", text: null, each: 5 })).toContain(
      "A owes you 5 local currency",
    );
  });

  it("lets latecomers in from the next game, and asks for what it can cost", () => {
    const t = playing(["a", "b"], { each: 5 });
    expect(() => darts.sit(t, person("c"), 4)).toThrow("You need 5");
    darts.sit(t, person("c"), 5);
    expect(view(t, "c").me).toMatchObject({ isPlaying: false, in: true });
    expect(choicesAround(view(t, "c"), reader)!.say).toBe("You play in the next game.");
    darts.sit(t, person("d"), 5);
    darts.sit(t, person("e"), 5);
    expect(() => darts.sit(t, person("f"), 5)).toThrow("Every seat");
  });

  it("suggests something to aim at with what is left", () => {
    const t = playing(["a", "b"]);
    expect(suggested(view(t, "a"), reader)).toEqual({ number: 20, times: 3 });
    t.players[0]!.left = 7;
    expect(suggested(view(t, "a"), reader)).toEqual({ number: 7, times: 1 });
  });

  it("is played to the end by computers, good and bad", () => {
    for (const hard of [false, true]) {
      for (const double of [false, true]) {
        const t = playing(["a"], { computers: 2, hard, rules: { double, from: 101 } });
        let turns = 0;
        while (t.isOn && turns < 5_000) {
          const [id] = darts.turn(t).waitingOn;
          if (isComputer(id!)) darts.timeOut(t, id!);
          else act(t, "a", { do: "throw", x: 0, y: 0, at: null, held: null });
          turns += 1;
        }
        expect(t.winner).not.toBeNull();
      }
    }
  });
});
