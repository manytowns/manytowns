/** Where people stand, and who a game hides, with a game server that writes down what it is asked. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { schema } from "@manytowns/db";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { Figures } from "../src/game/figures.ts";
import {
  findCharacterInRoom,
  othersInRoom,
  peopleInRoom,
  peopleSeenBy,
} from "../src/room-characters.ts";
import { moderationRoomUrl } from "../src/routes/chat.ts";
import { createReadyCharacter } from "./support/api-fixtures.ts";
import { app, config, db, startApiHarness, stopApiHarness, TOKEN } from "./support/api-harness.ts";

const roomUrl = moderationRoomUrl("maps/square.wam", config)!;
let games: Server;
let town: typeof app;
let figures: Figures;
let asked: any[] = [];
let answer: (what: any) => unknown = () => true;
let status = 200;
let tooHeavy = "";
const over: object[] = [];

beforeAll(async () => {
  await startApiHarness();
  games = createServer(async (request, reply) => {
    let body = "";
    for await (const part of request) body += part;
    const isOurs = request.url === "/figures" && request.headers.authorization === TOKEN;
    asked.push(JSON.parse(body));
    reply.statusCode = isOurs ? status : 401;
    reply.setHeader("content-type", "application/json");
    reply.end(JSON.stringify({ answer: answer(asked.at(-1)) }));
  });
  await new Promise<void>((go) => games.listen(0, "127.0.0.1", go));
  const httpUrl = `http://127.0.0.1:${(games.address() as AddressInfo).port}`;
  const gameAdmin = { httpUrl, webSocketUrl: "", adminApiToken: TOKEN, adminSocketsToken: "" };
  town = buildApp({
    config: { ...config, gameAdmin },
    db,
    game: {
      name: "mill",
      open: (engine) => {
        figures = engine.figures;
        return {
          crossings: {
            whyNotCross: async ({ playerId }, { name }) =>
              playerId === tooHeavy ? `The ${name} won't hold you.` : null,
            crossed: (who, crossing) => void over.push({ ...who, id: crossing.id }),
          },
        };
      },
    },
  });
  await town.ready();
}, 120_000);
afterAll(async () => {
  await town?.close();
  games?.close();
  await stopApiHarness();
});
afterEach(async () => {
  asked = [];
  status = 200;
  await db.delete(schema.playerRoomPresence);
});

let made = 0;
async function person(name: string, over: object = {}) {
  const [player] = await db
    .insert(schema.players)
    .values({ authentikSub: `figures-${++made}`, email: "", displayName: name, ...over })
    .returning();
  const { id: characterId } = await createReadyCharacter(player!.id, name);
  await db
    .insert(schema.playerRoomPresence)
    .values({ playerId: player!.id, roomUrl, lastAccessAt: new Date() });
  return { ...player!, characterId };
}
const stands = {
  ...{ at: { x: 100, y: 64 }, faces: "left", isSitting: false, isNpc: false },
  ...{ heldUntil: null, isUnseen: false },
};

it("says where everybody stands, by the ids a game knows them by", async () => {
  const ada = await person("Ada");
  // As it was once kept for whoever was first known by their address: rooms don't show it.
  const bo = await person("Bo", { gameUserUuid: "bo@example.com" });
  const cook = await person("Cook", { isNpc: true });
  const heldUntil = Date.now() + 5000;
  answer = () => [
    { ...stands, uuid: ada.gameUserUuid, name: "Ada", heldUntil },
    { ...stands, uuid: bo.id, name: "Bo" },
    { ...stands, uuid: `npc:${cook.gameUserUuid}`, name: "Cook", isNpc: true },
    { ...stands, uuid: "a-passer-by", name: "Tom", isNpc: true },
  ];
  const all = await figures.in(roomUrl);
  expect(asked).toEqual([{ room: roomUrl, ask: "who" }]);
  expect(all.map(({ playerId }) => playerId)).toEqual([ada.id, bo.id, cook.id, null]);
  expect(all[0]).toEqual({
    ...{ playerId: ada.id, characterId: ada.characterId, name: "Ada", isNpc: false },
    ...{ x: 100, y: 64, faces: "left", isSitting: false, isUnseen: false },
    heldUntil: new Date(heldUntil),
  });
  expect(all[3]).toMatchObject({ characterId: null, name: "Tom" });
});

it("asks for what a game wants done, within bounds", async () => {
  const [ada, bo] = [await person("Ada"), await person("Bo")];
  answer = () => true;
  const last = () => asked.at(-1);
  expect(await figures.turn(roomUrl, ada.id, "up")).toBe(true);
  expect(last()).toEqual({
    ...{ room: roomUrl, ask: "do", who: ada.gameUserUuid },
    deed: { do: "turn", to: "up" },
  });
  await figures.hold(roomUrl, ada.id, { forMs: 10 ** 9, says: ` ${"rope ".repeat(50)}` });
  expect(last().deed.forMs).toBe(60_000);
  expect(last().deed.says).toHaveLength(120);
  await figures.hide(roomUrl, ada.id, { forMs: 1000, from: [bo.id] });
  expect(last().deed).toEqual({ do: "hide", forMs: 1000, from: [bo.gameUserUuid] });
  await figures.hide(roomUrl, ada.id, { forMs: Infinity, seenBy: [] });
  expect(last().deed).toEqual({ do: "hide", forMs: 3_600_000, seenBy: [] });
  await figures.canSee(roomUrl, { x: 1, y: 2 }, { x: 3, y: 4 });
  expect(last()).toEqual({
    ...{ room: roomUrl, ask: "sight" },
    ...{ from: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
  });
  await expect(figures.hold(roomUrl, ada.id, { forMs: NaN })).rejects.toThrow(TypeError);
  const before = asked.length;
  expect(await figures.sit(roomUrl, crypto.randomUUID())).toBe(false);
  expect(asked).toHaveLength(before);
});

it("sends people over a crossing, and lists what there is", async () => {
  const ada = await person("Ada");
  answer = () => true;
  expect(await figures.cross(roomUrl, ada.id, "rope-1")).toBe(true);
  expect(asked.at(-1).deed).toEqual({ do: "cross", crossing: "rope-1" });
  answer = () => [];
  expect(await figures.crossings(roomUrl)).toEqual([]);
  expect(asked.at(-1)).toEqual({ room: roomUrl, ask: "crossings" });
});

it("asks the game who may cross, and tells it who did", async () => {
  const [ada, bo] = [await person("Ada"), await person("Bo")];
  tooHeavy = bo.id;
  const crossing = { id: "rope-1", kind: "rope", name: "Rope" };
  const send = async (payload: object, from = town) => {
    const reply = await from.inject({
      ...{ method: "POST", url: "/api/map-crossing", payload },
      headers: { authorization: TOKEN },
    });
    return reply.json();
  };
  const about = (who: string) => ({ playUri: roomUrl, who, crossing });
  expect(await send(about(ada.gameUserUuid))).toEqual({ whyNot: null });
  expect(await send(about(bo.gameUserUuid))).toEqual({ whyNot: "The Rope won't hold you." });
  expect(over).toEqual([]);
  await send({ ...about(ada.gameUserUuid), isOver: true });
  expect(over).toEqual([{ playerId: ada.id, roomUrl, id: "rope-1" }]);
  expect(await send(about(bo.gameUserUuid), app), "a game with no say").toEqual({ whyNot: null });
  expect(await send({ playUri: roomUrl })).toHaveProperty("error");
});

it("throws while the game server doesn't answer", async () => {
  const ada = await person("Ada");
  status = 503;
  await expect(figures.in(roomUrl)).rejects.toThrow("503");
  await expect(figures.show(roomUrl, ada.id)).rejects.toThrow("503");
});

it("leaves whoever is hidden out of every list but the one for safety", async () => {
  const [ada, bo, staff] = [
    await person("Ada"),
    await person("Bo"),
    await person("Sam", { isStaff: true }),
  ];
  answer = ({ ask, by }) => (ask === "unseen" && by === bo.gameUserUuid ? [ada.gameUserUuid] : []);
  const names = async (playerId: string) =>
    (await peopleSeenBy(db, roomUrl, playerId)).map(({ name }) => name).sort();
  expect(await names(bo.id)).toEqual(["Bo", "Sam"]);
  expect(await names(ada.id)).toEqual(["Ada", "Bo", "Sam"]);
  expect(await othersInRoom(db, roomUrl, bo.id)).toEqual(["Sam"]);
  asked = [];
  expect(await names(staff.id)).toEqual(["Ada", "Bo", "Sam"]);
  expect(asked, "staff see everybody").toEqual([]);
  expect(await peopleInRoom(db, roomUrl), "and so does the game").toHaveLength(3);

  const find = (isForSafety?: boolean) =>
    findCharacterInRoom(db, roomUrl, "ada", bo.id, null, isForSafety);
  expect(await find()).toEqual({ error: "unknown_target" });
  expect(await find(true)).toMatchObject({ playerId: ada.id });
  // Two of that name, and only one that Bo sees.
  const other = await person("Ada");
  expect(await find()).toMatchObject({ playerId: other.id });

  status = 503;
  expect(await names(bo.id), "no game server, nobody in its rooms").toContain("Ada");
});
