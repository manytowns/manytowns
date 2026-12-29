/** What happens round a game at a table: stakes, house rules, watching and tournaments. */
import { eq, schema } from "@manytowns/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BoardView } from "../src/chat/rp-board-game.ts";
import type { GameTableView } from "../src/chat/rp-game-table.ts";
import { TOURNAMENT_ROUNDS } from "../src/chat/rp-table-games.ts";
import type { TournamentMine, TournamentView } from "../src/chat/rp-tournament.ts";
import type { TablePayment, TableResult, TournamentResult } from "../src/game/tables.ts";
import { Refusal } from "../src/game/town.ts";
import { createLiveTables } from "../src/game-tables/live-tables.ts";
import { settleWithHouse } from "../src/game-tables/settling.ts";
import { drawTables, matchWinner } from "../src/game-tables/tournaments.ts";
import { signRoomToken } from "../src/room-token.ts";
import { moderationRoomUrl } from "../src/routes/chat.ts";
import { setUnseenBy } from "../src/unseen-people.ts";
import { createReadyCharacter } from "./support/api-fixtures.ts";
import {
  app,
  config,
  db,
  PLAY,
  startApiHarness,
  stopApiHarness,
  TOKEN,
} from "./support/api-harness.ts";

const ROOM = "maps/mill.wam";
const AREA = "game-table";

/** A purse for each player, by id, and what the game was asked. */
const bags = new Map<string, number>();
const paid: TablePayment[] = [];
const told: TableResult[] = [];
const cups: TournamentResult[] = [];
let breaks = false;
let houseHas = 0;

async function pay(payment: TablePayment): Promise<void> {
  if (breaks) throw new Error("the game is down");
  if (paid.some(({ key }) => key === payment.key)) return;
  const { from, to, amount } = payment;
  const has = from ? bags.get(from.playerId)! : houseHas;
  if (has < amount) throw new Refusal("They haven't got it.");
  if (from) bags.set(from.playerId, has - amount);
  else houseHas -= amount;
  if (to) bags.set(to.playerId, bags.get(to.playerId)! + amount);
  else houseHas += amount;
  paid.push(payment);
}

/** Who has the skill, and what they have left. */
const luck = new Map<string, number>();
const keys: string[] = [];
let isLate = false;

const withPurse = {
  bend: {
    ...{ skill: "Quick Fingers", cost: "1 Luck", of: "Luck", call: "Quick Fingers" },
    left: async (id: string) => {
      if (isLate) throw new Error("the game is down");
      return luck.get(id) ?? null;
    },
    spend: async (id: string, { key }: { key: string }) => {
      const has = luck.get(id) ?? 0;
      if (has < 1) throw new Refusal("You have no Luck left.");
      if (!keys.includes(key)) luck.set(id, has - 1);
      keys.push(key);
      return { left: luck.get(id)!, undo: async () => void luck.set(id, has) };
    },
  },
  purse: {
    name: async () => "Mill pennies",
    of: async (id: string) => bags.get(id) ?? 0,
    pay,
    house: async () => houseHas,
  },
  over: async (result: TableResult) => {
    if (breaks) throw new Error("the game is down");
    told.push(result);
  },
  tournament: async (result: TournamentResult) => void cups.push(result),
};

describe("round a game at a table", () => {
  beforeAll(() => startApiHarness({ name: "mill", open: () => ({ tables: withPurse }) }), 60_000);
  afterAll(stopApiHarness);
  beforeEach(async () => {
    [paid, told, cups].forEach((list) => (list.length = 0));
    breaks = false;
    houseHas = 0;
    await db.delete(schema.liveTables);
    await db.delete(schema.liveTablePlaces);
    await db.delete(schema.tournaments);
  });

  let made = 0;
  async function person(name: string, coins = 100, isStaff = false) {
    made += 1;
    const email = `${name.toLowerCase()}${made}@example.test`;
    const [player] = await db
      .insert(schema.players)
      .values({ authentikSub: `${name}${made}`, email, displayName: name, isStaff })
      .returning();
    const character = await createReadyCharacter(player!.id, name);
    const roomUrl = moderationRoomUrl(ROOM, config)!;
    await db
      .insert(schema.playerRoomPresence)
      .values({ playerId: player!.id, roomUrl, lastAccessAt: new Date() });
    bags.set(player!.id, coins);
    const token = signRoomToken(email, config.roomTokenSecret, Date.now(), undefined, {
      roomId: ROOM,
    });
    return { id: player!.id, character: character.id, name, token };
  }
  type Person = Awaited<ReturnType<typeof person>>;

  async function ask<T = GameTableView & { message?: string }>(
    who: Person,
    path: string,
    payload?: object,
  ) {
    const answer = await app.inject({
      method: payload ? "POST" : "GET",
      url: `/chat/game-table${path}`,
      ...(payload && { payload: { area: AREA, ...payload } }),
      headers: { "x-room-token": who.token },
    });
    return { status: answer.statusCode, body: answer.json<T>() };
  }
  const look = async (who: Person) => (await ask(who, `.json?area=${AREA}`)).body;
  const start = (who: Person, game: string, stakes: object, setup: object = {}) =>
    ask(who, "/start", { game, stakes, setup });
  const move = async (who: Person, action: object) => {
    const { table } = await look(who);
    return ask(who, "/move", { table: table!.id, move: action });
  };
  const COINS = { kind: "currency" };
  const FUN = { kind: "fun" };

  /** Hold'em where the one on turn folds, so that one chip moves; gives back who won. */
  async function foldOnce(people: Person[]): Promise<Person> {
    await move(people[0]!, { do: "deal" });
    const { table } = await look(people[0]!);
    const view = table!.view as Extract<NonNullable<typeof table>["view"], { kind: "poker" }>;
    const folder = people.find(({ character }) => character === view.turn)!;
    const done = await move(folder, { do: "fold", step: view.step });
    expect(done.status).toBe(200);
    return people.find((one) => one !== folder)!;
  }

  it("waits after the throw for somebody who can throw a die again, and then pays", async () => {
    houseHas = 1000;
    const ann = await person("Ann");
    const bob = await person("Bob");
    luck.set(ann.id, 1);
    const setup = { rules: { turns: false } };
    await start(ann, "crown-and-anchor", COINS, setup);
    await move(bob, { do: "sit" });
    const on = async (who: Person) =>
      (await look(who)).table!.view as Extract<
        NonNullable<GameTableView["table"]>["view"],
        { kind: "crown-and-anchor" }
      >;
    const round = async (game: number) => {
      await move(ann, { do: "deal", game });
      for (const who of [ann, bob]) {
        const bet = await move(who, { do: "bet", game: game + 1, bets: [2, 0, 0, 0, 0, 0] });
        expect(bet.status).toBe(200);
      }
    };
    await round(0);
    const { phase, step, seats } = await on(bob);
    expect([phase, seats.filter(({ looks }) => looks).length]).toEqual(["thrown", 1]);
    expect(paid).toHaveLength(0);
    const { table } = await look(ann);
    const bend = (who: Person) =>
      ask<{ mind: number }>(who, "/bend", { table: table!.id, move: { step, die: 0 } });
    // Without the skill it is refused before anything is paid for it.
    expect((await bend(bob)).status).toBe(409);
    const done = await bend(ann);
    expect([done.status, done.body.mind, luck.get(ann.id)]).toEqual([200, 0, 0]);
    expect((await on(ann)).phase).toBe("between");
    expect(told).toHaveLength(1);
    const chips = (await on(ann)).seats.map((seat) => seat.won!);
    expect([bags.get(ann.id), bags.get(bob.id)]).toEqual([100 + chips[0]!, 100 + chips[1]!]);
    // Nothing left to pay with, or a game that can't say: the round is over with the throw.
    await round(1);
    expect((await on(ann)).phase).toBe("between");
    luck.set(ann.id, 5);
    isLate = true;
    await round(2);
    isLate = false;
    expect((await on(ann)).phase).toBe("between");
  });

  it("moves what a round came to at once, and tells the game who won", async () => {
    const people = [await person("Ada"), await person("Bo")];
    expect((await start(people[0]!, "holdem", COINS)).status).toBe(200);
    await move(people[1]!, { do: "sit" });
    const winner = await foldOnce(people);
    const loser = people.find((one) => one !== winner)!;
    expect([bags.get(winner.id), bags.get(loser.id)]).toEqual([101, 99]);
    expect(paid).toMatchObject([
      {
        amount: 1,
        from: { playerId: loser.id, characterId: loser.character, name: loser.name },
        to: { playerId: winner.id },
        title: "Texas hold'em",
        roomPath: ROOM,
      },
    ]);
    expect(told).toMatchObject([{ round: 1, stakes: { kind: "currency" }, area: AREA }]);
    expect(told[0]!.people.map(({ name, won, isWinner }) => [name, won, isWinner]).sort()).toEqual(
      [
        [winner.name, 1, true],
        [loser.name, -1, false],
      ].sort(),
    );
    const { slip } = (await look(winner)).table!;
    expect(slip).toMatchObject({ debts: [], stakes: { paid: true } });
    // A second hand pays only for itself.
    await foldOnce(people);
    expect(paid).toHaveLength(2);
    expect(new Set(paid.map(({ key }) => key)).size).toBe(2);
    expect(bags.get(winner.id)! + bags.get(loser.id)!).toBe(200);
  });

  it("asks again with the same key when the game was down, and pays once", async () => {
    const people = [await person("Ada"), await person("Bo")];
    await start(people[0]!, "holdem", COINS);
    await move(people[1]!, { do: "sit" });
    breaks = true;
    const winner = await foldOnce(people);
    expect(bags.get(winner.id)).toBe(100);
    expect((await look(winner)).table!.slip.debts).toHaveLength(1);
    breaks = false;
    const later = createLiveTables(
      db,
      config,
      { tables: withPurse },
      () => new Date(Date.now() + 60_000),
    );
    await later.sweep();
    await later.sweep();
    expect(bags.get(winner.id)).toBe(101);
    expect([paid.length, told.length]).toEqual([1, 1]);
    expect((await look(winner)).table!.slip.debts).toEqual([]);
  });

  it("keeps a debt on the slip when somebody spent it, and gets them up", async () => {
    const people = [await person("Ada"), await person("Bo")];
    await start(people[0]!, "holdem", COINS);
    await move(people[1]!, { do: "sit" });
    for (const { id } of people) bags.set(id, 0);
    const winner = await foldOnce(people);
    const loser = people.find((one) => one !== winner)!;
    const { table } = await look(winner);
    expect(table!.slip.debts).toEqual([{ from: loser.name, to: winner.name, chips: 1 }]);
    const seats = await db.select().from(schema.liveTableSeats);
    expect(seats.find(({ playerId }) => playerId === loser.id)!.leftAt).not.toBeNull();
    // They can't sit down again on chips they can't pay for.
    expect((await move(loser, { do: "sit" })).body.message).toContain("less on you");
    bags.set(loser.id, 60);
    expect((await move(loser, { do: "sit" })).status).toBe(200);
  });

  it("plays for currency against a house that has some, and only then", async () => {
    const ada = await person("Ada");
    const setup = { rules: { turns: false } };
    houseHas = 500;
    expect((await start(ada, "twenty-one", COINS, setup)).status).toBe(200);
    for (let round = 0; round < 6; round += 1) {
      await move(ada, { do: "deal", game: round });
      const bet = (await look(ada)).table!.view as { step: number };
      await move(ada, { do: "bet", chips: 2, game: round + 1, step: bet.step });
      for (let turn = 0; turn < 9; turn += 1) {
        const now = (await look(ada)).table!.view as { step: number; phase: string; turn: string };
        if (now.phase === "between") break;
        if (now.turn === ada.character) await move(ada, { do: "stand", step: now.step });
        else await db.update(schema.liveTables).set({ turnEndsAt: new Date(0) });
      }
    }
    expect(bags.get(ada.id)! + houseHas).toBe(600);
    expect(told.length).toBeGreaterThan(3);
    const seats = await db.select().from(schema.liveTableSeats);
    expect(100 + seats[0]!.balance).toBe(bags.get(ada.id));
    expect(seats[0]!.moved).toBe(seats[0]!.balance);
  });

  it("holds a table to what staff set for it", async () => {
    const [ada, staff] = [await person("Ada"), await person("Gia", 100, true)];
    const house = {
      ...{ name: "The back table", games: ["holdem", "farkle"], stakes: ["fun", "currency"] },
      ...{ most: 3, dealer: "Old Marta", felt: "red", words: "No shouting." },
    };
    expect((await ask(ada, "/house", { house })).status).toBe(409);
    expect((await ask(staff, "/house", { house: { ...house, games: [] } })).status).toBe(409);
    const set = await ask(staff, "/house", { house });
    expect(set.body).toMatchObject({ house, games: ["holdem", "farkle"], isStaff: true });
    expect((await ask<{ says: string }>(ada, `/peek.json?area=${AREA}`)).body.says).toBe(
      "sit at The back table",
    );
    expect((await start(ada, "chess", FUN)).status).toBe(409);
    expect((await start(ada, "holdem", { kind: "own", text: "a drink" })).status).toBe(409);
    expect((await start(ada, "farkle", COINS, { each: 4 })).body.message).toContain("3 at most");
    expect((await start(ada, "holdem", COINS)).status).toBe(200);
    await move(staff, { do: "sit" });
    await move(ada, { do: "deal" });
    const view = (await look(ada)).table!.view as { step: number; turn: string };
    const on = view.turn === ada.character ? ada : staff;
    const raise = (by: number) => move(on, { do: "bet", step: view.step, raise: by });
    expect((await raise(4)).body.message).toContain("3 at most");
    expect((await raise(3)).status).toBe(200);
    // Another table in the same room has its own.
    const other = await app.inject({
      url: "/chat/game-table.json?area=game-table-2",
      headers: { "x-room-token": ada.token },
    });
    expect(other.json<GameTableView>().house.name).toBeNull();
  });

  it("shows who looks on, who plays, and a win over somebody's head", async () => {
    const [ada, bo, cy] = [await person("Ada"), await person("Bo"), await person("Cy")];
    await start(ada, "four-in-a-row", FUN);
    await move(bo, { do: "sit" });
    await look(cy);
    expect((await look(ada)).table!.watching).toEqual(["Cy"]);
    // A game hides Cy from Ada, not from Bo.
    setUnseenBy(
      async (_room, playerId) => new Set(playerId === ada.id ? [cy.id] : []),
      () => {},
    );
    expect((await look(ada)).table!.watching).toEqual([]);
    expect((await look(bo)).table!.watching).toEqual(["Cy"]);
    setUnseenBy(
      async () => new Set(),
      () => {},
    );
    const peek = async (who: Person) =>
      (await ask<{ says: string }>(who, `/peek.json?area=${AREA}`)).body.says;
    expect(await peek(cy)).toBe("watch Ada and Bo at Four in a row");
    expect(await peek(ada)).toBe("go back to your game");
    // The room's script asks, from a frame of its own: the browser first wants to know if it may.
    const fromScript = { origin: "null", "x-room-token": cy.token };
    const url = `/chat/game-table/peek.json?area=${AREA}`;
    const first = await app.inject({ method: "OPTIONS", url, headers: { origin: "null" } });
    const then = await app.inject({ url, headers: fromScript });
    expect([first.statusCode, then.statusCode]).toEqual([204, 200]);
    for (const { headers } of [first, then]) {
      expect(headers["access-control-allow-origin"]).toBe("null");
    }
    const winner = await fourInARow([ada, bo]);
    const busy = await app.inject({
      url: `/api/busy?playUri=${encodeURIComponent(`${PLAY}/~/${ROOM}`)}`,
      headers: { authorization: TOKEN },
    });
    expect(busy.json<{ busy: Array<{ says: string }> }>().busy.map(({ says }) => says)).toEqual([
      "Wins at Four in a row",
    ]);
    expect(told.at(-1)).toMatchObject({ stakes: { kind: "fun" } });
    expect(told.at(-1)!.people.find(({ isWinner }) => isWinner)!.name).toBe(winner.name);
  });

  /** Whoever starts drops four in the first column; gives back who that was. */
  async function fourInARow(two: Person[]): Promise<Person> {
    let first: Person | undefined;
    for (let turn = 0; turn < 7; turn += 1) {
      const view = (await look(two[0]!)).table!.view as BoardView;
      const on = two.find(({ character }) => character === view.turn)!;
      first ??= on;
      const column = on === first ? 0 : 1;
      const { moves } = (await look(on)).table!.view as BoardView;
      const to = moves.find((one) => one.to % 7 === column)!.to;
      const done = await move(on, { do: "move", game: view.games, step: view.step, to });
      expect(done.status, JSON.stringify(done.body.message)).toBe(200);
    }
    return first!;
  }

  interface Cups {
    isStaff: boolean;
    tournaments: TournamentView[];
    mine: TournamentMine[];
    message?: string;
  }
  const cupsOf = async (who: Person) => (await ask<Cups>(who, "/tournaments.json")).body;
  const cup = (who: Person, body: object) => ask<Cups>(who, "/tournament", body);

  it("runs a tournament from signing up to telling the game who won", async () => {
    const staff = await person("Gia", 0, true);
    const people = [await person("Ada"), await person("Bo"), await person("Cy")];
    const make = { do: "create", name: "Harvest cup", prize: "A pie", game: "four-in-a-row" };
    expect((await cup(people[0]!, { ...make, seats: 2, wins: 1 })).status).toBe(409);
    expect((await cup(staff, { ...make, game: "twenty-one", seats: 2, wins: 1 })).status).toBe(409);
    expect((await cup(staff, { ...make, seats: 3, wins: 1 })).status).toBe(409);
    const made = await cup(staff, { ...make, seats: 2, wins: 1 });
    expect(made.status).toBe(200);
    const { id } = made.body.tournaments[0]!;
    expect((await cup(staff, { do: "start", id })).body.message).toContain("two people");
    for (const one of people) expect((await cup(one, { do: "join", id })).status).toBe(200);
    await cup(people[0]!, { do: "join", id });
    expect((await cupsOf(staff)).tournaments[0]!.people).toHaveLength(3);
    expect((await cup(people[0]!, { do: "start", id })).status).toBe(409);
    await cup(staff, { do: "start", id });
    expect((await cup(people[0]!, { do: "join", id })).status).toBe(409);

    const [round] = (await cupsOf(staff)).tournaments[0]!.rounds;
    expect(round!.map((match) => match.people.length).sort()).toEqual([1, 2]);
    const rests = round!.find((match) => match.people.length === 1)!;
    expect(rests.winner).toBe(rests.people[0]!.id);
    const who = (ids: Array<{ id: string }>) =>
      people.filter(({ character }) => ids.some((one) => one.id === character));
    const playing = who(round!.find((match) => match.people.length === 2)!.people);
    const [resting] = who(rests.people);
    const news = async (one: Person) => {
      const answer = await app.inject({
        url: "/chat/inbox.json",
        headers: { "x-room-token": one.token },
      });
      return JSON.stringify(answer.json());
    };
    expect(await news(playing[0]!)).toContain(`You play ${playing[1]!.name} next`);
    expect(await news(resting!)).not.toContain("You play");
    expect((await cupsOf(resting!)).mine).toEqual([]);

    const playMatch = async (two: Person[]) => {
      const { mine } = await cupsOf(two[0]!);
      expect(mine).toMatchObject([{ tournament: "Harvest cup", others: two[1]!.name }]);
      const begun = await ask(two[0]!, "/start", { match: mine[0]!.id });
      expect(begun.status).toBe(200);
      expect(begun.body.table!.match).toMatchObject({ name: "Harvest cup" });
      expect((await move(staff, { do: "sit" })).body.message).toContain("This table is for");
      await move(two[1]!, { do: "sit" });
      const winner = await fourInARow(two);
      expect((await look(two[0]!)).table!.match).toMatchObject({ winner: winner.name });
      for (const one of two) await move(one, { do: "leave" });
      return winner;
    };
    const winner = await playMatch(playing);
    const last = await playMatch([resting!, winner]);
    const [over] = (await cupsOf(staff)).tournaments;
    expect(over).toMatchObject({ state: "over", winner: last.name });
    expect(await news(people[0]!)).toContain(`${last.name} won Harvest cup`);
    const tables = createLiveTables(db, config, { tables: withPurse });
    await tables.sweep();
    await tables.sweep();
    expect(cups).toHaveLength(1);
    expect(cups[0]).toMatchObject({ name: "Harvest cup", prize: "A pie" });
    expect(cups[0]!.people[0]).toMatchObject({ name: last.name, isWinner: true, reached: 3 });
  });

  it("lets staff take out whoever doesn't come, and stop it", async () => {
    const staff = await person("Gia", 0, true);
    const people = [await person("Ada"), await person("Bo")];
    const make = { do: "create", name: "Short cup", game: "holdem", seats: 5 };
    const { id } = (await cup(staff, make)).body.tournaments[0]!;
    for (const one of people) await cup(one, { do: "join", id });
    await cup(people[1]!, { do: "leave", id });
    expect((await cupsOf(staff)).tournaments[0]!.people).toHaveLength(1);
    await cup(people[1]!, { do: "join", id });
    await cup(staff, { do: "start", id });
    const [match] = (await cupsOf(people[0]!)).mine;
    await ask(people[0]!, "/start", { match: match!.id });
    // Nobody deals before everybody is there, and nobody gets more chips.
    expect((await move(people[0]!, { do: "deal" })).body.message).toContain("Waiting for Bo");
    expect((await move(people[0]!, { do: "buy" })).body.message).toContain("Nobody gets more");
    const out = { do: "out", id, who: people[1]!.character };
    expect((await cup(people[0]!, out)).status).toBe(409);
    expect((await cup(staff, out)).body.tournaments[0]).toMatchObject({
      state: "over",
      winner: "Ada",
    });
    expect((await cup(staff, { do: "stop", id })).status).toBe(409);
  });
});

describe("the rules of a tournament", () => {
  it("draws even tables, and lets nobody rest twice while somebody hasn't", () => {
    const ids = Array.from({ length: 11 }, (_, i) => `p${i}`);
    const sizes = (count: number, seats: number) =>
      drawTables(ids.slice(0, count), seats)
        .map((table) => table.length)
        .sort((a, b) => b - a);
    expect(sizes(11, 5)).toEqual([4, 4, 3]);
    expect(sizes(6, 5)).toEqual([3, 3]);
    expect(sizes(2, 5)).toEqual([2]);
    expect(sizes(5, 2)).toEqual([2, 2, 1]);
    expect(new Set(drawTables(ids, 2).flat()).size).toBe(11);
    for (let i = 0; i < 30; i += 1) {
      const rests = drawTables(["a", "b", "c"], 2, new Set(["a", "b"])).find((t) => t.length === 1);
      expect(rests).toEqual(["c"]);
    }
  });

  it("knows who has won a match", () => {
    const seat = (id: string, balance: number, left = false) => ({ id, bought: 20, balance, left });
    const at = (round: number) => ({
      wins: 1,
      ended: { round, players: ["a", "b"], winners: ["a"] },
    });
    const chips = { chips: true };
    const two = ["a", "b"];
    expect(matchWinner(chips, [seat("a", 20), seat("b", -20)], two, at(3))).toBe("a");
    expect(matchWinner(chips, [seat("a", 5), seat("b", -5)], two, at(3))).toBeNull();
    expect(matchWinner(chips, [seat("a", -5), seat("b", 5, true)], two, at(3))).toBe("a");
    expect(matchWinner(chips, [seat("a", 5), seat("b", -5)], two, at(TOURNAMENT_ROUNDS))).toBe("a");
    expect(matchWinner(chips, [seat("a", 0), seat("b", 0)], two, at(TOURNAMENT_ROUNDS))).toBeNull();
    const games = { chips: false };
    const none = { wins: 2, ended: null };
    expect(matchWinner(games, [seat("a", 1), seat("b", 1)], two, none)).toBeNull();
    expect(matchWinner(games, [seat("a", 1), seat("b", 2)], two, none)).toBe("b");
  });

  it("puts whatever the seats don't add up to on the house", () => {
    const seats = [
      { name: "a", balance: 5 },
      { name: "b", balance: -2 },
    ];
    expect(settleWithHouse(seats, "house")).toEqual([
      { from: "b", to: "a", chips: 2 },
      { from: "house", to: "a", chips: 3 },
    ]);
  });
});
