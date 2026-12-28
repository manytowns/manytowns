/**
 * A night of werewolf over real routes and a real Postgres: what the wolves do and write must not
 * show to anybody else, and their lines must end up where a report can open them.
 */
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import Fastify from "fastify";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import type { GameTableView } from "../src/chat/rp-game-table.ts";
import type { WerewolfView } from "../src/chat/rp-werewolf.ts";
import {
  createWhisperEscrowService,
  singleWhisperKeyring,
  whisperThreadKey,
} from "../src/chat/whisper-escrow.ts";
import type { ApiConfig } from "../src/config.ts";
import { registerGameTableRoutes } from "../src/routes/game-table.ts";

const TEST_DB = "mt_werewolf_test";
const ROOM_URL = "http://play.manytowns.localhost/~/maps/demo/tavern.wam";
const NAMES = ["Ada", "Bo", "Cy", "Dee", "Eve", "Fen", "Gus"];

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let refusal: string | null = null;
const app = Fastify();
const people: Array<{ player: typeof schema.players.$inferSelect; character: string }> = [];

type Table = NonNullable<GameTableView["table"]>;
const viewOf = (table: Table): WerewolfView => table.view as WerewolfView;

async function ask(who: number, path?: string, body: object = {}) {
  const answer = await app.inject({
    method: path ? "POST" : "GET",
    url: path ? `/chat/game-table/${path}` : "/chat/game-table.json?area=game-table",
    headers: { "x-who": String(who) },
    ...(path ? { payload: { area: "game-table", ...body } } : {}),
  });
  return { status: answer.statusCode, body: answer.json() };
}
const look = async (who: number): Promise<Table> => (await ask(who)).body.table;
const lookAll = () => Promise.all(people.map((_, who) => look(who)));

async function move(who: number, action: object): Promise<Table> {
  const { status, body } = await ask(who, "move", { table: (await look(who)).id, move: action });
  expect(status, JSON.stringify(body)).toBe(200);
  return body.table;
}

/** The lines kept so far. Nothing can delete one before its time, a test neither. */
const sealed = () => db.select().from(schema.whisperEscrow).orderBy(schema.whisperEscrow.id);

/** What somebody sees, without the clock. */
const seen = ({ turnLeftMs: _, ...table }: Table) => table;

beforeAll(async () => {
  const adminUrl = databaseUrl();
  adminPool = new pg.Pool({ connectionString: adminUrl });
  await adminPool.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool.query(`CREATE DATABASE ${TEST_DB}`);
  const testUrl = new URL(adminUrl);
  testUrl.pathname = `/${TEST_DB}`;
  pool = new pg.Pool({ connectionString: testUrl.toString() });
  db = drizzle(pool, { schema });
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../db/migrations/engine", import.meta.url)),
  });
  for (const name of NAMES) {
    const sub = `werewolf-${name.toLowerCase()}`;
    const [player] = await db
      .insert(schema.players)
      .values({ authentikSub: sub, email: `${sub}@example.test`, displayName: name })
      .returning();
    const playerId = player!.id;
    const [character] = await db.insert(schema.characters).values({ playerId, name }).returning();
    await db
      .insert(schema.playerCharacterSelections)
      .values({ playerId, characterId: character!.id });
    await db
      .insert(schema.playerRoomPresence)
      .values({ playerId, roomUrl: ROOM_URL, lastAccessAt: new Date() });
    people.push({ player: player!, character: character!.id });
  }
  registerGameTableRoutes(app, { playUrl: "http://play.manytowns.localhost" } as ApiConfig, db, {
    resolveSession: async (request) => ({
      player: people[Number(request.headers["x-who"])]!.player,
      roomId: "maps/demo/tavern.wam",
      roomUrl: ROOM_URL,
    }),
    game: {},
    whispers: createWhisperEscrowService(db as never, singleWhisperKeyring("werewolf-test-secret")),
    mayNotWhisper: async () => refusal,
  });
});

afterAll(async () => {
  await app.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("a night of werewolf", () => {
  let wolves: number[];
  let others: number[];

  beforeEach(async () => {
    refusal = null;
    await db.delete(schema.liveTables);
    const begun = await ask(0, "start", {
      game: "werewolf",
      stakes: { kind: "fun" },
      setup: { rules: {}, computers: 0 },
    });
    expect(begun.status, begun.body.message).toBe(200);
    for (let who = 1; who < people.length; who += 1) await move(who, { do: "sit" });
    await move(0, { do: "start", game: 0 });
    const roles = (await lookAll()).map((table) => viewOf(table).me?.role);
    const all = roles.map((_, who) => who);
    wolves = all.filter((who) => roles[who] === "wolf");
    others = all.filter((who) => roles[who] !== "wolf");
    expect(wolves).toHaveLength(2);
  });

  it("changes nothing on the others' screens, whatever a wolf does", async () => {
    const [wolf] = wolves;
    const before = await lookAll();
    const { step } = viewOf(before[0]!);
    const writtenDown = await db.select().from(schema.liveTableMoves);

    await move(wolf!, { do: "pick", step, who: people[others[0]!]!.character });
    const said = await ask(wolf!, "whisper", { table: before[0]!.id, line: "Not Ada." });
    expect(said.status).toBe(200);

    for (const who of others) expect(seen(await look(who))).toEqual(seen(before[who]!));
    expect(await db.select().from(schema.liveTableMoves)).toHaveLength(writtenDown.length);
    const [mine, partners] = [await look(wolf!), await look(wolves[1]!)];
    for (const table of [mine, partners]) {
      const { pick } = viewOf(table).players.find(({ id }) => id === people[wolf!]!.character)!;
      expect(pick).toBe(people[others[0]!]!.character);
    }
    expect(mine.secret?.lines).toEqual([{ isMine: true, body: "Not Ada." }]);
    expect(partners.secret?.lines).toEqual([{ isMine: false, body: "Not Ada." }]);
  });

  it("keeps the wolves' lines sealed, in the conversation a report opens", async () => {
    const [one, other] = wolves.map((who) => people[who]!.player.id);
    const { id } = await look(wolves[0]!);
    const before = await sealed();
    await ask(wolves[0]!, "whisper", { table: id, line: "The loud one" });

    const [kept, ...more] = (await sealed()).slice(before.length);
    expect(more).toEqual([]);
    expect(kept).toMatchObject({ senderPlayerId: one, recipientPlayerId: other });
    expect(kept!.threadKey).toBe(whisperThreadKey(one!, other!, kept!.createdAt));
    expect(kept!.ciphertext).not.toContain("loud");
    const [table] = await db.select().from(schema.liveTables).where(eq(schema.liveTables.id, id));
    expect(JSON.stringify(table)).not.toContain("loud one");
  });

  it("refuses a line from anybody else, by day, and from whoever may not whisper", async () => {
    const { id: table } = await look(0);
    const before = await sealed();
    const say = (who: number, line = "Hello") => ask(who, "whisper", { table, line });
    expect((await say(others[0]!)).body.message).toBe("Nobody can read that now.");
    expect((await say(wolves[0]!, "  ")).status).toBe(409);
    expect((await say(wolves[0]!, "a".repeat(401))).status).toBe(409);
    refusal = "You are banned.";
    expect((await say(wolves[0]!)).body.message).toBe("You are banned.");
    refusal = null;
    // The night runs out.
    await db.update(schema.liveTables).set({ turnEndsAt: new Date(Date.now() - 1_000) });
    expect(viewOf(await look(others[0]!)).phase).toBe("day");
    expect((await say(wolves[0]!)).body.message).toBe("Nobody can read that now.");
    expect((await look(wolves[0]!)).secret).toBeNull();
    expect(await sealed()).toEqual(before);
  });

  it("shows at once that somebody sat down or left at night", async () => {
    const { move: count } = await look(others[0]!);
    await move(others[1]!, { do: "leave" });
    const after = await look(others[0]!);
    expect(after.move).toBe(count + 1);
    const gone = viewOf(after).players.find(({ id }) => id === people[others[1]!]!.character);
    expect(gone).toMatchObject({ out: "left", left: true });
  });
});

it("moves computer players on by the clock, without writing each of their turns down", async () => {
  await db.delete(schema.liveTables);
  const setup = { rules: { minutes: 2 }, computers: 5 };
  const begun = await ask(0, "start", { game: "werewolf", stakes: { kind: "fun" }, setup });
  expect(begun.status, begun.body.message).toBe(200);
  const night = await move(0, { do: "start", game: 0 });
  expect(viewOf(night).players.filter(({ computer }) => computer)).toHaveLength(5);
  const later = () => db.update(schema.liveTables).set({ turnEndsAt: new Date(Date.now() - 1) });
  await later();
  let table = await look(0);
  expect(viewOf(table).phase).toBe("day");
  const written = await db.select().from(schema.liveTableMoves);
  for (let turn = 1; turn <= 5; turn += 1) {
    await later();
    table = await look(0);
    expect(viewOf(table).said.length).toBeGreaterThanOrEqual(turn);
    const left = table.turnLeftMs! + viewOf(table).laterMs;
    expect(Math.abs(left - (120_000 - turn * 3_000))).toBeLessThan(1_000);
  }
  expect(await db.select().from(schema.liveTableMoves)).toHaveLength(written.length);
  // Only people have a line in the slip.
  expect(table.slip.seats.map(({ name }) => name)).toEqual(["Ada"]);
});
