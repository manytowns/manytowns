import { describe, expect, it } from "vitest";
import { stakesLine } from "../src/chat/rp-game-table.ts";
import { raffleChoices, type RaffleView } from "../src/chat/rp-raffle.ts";
import {
  gameKind,
  gamesOf,
  PLAIN_SETUP,
  readSetup,
  type Rules,
} from "../src/chat/rp-table-games.ts";
import { raffle, type RaffleState } from "../src/game-tables/raffle.ts";

function seated(ids: string[], rules: Rules = {}, each = 0): RaffleState {
  const t = raffle.create({ ...PLAIN_SETUP, rules, each });
  for (const id of ids) raffle.sit(t, { id, name: id.toUpperCase(), face: null }, Infinity);
  return t;
}
const held = (t: RaffleState, id: string) => t.tickets.filter((one) => one === id).length;
const take = (t: RaffleState, id: string, tickets: unknown = 1, spare = Infinity, had?: number) =>
  raffle.act(t, id, { do: "take", tickets, game: t.games, had: had ?? held(t, id) }, spare);
const press = (t: RaffleState, id: string, what: string, game = t.games) =>
  raffle.act(t, id, { do: what, game }, Infinity);
const balances = (t: RaffleState) =>
  Object.fromEntries(raffle.totals(t).map(({ id, balance }) => [id, balance]));
const view = (t: RaffleState, id: string | null) => raffle.view(t, id) as RaffleView;

describe("a raffle", () => {
  it("gives the pot to the winner, to the coin", () => {
    for (let i = 0; i < 60; i += 1) {
      const t = seated(["h", "a", "b", "c"], { winners: 1 + (i % 3), half: i % 2 === 0 }, 3);
      take(t, "a", 5);
      take(t, "b", 1);
      take(t, "c", 1);
      press(t, "h", "draw");
      const now = balances(t);
      expect(Object.values(now).reduce((sum, one) => sum + one, 0)).toBe(0);
      expect(now.h).toBe(i % 2 === 0 ? 10 : 0);
      expect(new Set(raffle.ended(t)!.winners).size).toBe(1 + (i % 3));
    }
  });

  it("draws every ticket as often as every other", () => {
    let wins = 0;
    for (let i = 0; i < 4_000; i += 1) {
      const t = seated(["h", "a", "b"]);
      take(t, "a", 3);
      take(t, "b", 1);
      press(t, "h", "draw");
      wins += Number(view(t, null).winners[0]!.id === "a");
    }
    expect(wins / 4_000).toBeCloseTo(0.75, 1);
  });

  it("has whoever runs it owe the prize they named", () => {
    const t = seated(["h", "a", "b"], { host: true });
    take(t, "a");
    take(t, "b");
    press(t, "h", "draw");
    const winner = view(t, null).winners[0]!.name;
    expect(raffle.debts!(t)).toEqual([{ from: "H", to: winner, chips: 1 }]);
    expect(stakesLine({ kind: "own", text: "a coat" }, "raffle")).toBe("The prize: a coat");
  });

  it("lets nobody but whoever runs it draw, and not before two people have a ticket", () => {
    const t = seated(["h", "a", "b"]);
    take(t, "a", 2);
    expect(() => press(t, "h", "draw")).toThrow("Two people");
    take(t, "b");
    expect(() => press(t, "a", "draw")).toThrow("Whoever runs");
    press(t, "h", "draw");
    // The second press finds that it is over, and draws nobody else.
    expect(() => press(t, "h", "draw")).toThrow("over");
    expect(() => take(t, "a")).toThrow("over");
    press(t, "h", "again");
    expect(view(t, "a")).toMatchObject({ phase: "open", tickets: 0, games: 2 });
    expect(() => press(t, "h", "draw", 1)).toThrow("moved on");
  });

  it("holds tickets to the limit and to what people can pay", () => {
    const t = seated(["h", "a"], {}, 4);
    expect(() => take(t, "h")).toThrow("that many");
    expect(() => take(t, "a", 6)).toThrow("that many");
    expect(() => take(t, "a", 2, 7)).toThrow("You need 8");
    for (const odd of [0, -1, 1.5, "1", null]) expect(() => take(t, "a", odd)).toThrow();
    take(t, "a", 2, 8);
    // Pressed twice: the second still says that they had none.
    take(t, "a", 2, 8, 0);
    expect(held(t, "a")).toBe(2);
    expect(raffle.totals(t)[1]).toMatchObject({ bought: 8, balance: -8 });
  });

  it("takes tickets back without changing the others' numbers", () => {
    const t = seated(["h", "a", "b", "c"], {}, 2);
    take(t, "a", 2);
    take(t, "b", 2);
    press(t, "a", "return");
    expect(balances(t).a).toBe(0);
    expect(view(t, "b").me!.numbers).toEqual([3, 4]);
    expect(view(t, "b")).toMatchObject({ tickets: 2, canDraw: false });
    take(t, "c");
    press(t, "h", "draw");
    expect(["B", "C"]).toContain(view(t, "b").winners[0]!.name);
  });

  it("keeps the tickets of people who walk away, and draws when whoever runs it leaves", () => {
    const t = seated(["h", "a", "b"], {}, 2);
    take(t, "a");
    take(t, "b");
    raffle.leave(t, "a");
    expect(raffle.idleMs!(t)).toBeGreaterThan(60 * 60_000);
    raffle.leave(t, "h");
    expect(t.phase).toBe("drawn");
    expect(view(t, "b").winners).toHaveLength(1);
    expect(raffle.idleMs!(t)).toBeNull();
  });

  it("ends without a draw when only one person has tickets", () => {
    const t = seated(["h", "a"], {}, 2);
    take(t, "a", 3);
    raffle.stop!(t);
    expect(balances(t)).toEqual({ h: 0, a: 0 });
    expect(raffle.ended(t)).toMatchObject({ players: [], winners: [] });
  });

  it("frees the table when whoever ran it leaves after the draw", () => {
    const t = seated(["h", "a", "b"]);
    take(t, "a");
    take(t, "b");
    press(t, "h", "draw");
    raffle.leave(t, "h");
    expect(raffle.totals(t).every(({ left }) => left)).toBe(true);
  });

  it("offers what each person can do", () => {
    const t = seated(["h", "a", "b"], {}, 2);
    const ids = (id: string | null) =>
      raffleChoices(view(t, id), {
        mode: null,
        stakes: { kind: "currency", text: null, each: 2 },
        rules: {},
      }).buttons.map((one) => one.id);
    expect(ids(null)).toEqual(["sit"]);
    expect(ids("h")).toEqual(["draw"]);
    expect(ids("a")).toEqual(["take-1", "take-5"]);
    take(t, "a");
    expect(ids("a")).toEqual(["take-1", "back"]);
  });

  it("gives half away only where there is something to halve", () => {
    const kind = gameKind("raffle")!;
    expect(readSetup(kind, "own", { rules: { half: true } })).toBeNull();
    expect(readSetup(kind, "currency", { each: 2, rules: { half: true } })).not.toBeNull();
    expect(readSetup(kind, "fun", { computers: 1 })).toBeNull();
  });
});

describe("which games there are", () => {
  it("has roulette and slot machines only where the game asks for them", () => {
    expect(gamesOf({})).toContain("raffle");
    expect(gamesOf({})).not.toContain("roulette");
    expect(gamesOf({})).not.toContain("slots");
    const some = gamesOf({ games: { roulette: true, raffle: false, chess: false } });
    expect(some).toContain("roulette");
    expect(some).not.toContain("raffle");
    expect(some).not.toContain("chess");
  });
});
