import { eq, schema, sql } from "@manytowns/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { signRoomToken } from "../../src/room-token.ts";
import { createReadyCharacter } from "../support/api-fixtures.ts";
import { app, config, db, PLAY, TOKEN } from "../support/api-harness.ts";
import { OTHER_TOWN, TOWN } from "../support/test-town.ts";

/** The game has two towns with a Post Office. */
const SHELTER = "maps/interiors/shelter.wam";
const { papers, paperOffers, paperReaders, paperRefusals, playerRoomPresence } = schema;

interface Person {
  email: string;
  name: string;
  playerId: string;
  characterId: string;
}

/** `room`: where they stand. */
async function seedPerson(name: string, over: { isStaff?: boolean; isNpc?: boolean } = {}) {
  const email = `paper-${crypto.randomUUID()}@example.test`;
  const [player] = await db
    .insert(schema.players)
    .values({
      ...{ authentikSub: email, email, displayName: `Account of ${name}` },
      ...{ isStaff: over.isStaff ?? false, isNpc: over.isNpc ?? false },
    })
    .returning();
  const character = await createReadyCharacter(player!.id, name);
  const person: Person = { email, name, playerId: player!.id, characterId: character.id };
  await stands(person, TOWN);
  return person;
}

async function stands(who: Person, room: string) {
  const at = new Date();
  const here = { roomUrl: `${PLAY}/~/${room}`, lastAccessAt: at, updatedAt: at };
  await db
    .insert(playerRoomPresence)
    .values({ playerId: who.playerId, ...here })
    .onConflictDoUpdate({ target: playerRoomPresence.playerId, set: here });
}

const LETTER = {
  ...{ do: "write", text: "The well tastes of pennies.", outside: "To Rook", signed: "A friend" },
  ...{ sheet: "kraft", hand: "caveat", seal: { wax: 2, mark: 4 } },
};

export function registerPaperCases() {
  describe("papers and the post office", () => {
    let staff: Person;
    let dell: Person;
    let rook: Person;
    let reach = "ok";

    beforeAll(async () => {
      config.gameAdmin = {
        ...{ httpUrl: "http://game.test", webSocketUrl: "ws://game.test" },
        ...{ adminApiToken: TOKEN, adminSocketsToken: "sockets" },
      };
      staff = await seedPerson("Paper Staff", { isStaff: true });
      dell = await seedPerson("Dell of the Papers");
      rook = await seedPerson("Rook of the Papers");
    });
    afterAll(() => {
      config.gameAdmin = undefined;
    });
    beforeEach(async () => {
      reach = "ok";
      for (const one of [staff, dell, rook]) await stands(one, TOWN);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: unknown, init: RequestInit) => {
          expect(new Headers(init.headers).get("authorization")).toBe(TOKEN);
          return Response.json({ reach });
        }),
      );
    });
    afterEach(async () => {
      vi.unstubAllGlobals();
      await db.delete(paperRefusals);
      await db.delete(papers);
    });

    const headers = (who: Person, room = TOWN) => ({
      "x-room-token": signRoomToken(who.email, config.roomTokenSecret, Date.now(), undefined, {
        roomId: room,
      }),
    });
    const get = async (who: Person, path: string, room?: string) => {
      const answer = await app.inject({
        ...{ method: "GET", url: `/chat${path}`, headers: headers(who, room) },
      });
      return answer.json();
    };
    const act = async (who: Person, payload: object, room?: string) => {
      const answer = await app.inject({
        ...{ method: "POST", url: "/chat/papers/act", headers: headers(who, room), payload },
      });
      return { status: answer.statusCode, ...answer.json() };
    };
    const written = async (who = dell, over: object = {}): Promise<string> =>
      (await act(who, { ...LETTER, ...over })).paper.id;
    const rowOf = async (id: string) =>
      (await db.query.papers.findFirst({ where: eq(papers.id, id) }))!;
    const now = async (who: Person, room?: string) =>
      (await get(who, "/game/now.json", room)).papers;
    const arrive = () =>
      db
        .update(papers)
        .set({ dueAt: sql`now() - interval '1 minute'` })
        .where(eq(papers.place, "mail"));
    const give = async (id: string, from = dell, to = rook) => {
      await act(from, { do: "offer", paper: id, to: to.name });
      return act(to, { do: "accept", paper: id });
    };

    it("serves its pages, art and code without a session, and no data", async () => {
      for (const [path, type] of [
        ["/papers", "text/html"],
        ["/papers/desk", "text/html"],
        ["/papers/wax.png", "image/png"],
        ["/papers/kalam.woff2", "font/woff2"],
        ["/mod/rp-papers.js", "javascript"],
        ["/mod/rp-papers-desk.js", "javascript"],
      ]) {
        const answer = await app.inject({ method: "GET", url: `/chat${path}` });
        expect(answer.headers["content-type"], path).toContain(type);
      }
      for (const path of [".json", "/one.json", "/post.json", "/desk.json"]) {
        const answer = await app.inject({ method: "GET", url: `/chat/papers${path}` });
        expect(answer.statusCode, path).toBe(401);
      }
    });

    it("lets the room's script look in the bag before it offers to give a paper", async () => {
      const asked = await app.inject({
        ...{ method: "OPTIONS", url: "/chat/papers.json?where=bag", headers: { origin: "null" } },
      });
      expect(asked.statusCode).toBe(204);
      expect(asked.headers["access-control-allow-origin"]).toBe("null");
    });

    it("writes a sealed letter that anybody holding it can open, and shows it was", async () => {
      const made = await act(dell, LETTER);
      expect(made.paper).toMatchObject({
        ...{ outside: "To Rook", isShut: true, text: null, isMine: true, held: "bag" },
        ...{ paper: "kraft", hand: "caveat", seal: { wax: 2, mark: 4 } },
      });
      const opened = await act(dell, { do: "break", paper: made.paper.id });
      expect(opened.paper).toMatchObject({ isShut: false, text: LETTER.text, signed: "A friend" });
      expect((await give(made.paper.id)).paper).toMatchObject({ isShut: false, isNew: false });
    });

    it("keeps the words out of the database's sight", async () => {
      const row = await rowOf(await written());
      expect(JSON.stringify(row)).not.toContain("pennies");
    });

    it("asks for words and an outside, and says so", async () => {
      expect(await act(dell, { ...LETTER, text: " " })).toMatchObject({
        ...{ status: 400, message: "Write something first." },
      });
      expect((await act(dell, { ...LETTER, outside: "" })).message).toBe(
        "Say what is on the outside.",
      );
      expect((await act(dell, { ...LETTER, seal: { wax: 99, mark: 0 } })).status).toBe(400);
    });

    it("mails to whoever of a name is in the room, and to neither when both are", async () => {
      const twins = [await seedPerson("Twin Papers"), await seedPerson("Twin Papers")];
      await stands(twins[0]!, SHELTER);
      const id = await written();
      expect((await act(dell, { do: "mail", paper: id, to: "twin papers" })).status).toBe(200);
      expect((await rowOf(id)).holderId).toBe(twins[1]!.characterId);
      await stands(twins[0]!, TOWN);
      const next = await written();
      expect(await act(dell, { do: "mail", paper: next, to: "Twin Papers" })).toMatchObject({
        ...{ status: 400, message: expect.stringContaining("Two people go by that name") },
      });
      expect((await rowOf(next)).place).toBe("bag");
    });

    it("hands a paper to one person, who has to take it", async () => {
      const id = await written();
      const held = await act(dell, { do: "offer", paper: id, to: rook.name });
      expect(held.say).toMatchObject({
        ...{ verb: "pose", body: `holds out a sealed letter to ${rook.name}.` },
      });
      expect((await now(rook)).offer).toEqual({
        ...{ id, from: dell.name, outside: "To Rook", what: "a sealed letter", isToRead: false },
      });
      expect((await now(dell)).holding).toEqual({ id, isToRead: false });
      expect((await act(staff, { do: "accept", paper: id })).status).toBe(400);
      const taken = await act(rook, { do: "accept", paper: id });
      expect(taken.paper).toMatchObject({ held: "bag", isShut: true, isMine: false, isNew: true });
      expect((await rowOf(id)).holderId).toBe(rook.characterId);
      expect((await get(dell, `/papers/one.json?paper=${id}`)).message).toBeTruthy();
      expect((await now(rook)).offer).toBeNull();
      expect((await now(rook)).unread).toBe(1);
    });

    it("gives one paper to one of two who take it at once", async () => {
      const id = await written();
      await act(dell, { do: "put", paper: id, x: 100, y: 120 });
      const both = await Promise.all(
        [rook, staff].map((who) => act(who, { do: "take", paper: id })),
      );
      expect(both.map(({ status }) => status).sort()).toEqual([200, 400]);
      expect(both.find(({ status }) => status === 400)?.message).toBe(
        "Somebody else got to it first.",
      );
    });

    it("never says who really wrote it, to the one who gets it", async () => {
      const id = await written();
      await give(id);
      const opened = await act(rook, { do: "break", paper: id });
      expect(JSON.stringify(opened)).not.toContain(dell.name);
      expect(opened.paper).toMatchObject({ signed: "A friend", canReport: true });
    });

    it("lets people here read it while its owner holds on to it", async () => {
      const id = await written(dell, { seal: null });
      expect((await act(dell, { do: "offer", paper: id, toRead: true })).status).toBe(200);
      const read = await get(rook, `/papers/one.json?paper=${id}`);
      expect(read).toMatchObject({ held: "shown", text: LETTER.text });
      expect((await act(rook, { do: "accept", paper: id })).status).toBe(400);
      const sealed = await written();
      expect((await act(dell, { do: "offer", paper: sealed, toRead: true })).message).toBe(
        "Break the seal first.",
      );
    });

    it("lies where it was put, within reach only", async () => {
      const id = await written();
      reach = "far";
      expect((await act(dell, { do: "put", paper: id, x: 900, y: 120 })).message).toContain(
        "out of reach",
      );
      reach = "ok";
      const put = await act(dell, { do: "put", paper: id, x: 100.4, y: 120 });
      expect(put.say.body).toBe("puts a sealed letter down.");
      expect((await now(rook)).ground).toEqual([
        { id, x: 100, y: 120, isShut: true, what: "a sealed letter" },
      ]);
      expect((await now(rook, SHELTER)).ground).toEqual([]);
      reach = "wall";
      expect((await get(rook, `/papers/one.json?paper=${id}`)).message).toContain("from here");
      reach = "ok";
      const seen = await get(rook, `/papers/one.json?paper=${id}&peek=1`);
      expect(seen).toMatchObject({ held: "ground", isShut: true, text: null });
      const opened = await act(rook, { do: "break", paper: id });
      expect(opened.paper.text).toBe(LETTER.text);
      expect(opened.say.body).toBe("breaks the seal on a letter lying here.");
      expect((await get(dell, `/papers/one.json?paper=${id}`)).isShut).toBe(false);
    });

    it("moves nothing for somebody who isn't here", async () => {
      const id = await written();
      await stands(dell, SHELTER);
      for (const what of ["put", "tear", "offer", "break"]) {
        const answer = await act(dell, { do: what, paper: id, x: 1, y: 1, to: rook.name });
        expect(answer.status, what).toBe(400);
      }
      expect((await rowOf(id)).place).toBe("bag");
    });

    it("mails a letter, which waits at the Post Office after ten minutes", async () => {
      const id = await written();
      expect((await act(dell, { do: "mail", paper: id, to: rook.name }, SHELTER)).status).toBe(400);
      expect((await act(dell, { do: "mail", paper: id, to: "Nobody Atall" })).message).toContain(
        "Nobody by that name",
      );
      const sent = await act(dell, { do: "mail", paper: id, to: rook.name.toUpperCase() });
      expect(sent.done).toContain("10 minutes");
      expect((await get(dell, "/papers/post.json")).onItsWay).toMatchObject([{ id, minutes: 10 }]);
      expect((await get(rook, "/papers/post.json")).waiting).toEqual([]);
      expect((await act(rook, { do: "collect", paper: id })).status).toBe(400);
      await arrive();
      expect((await now(rook)).waiting).toBe(1);
      const [waiting] = (await get(rook, "/papers/post.json")).waiting;
      expect(waiting).toMatchObject({ id, wasMailed: true, signed: null });
      await stands(rook, OTHER_TOWN);
      const got = await act(rook, { do: "collect", paper: id }, OTHER_TOWN);
      expect(got.paper).toMatchObject({ held: "bag", isShut: true });
    });

    it("sends back what nobody fetched, and then puts it in the sender's box", async () => {
      const id = await written();
      await act(dell, { do: "mail", paper: id, to: rook.name });
      const old = () =>
        db
          .update(papers)
          .set({ dueAt: sql`now() - interval '31 days'`, movedAt: sql`now() - interval '31 days'` })
          .where(eq(papers.id, id));
      const { createPapers } = await import("../../src/papers.ts");
      const { sweep } = createPapers(db, config, { game: {} } as never);
      await old();
      await sweep();
      expect(await rowOf(id)).toMatchObject({ holderId: dell.characterId, isReturned: true });
      expect((await get(dell, "/papers/post.json")).waiting[0].note).toBe("It came back to you.");
      await old();
      await sweep();
      expect(await rowOf(id)).toMatchObject({ place: "box", holderId: dell.characterId });
    });

    it("keeps papers in a box that can be searched by what was read", async () => {
      const read = await written(dell, { outside: "Read", seal: null });
      const shut = await written(dell, { outside: "Shut" });
      for (const id of [read, shut]) await give(id);
      await get(rook, `/papers/one.json?paper=${read}`);
      await act(rook, { do: "note", paper: shut, note: "from the ferry" });
      expect((await act(rook, { do: "store" })).status).toBe(200);
      const find = async (q: string) =>
        (await get(rook, `/papers.json?where=box&q=${q}`)).papers.map(
          (one: { id: string }) => one.id,
        );
      expect(await find("PENNIES")).toEqual([read]);
      expect(await find("ferry")).toEqual([shut]);
      expect(await find("friend")).toEqual([read]);
      expect((await get(rook, "/papers.json?where=box&show=unread")).total).toBe(1);
      expect((await get(rook, "/papers.json?where=box", SHELTER)).message).toContain("Post Office");
      expect((await act(rook, { do: "unstore", paper: read })).paper.held).toBe("bag");
    });

    it("tells staff who wrote a reported letter, and takes no more from them", async () => {
      const id = await written(dell, { seal: null });
      await give(id);
      const sent = await act(rook, { do: "report", paper: id, refuse: true });
      expect(sent.done).toContain("Sent to staff");
      const report = await db.query.conductReports.findFirst({
        where: eq(schema.conductReports.subjectPlayerId, dell.playerId),
      });
      expect(report?.body).toContain(`Written by: ${dell.name}. Signed: A friend.`);
      const next = await written();
      expect((await act(dell, { do: "offer", paper: next, to: rook.name })).status).toBe(200);
      expect((await now(rook)).offer).toBeNull();
      expect((await act(dell, { do: "mail", paper: next, to: rook.name })).status).toBe(200);
      await arrive();
      expect((await now(rook)).waiting).toBe(0);
      expect((await act(dell, { do: "report", paper: next })).status).toBe(400);
    });

    describe("handouts with pictures", () => {
      const drawn = async (background: string, width = 40, height = 20) => {
        const image = sharp({ create: { width, height, channels: 3, background } });
        return `data:image/png;base64,${(await image.png().toBuffer()).toString("base64")}`;
      };
      const make = async (who: Person, body: object, room = TOWN) => {
        const answer = await app.inject({
          ...{ method: "POST", url: "/chat/papers/handout", payload: body },
          headers: headers(who, room),
        });
        return { status: answer.statusCode, ...answer.json() };
      };
      const page = async (who: Person, paper: string, at: unknown, room = TOWN) =>
        app.inject({
          url: `/chat/papers/page?paper=${paper}&page=${at}`,
          headers: headers(who, room),
        });
      const red = async (who: Person, paper: string, at: number) => {
        const { rawPayload } = await page(who, paper, at);
        const { dominant } = await sharp(rawPayload).stats();
        return dominant.r > dominant.b;
      };
      const stored = () => db.select().from(schema.paperPictures);
      const outside = "A drawing";

      afterEach(async () => {
        await db.delete(schema.paperPictures);
      });

      it("shows them to whoever holds the paper, and to nobody else", async () => {
        const made = await make(staff, { outside, pictures: [await drawn("red", 3200, 1600)] });
        expect(made.status).toBe(200);
        expect((await page(dell, made.id, 0)).statusCode).toBe(404);
        await give(made.id, staff, dell);
        const read = await get(dell, `/papers/one.json?paper=${made.id}`);
        expect(read).toMatchObject({ text: "", pictures: [{ width: 1600, height: 800 }] });
        const shown = await page(dell, made.id, 0);
        expect(shown.headers["content-type"]).toBe("image/webp");
        expect(shown.headers["cache-control"]).toBe("no-store");
        expect(await sharp(shown.rawPayload).metadata()).toMatchObject({ width: 1600 });
        for (const at of [1, -1, "x"]) {
          expect((await page(dell, made.id, at)).statusCode).toBe(404);
        }
        expect((await page(rook, made.id, 0)).statusCode).toBe(404);
        const [kept] = await stored();
        expect(kept!.ciphertext.includes("WEBP")).toBe(false);
      });

      it("keeps, moves and drops pages, and leaves another copy's alone", async () => {
        const pictures = [await drawn("red"), await drawn("blue")];
        const { id: paper } = await make(staff, { outside, pictures });
        const copy = await act(staff, { do: "copy", paper });
        expect(await stored()).toHaveLength(2);
        expect((await make(staff, { outside, paper, pictures: [1, 0] })).status).toBe(200);
        expect([await red(staff, paper, 0), await red(staff, paper, 1)]).toEqual([false, true]);
        expect(await red(staff, copy.id, 0)).toBe(true);
        expect((await make(staff, { outside, paper, pictures: [0] })).status).toBe(200);
        expect(await stored()).toHaveLength(3);
        // What says nothing about pictures leaves them.
        await act(staff, { do: "handout", outside: "A new name", text: "", paper });
        expect(await stored()).toHaveLength(3);
        expect((await make(staff, { outside, paper, pictures: [5] })).status).toBe(400);
        await make(staff, { outside, paper, text: "Only words.", pictures: [] });
        expect(await stored()).toHaveLength(2);
        await db.delete(papers).where(eq(papers.id, copy.id));
        const { createPapers } = await import("../../src/papers.ts");
        await createPapers(db, config, { game: {} } as never).sweep();
        expect(await stored()).toHaveLength(0);
      });

      it("takes only pictures, a few, from Guides", async () => {
        const one = await drawn("red");
        expect((await make(dell, { outside, pictures: [one] })).status).toBe(403);
        const asked = async (pictures: unknown) =>
          (await make(staff, { outside, pictures })).message;
        expect(await asked([])).toContain("add a picture");
        expect(await asked(Array(11).fill(one))).toContain("room for 10");
        expect(await asked(["https://example.test/a.png"])).toContain("one piece");
        const page = Buffer.from("<svg/>").toString("base64");
        expect(await asked([`data:image/png;base64,${page}`])).toContain("can't be read");
        expect(await stored()).toHaveLength(0);
      });

      it("takes none in the demo, where anybody may be a Guide", async () => {
        const { createPapers } = await import("../../src/papers.ts");
        const demo = createPapers(db, config, { game: { openSite: {} } } as never);
        const session = {
          player: { id: staff.playerId, isStaff: true, isGm: false },
          ...{ roomId: TOWN, roomUrl: "" },
        };
        await expect(
          demo.act(session, { do: "handout", outside, pictures: [await drawn("red")] }),
        ).rejects.toThrow("The demo takes no pictures.");
        expect((await demo.desk(session)).hasPictures).toBe(false);
      });

      it("serves what draws a PDF", async () => {
        for (const [name, type] of [
          ["pdf.min.mjs", "text/javascript"],
          ["pdf.worker.min.mjs", "text/javascript"],
          ["openjpeg.wasm", "application/wasm"],
          ["LiberationSans-Regular.ttf", "application/octet-stream"],
          ["LICENSE_LIBERATION", "text/plain"],
          ["LICENSE_OPENJPEG", "text/plain"],
        ]) {
          const answer = await app.inject(`/chat/papers/pdf/${name}`);
          expect(answer.statusCode, name).toBe(200);
          expect(answer.headers["content-type"], name).toContain(type);
        }
      });
    });

    it("lets only Guides at the desk", async () => {
      expect((await get(dell, "/papers/desk.json")).message).toContain("Only Guides");
      const made = { do: "handout", text: "x", outside: "x" };
      expect((await act(dell, made)).status).toBe(400);
      const id = await written();
      await act(dell, { do: "tear", paper: id });
      expect((await act(dell, { do: "restore", paper: id })).status).toBe(400);
      const { lost } = await get(staff, "/papers/desk.json");
      expect(lost).toMatchObject([{ id, isTorn: true, by: dell.name }]);
      expect(JSON.stringify(lost)).not.toContain("pennies");
      expect((await act(staff, { do: "restore", paper: id })).status).toBe(200);
      expect(await rowOf(id)).toMatchObject({ place: "box", holderId: dell.characterId });
    });

    it("scopes desk drafts to the authenticated author and their character", async () => {
      const other = await seedPerson("Another Guide", { isStaff: true });
      const own = await get(staff, "/papers/desk.json");
      const theirs = await get(other, "/papers/desk.json");
      expect(own.draftOwner).toBe(`${staff.playerId}:${staff.characterId}`);
      expect(theirs.draftOwner).toBe(`${other.playerId}:${other.characterId}`);
      expect(own.draftOwner).not.toBe(theirs.draftOwner);
      const refused = await get(dell, "/papers/desk.json");
      expect(refused).not.toHaveProperty("draftOwner");
    });

    it("makes handouts that can be changed, copied and taken back", async () => {
      const made = await act(staff, {
        ...{ do: "handout", outside: "A ledger page", text: "14 across, 11 back." },
        ...{ lore: "Old Script", extra: "They walked on.", sheet: "burnt", hand: "elite" },
      });
      await give(made.id, staff, dell);
      const read = await get(dell, `/papers/one.json?paper=${made.id}`);
      expect(read).toMatchObject({
        ...{ kind: "handout", paper: "burnt", text: "14 across, 11 back.", canReport: false },
        extra: { lore: "Old Script", text: null },
      });
      expect((await act(dell, { do: "look", paper: made.id })).status).toBe(400);
      const change = { do: "handout", paper: made.id, outside: "A page", text: "15 across." };
      expect((await act(staff, change)).status).toBe(200);
      expect((await get(dell, `/papers/one.json?paper=${made.id}`)).text).toBe("15 across.");
      const copy = await act(staff, { do: "copy", paper: made.id });
      const { handouts } = await get(staff, "/papers/desk.json");
      expect(handouts).toHaveLength(2);
      expect(handouts.find(({ id }: { id: string }) => id === made.id)).toMatchObject({
        ...{ where: `${dell.name} has it`, readBy: [dell.name], isHere: false },
      });
      expect(handouts.find(({ id }: { id: string }) => id === copy.id).isHere).toBe(true);
      expect((await act(staff, { do: "withdraw", paper: made.id })).status).toBe(200);
      expect((await get(dell, "/papers.json")).papers).toEqual([]);
    });

    it("lets a Guide answer a letter to an NPC as that NPC", async () => {
      const bram = await seedPerson(`Bram ${crypto.randomUUID().slice(0, 8)}`, { isNpc: true });
      await db.insert(schema.npcRuntimes).values({
        ...{ key: `paper-bram-${bram.playerId.slice(0, 8)}`, displayName: bram.name },
        ...{ playerId: bram.playerId, characterId: bram.characterId, enabled: false },
        ...{ roomPath: `/~/${TOWN}`, scenarioKey: "wick-gate" },
      });
      const id = await written();
      expect((await act(dell, { do: "mail", paper: id, to: bram.name })).status).toBe(200);
      expect((await now(staff)).toNpcs).toBe(0);
      await arrive();
      expect((await now(staff)).toNpcs).toBe(1);
      const { letters } = await get(staff, "/papers/desk.json");
      expect(letters).toMatchObject([{ id, to: bram.name, from: dell.name, text: LETTER.text }]);
      expect(letters[0].sender).toBe(dell.name);
      const reply = {
        ...LETTER,
        do: "answer",
        reply: id,
        text: "We carry who pays.",
        signed: "Bram",
      };
      expect((await act(staff, reply)).done).toContain(dell.name);
      await arrive();
      const [waiting] = (await get(dell, "/papers/post.json")).waiting;
      const got = await act(dell, { do: "collect", paper: waiting.id });
      expect(got.paper.id).toBe(waiting.id);
      const opened = await act(dell, { do: "break", paper: waiting.id });
      expect(opened.paper).toMatchObject({
        ...{ text: "We carry who pays.", signed: "Bram", canRefuse: false },
      });
      expect((await get(staff, "/papers/desk.json")).letters).toEqual([]);
    });

    it("forgets who looked when a paper is gone for good", async () => {
      const id = await written(dell, { seal: null });
      await act(dell, { do: "offer", paper: id, toRead: true });
      await db.delete(papers).where(eq(papers.id, id));
      expect(await db.$count(paperReaders, eq(paperReaders.paperId, id))).toBe(0);
      expect(await db.$count(paperOffers, eq(paperOffers.paperId, id))).toBe(0);
    });
  });
}
