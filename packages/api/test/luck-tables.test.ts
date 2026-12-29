/** Raffles, roulette and slot machines over the wire: what a game leaves out, and who owes what. */
import { schema } from "@manytowns/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newLines } from "../src/chat/rp-game-table.ts";
import type { TableRules } from "../src/game/tables.ts";
import { NO_GAME } from "../src/game/game.ts";
import { moderationRoomUrl } from "../src/routes/chat.ts";
import { signRoomToken } from "../src/room-token.ts";
import { createReadyCharacter } from "./support/api-fixtures.ts";
import { app, config, db, startApiHarness, stopApiHarness } from "./support/api-harness.ts";

const ROOM = "maps/square.wam";

function people(tables: TableRules, names: string[]) {
  const headers: Record<string, Record<string, string>> = {};
  beforeAll(async () => {
    await startApiHarness({ ...NO_GAME, open: () => ({ tables }) });
    for (const name of names) {
      const email = `${name.toLowerCase()}@example.test`;
      const [player] = await db
        .insert(schema.players)
        .values({ authentikSub: name, email, displayName: name })
        .returning();
      await createReadyCharacter(player!.id, name);
      await db.insert(schema.playerRoomPresence).values({
        playerId: player!.id,
        roomUrl: moderationRoomUrl(ROOM, config)!,
        lastAccessAt: new Date(),
      });
      const token = signRoomToken(email, config.roomTokenSecret, Date.now(), undefined, {
        roomId: ROOM,
      });
      headers[name] = { "x-room-token": token };
    }
  });
  afterAll(stopApiHarness);
  const post = async (name: string, path: string, payload: object) => {
    const answer = await app.inject({
      method: "POST",
      url: `/chat/game-table/${path}`,
      headers: headers[name],
      payload,
    });
    return { status: answer.statusCode, body: answer.json() };
  };
  const look = async (name: string, area: string) =>
    (
      await app.inject({
        url: `/chat/game-table.json?area=${area}`,
        headers: headers[name],
      })
    ).json();
  return { post, look };
}

describe("a game that says nothing about the tables", () => {
  const { post, look } = people({}, ["Ada"]);

  it("offers raffles, and neither roulette nor slot machines", async () => {
    const { games } = await look("Ada", "game-table");
    expect(games).toContain("raffle");
    expect(games).not.toContain("roulette");
    expect(games).not.toContain("slots");
  });

  it("refuses them also when somebody asks past the page", async () => {
    for (const game of ["roulette", "slots", "nothing-of-the-kind"]) {
      const { status, body } = await post("Ada", "start", {
        area: "game-table",
        game,
        stakes: { kind: "fun" },
        setup: {},
      });
      expect([status, body.message]).toEqual([409, "Nobody plays that here."]);
    }
  });
});

describe("a game with a house that asks for all three", () => {
  let house = 1000;
  /** What everybody has, by player; whoever isn't in it yet has 40. */
  const bags: Record<string, number> = {};
  const has = (id: string) => bags[id] ?? 40;
  const { post, look } = people(
    {
      games: ["roulette", "slots", "raffle"],
      purse: {
        name: async () => "silver",
        of: async (id) => has(id),
        pay: async ({ from, to, amount }) => {
          if (from) bags[from.playerId] = has(from.playerId) - amount;
          else house -= amount;
          if (to) bags[to.playerId] = has(to.playerId) + amount;
          else house += amount;
        },
        house: async () => house,
      },
    },
    ["Ada", "Bram", "Cleo"],
  );
  const start = (name: string, area: string, game: string, more: object = {}) =>
    post(name, "start", { area, game, stakes: { kind: "currency" }, setup: {}, ...more });

  it("leaves out what isn't on its list", async () => {
    expect((await look("Ada", "game-table")).games).not.toContain("chess");
    expect((await start("Ada", "game-table", "chess")).status).toBe(409);
  });

  it("plays the slot machines for currency until the house can't pay the largest win", async () => {
    const area = "game-table";
    const { status, body } = await start("Ada", area, "slots");
    expect(status, JSON.stringify(body)).toBe(200);
    const { id, view } = body.table;
    const own = view.seats[0];
    expect(own.chips).toBe(40);
    const spin = { do: "spin", spins: own.spins, bet: 1 };
    const spun = await post("Ada", "move", { area, table: id, move: spin });
    expect(spun.status, JSON.stringify(spun.body)).toBe(200);
    const after = spun.body.table.view.seats[0];
    expect(after.chips).toBe(40 - 1 + after.out);
    expect(house).toBe(1000 + 1 - after.out);
    expect(Object.values(bags)).toEqual([after.chips]);
    house = 100;
    const poor = await post("Ada", "move", {
      area,
      table: id,
      move: { ...spin, spins: after.spins },
    });
    expect(poor.status).toBe(409);
    // Or what she may have won here counts against the 40 she has again in a later test.
    await post("Ada", "move", { area, table: id, move: { do: "leave" } });
    house = 1000;
  });

  it("spins the wheel against the house, and pays each bet once", async () => {
    const area = "game-table-3";
    const { status, body } = await start("Bram", area, "roulette", {
      setup: { rules: { turns: false } },
    });
    expect(status, JSON.stringify(body)).toBe(200);
    const move = (what: object) =>
      post("Bram", "move", { area, table: body.table.id, move: { game: 1, ...what } });
    const before = house;
    const dealt = await move({ do: "deal", game: 0 });
    expect(dealt.status, JSON.stringify(dealt.body)).toBe(200);
    const bets = Array.from({ length: 50 }, (_, spot) => Number(spot === 17));
    const spun = await move({ do: "bet", bets });
    expect(spun.status, JSON.stringify(spun.body)).toBe(200);
    const [seat] = spun.body.table.view.seats;
    expect([-1, 35]).toContain(seat.won);
    expect(house).toBe(before - seat.won);
    await post("Bram", "move", { area, table: body.table.id, move: { do: "leave" } });
    house = 1000;
    for (const id of Object.keys(bags)) delete bags[id];
  });

  it("pays a raffle's prize out of what the tickets cost", async () => {
    const area = "game-table-2";
    const { status, body } = await start("Ada", area, "raffle", {
      setup: { each: 3 },
    });
    expect(status, JSON.stringify(body)).toBe(200);
    const { id } = body.table;
    const move = async (name: string, what: object) => {
      const { games } = (await look(name, area)).table.view;
      const did = await post(name, "move", { area, table: id, move: { game: games, ...what } });
      expect(did.status, JSON.stringify(did.body)).toBe(200);
      return did.body;
    };
    for (const [name, tickets] of [
      ["Bram", 2],
      ["Cleo", 5],
    ] as const) {
      await move(name, { do: "sit" });
      await move(name, { do: "take", tickets, had: 0 });
    }
    const { table } = await move("Ada", { do: "draw" });
    const [won] = table.view.winners;
    expect(won.won).toBe(21);
    // Ada runs it and took no ticket. The prize is what the others paid, and it is in the bag.
    expect(house).toBe(1000);
    expect(
      Object.values(bags)
        .slice(-2)
        .sort((x, y) => x - y),
    ).toEqual(won.name === "Bram" ? [25, 55] : [34, 46]);
  });
});

describe("the log while a wheel turns", () => {
  it("knows which lines are new, also once old ones have dropped off", () => {
    expect(newLines(["a", "b"], ["a", "b"])).toBe(0);
    expect(newLines(["a", "b"], ["a", "b", "b", "c"])).toBe(2);
    expect(newLines(["a", "b", "c"], ["c", "d"])).toBe(1);
    expect(newLines(["a"], ["x", "y"])).toBe(2);
    expect(newLines([], ["x"])).toBe(1);
  });
});
