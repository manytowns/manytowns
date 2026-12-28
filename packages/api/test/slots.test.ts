import { describe, expect, it } from "vitest";
import {
  mostOut,
  paysOut,
  REEL,
  slotsChoices,
  slotsHow,
  STOPS,
  type SlotsView,
} from "../src/chat/rp-slots.ts";
import { gameKind, PLAIN_SETUP, readSetup, type Setup } from "../src/chat/rp-table-games.ts";
import { slots, type SlotsState } from "../src/game-tables/slots.ts";

const TOTAL = STOPS.reduce((sum: number, one) => sum + one, 0);
const fun = { kind: "fun", text: null } as const;
function seated(ids: string[], setup: Partial<Setup> = {}, spare = Infinity): SlotsState {
  const t = slots.create({ ...PLAIN_SETUP, ...setup });
  for (const id of ids) slots.sit(t, { id, name: id.toUpperCase(), face: null }, spare);
  return t;
}
const spin = (t: SlotsState, id: string, bet: unknown = 1, spins?: number, house = Infinity) =>
  slots.act(
    t,
    id,
    { do: "spin", bet, spins: spins ?? t.seats.find((seat) => seat.id === id)!.spins },
    Infinity,
    house,
  );

/** Every way the reels can stop, with how often it does. */
function eachStop(see: (reels: number[], often: number) => void): void {
  for (const [a, x] of STOPS.entries())
    for (const [b, y] of STOPS.entries())
      for (const [c, z] of STOPS.entries()) see([a, b, c], (x * y * z) / TOTAL ** 3);
}

describe("what a machine pays back", () => {
  it("is what it says", () => {
    const { of } = gameKind("slots")!.rules.find(({ key }) => key === "back")!;
    for (const back of of!) {
      let sum = 0;
      eachStop((reels, often) => (sum += often * paysOut(reels, back)));
      expect(Math.round(sum * 100)).toBe(back);
      expect(slotsHow({ back }).join(" ")).toContain(`about ${back} of every 100`);
    }
  });

  it("pays something about one time in four, and never less than went in", () => {
    let hits = 0;
    eachStop((reels, often) => {
      const out = paysOut(reels, 93);
      if (out) hits += often;
      expect(out === 0 || out > 1).toBe(true);
    });
    expect(hits).toBeGreaterThan(0.22);
    expect(hits).toBeLessThan(0.28);
  });

  it("stops the reels as often as it should", () => {
    const t = seated(["a"]);
    const seen = REEL.map(() => 0);
    for (let i = 0; i < 20_000; i += 1) {
      t.seats[0]!.chips = 50;
      spin(t, "a");
      for (const place of t.seats[0]!.reels!) seen[place]! += 1;
    }
    STOPS.forEach((stops, i) => expect(seen[i]! / 60_000).toBeCloseTo(stops / TOTAL, 1));
  });
});

describe("a row of machines", () => {
  it("takes the chips, pays, and turns once for two presses", () => {
    const t = seated(["a", "b"]);
    spin(t, "a", 3, 0);
    const { chips, out } = t.seats[0]!;
    expect(chips).toBe(50 - 3 + out);
    spin(t, "a", 3, 0);
    expect(t.seats[0]).toMatchObject({ chips, spins: 1 });
    expect(slots.ended(t)).toMatchObject({ round: 1, players: ["a"] });
    expect(slots.totals(t)[0]).toMatchObject({ bought: 50, balance: out - 3 });
    // Nobody waits for anybody.
    expect(slots.turn(t).waitingOn).toEqual([]);
    spin(t, "b");
    expect(slots.ended(t)).toMatchObject({ round: 2, players: ["b"] });
  });

  it("refuses bets that make no sense", () => {
    const t = seated(["a"], { most: 2 });
    for (const bet of [0, -1, 0.5, "1", 3, undefined, NaN]) {
      expect(() => spin(t, "a", bet === undefined ? null : bet)).toThrow();
    }
    t.seats[0]!.chips = 1;
    expect(() => spin(t, "a", 2)).toThrow("that many");
    expect(() => spin(seated(["a"]), "b")).toThrow();
  });

  it("only takes a bet when the house can pay the largest win", () => {
    const t = seated(["a"]);
    const most = mostOut(93) - 1;
    expect(() => spin(t, "a", 1, undefined, most - 1)).toThrow("couldn't pay");
    spin(t, "a", 1, undefined, most);
    expect(() => spin(t, "a", 2, undefined, most)).toThrow("couldn't pay");
  });

  it("gives no more chips than the person can pay for", () => {
    const t = seated(["a"], {}, 7);
    expect(t.seats[0]!.chips).toBe(7);
    expect(() => slots.act(t, "a", { do: "buy" }, 10)).toThrow("still have");
    t.seats[0]!.chips = 0;
    expect(() => slots.act(t, "a", { do: "buy" }, 0)).toThrow("in your bag");
    slots.act(t, "a", { do: "buy" }, 3);
    expect(t.seats[0]).toMatchObject({ chips: 3, bought: 10 });
  });

  it("is only against the house, so never for something people name", () => {
    const kind = gameKind("slots")!;
    expect(readSetup(kind, "own", {}, true)).toBeNull();
    expect(readSetup(kind, "currency", {}, false)).toBeNull();
    expect(readSetup(kind, "currency", {}, true)).not.toBeNull();
  });

  it("offers what the reader has chips for", () => {
    const t = seated(["a"]);
    const labels = () =>
      slotsChoices(slots.view(t, "a") as SlotsView, { rules: {}, stakes: fun }).buttons.map(
        ({ id }) => id,
      );
    expect(labels()).toEqual(["spin-1", "spin-2", "spin-3"]);
    t.seats[0]!.chips = 2;
    expect(labels()).toEqual(["spin-1", "spin-2"]);
    t.seats[0]!.chips = 0;
    expect(labels()).toEqual(["buy"]);
  });
});
