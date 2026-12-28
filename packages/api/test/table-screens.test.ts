/** What the screens round a game table say, and what they let somebody pick. */
import { describe, expect, it } from "vitest";
import { slipAdvice, type Slip } from "../src/chat/rp-game-table.ts";
import { gamesOf, PLAIN_HOUSE, readHouse, type TableHouse } from "../src/chat/rp-table-games.ts";
import { keepToHouse, type Chosen } from "../src/chat/rp-table-start.ts";
import { roundName, winsLine } from "../src/chat/rp-tournament.ts";
import { offeredAt } from "../src/game-tables/house.ts";

describe("the house rules of a table", () => {
  it("takes what staff can set, and says what is wrong", () => {
    const sent = { ...PLAIN_HOUSE, name: "  The  back table ", most: 5, felt: "green" };
    expect(readHouse(sent)).toEqual({
      ...PLAIN_HOUSE,
      ...{ name: "The back table", most: 5, felt: "plain" },
    });
    expect(readHouse({ ...PLAIN_HOUSE, stakes: [] })).toContain("one thing to play for");
    expect(readHouse({ ...PLAIN_HOUSE, games: ["knitting"] })).toContain("one game");
    expect(readHouse({ ...PLAIN_HOUSE, most: 0.5 })).toContain("whole number");
    expect(readHouse({ ...PLAIN_HOUSE, name: "x".repeat(41) })).toContain("40");
    const chess = { ...PLAIN_HOUSE, games: ["chess"], stakes: ["currency"] };
    expect(readHouse(chess)).toContain("None of these games");
  });

  it("offers only what can be played for something allowed there", () => {
    const games = offeredAt({ games: null, stakes: ["currency"] }, gamesOf({}));
    expect(games).toContain("holdem");
    expect(games).not.toContain("chess");
  });

  it("only has what the town has, and never nothing", () => {
    const anything = { games: null, stakes: PLAIN_HOUSE.stakes };
    expect(offeredAt(anything, ["chess", "farkle"])).toEqual(["farkle", "chess"]);
    // Staff left on what the town took off its list later.
    expect(offeredAt({ ...anything, games: ["holdem"] }, ["chess"])).toEqual(["chess"]);
    expect(offeredAt({ games: ["chess"], stakes: ["currency"] }, ["chess"])).toEqual(["chess"]);
  });

  it("moves the choice to something the table has", () => {
    const pick = (over: Partial<TableHouse>, chosen: Partial<Chosen>, hasCurrency = true) => {
      const now: Chosen = { game: "chess", worth: "fun", setups: {}, ...chosen };
      const house = { ...PLAIN_HOUSE, ...over };
      keepToHouse(now, house, offeredAt(house, gamesOf({})), hasCurrency);
      return [now.game, now.worth];
    };
    expect(pick({}, {})).toEqual(["chess", "fun"]);
    expect(pick({ games: ["farkle"] }, {})).toEqual(["farkle", "fun"]);
    expect(pick({}, { worth: "currency" })).toEqual(["chess", "fun"]);
    expect(pick({}, { game: "holdem", worth: "currency" }, false)).toEqual(["holdem", "fun"]);
    expect(pick({ stakes: ["own"] }, {})).toEqual(["chess", "own"]);
  });
});

describe("what the screens say", () => {
  it("says whether currency has moved", () => {
    const slip: Slip = {
      ...{ counts: "chips", seats: [], debts: [], closed: true },
      stakes: { kind: "currency", text: null },
    };
    expect(slipAdvice(slip)).toContain("Staff can move it");
    const paid: Slip = { ...slip, stakes: { ...slip.stakes, paid: true } };
    expect(slipAdvice(paid)).toContain("in it already");
    const debts = [{ from: "Ada", to: "Bo", chips: 2 }];
    expect(slipAdvice({ ...paid, debts })).toContain("couldn't be moved");
  });

  it("names the rounds and what decides a match", () => {
    expect([0, 1].map((i) => roundName(i, [[1, 2], [1]]))).toEqual(["Round 1", "Final"]);
    expect(winsLine({ hasChips: false, wins: 1 })).toBe("One game decides.");
    expect(winsLine({ hasChips: false, wins: 2 })).toContain("first to win 2");
    expect(winsLine({ hasChips: true, wins: 1 })).toContain("15 rounds");
  });
});
