/** Which games people can start at a table, and a table that has one that is no longer offered. */
import { schema } from "@manytowns/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GAMES, gamesOf, PLAIN_SETUP, type GameId } from "../src/chat/rp-table-games.ts";
import { createLiveTables } from "../src/game-tables/live-tables.ts";
import { signRoomToken } from "../src/room-token.ts";
import { moderationRoomUrl } from "../src/routes/chat.ts";
import { createReadyCharacter } from "./support/api-fixtures.ts";
import { app, config, db, startApiHarness, stopApiHarness } from "./support/api-harness.ts";

const ROOM = "maps/mill.wam";
const AREA = "game-table";

describe("the list of games", () => {
  it("is all of them but the ones to ask for when a game says nothing", () => {
    const games = GAMES.map(({ id }) => id);
    expect(gamesOf({})).toEqual(games.filter((id) => id !== "roulette" && id !== "slots"));
  });

  it("has each group in one piece, because its name stands over it once", () => {
    const groups = GAMES.map(({ group }) => group);
    const headings = groups.filter((group, i) => group !== groups[i - 1]);
    expect(headings).toEqual([...new Set(groups)]);
  });

  it("is only what a game lists", () => {
    expect(gamesOf({ games: ["mancala", "farkle"] })).toEqual(["farkle", "mancala"]);
  });

  it("can't have a mistake in it, or be empty", () => {
    expect(() => gamesOf({ games: ["mancalla" as GameId] })).toThrow("mancalla");
    expect(() => gamesOf({ games: [] })).toThrow("at least one");
  });
});

describe("a town with a list", () => {
  const players = new Map<string, { player: typeof schema.players.$inferSelect; token: string }>();

  beforeAll(async () => {
    await startApiHarness({
      name: "mill",
      open: () => ({ tables: { games: ["mancala", "liars-dice"] } }),
    });
    for (const name of ["Ada", "Bram"]) {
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
      players.set(name, { player: player!, token });
    }
  }, 60_000);
  afterAll(stopApiHarness);

  const headers = (name: string) => ({ "x-room-token": players.get(name)!.token });
  const look = async (name: string) =>
    (
      await app.inject({ url: `/chat/game-table.json?area=${AREA}`, headers: headers(name) })
    ).json();
  const post = (name: string, path: string, payload: object) =>
    app.inject({
      method: "POST",
      url: `/chat/game-table/${path}`,
      headers: headers(name),
      payload: { area: AREA, ...payload },
    });

  it("shows only those, and starts no others", async () => {
    expect((await look("Ada")).games).toEqual(["liars-dice", "mancala"]);
    const start = (game: string) => post("Ada", "start", { game, stakes: { kind: "fun" } });
    for (const game of ["holdem", "no-such-game"]) {
      const refused = await start(game);
      expect(refused.statusCode).toBe(409);
      expect(refused.json().message).toBe("Nobody plays that here.");
    }
    const started = await start("mancala");
    expect(started.statusCode, started.body).toBe(200);
    const move = { table: started.json().table.id, move: { do: "leave" } };
    expect((await post("Ada", "move", move)).json().table).toBeNull();
  });

  it("lets people finish a game that was taken off the list", async () => {
    // Started while the town still had every game.
    const before = createLiveTables(db, config);
    const place = { roomPath: ROOM, area: AREA };
    const { player } = players.get("Ada")!;
    const fun = { kind: "fun", text: null } as const;
    await before.start(player as never, place, "four-in-a-row", fun, PLAIN_SETUP);

    const { games, table } = await look("Bram");
    expect(table.game).toBe("four-in-a-row");
    expect(games).not.toContain("four-in-a-row");
    const move = async (name: string, what: object) => {
      const done = await post(name, "move", { table: table.id, move: what });
      expect(done.statusCode, done.body).toBe(200);
      return done.json();
    };
    const sat = await move("Bram", { do: "sit" });
    expect(sat.table.view.phase).toBe("playing");
    await move("Bram", { do: "leave" });
    // Once everybody is up, the table is free, and only what is on the list can follow.
    expect((await move("Ada", { do: "leave" })).table).toBeNull();
    expect((await look("Ada")).games).toEqual(["liars-dice", "mancala"]);
  });
});
