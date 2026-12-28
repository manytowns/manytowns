import { describe, expect, it } from "vitest";
import {
  DOUBLE_ZERO,
  isOff,
  paysFor,
  placeOf,
  rouletteRisk,
  settle,
  SPOTS,
  spotName,
  wheelOf,
  type RouletteView,
} from "../src/chat/rp-roulette.ts";
import { PLAIN_SETUP, type Setup } from "../src/chat/rp-table-games.ts";
import type { BankState } from "../src/game-tables/bank-game.ts";
import { roulette } from "../src/game-tables/roulette.ts";
import type { TableAction } from "../src/game-tables/table-game.ts";

const all = Array.from({ length: SPOTS }, (_, spot) => spot);
const spotOf = (name: string): number => all.find((spot) => spotName(spot) === name)!;
const on = (bets: Record<string, number>): number[] => {
  const chips = Array<number>(SPOTS).fill(0);
  for (const [name, n] of Object.entries(bets)) chips[spotOf(name)] = n;
  return chips;
};
const act = (t: BankState, id: string, move: TableAction, house = Infinity) =>
  roulette.act(t, id, { game: t.rounds, ...move }, Infinity, house);
function seated(ids: string[], setup: Partial<Setup> = {}): BankState {
  const t = roulette.create({ ...PLAIN_SETUP, ...setup });
  for (const id of ids) roulette.sit(t, { id, name: id.toUpperCase(), face: null }, Infinity);
  return t;
}
const house = { rules: { turns: false } };
const view = (t: BankState, id: string) => roulette.view(t, id) as RouletteView;

describe("what a bet on roulette pays", () => {
  it("has every number once on each wheel", () => {
    const numbers = Array.from({ length: 36 }, (_, i) => i + 1);
    const sorted = (zeros: number) => [...wheelOf(zeros)].sort((a, b) => a - b);
    expect(sorted(0)).toEqual(numbers);
    expect(sorted(1)).toEqual([0, ...numbers]);
    expect(sorted(2)).toEqual([0, ...numbers, DOUBLE_ZERO]);
  });

  it("gives every bet the same edge, which is only what the zeros bring", () => {
    for (const zeros of [0, 1, 2]) {
      const wheel = wheelOf(zeros);
      for (const spot of all.filter((one) => !isOff({ zeros }, one))) {
        const bets = all.map((one) => Number(one === spot));
        const won = wheel.reduce((sum, pocket) => sum + settle(bets, pocket), 0);
        expect(won, `${spotName(spot)} with ${zeros}`).toBe(0 - zeros);
      }
    }
  });

  it("knows the worst that can happen to the bank", () => {
    expect(rouletteRisk(on({ "17": 1 }))).toBe(35);
    expect(rouletteRisk(on({ red: 2, black: 2 }))).toBe(0);
    expect(rouletteRisk(on({ red: 2, "1 to 12": 1, "1": 1 }))).toBe(39);
    expect(paysFor(spotOf("the first column"))).toBe(2);
  });

  it("puts no two spots in the same place on the cloth", () => {
    for (const zeros of [0, 1, 2]) {
      for (const shape of [0, 1] as const) {
        const taken = new Set<string>();
        for (const spot of all.filter((one) => !isOff({ zeros }, one))) {
          const [row, col, down, right] = placeOf(spot, zeros)[shape].split("/");
          const end = (from: string, to: string): number =>
            to.startsWith("span") ? Number(from) + Number(to.slice(5)) : Number(to);
          for (let y = Number(row); y < end(row!, down!); y += 1) {
            for (let x = Number(col); x < end(col!, right!); x += 1) {
              expect(taken.has(`${y} ${x}`), `${spotName(spot)} at ${y} ${x}`).toBe(false);
              taken.add(`${y} ${x}`);
            }
          }
        }
      }
    }
  });
});

describe("a round of roulette", () => {
  it("throws the ball once everybody has bet, and keeps every chip on the table", () => {
    for (let round = 0; round < 100; round += 1) {
      const t = seated(["a", "b"]);
      act(t, "a", { do: "deal" });
      const bets = on({ red: 3, "17": 1, "25 to 36": 1 });
      act(t, "b", { do: "bet", bets });
      const won = settle(bets, t.dice[0]!);
      expect(t.seats.map(({ chips }) => chips)).toEqual([100 - won, 100 + won]);
      expect(roulette.ended(t)).toMatchObject({ round: 1, winners: [won > 0 ? "b" : "a"] });
    }
  });

  it("refuses what the bank could not pay, and takes what it could", () => {
    const t = seated(["a", "b", "c"]);
    act(t, "a", { do: "deal" });
    expect(view(t, "b").me!.cover).toBe(50);
    expect(() => act(t, "b", { do: "bet", bets: on({ "17": 2 }) })).toThrow("couldn't pay");
    act(t, "b", { do: "bet", bets: on({ "17": 1, "18": 1, red: 5 }) });
  });

  it("holds bets to what the house has, and closes when it has nothing", () => {
    const t = seated(["a"], house);
    expect(() => act(t, "a", { do: "deal" }, 0)).toThrow("can't pay");
    const u = seated(["a"], { ...house, dealer: "Mrs. Finch", most: 4 });
    act(u, "a", { do: "deal" }, 40);
    expect(view(u, "a").bank!.name).toBe("Mrs. Finch");
    expect(view(u, "a").me).toMatchObject({ most: 4, cover: 40 });
    expect(() => act(u, "a", { do: "bet", bets: on({ "17": 2 }) })).toThrow("couldn't pay");
    expect(() => act(u, "a", { do: "bet", bets: on({ red: 5 }) })).toThrow("up to 4");
    act(u, "a", { do: "bet", bets: on({ red: 4 }) });
  });

  it("has no place for a zero that isn't on the wheel", () => {
    const t = seated(["a"], house);
    act(t, "a", { do: "deal" });
    expect(() => act(t, "a", { do: "bet", bets: on({ "00": 1 }) })).toThrow();
    const u = seated(["a"], { rules: { turns: false, zeros: 0 } });
    act(u, "a", { do: "deal" });
    expect(() => act(u, "a", { do: "bet", bets: on({ "0": 1 }) })).toThrow();
  });

  it("has the computer bet only what the bank can pay", () => {
    for (let game = 0; game < 40; game += 1) {
      const t = seated(["a"], { computers: 3, rules: { chips: 50, zeros: 0 } });
      act(t, "a", { do: "deal" });
      for (const { bets, id } of t.seats) {
        if (id === t.bank || !bets) continue;
        expect(rouletteRisk(bets)).toBeLessThanOrEqual(16);
        expect(bets[0]! + bets[DOUBLE_ZERO]!).toBe(0);
      }
    }
  });
});
