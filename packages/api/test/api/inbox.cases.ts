import { eq, schema, sql } from "@manytowns/db";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { InboxView } from "../../src/chat/rp-inbox.ts";
import type { StaffMessagesView } from "../../src/chat/rp-messages.ts";
import { signRoomToken } from "../../src/room-token.ts";
import { sweepStaffMessages } from "../../src/staff-messages.ts";
import { createReadyCharacter } from "../support/api-fixtures.ts";
import { app, config, db } from "../support/api-harness.ts";
import { seedHostedGame } from "../support/hosted-game.ts";

const TOWN = "maps/millbrook.wam";

interface Person {
  email: string;
  playerId: string;
  characterId: string;
}

async function seedPerson(name: string, isStaff = false): Promise<Person> {
  const email = `inbox-${crypto.randomUUID()}@example.test`;
  const [player] = await db
    .insert(schema.players)
    .values({ authentikSub: email, email, displayName: `Player ${name}`, isStaff })
    .returning();
  const character = await createReadyCharacter(player!.id, name);
  return { email, playerId: player!.id, characterId: character.id };
}

const ask = async (who: Person, method: "GET" | "POST", path: string, payload?: object) => {
  const answer = await app.inject({
    ...{ method, url: `/chat${path}`, ...(payload ? { payload } : {}) },
    headers: {
      "x-room-token": signRoomToken(who.email, config.roomTokenSecret, Date.now(), undefined, {
        roomId: TOWN,
      }),
    },
  });
  return { status: answer.statusCode, body: answer.json() };
};

export function registerInboxCases() {
  describe("the inbox", () => {
    let staff: Person;
    let ivy: Person;
    let oren: Person;

    beforeAll(async () => {
      staff = await seedPerson("Inbox Staff", true);
      ivy = await seedPerson("Inbox Ivy");
      oren = await seedPerson("Inbox Oren");
    });
    afterEach(async () => {
      await db.delete(schema.staffMessages);
      await db.delete(schema.inboxVisits);
      await db.delete(schema.events);
    });

    const inbox = async (who: Person): Promise<InboxView> =>
      (await ask(who, "GET", "/inbox.json")).body;
    const texts = async (who: Person) => (await inbox(who)).items.map(({ text }) => text);
    const desk = async (): Promise<StaffMessagesView> =>
      (await ask(staff, "GET", "/game/messages.json")).body;
    const send = (payload: object, who = staff) =>
      ask(who, "POST", "/game/messages", { do: "send", ...payload });

    it("needs a session, and the page for writing needs staff", async () => {
      for (const url of ["/chat/inbox.json", "/chat/game/messages.json"]) {
        expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
      }
      expect((await ask(ivy, "GET", "/game/messages.json")).status).toBe(403);
      expect((await send({ to: "here", text: "Hello" }, ivy)).status).toBe(403);
      const page = await app.inject({ method: "GET", url: "/chat/game/messages" });
      expect(page.headers["content-type"]).toContain("text/html");
    });

    it("takes a staff message to one player, and tells staff once it is seen", async () => {
      const { people } = await desk();
      expect(people).toContainEqual({ id: ivy.playerId, name: "Inbox Ivy (Player Inbox Ivy)" });
      expect(people.some(({ id }) => id === staff.playerId)).toBe(false);

      expect((await send({ to: "one", player: staff.playerId, text: "Hi" })).status).toBe(400);
      expect((await send({ to: "one", player: ivy.playerId, text: "  " })).status).toBe(400);
      expect((await send({ to: "one", player: ivy.playerId, text: "x".repeat(501) })).status).toBe(
        400,
      );
      const sent = await send({ to: "one", player: ivy.playerId, text: "Be there at 7:45 PM." });
      expect(sent.body.view.sent).toMatchObject([
        { body: "Be there at 7:45 PM.", from: "You", count: 1, seen: 0 },
      ]);
      expect(await texts(oren)).toEqual([]);
      const { items, seenAt } = await inbox(ivy);
      expect(items).toMatchObject([
        { text: "A message from staff", about: "Be there at 7:45 PM.", isMessage: true },
      ]);
      expect(seenAt).toBe("");

      await ask(ivy, "POST", "/inbox/seen", { until: items[0]!.at });
      expect((await inbox(ivy)).seenAt).toBe(items[0]!.at);
      const [seen] = (await desk()).sent;
      expect(seen).toMatchObject({ seen: 1 });

      const { id } = seen!;
      expect((await ask(staff, "POST", "/game/messages", { do: "takeBack", id })).status).toBe(200);
      expect((await ask(staff, "POST", "/game/messages", { do: "takeBack", id })).status).toBe(400);
      expect(await texts(ivy)).toEqual([]);
      expect((await desk()).sent).toEqual([]);
    });

    it("never moves the mark back or past now", async () => {
      await ask(ivy, "POST", "/inbox/seen", { until: "2099-01-01T00:00:00Z" });
      const { seenAt } = await inbox(ivy);
      expect(Date.parse(seenAt)).toBeLessThanOrEqual(Date.now());
      await ask(ivy, "POST", "/inbox/seen", { until: "2020-01-01T00:00:00Z" });
      expect((await inbox(ivy)).seenAt).toBe(seenAt);
      expect((await ask(ivy, "POST", "/inbox/seen", { until: "soon" })).status).toBe(400);
    });

    it("sends to whoever signed up, and keeps nothing past 30 days", async () => {
      expect((await send({ to: "signedUp", text: "Hello" })).body.message).toMatch(/Nobody/u);
      await seedGame();
      expect((await desk()).signedUp).toBe(1);
      expect((await send({ to: "signedUp", text: "Hello" })).status).toBe(200);
      expect(await texts(ivy)).toContain("A message from staff");
      expect(await texts(oren)).toEqual([]);
      await db.update(schema.staffMessages).set({ sentAt: sql`now() - interval '31 days'` });
      expect(await texts(ivy)).not.toContain("A message from staff");
      expect(await sweepStaffMessages(db)).toBe(1);
    });

    /** Ivy is in one module that starts in three hours. */
    async function seedGame() {
      const { moduleId } = await seedHostedGame(db, [{ name: "The Long Dark", startsIn: 180 }]);
      const [module] = await db
        .select()
        .from(schema.modules)
        .where(eq(schema.modules.id, moduleId("The Long Dark")));
      await db
        .insert(schema.moduleSignups)
        .values({ moduleId: module!.id, characterId: ivy.characterId });
      return module!;
    }

    it("tells whoever signed up of a new time, a start and a cancelled module", async () => {
      const { id, startsAt } = await seedGame();
      const run = (payload: object) => ask(staff, "POST", "/game/run", { item: id, ...payload });
      expect(await texts(ivy)).toEqual([]);

      const later = new Date(startsAt!.getTime() + 1_800_000).toISOString();
      expect((await run({ do: "move", startsAt: later })).status).toBe(200);
      const [moved] = (await inbox(ivy)).items;
      expect(moved).toMatchObject({
        ...{ text: "The Long Dark has a new time", opens: "/chat/tonight" },
        about: `{${later}}, was {${startsAt!.toISOString()}}`,
      });
      expect(await texts(oren)).toEqual([]);

      const soon = { startsAt: sql`now() + interval '5 minutes'` };
      await db.update(schema.modules).set(soon).where(eq(schema.modules.id, id));
      expect(await texts(ivy)).toEqual(["The Long Dark is about to start"]);

      await run({ do: "cancel" });
      expect(await texts(ivy)).toEqual(["The Long Dark is cancelled"]);
    });
  });
}
