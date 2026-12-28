import { generateKeyPairSync } from "node:crypto";
import { eq, schema } from "@manytowns/db";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activateAvatarManifest } from "../../src/asset-registry/repository.ts";
import { createCrossing } from "../../src/crossing/crossing.ts";
import { publicHalf, readPass, writePass, type WorldKey } from "../../src/crossing/pass.ts";
import { getCatalog, useGameCharacters, type GameCharacterParts } from "../../src/lpc-catalog.ts";
import { TEST_PROXY_ASSERTION_HEADERS } from "../internal-secret-fixture.ts";
import { createReadyCharacter } from "../support/api-fixtures.ts";
import { app, config, db, PLAY, TOKEN } from "../support/api-harness.ts";

const FARM = "http://play.farm.localhost";
const { players, otherWorlds, characters, characterAppearance } = schema;

export function registerCrossingCases() {
  describe("going to another world and coming from one", () => {
    const farmKey: WorldKey = {
      privateKey: generateKeyPairSync("ed25519")
        .privateKey.export({ format: "der", type: "pkcs8" })
        .toString("base64url"),
      idSecret: "the farm's",
    };
    const state = "a-state-of-the-farms-own";
    let isUp = true;
    const answers = async () => (isUp ? { name: "The farm", key: publicHalf(farmKey) } : null);
    const crossing = (rooms = {}) => createCrossing(db, config, { rooms }, answers);
    let who: string;
    let playerId: string;
    const list = async (change: Partial<typeof otherWorlds.$inferInsert> = {}) => {
      await db.delete(otherWorlds);
      await db.insert(otherWorlds).values({
        ...{ address: FARM, name: "The farm", runBy: "Ada", leadsThere: true, welcomes: true },
        ...change,
      });
    };
    const playerCalled = async (sub: string) =>
      db.query.players.findFirst({ where: eq(players.authentikSub, sub) });

    beforeAll(async () => {
      who = `walker-${crypto.randomUUID()}@example.test`;
      const [player] = await db
        .insert(players)
        .values({ authentikSub: who, email: who, displayName: "Walker" })
        .returning();
      playerId = player!.id;
    });
    beforeEach(async () => {
      isUp = true;
      await list();
      await db.delete(characters).where(eq(characters.playerId, playerId));
      await createReadyCharacter(playerId, "Tess");
    });

    it("asks once, then sends them by the other world's own door, and gives the pass there", async () => {
      const { leave } = crossing();
      const to = `${FARM}/~/maps/barn.wam#gate`;
      const from = "/~/maps/town.wam";
      expect(await leave({ who, to, from })).toMatchObject({ ask: { name: "The farm" } });
      expect(await leave({ who, to, from, state })).toHaveProperty("ask");
      const first = await leave({ who, to, from, hasAgreed: true });
      const visit = new URL("go" in first ? first.go : "");
      expect(visit.origin + visit.pathname).toBe(`${FARM}/visit`);
      expect(Object.fromEntries(visit.searchParams)).toEqual({
        ...{ from: PLAY, room: "/~/maps/barn.wam#gate", back: from },
      });
      const second = await leave({ who, to, from, state });
      const arrive = new URL("go" in second ? second.go : "");
      expect(arrive.origin + arrive.pathname).toBe(`${FARM}/arrive`);

      const { key } = (await app.inject({ url: "/world.json" })).json();
      const text = arrive.searchParams.get("pass")!;
      const pass = readPass(text, key, { from: PLAY, to: FARM, state });
      expect(pass).toMatchObject({ name: "Tess", look: { bodyType: "male", skinTint: "light" } });
      const said = Buffer.from(text.split(".")[0]!, "base64url").toString();
      expect(Object.keys(JSON.parse(said)).sort()).toEqual(
        ["from", "id", "look", "name", "state", "to", "until"].sort(),
      );
      expect(said).not.toContain(who);
      expect(said).not.toContain(playerId);
    });

    it("lets nobody out by a way staff haven't opened", async () => {
      const { leave } = crossing();
      for (const to of ["https://elsewhere.example/", "nonsense", "javascript:alert(1)", PLAY]) {
        expect(await leave({ who, to }), to).toHaveProperty("refused");
      }
      await list({ leadsThere: false });
      // Its players come here, so its door is there. Ours get no pass for it.
      expect(await leave({ who, to: `${FARM}/`, state })).toEqual({ go: `${FARM}/` });
      await list({ leadsThere: false, welcomes: false });
      expect(await leave({ who, to: `${FARM}/` })).toHaveProperty("refused");
    });

    it("asks again when somebody else runs the place", async () => {
      const { leave } = crossing();
      await leave({ who, to: `${FARM}/`, hasAgreed: true });
      expect(await leave({ who, to: `${FARM}/` })).toHaveProperty("go");
      await list({ runBy: "Bo" });
      expect(await leave({ who, to: `${FARM}/` })).toMatchObject({ ask: { runBy: "Bo" } });
    });

    it("keeps back who may not go now, and says why", async () => {
      const to = `${FARM}/`;
      const seen = vi.fn(async (): Promise<string | null> => "You are in a fight.");
      expect(await crossing({ whyNotLeave: seen }).leave({ who, to })).toMatchObject({
        refused: "You are in a fight.",
      });
      expect(seen).toHaveBeenCalledWith(expect.objectContaining({ id: playerId }), {
        ...{ address: FARM, name: "The farm" },
      });
      isUp = false;
      expect(await crossing().leave({ who, to })).toMatchObject({ title: "The farm is shut" });
      isUp = true;
      const nobody = "nobody@example.test";
      expect(await crossing().leave({ who: nobody, to })).toHaveProperty("refused");
      await db.delete(characters).where(eq(characters.playerId, playerId));
      expect(await crossing().leave({ who, to })).toHaveProperty("refused");
    });

    it("bans hold at the door too", async () => {
      await db
        .insert(schema.playerBans)
        .values({ playerId, scope: "world", reason: "No.", issuedByPlayerId: playerId });
      const answer = await crossing().leave({ who, to: `${FARM}/`, state, hasAgreed: true });
      expect(answer).toHaveProperty("refused");
      await db.delete(schema.playerBans).where(eq(schema.playerBans.playerId, playerId));
    });

    const passFrom = (change: object = {}) =>
      writePass(farmKey, {
        ...{ from: FARM, to: PLAY, state, id: "i".repeat(43), name: "Ruth" },
        look: { bodyType: "female", skinTint: "bronze", layers: {} },
        ...change,
      });

    it("lets a guest in as one player with one character, however often they come", async () => {
      const { arrive } = crossing();
      const first = await arrive({ from: FARM, state, pass: passFrom() });
      const guest = `guest:${FARM}:${"i".repeat(43)}`;
      expect(first).toEqual({ who: guest });
      const name = `  Ruth \u202e of\nthe Farm ${"x".repeat(200)}`;
      await Promise.all([1, 2].map(() => arrive({ from: FARM, state, pass: passFrom({ name }) })));
      const player = (await playerCalled(guest))!;
      expect(player.isStaff || player.isGm).toBe(false);
      expect(player.gameUserUuid).toMatch(/^[0-9a-f-]{36}$/u);
      const theirs = await db.query.characters.findMany({
        where: eq(characters.playerId, player.id),
      });
      expect(theirs).toHaveLength(1);
      expect(theirs[0]!.name).toHaveLength(80);
      expect(theirs[0]!.name.startsWith("Ruth of the Farm x")).toBe(true);
      expect(player.displayName).toBe(theirs[0]!.name);
      const look = await db.query.characterAppearance.findFirst({
        where: eq(characterAppearance.characterId, theirs[0]!.id),
      });
      expect(look).toMatchObject({ bodyType: "female", skinTint: "bronze" });
      // Their world sent no clothes at all.
      expect(Object.keys(look!.layers as object).sort()).toEqual(["clothes", "legs"]);

      // The town's server asks for the room next.
      const query = new URLSearchParams({
        ...{ userIdentifier: guest, playUri: `${PLAY}/_/global/example.com/map.tmj` },
      });
      const enter = async () =>
        (
          await app.inject({
            url: `/api/room/access?${query}`,
            headers: { authorization: TOKEN },
          })
        ).json();
      const inside = await enter();
      expect(inside).toMatchObject({ status: "ok", isGuest: true });
      expect(inside.uuidForOthers).not.toContain("farm");
      await list({ welcomes: false });
      expect(await enter()).toMatchObject({ status: "error", code: "GUEST_NOT_WELCOME" });
    });

    it("shows a look only from parts anybody here may wear", async () => {
      const strange = {
        ...{ bodyType: "__proto__", skinTint: "<b>" },
        layers: {
          ...{ clothes: { stem: "../../secret", color: "x" }, hair: { stem: "constructor" } },
          ...{ legs: null, hat: 7 },
        },
      };
      const id = "s".repeat(43);
      const answer = await crossing().arrive({
        ...{ from: FARM, state, pass: passFrom({ id, look: strange }) },
      });
      const player = (await playerCalled("who" in answer ? answer.who : ""))!;
      const [row] = await db
        .select({ look: characterAppearance })
        .from(characterAppearance)
        .innerJoin(characters, eq(characters.id, characterAppearance.characterId))
        .where(eq(characters.playerId, player.id));
      expect(row!.look).toMatchObject({ bodyType: "male", skinTint: "amber" });
      expect(JSON.stringify(row!.look.layers)).not.toMatch(/secret|constructor/u);
      // What they wore isn't known here, so they are given something.
      expect(row!.look.layers).toHaveProperty("clothes");
    });

    describe("with character parts of a game's own", () => {
      const own = (typeName: string, more = {}) => ({
        ...{ typeName, name: typeName, variants: ["light"], matchBodyColor: true },
        ...{ tags: [], requiredTags: [], path: [typeName], region: "face", zBands: [120] },
        ...{ supportedBodyTypes: ["male", "female"], forcesShareAlike: false, onlyIfFits: false },
        ...more,
      });
      const parts: GameCharacterParts = {
        ...{ kinds: {}, swatches: {}, digests: {}, definitions: {} },
        items: {
          mytown_head: own("head"),
          mytown_long_head: own("head", { onlyIfFits: true }),
          mytown_small: own("build", { region: "body", onlyIfFits: true }),
        },
        skins: {
          mytown_moss: { label: "Moss", shades: ["#1", "#2", "#3", "#4", "#a4d08e", "#6"] },
        },
        builds: { mytown_small: { legs: -5, trunk: -2, arms: 1 } },
      };
      const wearing = async (...stems: string[]) => {
        const look = {
          ...{ bodyType: "female", skinTint: "mytown_moss" },
          layers: Object.fromEntries(
            stems.map((stem) => [parts.items[stem]!.typeName, { stem, color: "light" }]),
          ),
        };
        const id = crypto.randomUUID().padEnd(43, "x");
        const answer = await crossing().arrive({
          ...{ from: FARM, state, pass: passFrom({ id, look }) },
        });
        const player = (await playerCalled("who" in answer ? answer.who : ""))!;
        const [row] = await db
          .select({ look: characterAppearance })
          .from(characterAppearance)
          .innerJoin(characters, eq(characters.id, characterAppearance.characterId))
          .where(eq(characters.playerId, player.id));
        return row!.look;
      };
      const have = async (some?: GameCharacterParts) => {
        useGameCharacters(some);
        await activateAvatarManifest(getCatalog(), db);
      };
      afterEach(() => have());

      it("leaves out a skin, a head and a build that this world doesn't have", async () => {
        const look = await wearing("mytown_head", "mytown_small");
        expect(look).toMatchObject({ bodyType: "female", skinTint: "amber" });
        expect(Object.keys(look.layers as object).sort()).toEqual(["clothes", "legs"]);
      });

      it("keeps those it has, but none that it has only for some characters", async () => {
        await have(parts);
        const look = await wearing("mytown_head", "mytown_small");
        expect(look.skinTint).toBe("mytown_moss");
        expect(look.layers).toMatchObject({ head: { stem: "mytown_head", color: "mytown_moss" } });
        expect(look.layers).not.toHaveProperty("build");
        expect((await wearing("mytown_long_head")).layers).not.toHaveProperty("head");
      });
    });

    it("lets nobody in without a good pass from a world that is welcome", async () => {
      const { arrive } = crossing();
      const other = "another-state-altogether";
      expect(await arrive({ from: FARM, state: other, pass: passFrom() })).toHaveProperty(
        "refused",
      );
      expect(await arrive({ from: PLAY, state, pass: passFrom() })).toHaveProperty("refused");
      expect(
        await arrive({ from: FARM, state, pass: passFrom({ to: "https://x.example" }) }),
      ).toHaveProperty("refused");
      isUp = false;
      expect(await arrive({ from: FARM, state, pass: passFrom() })).toHaveProperty("refused");
      isUp = true;
      await list({ welcomes: false });
      expect(await arrive({ from: FARM, state, pass: passFrom() })).toHaveProperty("refused");
    });

    it("sends a guest home without a pass, and nowhere else", async () => {
      const { arrive, leave } = crossing();
      const came = await arrive({ from: FARM, state, pass: passFrom() });
      const guest = "who" in came ? came.who : "";
      expect(await leave({ who: guest, to: `${FARM}/` })).toEqual({ go: `${FARM}/` });
      await db.insert(otherWorlds).values({
        ...{ address: "http://play.mill.localhost", name: "The mill", runBy: "Bo" },
        leadsThere: true,
      });
      const on = await leave({ who: guest, to: "http://play.mill.localhost/", state });
      expect(on).toMatchObject({ title: "You are a guest here" });
    });

    it("doesn't take a sign-in for a guest's", async () => {
      const guest = `guest:${FARM}:${"i".repeat(43)}`;
      const answer = await app.inject({
        url: "/characters",
        headers: { ...TEST_PROXY_ASSERTION_HEADERS, "x-authentik-uid": guest },
      });
      expect(answer.statusCode).toBe(401);
    });

    it("answers the town's server only", async () => {
      for (const url of ["/api/crossing/leave", "/api/crossing/arrive"]) {
        expect((await app.inject({ method: "POST", url, payload: {} })).statusCode).toBe(403);
      }
      const headers = { authorization: TOKEN };
      const listed = await app.inject({ url: "/api/crossing/welcomed", headers });
      expect(listed.json()).toEqual({ worlds: [{ address: FARM, name: "The farm" }] });
      const url = "/api/crossing/leave";
      const none = await app.inject({ method: "POST", url, headers, payload: {} });
      expect(none.statusCode).toBe(400);
    });

    it("lets staff keep the list, and GMs only read it", async () => {
      await db.delete(otherWorlds);
      vi.stubGlobal("fetch", async (url: string) =>
        url === `${FARM}/world.json`
          ? Response.json({ format: 1, address: FARM, name: "Farm <i>", key: "k" })
          : new Response("no", { status: 404 }),
      );
      const as = async (flags: { isStaff: boolean; isGm: boolean }) => {
        const sub = `keeper-${crypto.randomUUID()}`;
        await db
          .insert(players)
          .values({ authentikSub: sub, email: "", displayName: "Keeper", ...flags });
        const headers = {
          ...{ ...TEST_PROXY_ASSERTION_HEADERS, "x-authentik-uid": sub },
          origin: config.appExternalUrl,
        };
        return {
          read: (url: string) => app.inject({ url: `/manager/other-worlds${url}`, headers }),
          send: (url: string, form: Record<string, string>) =>
            app.inject({
              ...{ method: "POST", url: `/manager/other-worlds/${url}` },
              headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
              payload: new URLSearchParams(form).toString(),
            }),
        };
      };
      const gm = await as({ isStaff: false, isGm: true });
      const staff = await as({ isStaff: true, isGm: false });
      const farm = { address: `${FARM}/~/maps/barn.wam`, runBy: "Ada", welcomes: "true" };
      expect((await gm.send("new", farm)).statusCode).toBe(403);
      for (const address of ["http://x.example", PLAY, "http://play.gone.localhost"]) {
        expect((await staff.send("new", { ...farm, address })).statusCode, address).toBe(400);
      }
      expect((await staff.send("new", farm)).statusCode).toBe(303);
      expect((await staff.send("new", farm)).statusCode).toBe(400);
      expect((await gm.read("")).body).toContain("Farm &lt;i&gt;");
      expect(await db.query.otherWorlds.findFirst()).toMatchObject({
        ...{ address: FARM, name: "Farm <i>", leadsThere: false, welcomes: true },
      });

      const change = { address: FARM, name: "Farm", runBy: "Bo", leadsThere: "true" };
      await staff.send("edit", change);
      expect((await staff.read(`/edit?address=${encodeURIComponent(FARM)}`)).body).toContain("Bo");
      expect((await gm.send("delete", { address: FARM })).statusCode).toBe(403);
      await staff.send("delete", { address: FARM });
      expect(await db.query.otherWorlds.findFirst()).toBeUndefined();
    });
  });
}
