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
import { signRoomToken } from "../src/room-token.ts";
import { createWhosHere } from "../src/whos-here.ts";
import { createReadyCharacter } from "./support/api-fixtures.ts";
import {
  bodyToPlace,
  npcAnswer,
  npcPictures,
  stepIn,
  stepOut,
  type NpcGame,
} from "../src/npc-parts.ts";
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
  await db.delete(schema.npcPlays);
});

it("lets a game place and order figures by their stable ids", async () => {
  answer = () => ({ ok: true, figures: [] });
  const id = "placed:one";
  await figures.place(roomUrl, {
    name: "Cook",
    picture: "https://example.com/cook.png",
    at: { x: 32, y: 48 },
    count: 4,
  });
  expect(asked.at(-1)).toMatchObject({
    room: roomUrl,
    ask: "placed",
    actor: { id: "server", isStaff: true },
    command: { do: "place", count: 4 },
  });
  await figures.walk(roomUrl, [id], { x: 96, y: 112 });
  expect(asked.at(-1).command).toEqual({ do: "walk", ids: [id], at: { x: 96, y: 112 } });
  await figures.face(roomUrl, [id], { x: 32, y: 48 });
  expect(asked.at(-1).command).toEqual({ do: "face", ids: [id], at: { x: 32, y: 48 } });
  await figures.stop(roomUrl, [id]);
  expect(asked.at(-1).command.do).toBe("stop");
  expect(await figures.turn(roomUrl, id, "left")).toBe(true);
  expect(asked.at(-1).command).toEqual({ do: "turn", ids: [id], to: "left" });
  await figures.say(roomUrl, [id], "Hello.");
  expect(asked.at(-1).command.text).toBe("Hello.");
  await figures.remove(roomUrl, [id]);
  expect(asked.at(-1).command.do).toBe("remove");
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
    id: ada.gameUserUuid,
    placedBy: null,
    ...{ playerId: ada.id, characterId: ada.characterId, name: "Ada", isNpc: false },
    ...{ x: 100, y: 64, faces: "left", isSitting: false, isUnseen: false },
    heldUntil: new Date(heldUntil),
  });
  expect(all[3]).toMatchObject({ characterId: null, name: "Tom" });
});

it("lists a placed figure as the same one, also while somebody plays it", async () => {
  const sam = await person("Sam", { isStaff: true });
  const [id, characterId] = ["placed:one", crypto.randomUUID()];
  const placed = { id, placedBy: sam.id, characterId };
  answer = () => [{ ...stands, ...placed, uuid: id, name: "Cook", isNpc: true }];
  expect(await figures.in(roomUrl)).toMatchObject([{ ...placed, playerId: null }]);
  answer = () => [{ ...stands, ...placed, uuid: sam.gameUserUuid, name: "Cook" }];
  expect(await figures.in(roomUrl)).toMatchObject([{ ...placed, playerId: sam.id }]);
  answer = () => [{ ...stands, ...placed, characterId: null, uuid: id, name: "Cook" }];
  expect(await figures.in(roomUrl)).toMatchObject([{ id, characterId: null }]);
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
  await figures.canSee(roomUrl, ada.id, "placed:one");
  expect(last(), "by either id of a player").toEqual({
    ...{ room: roomUrl, ask: "sight", from: ada.gameUserUuid, to: "placed:one" },
  });
  await figures.canSee(roomUrl, bo.gameUserUuid, { x: 3, y: 4 });
  expect(last()).toMatchObject({ from: bo.gameUserUuid, to: { x: 3, y: 4 } });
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
  expect(asked, "staff keep their ordinary view while checking for suppressed sources").toEqual([
    { room: roomUrl, ask: "unseen", by: staff.gameUserUuid },
  ]);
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

it("asks who may play a ready-made kind and keeps distinct bodies for two placed figures", async () => {
  const [first, second] = [
    await person("Staff one", { isStaff: true }),
    await person("Staff two", { isStaff: true }),
  ];
  const notices: unknown[] = [];
  const checked: string[] = [];
  let refuse = true;
  const rules: NpcGame = {
    npcs: {
      kinds: { cook: { name: "Cook", line: "A cook.", howToPlay: "Help with a meal." } },
      whyNotPlay: async (_npc, _game, playerId) => {
        checked.push(playerId);
        return refuse ? "Wait for the scene." : null;
      },
      played: (notice) => {
        notices.push(notice);
      },
    },
  };
  const view = await npcAnswer(db, rules, npcPictures(db, config), first);
  const npc = view.npcs.find(({ shelf }) => shelf === "waste")!;
  const source = await bodyToPlace(db, rules, first, npc.id);
  const want = {
    npc: npc.id,
    own: { x: 32, y: 48 },
    at: { x: 64, y: 80 },
    roomPath: "/~/maps/square.wam",
  };
  await expect(stepIn(db, rules, first, want)).rejects.toThrow("Wait for the scene.");
  expect(checked).toEqual([first.id]);
  expect(notices).toEqual([]);
  refuse = false;
  await stepIn(db, rules, first, {
    ...want,
    placed: { id: "placed:first", characterId: source.characterId, name: "Cook 1" },
  });
  await stepIn(db, rules, second, {
    ...want,
    placed: { id: "placed:second", characterId: source.characterId, name: "Cook 2" },
  });
  const plays = await db.query.npcPlays.findMany();
  expect(plays).toHaveLength(2);
  expect(new Set(plays.map(({ characterId }) => characterId)).size).toBe(2);
  expect(checked).toEqual([first.id, first.id, second.id]);
  await stepOut(db, first.id, rules);
  expect(notices).toEqual([
    { playerId: first.id, npc: { id: npc.id, name: "Cook 1" }, action: "in", why: "player" },
    { playerId: second.id, npc: { id: npc.id, name: "Cook 2" }, action: "in", why: "player" },
    { playerId: first.id, npc: { id: npc.id, name: "Cook 1" }, action: "out", why: "player" },
  ]);
});

const reportHeaders = (authentikSub: string) => ({
  "x-room-token": signRoomToken(authentikSub, config.roomTokenSecret, Date.now(), undefined, {
    roomId: "maps/square.wam",
  }),
});

it("keeps trusted attribution when a figure is removed after its report form opened", async () => {
  const [reporter, placer, mover] = [
    await person("Reporter"),
    await person("Placer", { isStaff: true }),
    await person("Mover", { isStaff: true }),
  ];
  const figure = {
    id: "placed:report",
    name: "Placed cook",
    placedBy: placer.id,
    movedBy: mover.id,
  };
  answer = ({ ask, command }) =>
    ask === "placed" ? { ok: true, figures: command.do === "reports" ? [figure] : [] } : [];
  const reply = await town.inject({
    method: "POST",
    url: "/chat/conduct/report",
    headers: reportHeaders(reporter.authentikSub),
    payload: {
      target: figure.name,
      figure: figure.id,
      body: "The figure kept following me.",
      placedBy: "forged",
      movedBy: "forged",
      category: "other",
    },
  });
  expect(reply.statusCode).toBe(200);
  const report = await db.query.conductReports.findFirst({
    where: (reports, { eq }) => eq(reports.id, reply.json().id),
  });
  expect(report).toMatchObject({
    reporterPlayerId: reporter.id,
    subjectPlayerId: mover.id,
    roomUrl,
  });
  expect(report!.body).toContain(
    `Placed by: Placer (${placer.id})\nLast moved by: Mover (${mover.id})`,
  );
  expect(report!.body).not.toContain("forged");
  expect(asked.findLast(({ ask }) => ask === "placed").command).toEqual({
    do: "reports",
    ids: [figure.id],
  });
});

it("refuses an unknown or hidden figure id without filing a report", async () => {
  const reporter = await person("Reporter");
  answer = () => ({ ok: true, figures: [] });
  for (const figure of ["placed:unknown", "placed:hidden"]) {
    const reply = await town.inject({
      method: "POST",
      url: "/chat/conduct/report",
      headers: reportHeaders(reporter.authentikSub),
      payload: {
        target: "Placed cook",
        figure,
        body: "A report about this figure.",
      },
    });
    expect(reply.statusCode).toBe(404);
    expect(reply.json()).toEqual({ error: "unknown_target" });
  }
});

it("takes a report by name alone while the game server is down, and not one about a figure", async () => {
  const [reporter, sam] = [await person("Reporter"), await playing("Sam")];
  await stepOut(db, sam.id);
  status = 503;
  const words = { target: "Cook", body: "They kept following me.", category: "other" };
  const reply = await send(reporter, "/chat/conduct/report", words);
  expect(reply.statusCode).toBe(200);
  const report = await db.query.conductReports.findFirst({
    where: (reports, { eq }) => eq(reports.id, reply.json().id),
  });
  expect(report).toMatchObject({ reporterPlayerId: reporter.id, subjectPlayerId: sam.id });
  const figure = await send(reporter, "/chat/conduct/report", { ...words, figure: "placed:one" });
  expect(figure.statusCode).toBe(503);
  const nobody = await send(reporter, "/chat/conduct/report", { ...words, target: "Nobody" });
  expect(nobody.statusCode).toBe(404);
});

it("keeps reports about a server-placed figure in the private staff inbox", async () => {
  const reporter = await person("Reporter");
  const figure = {
    id: "placed:server-report",
    name: "Placed worker",
    placedBy: "server",
    movedBy: "server",
  };
  answer = () => ({ ok: true, figures: [figure] });
  const reply = await town.inject({
    method: "POST",
    url: "/chat/conduct/report",
    headers: reportHeaders(reporter.authentikSub),
    payload: {
      target: figure.name,
      figure: figure.id,
      body: "The figure is in the way.",
    },
  });
  expect(reply.statusCode).toBe(200);
  const report = await db.query.feedbackItems.findFirst({
    where: (reports, { eq }) => eq(reports.id, reply.json().id),
  });
  expect(report).toMatchObject({
    visibility: "staff",
    type: "bug",
    category: "Placed figure",
    reporterAuthentikSub: reporter.authentikSub,
    linkedIssueNumber: null,
    linkedIssueNodeId: null,
  });
  expect(report!.body).toContain("Placed by: server\nLast moved by: server");
  expect(await db.query.feedbackGithubDeliveries.findMany()).toEqual([]);
});

it("gives staff and game placements the trusted autonomous source without taking a database hold", async () => {
  const staff = await person("Staff", { isStaff: true });
  const cook = await person("Cook on rounds", { isNpc: true, gameUserUuid: "source@example.com" });
  const [runtime] = await db
    .insert(schema.npcRuntimes)
    .values({
      key: `figure-source-${++made}`,
      displayName: "Cook on rounds",
      playerId: cook.id,
      characterId: cook.characterId,
      roomPath: "/~/maps/square.wam",
      scenarioKey: "walk-around",
      enabled: true,
    })
    .returning();
  const view = await npcAnswer(db, {}, npcPictures(db, config), staff);
  const npc = view.npcs.find(({ name }) => name === "Cook on rounds")!;
  const body = await bodyToPlace(db, {}, staff, npc.id);
  expect(body).toMatchObject({
    characterId: cook.characterId,
    sourceUuid: `npc:${cook.id}`,
    single: true,
  });
  answer = () => ({ ok: true, figures: [] });
  await figures.place(roomUrl, {
    name: "Cook on rounds",
    picture: "https://example.com/cook.png",
    at: { x: 64, y: 80 },
    characterId: cook.characterId,
  });
  expect(asked.at(-1).command).toMatchObject({
    do: "place",
    characterId: cook.characterId,
    sourceUuid: `npc:${cook.id}`,
    single: true,
  });
  const after = await db.query.npcRuntimes.findFirst({
    where: (rows, { eq }) => eq(rows.id, runtime!.id),
  });
  expect(after).toMatchObject({
    enabled: true,
    possessedByPlayerId: null,
    possessionStartedAt: null,
    possessionExpiresAt: null,
  });
  const generic = await person("A person");
  await figures.place(roomUrl, {
    name: "A person",
    picture: "https://example.com/person.png",
    at: { x: 96, y: 80 },
    characterId: generic.characterId,
  });
  expect(asked.at(-1).command).not.toHaveProperty("sourceUuid");
});

it("keeps a fixed NPC placed elsewhere out of normal catalog play", async () => {
  const staff = await person("Staff", { isStaff: true });
  const cook = await person("Cook", { isNpc: true });
  const [part] = await db
    .insert(schema.npcParts)
    .values({ characterId: cook.characterId })
    .returning();
  answer = ({ ask }) =>
    ask === "npc sources" ? { characterIds: [], npcIds: [part!.id] } : { ok: true, figures: [] };
  const reply = await town.inject({
    method: "POST",
    url: "/chat/npc/in",
    headers: reportHeaders(staff.authentikSub),
    payload: {
      npc: part!.id,
      own: { x: 64, y: 80 },
      at: { x: 96, y: 80 },
    },
  });
  expect(reply.statusCode).toBe(409);
  expect(reply.json().message).toBe("That NPC is busy. Choose another.");
  expect(await db.query.npcPlays.findMany()).toEqual([]);
  expect(asked).toContainEqual({ room: config.playUrl, ask: "npc sources" });
});

it("omits a stopped source's stale presence for staff and players while staff still see game-hidden people", async () => {
  const [staff, player, hidden, source] = [
    await person("Staff", { isStaff: true }),
    await person("Player"),
    await person("Hidden"),
    await person("Cook on rounds", { isNpc: true }),
  ];
  answer = ({ ask, by }) =>
    ask === "unseen"
      ? [`npc:${source.gameUserUuid}`, ...(by === player.gameUserUuid ? [hidden.gameUserUuid] : [])]
      : [];
  expect(await figures.in(roomUrl), "the source already left the live cast").toEqual([]);
  const names = async (id: string) =>
    (await peopleSeenBy(db, roomUrl, id)).map(({ name }) => name).sort();
  expect(await names(staff.id)).toEqual(["Hidden", "Player", "Staff"]);
  expect(await names(player.id)).toEqual(["Player", "Staff"]);
  expect(await othersInRoom(db, roomUrl, staff.id)).toEqual(["Hidden", "Player"]);
  expect(await findCharacterInRoom(db, roomUrl, "Cook on rounds", staff.id)).toEqual({
    error: "unknown_target",
  });
  const who = createWhosHere(db, config);
  const now = new Date();
  for (const person of [staff, player, hidden, source])
    who.heard({ player: person, roomId: "maps/square.wam" }, now);
  expect((await who.view(null, now)).people.map(({ id }) => id).sort()).toEqual(
    [player.id, hidden.id].sort(),
  );
});

async function playing(name: string) {
  const sam = await person(name, { isStaff: true });
  const spot = { x: 96, y: 80 };
  await db.insert(schema.npcPlays).values({
    ...{ playerId: sam.id, characterId: sam.characterId, name: "Cook" },
    ...{ roomPath: new URL(roomUrl).pathname, ownX: 32, ownY: 48, arriveX: 96, arriveY: 80 },
  });
  return { ...sam, spot };
}
const openPlays = async () =>
  (await db.query.npcPlays.findMany()).filter(({ endedAt }) => !endedAt).map((one) => one.playerId);
const send = (who: { authentikSub: string }, url: string, payload: object = {}) =>
  town.inject({ method: "POST", url, headers: reportHeaders(who.authentikSub), payload });

it.each([
  ["refuses", 200],
  ["is down", 503],
])("keeps staff going when the game server %s", async (_how, code) => {
  const sam = await playing("Sam");
  status = code;
  answer = ({ ask }) =>
    ask === "placed" ? { ok: false, why: "You are no longer in this room.", figures: [] } : [];
  const here = await send(sam, "/chat/npc/here");
  expect(here.statusCode).toBe(200);
  expect(here.json(), "the spot is given, not lost").toMatchObject({
    playing: { name: "Cook" },
    playingPlaced: null,
    arrive: sam.spot,
  });
  const out = await send(sam, "/chat/npc/out");
  expect(out.statusCode).toBe(200);
  expect(out.json().go).toContain("back=1");
  expect(await openPlays()).toEqual([]);
});

it("leaves a figure standing once the game server answers again", async () => {
  const sam = await playing("Sam");
  status = 503;
  expect((await send(sam, "/chat/npc/out")).statusCode).toBe(200);
  status = 200;
  const figure = { id: "placed:one", steppedInBy: sam.id, revision: 3, at: { x: 64, y: 80 } };
  const list = { ok: true, figures: [figure] };
  // They are not back in the room yet: the next word tries again, and this one still gets through.
  answer = ({ ask }) => (ask === "who" ? [] : list);
  expect((await send(sam, "/chat/npc/here", { shown: null })).statusCode).toBe(200);
  expect(asked.some(({ command }) => command?.do === "step out")).toBe(false);
  answer = ({ ask }) => (ask === "who" ? [{ ...stands, uuid: sam.gameUserUuid }] : list);
  expect((await send(sam, "/chat/npc/here", { shown: null })).statusCode).toBe(200);
  expect(asked.findLast(({ ask }) => ask === "placed").command).toMatchObject({
    ...{ do: "step out", ids: [figure.id], leave: true, at: { x: 100, y: 64 } },
  });
});

it("does not end a placed figure's play while the choice to leave it can't be kept", async () => {
  const sam = await playing("Sam");
  status = 503;
  expect((await send(sam, "/chat/npc/out", { leavePlaced: true })).statusCode).toBe(500);
  expect(await openPlays()).toEqual([sam.id]);
});

it("ends the plays of a group that is taken over together, or none of them", async () => {
  const [ada, bo] = [await playing("Ada"), await playing("Bo")];
  const sam = await person("Sam", { isStaff: true });
  const all = [ada, bo].map(({ id }, i) => ({ id: `placed:${i}`, steppedInBy: id, revision: 1 }));
  let why: string | null = "There is no clear space to leave the figure.";
  answer = ({ command }) =>
    command?.do === "take" && why ? { ok: false, why, figures: all } : { ok: true, figures: all };
  const take = () =>
    send(sam, "/chat/npc/figures", {
      do: "take",
      ids: all.map(({ id }) => id),
      revisions: Object.fromEntries(all.map(({ id, revision }) => [id, revision])),
    });
  const refused = await take();
  expect([refused.statusCode, refused.json().message]).toEqual([409, why]);
  expect((await openPlays()).sort()).toEqual([ada.id, bo.id].sort());
  status = 503;
  expect((await take()).statusCode).toBe(500);
  expect(await openPlays()).toHaveLength(2);
  status = 200;
  why = null;
  expect((await take()).statusCode).toBe(200);
  expect(await openPlays()).toEqual([]);
});
