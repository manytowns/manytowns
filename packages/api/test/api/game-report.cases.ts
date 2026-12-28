import { eq, schema } from "@manytowns/db";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { GameReport, ReportScreen } from "../../src/chat/rp-game-report-view.ts";
import { loadHostedGame } from "../../src/game-host.ts";
import { signRoomToken } from "../../src/room-token.ts";
import { createReadyCharacter } from "../support/api-fixtures.ts";
import { app, config, db } from "../support/api-harness.ts";
import { seedHostedGame, type ModuleSeed } from "../support/hosted-game.ts";

const TOWN = "maps/millbrook.wam";
const DOOR = "maps/modules/door-1.wam";
const FERRY = "The Quiet Ferry";
const MINUTE = 60_000;

interface Person {
  email: string;
  playerId: string;
  characterId: string;
}

async function seedPerson(name: string, isStaff = false): Promise<Person> {
  const email = `report-${crypto.randomUUID()}@example.test`;
  const [player] = await db
    .insert(schema.players)
    .values({ authentikSub: email, email, displayName: `Player ${name}`, isStaff })
    .returning();
  const character = await createReadyCharacter(player!.id, name);
  return { email, playerId: player!.id, characterId: character.id };
}

export function registerGameReportCases() {
  describe("the game report", () => {
    let staff: Person;
    let runner: Person;
    let ash: Person;
    let bram: Person;
    let cole: Person;

    beforeAll(async () => {
      staff = await seedPerson("Report Staff", true);
      runner = await seedPerson("Report Runner");
      ash = await seedPerson("Report Ash");
      bram = await seedPerson("Report Bram");
      cole = await seedPerson("Report Cole");
    });
    afterEach(async () => {
      vi.useRealTimers();
      await db.delete(schema.npcPlays);
      await db.delete(schema.guideCalls);
      await db.delete(schema.runnerKits);
      await db.delete(schema.events);
    });

    const headers = (who: Person, roomId = TOWN) => ({
      "x-room-token": signRoomToken(who.email, config.roomTokenSecret, Date.now(), undefined, {
        roomId,
      }),
    });
    const get = (who: Person, path: string, room?: string) =>
      app.inject({ url: `/chat/game/${path}`, headers: headers(who, room) });
    const poll = (who: Person, room?: string) => get(who, "now.json", room);
    const change = (payload: object, who = staff) =>
      app.inject({
        method: "POST",
        url: "/chat/game/report",
        headers: headers(who),
        payload,
      });

    async function report(game?: string): Promise<GameReport> {
      const answer = await get(staff, `report.json${game ? `?game=${game}` : ""}`);
      expect(answer.statusCode).toBe(200);
      return answer.json<ReportScreen>().report!;
    }

    it("names a runner without a character, and never by their email address", async () => {
      const email = "report-host@example.com";
      const [host] = await db
        .insert(schema.players)
        .values({ authentikSub: "report-host", email, displayName: email })
        .returning();
      const { id } = host!;
      const running = async () => {
        await seedFerry({ gmPlayerId: id });
        const name = (await loadHostedGame(db))!.items[0]!.runner!.name;
        await db.delete(schema.events);
        return name;
      };
      const call = (displayName: string) =>
        db.update(schema.players).set({ displayName }).where(eq(schema.players.id, id));
      expect(await running()).toBe("Staff");
      await call("Report-Host");
      expect(await running()).toBe("Staff");
      await call("Morgan");
      expect(await running()).toBe("Morgan");
    });

    async function seedFerry(over: Partial<ModuleSeed> = {}, game: object = {}) {
      const seeded = await seedHostedGame(
        db,
        [{ name: FERRY, startsIn: -10, door: 1, gmPlayerId: runner.playerId, ...over }],
        game,
      );
      return { game: seeded.game, ferry: seeded.moduleId(FERRY) };
    }
    const signUp = (moduleId: string, ...who: Person[]) =>
      db
        .insert(schema.moduleSignups)
        .values(who.map(({ characterId }) => ({ moduleId, characterId })));
    /** They came for this long, before anything the test itself does. */
    const seat = (eventId: string, who: Person, minutes: number, tables = {}) =>
      db.insert(schema.gameAttendance).values({
        eventId,
        playerId: who.playerId,
        characterId: who.characterId,
        seconds: minutes * 60,
        tables,
        seenAt: new Date(),
      });
    const kept = async () => {
      const rows = await db.select().from(schema.gameAttendance);
      return new Map(rows.map((row) => [row.playerId, row]));
    };
    const names = (people: Array<{ name: string }> | undefined) =>
      people?.map(({ name }) => name.replace("Player Report ", ""));

    it("is for staff only", async () => {
      const { game } = await seedFerry();
      expect((await app.inject({ url: "/chat/game/report.json" })).statusCode).toBe(401);
      expect((await get(ash, "report.json")).statusCode).toBe(403);
      const change1 = { game: game.id, field: "notes", value: "Mine", was: "" };
      expect((await change(change1, ash)).statusCode).toBe(403);
      expect((await report()).notes).toBe("");
      expect((await app.inject({ url: "/chat/game/report" })).statusCode).toBe(200);
    });

    it("adds up how long somebody was here and at whose table", async () => {
      const { ferry } = await seedFerry();
      await signUp(ferry, ash);
      const begun = Date.now();
      vi.useFakeTimers({ toFake: ["Date"], now: begun });
      await poll(ash);
      // The minute since the last word counts for where they are now.
      vi.setSystemTime(begun + MINUTE);
      await poll(ash, DOOR);
      vi.setSystemTime(begun + 2 * MINUTE);
      await poll(ash, DOOR);
      const row = (await kept()).get(ash.playerId)!;
      expect([row.seconds, row.tables, row.characterId]).toEqual([
        120,
        { [ferry]: 120 },
        ash.characterId,
      ]);
      // Gone for an hour: that hour doesn't count.
      vi.setSystemTime(begun + 62 * MINUTE);
      await poll(ash);
      expect((await kept()).get(ash.playerId)!.seconds).toBe(120);
    });

    it("keeps nothing for staff, for the runner at their own table, or outside the game", async () => {
      const { game } = await seedFerry();
      await Promise.all([poll(staff), poll(runner, DOOR)]);
      expect((await kept()).size).toBe(0);
      const at = (minutes: number) => new Date(Date.now() + minutes * MINUTE);
      const when = async (startsAt: Date, endsAt: Date) => {
        await db
          .update(schema.events)
          .set({ startsAt, endsAt })
          .where(eq(schema.events.id, game.id));
        await poll(bram);
        return (await kept()).size;
      };
      expect(await when(at(30), at(300))).toBe(0);
      expect(await when(at(-300), at(-30))).toBe(0);
      expect(await when(at(-300), at(30))).toBe(1);
    });

    it("says who came, who never did, and who found nothing to do", async () => {
      const { game, ferry } = await seedFerry({ startsIn: -200 }, { endsAt: new Date() });
      const dana = await seedPerson("Report Dana");
      await signUp(ferry, ash, cole);
      await seat(game.id, ash, 90, { [ferry]: 5000 });
      await seat(game.id, bram, 40);
      await seat(game.id, cole, 5);
      await seat(game.id, dana, 40);
      await seat(game.id, runner, 60);
      await db.insert(schema.npcPlays).values({
        playerId: dana.playerId,
        characterId: staff.characterId,
        roomPath: TOWN,
        name: "Old Marta",
        startedAt: new Date(Date.now() - 95 * MINUTE),
        seenAt: new Date(Date.now() - 5 * MINUTE),
        endedAt: new Date(),
        endedBy: "gone",
      });
      const { players, modules, npcs, isOver } = await report();
      expect(isOver).toBe(true);
      expect(names(players?.came)).toEqual(["Ash", "Bram", "Dana", "Runner"]);
      expect(names(players?.missed)).toEqual(["Cole"]);
      expect(names(players?.idle)).toEqual(["Bram"]);
      expect(names(modules[0]!.played!)).toEqual(["Ash"]);
      expect(npcs).toEqual([{ player: "Player Report Dana", npc: "Old Marta", minutes: 90 }]);
      expect(JSON.stringify(await report())).not.toContain("@");
    });

    it("doesn't call anybody missing who has just walked in", async () => {
      const { ferry } = await seedFerry();
      await signUp(ferry, ash, cole);
      expect(names((await report()).players?.missed)).toEqual(["Ash", "Cole"]);
      await poll(ash);
      const { players, modules, isOver } = await report();
      expect([names(players?.missed), players?.came, isOver]).toEqual([["Cole"], [], false]);
      expect(modules[0]!.minutes).toBeNull();
    });

    it("says when a game is from before anybody was counted", async () => {
      await seedFerry({}, { endsAt: new Date() });
      const { players, modules } = await report();
      expect([players, modules[0]!.played]).toEqual([null, null]);
    });

    it("adds up the wait for a Guide", async () => {
      await seedFerry();
      const called = (who: Person, wait: number | null) => ({
        playerId: who.playerId,
        why: "rules" as const,
        roomUrl: TOWN,
        calledAt: new Date(Date.now() - 30 * MINUTE),
        takenAt: wait === null ? null : new Date(Date.now() - (30 - wait) * MINUTE),
        endedAt: new Date(),
        endedBy: "guide" as const,
      });
      await db
        .insert(schema.guideCalls)
        .values([called(ash, 2), called(ash, 3), called(bram, 11), called(cole, null)]);
      const { calls } = await report();
      expect(calls).toEqual({ count: 4, usual: 3, longest: 11, by: [["rules", 4]] });
    });

    describe("what players say about it", () => {
      const ask = (who: Person) => get(who, "feedback.json");
      const say = (who: Person, payload: object) =>
        app.inject({
          method: "POST",
          url: "/chat/game/feedback",
          headers: headers(who),
          payload,
        });
      const asks = async (who: Person) => (await poll(who)).json<{ asks?: string }>().asks;
      const over = (hours: number) => ({
        startsAt: new Date(Date.now() - (hours + 5) * 60 * MINUTE),
        endsAt: new Date(Date.now() - hours * 60 * MINUTE),
      });

      it("asks whoever came, from the last hour until two weeks after", async () => {
        const { game, ferry } = await seedFerry({ startsIn: -200 });
        await seat(game.id, ash, 90, { [ferry]: 5000 });
        await seat(game.id, bram, 40);
        await seat(game.id, cole, 5);
        await seat(game.id, staff, 90);
        const when = async (hours: number) => {
          await db.update(schema.events).set(over(hours));
          return [await asks(ash), await asks(cole), await asks(staff)];
        };
        expect(await when(-2)).toEqual([undefined, undefined, undefined]);
        expect(await when(-0.5)).toEqual(["Hosted Game", undefined, undefined]);
        expect(await when(13 * 24)).toEqual(["Hosted Game", undefined, undefined]);
        expect(await when(15 * 24)).toEqual([undefined, undefined, undefined]);
        expect((await say(ash, { form: "all=3" })).statusCode).toBe(400);
        await when(1);
        expect((await ask(cole)).json()).toEqual({ state: "nothing" });
        expect((await ask(staff)).json()).toEqual({ state: "staff" });
        expect((await say(staff, { form: "all=3" })).statusCode).toBe(400);
        const rows = async (who: Person) => {
          const { questions } = (await ask(who)).json<{ questions: Array<{ id: string }> }>();
          return questions.find(({ id }) => id === "modules");
        };
        // Only the modules they sat down at.
        expect(await rows(ash)).toMatchObject({ rows: { [ferry]: FERRY } });
        expect(await rows(bram)).toBeUndefined();
        expect((await app.inject({ url: "/chat/game/feedback.json" })).statusCode).toBe(401);
      });

      it("tells staff what was said, and by whom only where they wanted that", async () => {
        const { game, ferry } = await seedFerry({ startsIn: -400 }, over(1));
        await seat(game.id, ash, 90, { [ferry]: 5000 });
        await seat(game.id, bram, 40);
        await seat(game.id, cole, 40);
        expect((await report()).feedback).toMatchObject({ answered: 0, parts: [] });
        const first = `all=3&modules.${ferry}=2&best=The+boat&more=0&more=2&more=4&went.busy=9&x=1`;
        expect((await say(ash, { form: `${first}&name=1` })).statusCode).toBe(200);
        // Not a module of theirs, and nothing else said.
        expect((await say(bram, { form: `modules.${ferry}=0` })).statusCode).toBe(400);
        expect((await say(bram, { form: "all=0&best=Leaving" })).statusCode).toBe(200);
        expect((await say(cole, { skip: true })).statusCode).toBe(200);
        expect([await asks(ash), await asks(cole)]).toEqual([undefined, undefined]);
        // What was sent stays, and somebody who passed can still come back.
        expect((await say(ash, { form: "all=0" })).statusCode).toBe(200);
        expect((await ask(ash)).json()).toEqual({ state: "done", game: "Hosted Game" });
        expect((await ask(cole)).json()).toMatchObject({ state: "ask" });

        const { feedback } = await report();
        expect(feedback).toMatchObject({
          answered: 2,
          link: expect.stringMatching(/\/feedback$/u),
        });
        const part = (id: string) => feedback!.parts.find((one) => one.id === id);
        expect(part("all")).toMatchObject({ rows: [{ counts: [1, 0, 0, 1] }] });
        expect(part("modules")).toMatchObject({ rows: [{ name: FERRY, counts: [0, 0, 1, 0] }] });
        expect(part("more")).toMatchObject({ rows: [{ counts: [1, 0, 1, 0, 0, 0] }] });
        expect(part("went")).toBeUndefined();
        const { quotes } = part("best") as { quotes: object[] };
        expect(quotes).toHaveLength(2);
        expect(quotes).toContainEqual({ text: "The boat", by: "Player Report Ash" });
        expect(quotes).toContainEqual({ text: "Leaving", by: null });
      });
    });

    it("keeps what somebody else wrote until the person has seen it", async () => {
      const { game, ferry } = await seedFerry();
      const boxes = [
        { game: game.id, field: "notes" },
        { game: game.id, module: ferry, field: "happened" },
      ];
      for (const box of boxes) {
        const first = await change({ ...box, value: " They won.\r\nBarely. ", was: "" });
        expect(first.statusCode).toBe(200);
        const second = await change({ ...box, value: "They lost.", was: "" });
        expect(second.statusCode).toBe(409);
        expect(second.json()).toMatchObject({ theirs: "They won.\nBarely." });
        // Sent twice, because an answer got lost.
        const again = await change({ ...box, value: "They won.\nBarely.", was: "" });
        expect(again.statusCode).toBe(200);
        const mine = await change({ ...box, value: "They lost.", was: "They won.\nBarely." });
        expect(mine.statusCode).toBe(200);
      }
      const { notes, modules } = await report();
      expect([notes, modules[0]!.happened]).toEqual(["They lost.", "They lost."]);
      const long = { ...boxes[0], value: "x".repeat(4001), was: "They lost." };
      expect((await change(long)).statusCode).toBe(400);
      expect((await change({ ...boxes[1], module: "nope", value: "a", was: "" })).statusCode).toBe(
        400,
      );
    });

    it("keeps earlier games apart, and leaves cancelled and coming modules out", async () => {
      const day = 24 * 60 * MINUTE;
      const old = await seedHostedGame(db, [{ name: "The Coal Road", startsIn: -30 * 24 * 60 }], {
        name: "Before",
        startsAt: new Date(Date.now() - 30 * day),
        endsAt: new Date(Date.now() - 29 * day),
      });
      const { game } = await seedFerry();
      await db.insert(schema.modules).values([
        { eventId: game.id, name: "Rope and Tar", cancelledAt: new Date() },
        { eventId: game.id, name: "Later", startsAt: new Date(Date.now() + day) },
        { eventId: game.id, name: "Supper", kind: "social", startsAt: new Date() },
      ]);
      const now = await report();
      expect([now.modules.map(({ name }) => name), now.cancelled]).toEqual([
        [FERRY],
        ["Rope and Tar"],
      ]);
      const before = await report(old.game.id);
      expect(before.modules.map(({ name, minutes }) => [name, minutes])).toEqual([
        ["The Coal Road", 120],
      ]);
      const screen = (await get(staff, "report.json")).json<ReportScreen>();
      expect(screen.games.map(({ name }) => name)).toEqual(["Hosted Game", "Before"]);
      await db.delete(schema.events);
      expect((await get(staff, "report.json")).json()).toEqual({ games: [], report: null });
    });
  });
}
