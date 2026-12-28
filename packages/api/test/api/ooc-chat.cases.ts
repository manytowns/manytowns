/** Out-of-character chat, and the transcript of what was said aloud in a room. */
import { desc, eq, schema, sql } from "@manytowns/db";
import { afterEach, describe, expect, it } from "vitest";
import { sweepChat } from "../../src/chat/ooc-chat.ts";
import type { OocNow, OocPerson } from "../../src/chat/rp-ooc-view.ts";
import { createWhisperEscrowService } from "../../src/chat/whisper-escrow.ts";
import { signRoomToken } from "../../src/room-token.ts";
import { createReadyCharacter } from "../support/api-fixtures.ts";
import { app, config, db } from "../support/api-harness.ts";

const { chatMessages, chatSilences, characters, conductReports, playerAdminAudit, players } =
  schema;

export function registerOocChatCases() {
  describe("out-of-character chat", () => {
    let serial = 0;
    afterEach(() => db.delete(chatMessages));

    async function person(over: Partial<typeof players.$inferInsert> = {}, name?: string) {
      serial += 1;
      const [player] = await db
        .insert(players)
        .values({
          authentikSub: `ooc-${serial}`,
          email: `ooc-${serial}@example.test`,
          displayName: `Account ${serial}`,
          ...over,
        })
        .returning();
      const character = await createReadyCharacter(player!.id, name ?? `Talker ${serial}`);
      return { ...player!, name: character.name, characterId: character.id };
    }
    type Someone = Awaited<ReturnType<typeof person>>;

    /** Where people are. In Millbrook, unless a test takes them elsewhere. */
    const rooms = new Map<string, string>();
    const ask = (who: Someone | null, method: "GET" | "POST", url: string, payload?: object) =>
      app.inject({
        method,
        url,
        headers: who
          ? {
              "x-room-token": signRoomToken(
                who.email,
                config.roomTokenSecret,
                Date.now(),
                undefined,
                { roomId: rooms.get(who.id) ?? "maps/millbrook.wam" },
              ),
            }
          : {},
        ...(payload ? { payload } : {}),
      });
    const now = async (who: Someone) => (await ask(who, "GET", "/chat/ooc/now")).json<OocNow>();
    const post = (who: Someone, path: string, payload: object) =>
      ask(who, "POST", `/chat/ooc/${path}`, payload);
    let txn = 0;
    const say = (who: Someone, body: string, more: object = {}) =>
      post(who, "send", { body, txn: `t${++txn}`, ...more });
    const handleOf = async (viewer: Someone, name: string) =>
      (await now(viewer)).lines.findLast((line) => line.name === name)!.to!;

    it("carries a line to everybody once, and says nothing new until something is", async () => {
      const [ana, bo] = [await person(), await person()];
      expect((await say(ana, "  Anyone up for the mine?  ")).statusCode).toBe(200);
      await post(ana, "send", { body: "twice", txn: `t${txn}` });

      const seen = await now(bo);
      expect(seen.lines).toMatchObject([{ name: ana.name, body: "Anyone up for the mine?" }]);
      expect(seen.lines[0]!.isMine).toBeUndefined();
      expect((await now(ana)).lines[0]).toMatchObject({ isMine: true });
      expect(JSON.stringify(seen)).not.toContain(ana.id);

      const again = await ask(bo, "GET", `/chat/ooc/now?rev=${seen.rev}`);
      expect(again.json()).toEqual({ rev: seen.rev });
      await say(ana, "Meet at the gate.");
      expect((await ask(bo, "GET", `/chat/ooc/now?rev=${seen.rev}`)).json().lines).toHaveLength(2);
    });

    it("stays in the town it was written in, over all of that town's rooms", async () => {
      const world = (await db.query.worlds.findFirst({
        where: eq(schema.worlds.isDefault, true),
      }))!;
      const [here, there] = await db
        .insert(schema.hubs)
        .values(["Here", "There"].map((name) => ({ worldId: world.id, slug: `ooc-${name}`, name })))
        .returning();
      await db.insert(schema.rooms).values(
        [
          [here!.id, "maps/ooc/here.wam"],
          [here!.id, "maps/ooc/here-shop.wam"],
          [there!.id, "maps/ooc/there.wam"],
        ].map(([hubId, path]) => ({ worldId: world.id, hubId, path: path!, name: path! })),
      );
      await db.insert(schema.doors).values({
        name: "Cellar",
        roomPath: "maps/ooc/here-shop.wam",
        areaName: "cellar",
        targetPath: "maps/ooc/cellar.wam",
      });
      const [ana, shop, cellar, far, staff] = [
        await person(),
        await person(),
        await person(),
        await person(),
        await person({ isStaff: true }),
      ];
      rooms.set(ana.id, "maps/ooc/here.wam");
      rooms.set(shop.id, "maps/ooc/here-shop.wam");
      rooms.set(cellar.id, "maps/ooc/cellar.wam");
      rooms.set(far.id, "maps/ooc/there.wam");
      rooms.set(staff.id, "maps/ooc/here.wam");

      await say(ana, "supper at the square");
      const seen = async (who: Someone) => (await now(who)).lines.map(({ body }) => body);
      expect(await seen(shop)).toEqual(["supper at the square"]);
      expect(await seen(cellar)).toEqual(["supper at the square"]);
      expect(await seen(far)).toEqual([]);

      const people = async (who: Someone) =>
        (await ask(who, "GET", "/chat/ooc/people"))
          .json<{ people: OocPerson[] }>()
          .people.map(({ name }) => name);
      expect(await people(ana)).toEqual(expect.arrayContaining([shop.name, cellar.name]));
      expect(await people(ana)).not.toContain(far.name);
      expect(await people(far)).toEqual([]);

      // Whoever travels hears the other town, and keeps the conversations they had.
      await post(shop, "private", { to: await handleOf(shop, ana.name), body: "psst" });
      const { rev } = await now(shop);
      rooms.set(shop.id, "maps/ooc/there.wam");
      const moved = (await ask(shop, "GET", `/chat/ooc/now?rev=${rev}`)).json<OocNow>();
      expect(moved.lines).toEqual([]);
      expect(moved.threads).toMatchObject([{ name: ana.name, lines: [{ body: "psst" }] }]);
      const back = { to: moved.threads[0]!.to, body: "still there?" };
      expect((await post(shop, "private", back)).statusCode).toBe(200);
      expect((await now(ana)).threads[0]!.lines).toHaveLength(2);

      await say(staff, "Only here.", { announce: true });
      expect((await now(ana)).announcement).toMatchObject({ body: "Only here." });
      expect((await now(far)).announcement).toBeNull();
      await say(staff, "Everywhere.", { announce: true, reach: "all" });
      expect((await now(ana)).announcement).toMatchObject({ body: "Everywhere." });
      expect((await now(far)).announcement).toMatchObject({ body: "Everywhere." });
    });

    it("has a chat for one room, that nobody outside it reads", async () => {
      const [ana, bo, shop] = [await person(), await person(), await person()];
      for (const who of [ana, bo]) rooms.set(who.id, "maps/demo/one-room.wam");
      await say(ana, "Whose turn is it?", { reach: "room" });
      const seen = await now(bo);
      expect(seen.inRoom).toMatchObject([{ name: ana.name, body: "Whose turn is it?" }]);
      expect(seen.lines).toEqual([]);
      expect((await now(shop)).inRoom).toEqual([]);
      const { to } = seen.inRoom[0]!;
      expect((await post(bo, "private", { to, body: "mine" })).statusCode).toBe(200);

      const { rev } = await now(bo);
      rooms.set(bo.id, "maps/millbrook.wam");
      const left = await ask(bo, "GET", `/chat/ooc/now?rev=${rev}`);
      expect(left.json<OocNow>().inRoom).toEqual([]);

      // The next group in the same room doesn't read it back.
      await db.update(chatMessages).set({ at: sql`now() - interval '25 hours'` });
      expect((await now(ana)).inRoom).toEqual([]);
      await sweepChat(db);
      expect(await db.select().from(chatMessages)).toEqual([]);
      const staff = await person({ isStaff: true });
      const shout = await say(staff, "All of you", { reach: "room", announce: true });
      expect(shout.statusCode).toBe(400);
    });

    it("has a chat across all towns, which staff can turn off", async () => {
      const [ana, far, staff] = [await person(), await person(), await person({ isStaff: true })];
      rooms.set(far.id, "maps/ooc/there.wam");
      await say(ana, "Anyone running a game tonight?", { reach: "all" });
      const seen = await now(far);
      expect(seen.lines).toEqual([]);
      expect(seen.allTowns).toMatchObject({ isOpen: true, lines: [{ name: ana.name }] });
      expect((await now(ana)).lines).toEqual([]);
      const { to } = seen.allTowns!.lines[0]!;
      expect((await post(far, "private", { to, body: "I am" })).statusCode).toBe(200);

      expect((await post(ana, "all-towns", { isOpen: false })).statusCode).toBe(403);
      expect((await post(staff, "all-towns", { isOpen: false })).statusCode).toBe(200);
      const off = await ask(far, "GET", `/chat/ooc/now?rev=${seen.rev}`);
      expect(off.json<OocNow>().allTowns).toBeNull();
      expect((await now(staff)).allTowns).toEqual({ isOpen: false, lines: [] });
      expect((await say(ana, "hello?", { reach: "all" })).statusCode).toBe(403);
      await say(staff, "Back soon.", { reach: "all", announce: true });
      expect((await now(far)).announcement).toMatchObject({ body: "Back soon." });
      await post(staff, "all-towns", { isOpen: true });
      expect((await now(far)).allTowns!.lines).toHaveLength(1);
    });

    it("refuses strangers, the banned, empty lines, and a flood", async () => {
      expect((await ask(null, "GET", "/chat/ooc/now")).statusCode).toBe(401);
      expect((await ask(null, "POST", "/chat/ooc/send", { body: "x", txn: "x" })).statusCode).toBe(
        401,
      );
      const ana = await person();
      expect((await say(ana, "   ")).statusCode).toBe(400);
      for (let sent = 1; sent < 5; sent += 1) await say(ana, `line ${sent}`);
      const slowed = await say(ana, "one too many");
      expect(slowed.statusCode).toBe(429);
      expect(slowed.json().message).toMatch(/^Slow down a little\. Try again in \d+ seconds?\.$/u);

      const bo = await person();
      await db.insert(schema.playerBans).values({
        playerId: bo.id,
        scope: "world",
        reason: "Test",
        issuedByPlayerId: ana.id,
      });
      expect((await say(bo, "let me in")).statusCode).toBe(403);
      expect((await ask(bo, "GET", "/chat/ooc/now")).statusCode).toBe(403);
    });

    it("keeps a private conversation between its two people, sealed", async () => {
      const [ana, bo, cy] = [await person(), await person(), await person()];
      await say(bo, "hello");
      await post(ana, "private", { to: await handleOf(ana, bo.name), body: "psst" });

      const [thread] = (await now(bo)).threads;
      expect(thread).toMatchObject({ name: ana.name, lines: [{ isMine: false, body: "psst" }] });
      await post(bo, "private", { to: thread!.to, body: "yes?" });
      expect((await now(ana)).threads).toMatchObject([
        { name: bo.name, lines: [{ isMine: true }, { isMine: false, body: "yes?" }] },
      ]);
      expect((await now(cy)).threads).toEqual([]);
      // Somebody else's handle opens nothing.
      expect((await post(cy, "private", { to: thread!.to, body: "me too" })).statusCode).toBe(404);
      const rows = await db.select().from(schema.whisperEscrow);
      expect(JSON.stringify(rows, (_, v) => (typeof v === "bigint" ? `${v}` : v))).not.toContain(
        "psst",
      );
    });

    it("hides somebody muted, and shows them again", async () => {
      const [ana, bo] = [await person(), await person()];
      await say(bo, "one");
      await post(ana, "mute", { to: await handleOf(ana, bo.name) });
      await say(bo, "two");
      expect(await now(ana)).toMatchObject({ muted: [bo.name], lines: [] });
      await ask(ana, "POST", "/chat/ooc/mute-name", { name: bo.name, on: false });
      expect((await now(ana)).lines).toHaveLength(2);
    });

    it("quotes a reported line, and opens a private day only for the one who reports it", async () => {
      const [ana, bo] = [await person(), await person()];
      await say(bo, "something foul");
      const to = await handleOf(ana, bo.name);
      const { id } = (await now(ana)).lines[0]!;
      expect((await post(ana, "report", { line: id, reason: "" })).statusCode).toBe(400);
      expect((await post(bo, "report", { line: id, reason: "myself" })).statusCode).toBe(409);
      expect((await post(ana, "report", { line: id, reason: "Rude" })).json()).toEqual({});
      const latest = async () =>
        (
          await db
            .select()
            .from(conductReports)
            .where(eq(conductReports.reporterPlayerId, ana.id))
            .orderBy(desc(conductReports.createdAt))
            .limit(1)
        )[0]!;
      expect(await latest()).toMatchObject({ subjectPlayerId: bo.id, whisperThreadKey: null });
      expect((await latest()).body).toContain('wrote: "something foul"');

      await createWhisperEscrowService(db, config.whisperKeyring).record({
        senderPlayerId: bo.id,
        recipientPlayerId: ana.id,
        body: "an in-character whisper",
        at: new Date(),
      });
      await post(ana, "private", { to, body: "stop" });
      await post(bo, "private", { to: (await now(bo)).threads[0]!.to, body: "never" });
      expect((await post(ana, "report", { to, reason: "Again" })).json()).toEqual({
        isOpened: true,
      });
      const opened = await createWhisperEscrowService(db, config.whisperKeyring).readUnsealed(
        (await latest()).whisperThreadKey!,
      );
      expect(opened.map(({ body }) => body).sort()).toEqual(["never", "stop"]);
    });

    it("gives staff the means to keep it civil, and nobody else", async () => {
      const [staff, bo, ana] = [await person({ isStaff: true }), await person(), await person()];
      await say(bo, "spam");
      const { id } = (await now(staff)).lines[0]!;
      for (const [path, payload] of [
        ["remove", { line: id }],
        ["silence", { line: id, length: "hour", reason: "x" }],
        ["send", { body: "x", txn: "fake", announce: true }],
      ] as const) {
        expect((await post(ana, path, payload)).statusCode).toBe(403);
      }

      await post(staff, "remove", { line: id });
      expect((await now(ana)).lines).toEqual([]);
      expect((await now(bo)).lines).toMatchObject([{ isRemoved: true }]);
      expect((await now(staff)).lines).toMatchObject([{ isRemoved: true, body: "spam" }]);

      expect(
        (await post(staff, "silence", { line: id, length: "hour", reason: " " })).statusCode,
      ).toBe(400);
      await post(staff, "silence", { line: id, length: "hour", reason: "Spamming" });
      expect((await say(bo, "still here")).json().message).toMatch(/Staff have stopped you/u);
      expect(await now(bo)).toMatchObject({ silence: { reason: "Spamming" } });
      expect((await now(staff)).lines[0]).toMatchObject({ isSilenced: true });
      // Only the one who was stopped is marked, not everybody.
      await say(ana, "hello");
      expect((await now(staff)).lines.map((l) => [l.body, l.isSilenced ?? false])).toEqual([
        ["spam", true],
        ["hello", false],
      ]);
      await post(staff, "silence", { line: id, length: "none" });
      expect((await say(bo, "sorry")).statusCode).toBe(200);
      expect(await now(bo)).toMatchObject({ silence: null });

      const audits = await db
        .select({ action: playerAdminAudit.action })
        .from(playerAdminAudit)
        .where(eq(playerAdminAudit.targetPlayerId, bo.id))
        .orderBy(playerAdminAudit.id);
      expect(audits.map(({ action }) => action)).toEqual([
        "chat.message.remove",
        "chat.silence",
        "chat.silence.lift",
      ]);

      await say(staff, "colleague");
      const theirs = (await now(ana)).lines.find((line) => line.name === staff.name)!;
      const boss = await person({ isGm: true });
      expect(
        (await post(boss, "silence", { line: theirs.id, length: "day", reason: "x" })).statusCode,
      ).toBe(409);
    });

    it("shows a staff announcement for a day, to those who muted its writer too", async () => {
      const [staff, ana] = [await person({ isStaff: true }), await person()];
      await say(staff, "hello");
      await post(ana, "mute", { to: await handleOf(ana, staff.name) });
      await say(staff, "The game starts at 8.", { announce: true });
      const seen = await now(ana);
      expect(seen.announcement).toMatchObject({ body: "The game starts at 8." });
      expect(seen.lines).toEqual([]);
      await db.update(chatMessages).set({ at: sql`now() - interval '25 hours'` });
      expect((await now(ana)).announcement).toBeNull();
    });

    it("ends a silence by itself, and forgets everything after 30 days", async () => {
      const [staff, bo] = [await person({ isStaff: true }), await person()];
      await say(bo, "old news");
      const { id } = (await now(staff)).lines[0]!;
      await post(staff, "silence", { line: id, length: "week", reason: "x" });
      await db.update(chatSilences).set({ until: sql`now() - interval '1 second'` });
      expect((await say(bo, "back")).statusCode).toBe(200);
      await db
        .update(chatMessages)
        .set({ at: sql`now() - interval '31 days'` })
        .where(eq(chatMessages.id, id));
      expect(await sweepChat(db)).toBe(1);
      expect((await now(staff)).lines.map(({ body }) => body)).toEqual(["back"]);
    });

    it("gives somebody who walks in what was said within earshot, in that room only", async () => {
      const [ana, bo] = [await person(), await person()];
      const speak = (body: string, x: number) =>
        ask(ana, "POST", "/chat/ic/send", { verb: "say", body, x, y: 0 });
      expect((await speak("Evening.", 10)).json()).toMatchObject({ persisted: true });
      await speak("Out of earshot.", 90_000);
      const back = await ask(bo, "GET", "/chat/ic/history?x=0&y=0");
      expect(back.json()).toMatchObject({
        enabled: true,
        records: [{ persona: { name: ana.name }, verb: "say", body: "Evening." }],
      });
      expect(back.body).not.toContain("Out of earshot.");
      const elsewhere = await app.inject({
        method: "GET",
        url: "/chat/ic/history?x=0&y=0",
        headers: {
          "x-room-token": signRoomToken(bo.email, config.roomTokenSecret, Date.now(), undefined, {
            roomId: "maps/fernside.wam",
          }),
        },
      });
      expect(elsewhere.json().records).toEqual([]);
      expect((await now(bo)).lines).toEqual([]);
    });
  });
}
