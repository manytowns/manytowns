import { and, eq, schema, sql } from "@manytowns/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../src/app.ts";
import { createCrossing } from "../../src/crossing/crossing.ts";
import { isBehindDoor } from "../../src/doors.ts";
import type { GameParts } from "../../src/game/game.ts";
import type { NewVisitor } from "../../src/game/visitors.ts";
import { townOf } from "../../src/registry/town.ts";
import { copyFor } from "../../src/visitors/copies.ts";
import { createVisitorLimits } from "../../src/visitors/limits.ts";
import { assertVisitors, createVisitors } from "../../src/visitors/visitors.ts";
import { app, config, db, PLAY, TOKEN } from "../support/api-harness.ts";

const { characters, characterAppearance, doors, doorSecrets, players, playerBans } = schema;
const STREET = "maps/demo/mainstreet.wam";
const SHELTER = "maps/interiors/shelter.wam";
const STAFF_ONLY = "maps/zoo/lobby.wam";
const PEOPLES = [
  { id: "miller", name: "Millers" },
  { id: "cook", name: "Cooks", about: "They feed the town." },
];

export function registerVisitorCases() {
  describe("trying the game without an account", () => {
    const made = vi.fn(async (_tx: unknown, _visitor: NewVisitor) => {});
    const deleted = vi.fn(async (_tx: unknown, _who: { characterIds: readonly string[] }) => {});
    const parts: GameParts = {
      visitors: {
        pick: { question: "Who are you?", choices: PEOPLES },
        names: ["Ash"],
        made,
        haveTownAlone: true,
      },
      accountDeleted: deleted,
    };
    const fetchImpl = vi.fn(async (..._asked: Parameters<typeof fetch>) => new Response());
    const service = (change: GameParts["visitors"] = {}, more = {}) =>
      createVisitors(
        db,
        { adminApiToken: TOKEN, gameAdmin: { httpUrl: "http://game.example" } as never },
        { ...parts, visitors: { ...parts.visitors, ...change } },
        { fetchImpl, ...more },
      );
    const letIn = async (visitors = service(), asked: object = {}) => {
      const answer = await visitors.letIn({ address: null, name: "Tess", ...asked });
      if (!answer || !("who" in answer)) throw new Error(JSON.stringify(answer));
      const player = await db.query.players.findFirst({
        where: eq(players.authentikSub, answer.who),
      });
      return { who: answer.who, player: player! };
    };
    const lastHere = (id: string, hours: number) =>
      db
        .update(players)
        .set({ createdAt: sql`now() - ${hours} * interval '1 hour'` })
        .where(eq(players.id, id));

    let open: ReturnType<typeof buildApp>;
    const enter = async (who: string, room: string, on = open) => {
      const query = new URLSearchParams({ userIdentifier: who, playUri: `${PLAY}/~/${room}` });
      const answer = await on.inject({
        url: `/api/room/access?${query}`,
        headers: { authorization: TOKEN },
      });
      return answer.json();
    };

    beforeAll(async () => {
      open = buildApp({ config, db, game: { name: "open", open: () => parts } });
      await open.ready();
    });
    afterAll(() => open.close());
    beforeEach(() => vi.clearAllMocks());

    it("makes a player with a character, dressed, after the game heard what they picked", async () => {
      let hadLook: unknown = "not asked";
      made.mockImplementationOnce(async (tx, { characterId }) => {
        hadLook = await (tx as typeof db).query.characterAppearance.findFirst({
          where: eq(characterAppearance.characterId, characterId),
        });
      });
      const { who, player } = await letIn(service(), {
        name: " Tess\u202e  of the Mill ",
        choice: "cook",
      });
      expect(who).toMatch(/^visitor:[\w-]{32}$/u);
      expect(player).toMatchObject({ displayName: "Tess of the Mill", email: "", isStaff: false });
      expect(player.gameUserUuid).not.toContain(who.slice(8));
      const [character] = await db
        .select()
        .from(characters)
        .where(eq(characters.playerId, player.id));
      expect(made.mock.calls[0]![1]).toMatchObject({
        ...{ playerId: player.id, characterId: character!.id, choice: "cook" },
      });
      expect(made.mock.calls[0]![1].roomOf(STREET)).toBe(copyFor(player.id, STREET));
      expect(hadLook).toBeUndefined();
      const look = await db.query.characterAppearance.findFirst({
        where: eq(characterAppearance.characterId, character!.id),
      });
      expect(Object.keys(look!.layers as object)).toEqual(
        expect.arrayContaining(["clothes", "legs"]),
      );
    });

    it("fits their look to what they picked", async () => {
      const lookGuide = vi.fn(async () => ({ allowedTints: ["bronze"], onlyAllowedTints: true }));
      const visitors = createVisitors(db, config, { ...parts, characters: { lookGuide } });
      const { player } = await letIn(visitors);
      const [row] = await db
        .select({ tint: characterAppearance.skinTint })
        .from(characterAppearance)
        .innerJoin(characters, eq(characters.id, characterAppearance.characterId))
        .where(eq(characters.playerId, player.id));
      expect(row!.tint).toBe("bronze");
    });

    it("takes the first choice for one it doesn't have, and a name of its own for none", async () => {
      const { player } = await letIn(service(), { name: " \n", choice: "a made-up one" });
      expect(player.displayName).toBe("Ash");
      expect(made.mock.calls[0]![1].choice).toBe("miller");
    });

    it("keeps nothing of somebody the game couldn't make, and doesn't count them", async () => {
      const count = () => db.$count(players);
      const before = await count();
      const visitors = service({ limits: { anHour: 1 } });
      made.mockRejectedValueOnce(new Error("no"));
      await expect(visitors.letIn({ address: null, name: "Tess" })).rejects.toThrow("no");
      expect(await count()).toBe(before);
      await letIn(visitors);
    });

    it("stops at each limit, says so on the page, and counts many at once", async () => {
      const visitors = service({
        limits: { anHour: 4, anHourFromOneAddress: 2 },
        whenFull: "Later.",
      });
      const ask = (address: string | null) => visitors.letIn({ address, name: "Tess" });
      const answers = await Promise.all([1, 2, 3].map(() => ask("192.0.2.1")));
      expect(answers.filter((one) => one && "who" in one)).toHaveLength(2);
      expect((await visitors.page("192.0.2.1"))!.full).toBe("Later.");
      expect((await visitors.page("192.0.2.2"))!.full).toBeNull();
      await ask("192.0.2.2");
      await ask(null);
      expect(await ask("192.0.2.3")).toMatchObject({ refused: "Later." });
    });

    it("lets new ones in again after an hour", () => {
      let now = 0;
      const limits = createVisitorLimits({ anHour: 1 }, () => now);
      limits.take(null);
      expect(limits.take(null)).toBeNull();
      now = 60 * 60_000;
      expect(limits.take(null)).not.toBeNull();
    });

    it("keeps out who was banned there in the last day", async () => {
      const visitors = service();
      const { player } = await letIn(visitors, { address: "192.0.2.9" });
      const ban = { playerId: player.id, scope: "world" as const, reason: "No." };
      await db.insert(playerBans).values({ ...ban, issuedByPlayerId: player.id });
      expect(await visitors.letIn({ address: "192.0.2.9", name: "Tess" })).toHaveProperty(
        "refused",
      );
      expect(await visitors.letIn({ address: "192.0.2.8", name: "Tess" })).toHaveProperty("who");
      // The row stays for the ban, without a name.
      await lastHere(player.id, 25);
      await visitors.sweep();
      const left = await db.query.players.findFirst({ where: eq(players.id, player.id) });
      expect(left).toMatchObject({ authentikSub: `deleted:${player.id}`, identityActive: false });
      expect(left!.displayName).not.toContain("Tess");
      const [character] = await db
        .select()
        .from(characters)
        .where(eq(characters.playerId, player.id));
      expect(character!.name).not.toContain("Tess");
      await db.delete(playerBans).where(eq(playerBans.playerId, player.id));
    });

    it("deletes them a day after they were last here, and nobody else", async () => {
      const present: string[] = [];
      const visitors = service({}, { isHere: (id: string) => present.includes(id) });
      const [old, back, still, fresh, staff] = await Promise.all(
        [1, 2, 3, 4, 5].map(() => letIn(visitors)),
      );
      const [member] = await db
        .insert(players)
        .values({ authentikSub: `visitor-${crypto.randomUUID()}`, email: "", displayName: "Ada" })
        .returning();
      for (const { player } of [old!, back!, still!, staff!]) await lastHere(player.id, 30);
      await lastHere(member!.id, 900);
      await db.update(players).set({ isGm: true }).where(eq(players.id, staff!.player.id));
      present.push(still!.player.id);
      const roomUrl = `${PLAY}/~/${STREET}`;
      await db
        .insert(schema.playerRoomPresence)
        .values({ playerId: back!.player.id, roomUrl, lastAccessAt: new Date() });

      await visitors.sweep();
      const has = async (id: string) => (await db.$count(players, eq(players.id, id))) === 1;
      expect(await has(old!.player.id)).toBe(false);
      for (const one of [back!.player, still!.player, fresh!.player, staff!.player, member!])
        expect(await has(one.id)).toBe(true);
      expect(await db.$count(characters, eq(characters.playerId, old!.player.id))).toBe(0);
      const told = deleted.mock.calls.map(([, who]) => who);
      expect(told).toContainEqual({
        playerId: old!.player.id,
        characterIds: [expect.any(String)],
      });
      const [url, sent] = fetchImpl.mock.calls.at(-1)!;
      expect(String(url)).toBe("http://game.example/forget-rooms");
      expect(JSON.parse(String(sent!.body)).under).toContain(`maps/visits/${old!.player.id}/`);
      expect((await visitors.page(null, old!.who))!.me).toBeNull();
      expect((await visitors.page(null, back!.who))!.me).toBe("Tess");
      // An old browser doesn't bring them back.
      expect(await enter(old!.who, STREET)).toMatchObject({ code: "IDENTITY_SESSION_UNAVAILABLE" });
      expect(await db.$count(players, eq(players.authentikSub, old!.who))).toBe(0);
      await db.delete(players).where(eq(players.id, member!.id));
    });

    it("keeps a visitor the game couldn't clear up after, and deletes the others", async () => {
      const warn = vi.fn();
      const visitors = service({}, { warn });
      await visitors.sweep();
      const [one, two] = [await letIn(visitors), await letIn(visitors)];
      for (const { player } of [one, two]) await lastHere(player.id, 30);
      deleted.mockRejectedValueOnce(new Error("no"));
      await visitors.sweep();
      expect(warn).toHaveBeenCalled();
      const left = await db.$count(
        players,
        sql`${players.id} in (${one.player.id}, ${two.player.id})`,
      );
      expect(left).toBe(1);
      await visitors.sweep();
    });

    it("sends each of them to their own copy, and nobody else into it", async () => {
      const [one, two] = [await letIn(), await letIn()];
      const mine = copyFor(one.player.id, STREET);
      const to = (path: string) => ({ type: "redirect", urlToRedirect: `${PLAY}/~/${path}` });
      expect(await enter(one.who, STREET)).toEqual(to(mine));
      expect(await enter(one.who, mine)).toMatchObject({
        ...{ status: "ok", isVisitor: true, isGuest: false, username: "Tess", tags: [] },
      });
      expect(await enter(two.who, mine)).toEqual(to(copyFor(two.player.id, STREET)));
      expect(await enter("somebody@example.test", mine)).toEqual(to(STREET));
      // The rules of the room itself hold in the copy.
      const back = copyFor(one.player.id, STAFF_ONLY);
      expect(await enter(one.who, back)).toMatchObject({ status: "error" });
      // Somebody who made up an address inside theirs gets no further.
      const nested = copyFor(one.player.id, mine);
      expect((await enter(one.who, nested)).status).not.toBe("ok");

      const map = await open.inject({
        url: `/api/map?${new URLSearchParams({ playUri: `${PLAY}/~/${mine}` })}`,
        headers: { authorization: TOKEN },
      });
      expect(map.json()).toMatchObject({ roomName: "Main Street" });
      expect(map.json().wamUrl).toMatch(/\/map-storage\/maps\/demo\/mainstreet\.wam$/u);
      const town = await townOf(db, mine);
      expect(await townOf(db, copyFor(one.player.id, SHELTER))).toBe(town);
      expect(town).not.toBe(await townOf(db, STREET));
      expect(town).not.toBe(await townOf(db, copyFor(two.player.id, STREET)));
    });

    it("leaves them in the shared town where the game says nothing of a copy", async () => {
      const shared = buildApp({
        ...{ config, db },
        game: { name: "shared", open: () => ({ visitors: {} }) },
      });
      await shared.ready();
      const { who } = await letIn(service({ haveTownAlone: false }));
      expect(await enter(who, STREET, shared)).toMatchObject({ status: "ok" });
      await shared.close();
    });

    it("gives each copy doors of its own, which count for nobody else", async () => {
      const [door] = await db
        .insert(doors)
        .values({
          ...{ name: "The cellar", roomPath: STREET, areaName: "cellar", targetPath: SHELTER },
          openedAt: new Date(),
        })
        .returning();
      await db.insert(doorSecrets).values({
        ...{ doorId: door!.id, lights: [], panels: ["cellar"], panelText: "", leaveLit: [] },
        ...{ opening: { x: 0, y: 0, w: 1, h: 1 }, touched: 1, lightsOut: ["cellar"] },
      });
      const visitors = service();
      const { who, player } = await letIn(visitors);
      const copied = await db
        .select()
        .from(doors)
        .innerJoin(doorSecrets, eq(doorSecrets.doorId, doors.id))
        .where(eq(doors.roomPath, copyFor(player.id, STREET)));
      expect(copied).toHaveLength(1);
      expect(copied[0]!.doors).toMatchObject({ targetPath: SHELTER, openedAt: null });
      expect(copied[0]!.door_secrets).toMatchObject({ touched: 0, lightsOut: [] });
      const behind = copyFor(player.id, SHELTER);
      expect(await enter(who, behind)).toMatchObject({ status: "error" });
      await db.update(doors).set({ openedAt: new Date() }).where(eq(doors.id, copied[0]!.doors.id));
      await enter(who, copyFor(player.id, STREET));
      expect(await enter(who, behind)).toMatchObject({ status: "ok" });

      await db.delete(doors).where(eq(doors.id, door!.id));
      expect(await isBehindDoor(db, SHELTER)).toBe(false);
      await db
        .delete(schema.playerRoomPresence)
        .where(eq(schema.playerRoomPresence.playerId, player.id));
      await lastHere(player.id, 30);
      await visitors.sweep();
      const left = and(
        sql`starts_with(${doors.roomPath}, 'maps/visits/')`,
        eq(doors.name, "The cellar"),
      );
      expect(await db.$count(doors, left)).toBe(0);
    });

    it("deletes what they said with them, also when a whisper has to stay", async () => {
      const [quiet, whispered] = [await letIn(), await letIn()];
      const [friend] = await db
        .insert(players)
        .values({ authentikSub: `friend-${crypto.randomUUID()}`, email: "", displayName: "Ada" })
        .returning();
      const line = (playerId: string, body: string) => ({
        ...{ lane: "ic" as const, playerId, roomId: STREET, name: "Tess", body },
        ...{ txn: crypto.randomUUID(), verb: "say" as const, x: 1, y: 1 },
      });
      const { chatMessages, whisperEscrow } = schema;
      await db
        .insert(chatMessages)
        .values([
          line(quiet.player.id, "Fresh bread!"),
          line(whispered.player.id, "Good evening."),
          line(friend!.id, "Good evening to you."),
        ]);
      await db.insert(whisperEscrow).values({
        ...{ threadKey: crypto.randomUUID(), ciphertext: "x", nonce: "x", keySalt: "x" },
        ...{ senderPlayerId: whispered.player.id, recipientPlayerId: friend!.id },
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
      });
      const { userRoomToken } = await enter(quiet.who, copyFor(quiet.player.id, STREET));
      const ask = async (url: string) =>
        (await open.inject({ url, headers: { "x-room-token": userRoomToken } })).json();
      expect(await ask("/chat/persona.json")).toMatchObject({ isVisitor: true });
      expect(await ask("/chat/ooc/now")).toMatchObject({ isVisitor: true });

      for (const { player } of [quiet, whispered]) await lastHere(player.id, 30);
      await db
        .delete(schema.playerRoomPresence)
        .where(eq(schema.playerRoomPresence.playerId, quiet.player.id));
      await service().sweep();
      const said = (id: string) => db.$count(chatMessages, eq(chatMessages.playerId, id));
      expect(await said(quiet.player.id)).toBe(0);
      expect(await said(whispered.player.id)).toBe(0);
      expect(await said(friend!.id)).toBe(1);
      const kept = await db.query.players.findFirst({ where: eq(players.id, whispered.player.id) });
      expect(kept).toMatchObject({ displayName: "Deleted visitor" });
      await db.delete(chatMessages).where(eq(chatMessages.playerId, friend!.id));
    });

    it("has no list of properties for them", async () => {
      const { who, player } = await letIn();
      const { userRoomToken } = await enter(who, copyFor(player.id, STREET));
      const list = await open.inject({
        url: "/chat/housing.json",
        headers: { "x-room-token": userRoomToken },
      });
      expect(list.statusCode).toBe(403);
      expect(list.json()).toMatchObject({ code: "visitor" });
    });

    it("gives no pass to another world", async () => {
      const { who } = await letIn();
      const other = { address: "http://play.farm.localhost", name: "The farm", runBy: "Ada" };
      await db.delete(schema.otherWorlds);
      await db.insert(schema.otherWorlds).values({ ...other, leadsThere: true, welcomes: true });
      const to = `${other.address}/`;
      expect(await createCrossing(db, config, {}).leave({ who, to })).toMatchObject({
        title: "You are visiting",
      });
      await db.delete(schema.otherWorlds);
    });

    it("answers only the game's server, and is off until a game turns it on", async () => {
      const ask = (on: typeof app, url: string, headers: object = { authorization: TOKEN }) =>
        on.inject({ method: "POST", url, payload: { name: "Tess" }, headers: { ...headers } });
      expect((await ask(open, "/api/visitors", {})).statusCode).toBe(403);
      expect((await ask(open, "/api/visitors")).json().who).toMatch(/^visitor:/u);
      const { page } = (await ask(open, "/api/visitors/page")).json();
      expect(page).toMatchObject({ name: "Ash", me: null, full: null, pick: { choices: PEOPLES } });
      expect((await ask(app, "/api/visitors")).statusCode).toBe(404);
      expect((await ask(app, "/api/visitors/page")).json()).toEqual({ page: null });
    });

    it("stops the start over a mistake in what the game says", () => {
      const check = (visitors: GameParts["visitors"]) => () => assertVisitors({ visitors });
      expect(check({ pick: { question: "Who?", choices: [] } })).toThrow("nothing to pick");
      expect(check({ pick: { question: "Who?", choices: [PEOPLES[0]!, PEOPLES[0]!] } })).toThrow(
        "twice",
      );
      expect(check({ limits: { anHour: 0 } })).toThrow("anHour");
      const picture = (name: string) =>
        check({ pick: { question: "Who?", choices: [{ ...PEOPLES[0]!, picture: name }] } });
      expect(picture("try/none.png")).toThrow("miller has a picture that is not in the look");
      expect(picture("fonts/atkinson-400.woff2")).toThrow("not in the look");
      expect(picture("icon.png")).not.toThrow();
      expect(check({})).not.toThrow();
    });
  });
}
