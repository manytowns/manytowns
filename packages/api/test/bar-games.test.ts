/** Darts and arm wrestling at a table in a room: what a game says of an arm, and what it is for. */
import { schema } from "@manytowns/db";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { ArmView } from "../src/chat/rp-arm-wrestling.ts";
import type { DartsView } from "../src/chat/rp-darts.ts";
import type { GameTableView } from "../src/chat/rp-game-table.ts";
import type { TablePayment } from "../src/game/tables.ts";
import { signRoomToken } from "../src/room-token.ts";
import { moderationRoomUrl } from "../src/routes/chat.ts";
import { createReadyCharacter } from "./support/api-fixtures.ts";
import { app, config, db, startApiHarness, stopApiHarness } from "./support/api-harness.ts";

const ROOM = "maps/mill.wam";
const paid: TablePayment[] = [];
const strong = new Set<string>();

const tables = {
  purse: {
    name: async () => "Mill pennies",
    of: async () => 100,
    pay: async (payment: TablePayment) => void paid.push(payment),
  },
  arm: async (id: string) => (strong.has(id) ? { strength: 2, stamina: 7 } : null),
};

beforeAll(() => startApiHarness({ name: "mill", open: () => ({ tables }) }), 60_000);
afterAll(stopApiHarness);

async function person(name: string) {
  const email = `${name.toLowerCase()}@example.test`;
  const [player] = await db
    .insert(schema.players)
    .values({ authentikSub: name, email, displayName: name })
    .returning();
  const { id: character } = await createReadyCharacter(player!.id, name);
  await db.insert(schema.playerRoomPresence).values({
    playerId: player!.id,
    roomUrl: moderationRoomUrl(ROOM, config)!,
    lastAccessAt: new Date(),
  });
  const token = signRoomToken(email, config.roomTokenSecret, Date.now(), undefined, {
    roomId: ROOM,
  });
  return { id: player!.id, character, token };
}
type Person = Awaited<ReturnType<typeof person>>;

async function ask(who: Person, area: string, path: string, payload?: object) {
  const answer = await app.inject({
    method: payload ? "POST" : "GET",
    url: `/chat/game-table${path}`,
    ...(payload && { payload: { area, ...payload } }),
    headers: { "x-room-token": who.token },
  });
  return { status: answer.statusCode, body: answer.json<GameTableView>() };
}
async function look<View>(who: Person, area: string) {
  const { table } = (await ask(who, area, `.json?area=${area}`)).body;
  return { id: table!.id, view: table!.view as unknown as View };
}
async function move(who: Person, area: string, action: object): Promise<number> {
  const { id } = await look(who, area);
  return (await ask(who, area, "/move", { table: id, move: action })).status;
}

it("plays both games for currency, with the arms the game says they have", async () => {
  const [ada, bo] = [await person("Ada"), await person("Bo")];
  strong.add(bo.id);

  const stakes = { kind: "currency" };
  const arms = "game-table";
  const setup = { each: 5 };
  expect((await ask(ada, arms, "/start", { game: "arm-wrestling", stakes, setup })).status).toBe(
    200,
  );
  expect(await move(bo, arms, { do: "sit" })).toBe(200);
  expect(await move(ada, arms, { do: "start", game: 0 })).toBe(200);
  const { view } = await look<ArmView>(ada, arms);
  const has = view.seats.map((seat) => [seat.has!.strength, seat.has!.stamina]);
  expect(has.sort()).toEqual([
    [0, 0],
    [2, 3],
  ]);
  await new Promise((done) => setTimeout(done, 4_100));
  expect(await move(bo, arms, { do: "push", on: true, game: 1 })).toBe(200);
  expect(await move(bo, arms, { do: "leave" })).toBe(200);
  expect(paid).toMatchObject([{ amount: 5, from: { playerId: bo.id }, to: { playerId: ada.id } }]);
  expect(await move(ada, arms, { do: "leave" })).toBe(200);

  const board = "game-table-2";
  expect((await ask(ada, board, "/start", { game: "darts", stakes, setup })).status).toBe(200);
  expect(await move(bo, board, { do: "sit" })).toBe(200);
  expect(await move(bo, board, { do: "start", game: 0 })).toBe(200);
  const { view: darts } = await look<DartsView>(ada, board);
  const [one, other] = darts.turn === ada.character ? [ada, bo] : [bo, ada];
  const dart = { do: "throw", game: 1, step: darts.step, number: 20, times: 1, at: 0, held: 900 };
  expect(await move(other, board, dart)).toBe(409);
  expect(await move(one, board, dart)).toBe(200);
  expect((await look<DartsView>(other, board)).view.darts).toHaveLength(1);
}, 30_000);
