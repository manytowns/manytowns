import { and, eq, isNull, schema, sql } from "@manytowns/db";
import { afterEach, describe, expect, it } from "vitest";
import type { NpcAnswer, NpcEntry, NpcHere } from "../../src/chat/rp-npc.ts";
import { loadPlayedCharacter } from "../../src/character-selection.ts";
import { findCharacterInRoom } from "../../src/room-characters.ts";
import { moderationRoomUrl } from "../../src/routes/chat.ts";
import { createNpcRuntimeSupervisorService } from "../../src/routes/npc-runtimes.ts";
import { signRoomToken } from "../../src/room-token.ts";
import { createReadyCharacter } from "../support/api-fixtures.ts";
import { app, config, db, PLAY, TOKEN } from "../support/api-harness.ts";
import { seedHostedGame } from "../support/hosted-game.ts";

const ROOM = "maps/millbrook.wam";
const { npcAssignments, npcParts, npcPlays, npcRuntimes, players } = schema;

export function registerNpcPlayCases() {
  describe("playing an NPC in the game", () => {
    let serial = 0;
    const roomUrl = moderationRoomUrl(ROOM, config)!;

    /** Somebody in Millbrook, with a character of their own. */
    async function person(name: string, over: Partial<typeof players.$inferInsert> = {}) {
      serial += 1;
      const email = `npc-play-${serial}@example.test`;
      const [player] = await db
        .insert(players)
        .values({ authentikSub: `npc-play-${serial}`, email, displayName: name, ...over })
        .returning();
      const character = await createReadyCharacter(player!.id, `Own ${serial}`);
      await db
        .insert(schema.playerRoomPresence)
        .values({ playerId: player!.id, roomUrl, lastAccessAt: new Date() });
      return { id: player!.id, email, character };
    }
    type Person = Awaited<ReturnType<typeof person>>;

    /** A town NPC with rounds, such as the Lamplight Crier. */
    async function townNpc(name: string) {
      serial += 1;
      const [player] = await db
        .insert(players)
        .values({
          authentikSub: `npc-play-${serial}`,
          email: `npc-play-${serial}@example.test`,
          displayName: name,
          isNpc: true,
        })
        .returning();
      const character = await createReadyCharacter(player!.id, name);
      await db
        .insert(schema.playerRoomPresence)
        .values({ playerId: player!.id, roomUrl, lastAccessAt: new Date() });
      const [runtime] = await db
        .insert(npcRuntimes)
        .values({
          key: `npc-play-${serial}`,
          displayName: name,
          playerId: player!.id,
          characterId: character.id,
          roomPath: "/~/maps/millbrook.wam",
          scenarioKey: "wick-gate",
        })
        .returning();
      return { runtime: runtime!, character };
    }

    const call = (who: Person | null, path: string, payload?: object, headers = {}) =>
      app.inject({
        method: payload ? "POST" : "GET",
        url: `/chat/npc${path}`,
        ...(payload ? { payload } : {}),
        headers: {
          ...(who
            ? {
                "x-room-token": signRoomToken(
                  who.email,
                  config.roomTokenSecret,
                  Date.now(),
                  undefined,
                  { roomId: ROOM },
                ),
              }
            : {}),
          ...headers,
        },
      });
    const list = async (who: Person) => (await call(who, ".json")).json<NpcAnswer>();
    const named = (answer: NpcAnswer, name: string): NpcEntry =>
      answer.npcs.find((npc) => npc.name === name)!;
    const here = async (who: Person, body: object = {}) =>
      (await call(who, "/here", body)).json<NpcHere & { go: string | null }>();
    const refusal = async (response: ReturnType<typeof call>) => {
      const { statusCode, body } = await response;
      return [statusCode, (JSON.parse(body) as { message?: string }).message];
    };
    /** The name the world is given for this player when their game loads. */
    const seenAs = async (who: Person) => (await loadPlayedCharacter(db, who.id))?.name;
    const openPlays = () => db.select().from(npcPlays).where(isNull(npcPlays.endedAt));

    afterEach(async () => {
      await db.delete(npcPlays);
      await db.delete(npcParts);
      await db.delete(npcRuntimes).where(sql`${npcRuntimes.key} LIKE 'npc-play-%'`);
      await db.delete(schema.runnerKits);
      await db.delete(schema.events).where(eq(schema.events.name, "Hosted Game"));
    });

    it("lets staff be a town NPC and come back, with its body out of the way", async () => {
      const staff = await person("Priya Nair", { isStaff: true });
      const other = await person("Jordan Ames");
      const { runtime, character } = await townNpc("The Crier");
      expect(named(await list(staff), "The Crier")).toMatchObject({
        line: "",
        state: "Off duty.",
        walks: false,
      });
      await db.update(npcRuntimes).set({ enabled: true }).where(eq(npcRuntimes.id, runtime.id));
      const crier = named(await list(staff), "The Crier");
      expect(crier).toMatchObject({ shelf: "town", isTown: true, places: 1, walks: true });
      expect(crier.picture).toContain(character.id);
      expect(await here(staff)).toMatchObject({ playing: null, turn: null, go: null });

      const own = { x: 320, y: 480 };
      const step = await call(staff, "/in", { npc: crier.id, own, at: { x: 64, y: 96 } });
      expect(step.statusCode).toBe(200);
      const go = new URL(step.json<{ go: string }>().go, "http://app.test");
      expect(go.pathname).toBe("/chat/npc/turn");
      expect(Object.fromEntries(new URLSearchParams(go.hash.slice(1)))).toEqual({
        name: "The Crier",
        path: "/~/maps/millbrook.wam",
      });
      const loads = await app.inject({
        method: "GET",
        url: "/api/room/access",
        query: { userIdentifier: staff.email, playUri: `${PLAY}/~/maps/millbrook.wam` },
        headers: { authorization: TOKEN },
      });
      expect(loads.json()).toMatchObject({ username: "The Crier" });
      // Their own chat account would name them to anybody who clicks the NPC.
      expect(loads.json().tags).toContain("hidden-chat-account");
      const isPossessed = async () =>
        (await createNpcRuntimeSupervisorService(db).listRuntimes()).find(
          ({ key }) => key === runtime.key,
        )!.possessed;
      expect(await isPossessed()).toBe(true);
      expect(named(await list(staff), "The Crier").playing).toEqual([
        { name: "Priya Nair", isYou: true, isStaff: true },
      ]);

      // Whoever is asked about under that name is the person, not the NPC's own account.
      expect(await findCharacterInRoom(db, roomUrl, "The Crier", other.id)).toMatchObject({
        playerId: staff.id,
        isNpc: false,
      });

      // The page that loads next is put where the NPC stood, once.
      const loaded = await here(staff);
      expect(loaded).toMatchObject({
        playing: { npc: crier.id, name: "The Crier" },
        arrive: { x: 64, y: 96 },
        go: null,
      });
      expect(await here(staff, { shown: loaded.playing!.id })).toMatchObject({
        arrive: null,
        go: null,
      });

      const out = (await call(staff, "/out", {})).json<{ go: string }>();
      expect(out.go).toContain("back=1");
      expect(await seenAs(staff)).toBe(staff.character.name);
      expect(await here(staff)).toMatchObject({ playing: null, arrive: own, told: null });
      expect(await isPossessed()).toBe(false);
    });

    it("still finds the person for a while after they step out", async () => {
      const staff = await person("Priya Nair", { isStaff: true });
      const other = await person("Jordan Ames");
      await townNpc("Old Marta");
      await call(staff, "/in", { npc: named(await list(staff), "Old Marta").id });
      await call(staff, "/out", {});
      await db.delete(npcRuntimes).where(eq(npcRuntimes.displayName, "Old Marta"));
      const report = await app.inject({
        method: "POST",
        url: "/chat/conduct/report",
        headers: {
          "x-room-token": signRoomToken(
            other.email,
            config.roomTokenSecret,
            Date.now(),
            undefined,
            { roomId: ROOM },
          ),
        },
        payload: { target: "Old Marta", category: "harassment", body: "What they said to me." },
      });
      expect(report.statusCode, report.body).toBe(200);
      const [row] = await db
        .select()
        .from(schema.conductReports)
        .where(eq(schema.conductReports.reporterPlayerId, other.id));
      expect(row!.subjectPlayerId).toBe(staff.id);
    });

    it("gives a player only what they were assigned, and only while a game is on", async () => {
      const staff = await person("Priya Nair", { isStaff: true });
      const player = await person("Jordan Ames");
      await townNpc("Old Marta");
      await townNpc("Hob Lathe");
      const marta = named(await list(staff), "Old Marta").id;
      const hob = named(await list(staff), "Hob Lathe").id;
      const not = "That NPC isn't yours to play any more.";
      expect((await list(player)).npcs).toEqual([]);
      expect(await refusal(call(player, "/in", { npc: marta }))).toEqual([409, not]);

      // With no game set up, an assignment is for every game.
      const want = { npc: marta, player: player.id, everyGame: false };
      const assigned = (await call(staff, "/assign", want)).json<{ done: string }>();
      expect(assigned.done).toBe("Old Marta assigned to Jordan Ames for every game.");
      expect((await list(player)).npcs.map(({ name }) => name)).toEqual(["Old Marta"]);
      expect(await here(player)).toMatchObject({
        assigned: [{ npc: marta, name: "Old Marta" }],
        isGameOn: false,
      });
      expect(await refusal(call(player, "/in", { npc: marta }))).toEqual([
        409,
        "You can step in when the game is on.",
      ]);

      const { game } = await seedHostedGame(db, []);
      expect(await refusal(call(player, "/in", { npc: hob }))).toEqual([409, not]);
      expect((await call(player, "/in", { npc: marta })).statusCode).toBe(200);
      expect(await seenAs(player)).toBe("Old Marta");
      const answer = await list(player);
      expect([answer.players, answer.npcs[0]!.assigned, answer.npcs[0]!.earlier]).toEqual([
        [],
        [],
        [],
      ]);

      // A scene may run over a little; then they are themselves again.
      const shown = (await here(player)).playing!.id;
      const ended = (minutes: number) =>
        db
          .update(schema.events)
          .set({ endsAt: new Date(Date.now() - minutes * 60_000) })
          .where(eq(schema.events.id, game.id));
      await ended(10);
      expect((await here(player, { shown })).playing).not.toBeNull();
      await ended(45);
      const over = await here(player, { shown });
      expect(over.playing).toBeNull();
      expect(over.go).toContain("back=1");
      expect((await here(player)).told).toBe(
        `The game is over. You're ${player.character.name} again.`,
      );
    });

    it("lets one game's player stand in without losing the one for every game", async () => {
      const staff = await person("Priya Nair", { isStaff: true });
      const regular = await person("Jordan Ames");
      const standIn = await person("Sam Ortiz");
      await townNpc("Old Marta");
      await seedHostedGame(db, []);
      const marta = named(await list(staff), "Old Marta").id;
      const assign = (player: string, everyGame: boolean) =>
        call(staff, "/assign", { npc: marta, player, everyGame });
      await assign(regular.id, true);
      await call(regular, "/in", { npc: marta, own: { x: 5, y: 6 } });
      const { playing } = await here(regular);

      await assign(standIn.id, false);
      expect(named(await list(staff), "Old Marta").assigned).toEqual([
        { player: regular.id, name: "Jordan Ames", everyGame: true, here: true },
        { player: standIn.id, name: "Sam Ortiz", everyGame: false, here: true },
      ]);
      // The regular was playing, and is told why they no longer are.
      expect((await here(regular, { shown: playing!.id })).go).toContain("back=1");
      expect(await here(regular)).toMatchObject({
        told: `Staff unassigned you from Old Marta. You're ${regular.character.name} again.`,
        arrive: { x: 5, y: 6 },
        assigned: [],
      });
      expect((await call(standIn, "/in", { npc: marta })).statusCode).toBe(200);

      // Once the stand-in is unassigned, it is the regular's again.
      const drop = { npc: marta, player: standIn.id, everyGame: false };
      expect((await call(staff, "/unassign", drop)).json<{ done: string }>().done).toBe(
        "Sam Ortiz unassigned from Old Marta.",
      );
      expect(await openPlays()).toEqual([]);
      expect((await call(regular, "/in", { npc: marta })).statusCode).toBe(200);

      const back = await call(regular, "/back", { npc: marta });
      expect(back.json<{ go: string }>().go).toContain("back=1");
      expect(named(await list(staff), "Old Marta")).toMatchObject({
        assigned: [],
        handedBackBy: "Jordan Ames",
      });
    });

    it("has room for one person as a named NPC, even when two ask at once", async () => {
      const one = await person("Priya Nair", { isStaff: true });
      const two = await person("Theo Grant", { isStaff: true });
      await townNpc("Old Marta");
      const marta = named(await list(one), "Old Marta").id;
      const answers = await Promise.all([one, two].map((who) => call(who, "/in", { npc: marta })));
      expect(answers.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
      expect(await openPlays()).toHaveLength(1);
      expect(answers.find(({ statusCode }) => statusCode === 409)!.json()).toMatchObject({
        message: "Somebody else is playing Old Marta right now.",
      });
    });

    it("frees an NPC whose player went quiet, and says so when they return", async () => {
      const one = await person("Priya Nair", { isStaff: true });
      const two = await person("Theo Grant", { isStaff: true });
      await townNpc("Old Marta");
      const marta = named(await list(one), "Old Marta").id;
      await call(one, "/in", { npc: marta });
      const { playing } = await here(one);
      await db.update(npcPlays).set({ seenAt: sql`now() - interval '4 minutes'` });
      expect(await seenAs(one)).toBe(one.character.name);
      expect((await call(two, "/in", { npc: marta })).statusCode).toBe(200);
      expect(await here(one, { shown: playing!.id })).toMatchObject({ playing: null });
      expect((await here(one)).told).toContain("Old Marta is free again");
      expect(await seenAs(two)).toBe("Old Marta");
    });

    it("keeps what to remember, and every version staff may want back", async () => {
      const staff = await person("Priya Nair", { isStaff: true });
      const player = await person("Jordan Ames");
      await townNpc("Old Marta");
      const marta = named(await list(staff), "Old Marta").id;
      await call(staff, "/assign", { npc: marta, player: player.id, everyGame: true });
      const write = (who: Person, body: string) => call(who, "/note", { npc: marta, body });
      await write(staff, "Owes Rook.");
      await write(staff, "Owes Rook two sacks.");
      await write(player, "");
      const { remember, earlier } = named(await list(staff), "Old Marta");
      // One writer's second thoughts are the same note; another's are a new one.
      expect([remember, earlier.map(({ body }) => body)]).toEqual(["", ["Owes Rook two sacks."]]);
      expect(earlier[0]!.by).toBe("Priya Nair");
      const restore = { npc: marta, note: earlier[0]!.id };
      expect((await call(player, "/note/restore", restore)).statusCode).toBe(403);
      await call(staff, "/note/restore", restore);
      expect(named(await list(player), "Old Marta").remember).toBe("Owes Rook two sacks.");
      expect((await write(player, "x".repeat(601))).statusCode).toBe(409);
      const stranger = await person("Sam Ortiz");
      expect((await write(stranger, "Mine now.")).statusCode).toBe(409);
    });

    it("never shows staff an email address, whatever is on file as the name", async () => {
      const staff = await person("Priya Nair", { isStaff: true });
      const whole = await person("placeholder");
      const half = await person("placeholder");
      await db.update(players).set({ displayName: whole.email }).where(eq(players.id, whole.id));
      await db
        .update(players)
        .set({ displayName: half.email.split("@")[0]! })
        .where(eq(players.id, half.id));
      const response = await call(staff, ".json");
      expect(response.body).not.toContain("npc-play-");
      const { players: people } = response.json<NpcAnswer>();
      expect(people.find(({ id }) => id === whole.id)!.name).toBe(
        `No name on file (${whole.character.name})`,
      );
    });

    it("refuses strangers, and keeps staff's buttons to staff", async () => {
      const player = await person("Jordan Ames");
      const npc = "00000000-0000-4000-8000-000000000000";
      for (const path of [".json", "/here", "/in", "/out", "/assign"]) {
        const response = await call(null, path, path === ".json" ? undefined : {});
        expect(response.statusCode, path).toBe(401);
      }
      for (const path of ["/someone", "/assign", "/unassign", "/note/restore", "/keep", "/edit"]) {
        expect((await call(player, path, { npc })).statusCode, path).toBe(403);
      }
      expect((await call(player, "/in", { npc: "x" })).statusCode).toBe(409);
      expect(await db.select().from(npcAssignments).where(and())).toEqual([]);
      const preflight = await app.inject({
        method: "OPTIONS",
        url: "/chat/npc/here",
        headers: { origin: "null" },
      });
      expect(preflight.headers["access-control-allow-origin"]).toBe("null");
    });

    it("serves its pages, picture and modules without a sign-in", async () => {
      for (const [url, type] of [
        ["/chat/npc", "text/html"],
        ["/chat/npc/turn", "text/html"],
        ["/chat/npc/mask.png", "image/png"],
        ["/chat/npc/mask-dot.png", "image/png"],
        ["/chat/mod/rp-npc.js", "application/javascript"],
        ["/chat/mod/rp-npc-strip.js", "application/javascript"],
      ]) {
        const response = await app.inject({ method: "GET", url: url! });
        expect([response.statusCode, response.headers["content-type"]], url).toEqual([200, type]);
      }
    });
  });
}
