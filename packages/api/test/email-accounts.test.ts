import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { eq, inArray, or, schema, sql } from "@manytowns/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { assertEngineDatabase, type Service } from "../src/accounts/email-accounts.ts";
import { buildApp } from "../src/app.ts";
import type { Game, GameParts } from "../src/game/game.ts";
import { AuthentikAdminError, type AuthentikAdminClient } from "../src/authentik/admin-client.ts";
import { createPlayerManagementService } from "../src/player-management/service.ts";
import { findOrCreatePlayer, findOrCreatePlayerByIdentifier } from "../src/identity.ts";
import {
  config as base,
  db,
  PLAY,
  startApiHarness,
  stopApiHarness,
} from "./support/api-harness.ts";
import { guildIdentity } from "./support/outside-identity.ts";
import { TEST_PROXY_ASSERTION_HEADERS } from "./internal-secret-fixture.ts";

const config = { ...base, authentikPublicUrl: "http://auth.example.test" };
let app: FastifyInstance;
let withoutSignIns: FastifyInstance;
let withServices: FastifyInstance;

/** The sign-in server, as far as deleting goes. */
const users = new Map<number, { pk: number; uid: string; path: string }>();
let connections: { pk: number; userPk: number; sourceSlug: string }[] = [];
let deleteUser = async (pk: number): Promise<void> => void users.delete(pk);
const signIns = {
  listUsers: async () => [...users.values()],
  getUser: async (pk: number) => {
    const user = users.get(pk);
    if (!user) throw new AuthentikAdminError("read user failed", "read user failed", 404);
    return user;
  },
  deleteUser: (pk: number) => deleteUser(pk),
  listSourceConnections: async () => connections,
  deleteSourceConnection: async (pk: number) => {
    connections = connections.filter((one) => one.pk !== pk);
  },
} as unknown as AuthentikAdminClient;

/** The whole server, for a game that signs nobody in itself. */
function site(
  signInServer: AuthentikAdminClient | undefined,
  game?: Game,
  services: Service[] = [],
) {
  const privacyNoticeFile = join(mkdtempSync(join(tmpdir(), "notice-")), "privacy.md");
  writeFileSync(privacyNoticeFile, "# Privacy\n\n## What we keep\n\n- Your email address.\n");
  return buildApp({
    config: { ...config, emailAccounts: { privacyNoticeFile, services } },
    db,
    ...{ signIns: signInServer, game },
  });
}
/** What `pnpm db:start:engine` leaves behind. The rest of it is in this database too. */
const markAsEngine = () =>
  db.execute(sql`create table if not exists drizzle.__engine_migrations (id integer)`);

let made = 0;
/** Somebody who has signed up, and what their browser sends. */
function somebody(path = "users/email") {
  const pk = ++made;
  const email = `player${pk}@example.test`;
  const uid = `uid-${pk}`;
  users.set(pk, { pk, uid, path });
  const headers = {
    ...TEST_PROXY_ASSERTION_HEADERS,
    "x-authentik-uid": uid,
    "x-authentik-email": email,
    "x-authentik-username": email,
  };
  const get = (url: string) => app.inject({ url, headers });
  const post = (url: string, form: Record<string, string> = {}, server = app) =>
    server.inject({
      method: "POST",
      url,
      headers: {
        ...headers,
        origin: config.appExternalUrl,
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: new URLSearchParams(form).toString(),
    });
  const player = () =>
    findOrCreatePlayer(db, { sub: uid, email, username: email, outsideId: null }, config);
  const character = async (name: string, notes = "") => {
    const answer = await post("/characters/new", { name, notes });
    expect(answer.statusCode).toBe(302);
    return /\/characters\/([^/]+)\/appearance/u.exec(answer.headers.location!)![1]!;
  };
  return { pk, uid, email, headers, get, post, player, character };
}
const giveLook = (characterId: string) =>
  db.insert(schema.characterAppearance).values({ characterId, skinTint: "light", layers: {} });

beforeAll(async () => {
  await startApiHarness();
  await markAsEngine();
  app = site(signIns);
  withoutSignIns = site(undefined);
  withServices = site(signIns, undefined, ["discord"]);
  await Promise.all([app.ready(), withoutSignIns.ready(), withServices.ready()]);
}, 120_000);
afterAll(async () => {
  await Promise.all([app?.close(), withoutSignIns?.close(), withServices?.close()]);
  await stopApiHarness();
});
beforeEach(() => {
  deleteUser = async (pk) => void users.delete(pk);
});

describe("signed out", () => {
  it("offers the log-in and the notice, and shows the notice to anybody", async () => {
    const out = await app.inject({ url: "/characters" });
    expect(out.statusCode).toBe(401);
    expect(out.body).toContain("Log in or sign up");
    const notice = await app.inject({ url: "/privacy" });
    expect(notice.statusCode).toBe(200);
    expect(notice.body).toContain("Your email address.");
    expect((await app.inject({ url: "/account" })).statusCode).toBe(401);
  });
});

describe("a plain character", () => {
  it("goes from a name to a look to the game", async () => {
    const tess = somebody();
    expect((await tess.get("/characters")).headers.location).toBe("/characters/new");
    const form = (await tess.get("/characters/new")).body;
    expect(
      [...form.matchAll(/<(?:input|select|textarea) name="(\w+)"/gu)].map(([, name]) => name),
    ).toEqual(["name", "notes"]);

    const id = await tess.character("  Tess \u202e  Marlow ", "Owes Bo a chair.");
    let list = await tess.get("/characters");
    expect(list.body).toContain("Tess Marlow");
    expect(list.body).toContain("Choose a look");
    expect(list.body).not.toContain(tess.email);
    expect((await tess.post(`/characters/${id}/select`)).headers.location).toBe(
      `/characters/${id}/appearance`,
    );

    await giveLook(id);
    list = await tess.get("/characters");
    expect(list.body).toContain('aria-label="Play as Tess Marlow"');
    const play = await tess.post(`/characters/${id}/select`);
    expect(play.headers.location).toContain(`${PLAY}/login-screen`);
    // Signed in here already: the page that offers other ways in is passed by.
    expect(new URL(play.headers.location!).searchParams.get("here")).toBe("1");
    expect((await tess.get("/characters")).body).toContain("selected-card");
  });

  it("says what is wrong and keeps what was typed", async () => {
    const tess = somebody();
    expect((await tess.post("/characters/new", { name: "  " })).statusCode).toBe(400);
    const long = await tess.post("/characters/new", { name: "x".repeat(81), notes: "Keep <me>" });
    expect(long.statusCode).toBe(400);
    expect(long.body).toContain("Keep &lt;me&gt;");
    await tess.character("Tess");
    const again = await tess.post("/characters/new", { name: "Tess" });
    expect(again.statusCode).toBe(409);
    expect(again.body).toContain("already have a character with that name");
  });

  it("can be changed by its own player only", async () => {
    const [tess, bo] = [somebody(), somebody()];
    const id = await tess.character("Tess");
    await tess.character("Taken");
    expect((await bo.get(`/characters/${id}`)).statusCode).toBe(404);
    expect((await bo.post(`/characters/${id}`, { name: "Mine" })).statusCode).toBe(404);
    expect((await bo.post(`/characters/${id}/select`)).statusCode).toBe(404);
    expect((await tess.get("/characters/nothing")).statusCode).toBe(404);
    expect((await tess.post(`/characters/${id}`, { name: "Taken" })).statusCode).toBe(409);
    const saved = await tess.post(`/characters/${id}`, { name: "Tess M", notes: "New" });
    expect(saved.headers.location).toBe(`/characters/${id}?saved=1`);
    expect((await tess.get(`/characters/${id}`)).body).toContain('value="Tess M"');
  });

  it("stops at twenty, also when they come in at once", async () => {
    const tess = somebody();
    const player = await tess.player();
    await db
      .insert(schema.characters)
      .values(Array.from({ length: 19 }, (_, n) => ({ playerId: player.id, name: `One ${n}` })));
    const answers = await Promise.all(
      ["A", "B", "C"].map((name) => tess.post("/characters/new", { name })),
    );
    expect(answers.map(({ statusCode }) => statusCode).sort()).toEqual([302, 409, 409]);
    expect((await tess.get("/characters")).body).not.toContain("New character");
  });
});

describe("the first member of staff, whose row waits under their address", () => {
  /** What the game's server does as somebody signs in to the game, and then as they walk in. */
  const signsIn = ({ uid, email }: ReturnType<typeof somebody>) =>
    app.inject({
      method: "POST",
      url: "/api/signed-in",
      headers: { authorization: config.adminApiToken },
      payload: { sub: uid, email: email.toUpperCase() },
    });
  const waitingFor = ({ email }: ReturnType<typeof somebody>) =>
    findOrCreatePlayerByIdentifier(db, email, { platformAdminEmails: [email] });
  const rowsOf = ({ uid, email }: ReturnType<typeof somebody>) =>
    db.query.players.findMany({
      where: or(eq(schema.players.authentikSub, uid), eq(schema.players.email, email)),
    });

  it("gets that row by signing in to the game first", async () => {
    const ona = somebody();
    const waiting = await waitingFor(ona);
    // The others in a room are told this one.
    expect(waiting.gameUserUuid).not.toContain("@");
    expect((await signsIn(ona)).statusCode).toBe(200);
    expect((await findOrCreatePlayerByIdentifier(db, ona.uid)).id).toBe(waiting.id);
    expect((await ona.get("/characters")).headers.location).toBe("/characters/new");
    expect(await rowsOf(ona)).toMatchObject([
      { id: waiting.id, authentikSub: ona.uid, isStaff: true, isGm: true },
    ]);
  });

  it("gets it back where version 0.1.1 made a second one", async () => {
    const ona = somebody();
    const waiting = await waitingFor(ona);
    await findOrCreatePlayerByIdentifier(db, ona.uid);
    expect(await rowsOf(ona)).toHaveLength(2);
    expect((await ona.get("/characters")).statusCode).toBe(302);
    expect(await rowsOf(ona)).toMatchObject([{ id: waiting.id, authentikSub: ona.uid }]);
  });

  it("loses nothing that hangs on the second one", async () => {
    const ona = somebody();
    await waitingFor(ona);
    const second = await findOrCreatePlayerByIdentifier(db, ona.uid);
    await db.insert(schema.characters).values({ playerId: second.id, name: "Ona" });
    expect((await signsIn(ona)).statusCode).toBe(200);
    expect(await rowsOf(ona)).toHaveLength(2);
  });

  it("is told of by our own server only, with an account and an address", async () => {
    const asked = { method: "POST", url: "/api/signed-in", payload: { sub: "x" } } as const;
    expect((await app.inject(asked)).statusCode).toBe(403);
    const headers = { authorization: config.adminApiToken };
    expect((await app.inject({ ...asked, headers })).statusCode).toBe(400);
  });
});

describe("other ways to log in", () => {
  const page = async (one: ReturnType<typeof somebody>, url = "/account") =>
    (await withServices.inject({ url, headers: one.headers })).body;

  it("are offered only where the site has them", async () => {
    const tess = somebody();
    expect(await page(tess)).toContain("Connect Discord");
    expect(await page(tess)).not.toContain("Google");
    expect((await tess.get("/account")).body).not.toContain("Other ways to log in");
    for (const [service, server] of [
      ["google", withServices],
      ["elsewhere", withServices],
      ["discord", app],
      ["discord", withoutSignIns],
    ] as const) {
      expect((await tess.post(`/account/connect/${service}`, {}, server)).statusCode).toBe(404);
      expect((await tess.post(`/account/disconnect/${service}`, {}, server)).statusCode).toBe(404);
    }
  });

  it("lead to the service, and back to the Account page once", async () => {
    const tess = somebody();
    const away = await tess.post("/account/connect/discord", {}, withServices);
    expect(away.headers.location).toBe("http://auth.example.test/source/oauth/login/discord/");
    const cookie = String(away.headers["set-cookie"]).split(";")[0]!;
    const front = (cookies = "") =>
      withServices.inject({ url: "/", headers: { ...tess.headers, cookie: cookies } });
    const back = await front(`other=1; ${cookie}`);
    expect(back.headers.location).toBe("/account?connected=discord");
    const said = "You can now log in with Discord.";
    // They turned back at Discord.
    expect(await page(tess, "/account?connected=discord")).not.toContain(said);
    connections = [{ pk: 1, userPk: tess.pk, sourceSlug: "discord" }];
    expect(await page(tess, "/account?connected=discord")).toContain(said);
    expect(await page(tess)).not.toContain(said);
    const strange = await page(tess, "/account?connected=%3Cb%3E&connected=toString&removed=x");
    expect(strange).not.toContain('ok-note"');
    expect((await front("connecting=elsewhere")).headers.location).toBe("/characters");
    expect(back.headers["set-cookie"]).toContain("Max-Age=0");
    expect((await front()).headers.location).toBe("/characters");
  });

  it("are removed for that person and that service only", async () => {
    const [tess, bo] = [somebody(), somebody()];
    connections = [
      { pk: 1, userPk: tess.pk, sourceSlug: "discord" },
      { pk: 2, userPk: tess.pk, sourceSlug: "google" },
      { pk: 3, userPk: bo.pk, sourceSlug: "discord" },
    ];
    expect(await page(tess)).toContain("Remove Discord");
    const answer = await tess.post("/account/disconnect/discord", {}, withServices);
    expect(answer.headers.location).toBe("/account?removed=discord");
    expect(await page(tess, "/account?removed=discord")).toContain("Discord is removed.");
    expect(await page(tess, "/account?removed=google")).not.toContain("Google is removed.");
    expect(connections.map(({ pk }) => pk)).toEqual([2, 3]);
    expect(await page(tess)).toContain("Connect Discord");
  });

  it("can't be changed from another site", async () => {
    const tess = somebody();
    connections = [{ pk: 1, userPk: tess.pk, sourceSlug: "discord" }];
    for (const to of ["connect", "disconnect"]) {
      const answer = await withServices.inject({
        method: "POST",
        url: `/account/${to}/discord`,
        headers: { ...tess.headers, origin: "https://elsewhere.example.test" },
      });
      expect(answer.statusCode).toBe(403);
    }
    expect(connections).toHaveLength(1);
  });
});

describe("deleting an account", () => {
  const rowOf = (id: string) =>
    db.query.players.findFirst({ where: eq(schema.players.id, id) }).then((row) => row!);

  it("asks for the address first", async () => {
    const tess = somebody();
    const account = (await tess.get("/account")).body;
    expect(account).toContain(tess.email);
    expect((await tess.post("/account/delete", { email: "else@example.test" })).statusCode).toBe(
      400,
    );
    expect(users.has(tess.pk)).toBe(true);
  });

  it("takes the sign-in, the address, and the characters' names, looks and notes", async () => {
    const [tess, bo] = [somebody(), somebody()];
    const player = await tess.player();
    const other = await bo.character("Tess");
    const id = await tess.character("Tess", "A secret");
    await tess.character("Second");
    await giveLook(id);
    await tess.post(`/characters/${id}/select`);
    const picture = {
      playerId: player.id,
      creditName: "Tess",
      artistName: "Tess's friend",
      name: "Lamp",
      sit: "stand" as const,
      sprite: Buffer.from("sprite"),
      width: 32,
      height: 32,
      picture: Buffer.from("a photo of a kitchen"),
    };
    await db.insert(schema.playerArt).values([
      { ...picture, state: "waiting" },
      { ...picture, state: "approved", reviewedAt: new Date() },
    ]);

    const answer = await tess.post("/account/delete", { email: ` ${tess.email.toUpperCase()} ` });
    expect(answer.headers.location).toBe(`${PLAY}/log-out`);
    expect(users.has(tess.pk)).toBe(false);

    const row = await rowOf(player.id);
    expect(row).toMatchObject({ email: "", displayName: "Deleted player", identityActive: false });
    expect(row.roomTokenVersion).toBe(player.roomTokenVersion + 1);
    const characters = await db.query.characters.findMany({
      where: eq(schema.characters.playerId, player.id),
    });
    expect(characters).toHaveLength(2);
    for (const character of characters) {
      expect(character).toMatchObject({ notes: null, status: "retired" });
      expect(character.name).toMatch(/^Deleted character /u);
    }
    expect(
      await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, id),
      }),
    ).toBeUndefined();
    const pictures = await db.query.playerArt.findMany({
      where: eq(schema.playerArt.playerId, player.id),
    });
    expect(pictures).toHaveLength(1);
    expect(pictures[0]).toMatchObject({ creditName: "Deleted player", artistName: null });
    expect(Buffer.from(pictures[0]!.picture).toString()).toBe("sprite");
    // Nothing we write about it holds the address.
    const audit = await db.query.playerAdminAudit.findMany({
      where: eq(schema.playerAdminAudit.targetPlayerId, player.id),
    });
    expect(audit).toHaveLength(1);
    expect(
      JSON.stringify(audit[0], (_key, value) => (typeof value === "bigint" ? "" : value)),
    ).not.toContain(tess.email);
    // Somebody else's Tess is as she was.
    expect((await bo.get(`/characters/${other}`)).body).toContain('value="Tess"');
  });

  it("stays deleted for an old browser, and the address can sign up afresh", async () => {
    const tess = somebody();
    const player = await tess.player();
    await tess.post("/account/delete", { email: tess.email });
    await expect(tess.player()).rejects.toThrow("deletion");
    await expect(findOrCreatePlayerByIdentifier(db, tess.uid)).rejects.toThrow("deletion");
    const fresh = await findOrCreatePlayer(
      db,
      { sub: `${tess.uid}-new`, email: tess.email, username: tess.email, outsideId: null },
      config,
    );
    expect(fresh.id).not.toBe(player.id);
  });

  it("refuses staff, somebody banned, somebody with a home, and accounts made by hand", async () => {
    const refused = async (who: ReturnType<typeof somebody>, words: string) => {
      const answer = await who.post("/account/delete", { email: who.email });
      expect(answer.statusCode).toBe(409);
      expect(answer.body).toContain(words);
      expect(users.has(who.pk)).toBe(true);
      expect((await who.player()).email).toBe(who.email);
    };
    const [staff, banned, owner, byHand] = [somebody(), somebody(), somebody(), somebody("users")];
    const staffRow = await staff.player();
    await db.update(schema.players).set({ isGm: true }).where(eq(schema.players.id, staffRow.id));
    await refused(staff, "Staff accounts");

    const bannedRow = await banned.player();
    const [ban] = await db
      .insert(schema.playerBans)
      .values({ playerId: bannedRow.id, reason: "Test", issuedByPlayerId: staffRow.id })
      .returning();
    await refused(banned, "while you are banned");
    await db
      .update(schema.playerBans)
      .set({ liftedAt: new Date(), liftedByPlayerId: staffRow.id, liftedReason: "Done" })
      .where(eq(schema.playerBans.id, ban!.id));
    expect((await banned.post("/account/delete", { email: banned.email })).statusCode).toBe(302);

    const [claim] = await db
      .insert(schema.plotClaims)
      .values({
        roomPath: "maps/test.wam",
        areaId: "00000000-0000-4000-8000-000000000001",
        areaName: "home-1",
        playerId: (await owner.player()).id,
        plotType: "home",
      })
      .returning();
    await refused(owner, "Give up your home");
    await db
      .update(schema.plotClaims)
      .set({ releasedAt: new Date() })
      .where(eq(schema.plotClaims.id, claim!.id));
    expect((await owner.post("/account/delete", { email: owner.email })).statusCode).toBe(302);

    await refused(byHand, "Staff accounts");
  });

  it("changes nothing when the sign-in can't be deleted, and works on a second try", async () => {
    const tess = somebody();
    const id = await tess.character("Tess");
    deleteUser = async () => {
      throw new AuthentikAdminError("delete user failed", "delete user failed", 502);
    };
    const answer = await tess.post("/account/delete", { email: tess.email });
    expect(answer.statusCode).toBe(503);
    expect((await tess.get(`/characters/${id}`)).body).toContain('value="Tess"');

    // This time it went, and only the answer was lost.
    deleteUser = async (pk) => {
      users.delete(pk);
      throw new AuthentikAdminError("delete user failed", "delete user failed", null);
    };
    expect((await tess.post("/account/delete", { email: tess.email })).statusCode).toBe(302);
  });

  it("can't be done here without the connection to the sign-in server", async () => {
    const tess = somebody();
    const page = await withoutSignIns.inject({ url: "/account", headers: tess.headers });
    expect(page.body).toContain("address on the privacy page");
    expect(page.body).not.toContain("<form");
    const tried = await tess.post("/account/delete", { email: tess.email }, withoutSignIns);
    expect(tried.statusCode).toBe(404);
  });
});

describe("a game whose towns start at an hour of their own", () => {
  const night = (startHour: string) => site(signIns, { name: "town", open: () => ({ startHour }) });

  it("has the game's server told with everybody who comes in", async () => {
    const town = night("22:00");
    await town.ready();
    try {
      const tess = somebody();
      const id = await tess.character("Tess");
      await giveLook(id);
      await tess.post(`/characters/${id}/select`);
      const playUri = `${PLAY}/~/maps/interiors/shelter.wam`;
      const enter = async (server: FastifyInstance) =>
        (
          await server.inject({
            url: `/api/room/access?${new URLSearchParams({ userIdentifier: tess.uid, playUri })}`,
            headers: { authorization: config.adminApiToken },
          })
        ).json();
      expect(await enter(town)).toMatchObject({ status: "ok", startHour: "22:00" });
      expect(await enter(app)).not.toHaveProperty("startHour");
    } finally {
      await town.close();
    }
  });

  it("doesn't start with an hour that isn't one", () => {
    for (const hour of ["10 PM", "24:00", "7:30", ""]) {
      expect(() => night(hour)).toThrow("startHour");
    }
  });
});

describe("a game that keeps things about people", () => {
  const told: { playerId: string; characterIds: readonly string[] }[] = [];
  let answer = async () => {};
  const accountDeleted: GameParts["accountDeleted"] = async (tx, who) => {
    told.push(who);
    await tx
      .update(schema.characters)
      .set({ notes: "Emptied by the game" })
      .where(inArray(schema.characters.id, [...who.characterIds]));
    await answer();
  };
  let town: FastifyInstance;
  beforeAll(async () => {
    town = site(signIns, { name: "town", open: () => ({ accountDeleted }) });
    await town.ready();
  });
  afterAll(() => town?.close());
  const notesOf = async (id: string) =>
    (await db.query.characters.findFirst({ where: eq(schema.characters.id, id) }))?.notes;

  it("is told of it, and what it changes is kept with the rest", async () => {
    told.length = 0;
    const tess = somebody();
    const player = await tess.player();
    const cook = await tess.character("Cook", "A secret");
    const done = await tess.post("/account/delete", { email: tess.email }, town);
    expect(done.statusCode).toBe(302);
    expect(told).toEqual([{ playerId: player.id, characterIds: [cook] }]);
    expect(await notesOf(cook)).toBe("Emptied by the game");
  });

  it("can stop it, and then nothing has changed on either side", async () => {
    const tess = somebody();
    const cook = await tess.character("Cook", "A secret");
    answer = async () => {
      throw new Error("the game's own table is locked");
    };
    const tried = await tess.post("/account/delete", { email: tess.email }, town);
    expect(tried.statusCode).toBe(503);
    expect(users.has(tess.pk)).toBe(true);
    expect((await tess.player()).email).toBe(tess.email);
    expect(await notesOf(cook)).toBe("A secret");

    answer = async () => {};
    // Its part is undone too when the sign-in can't be deleted after it.
    deleteUser = async () => {
      throw new AuthentikAdminError("delete user failed", "delete user failed", 502);
    };
    await tess.post("/account/delete", { email: tess.email }, town);
    expect(await notesOf(cook)).toBe("A secret");
  });
});

describe("staff deleting an account for somebody", () => {
  /** What the staff pages use, with the sign-in server above. */
  const staffPages = (emailAccounts = true, game: Pick<GameParts, "accountDeleted"> = {}) =>
    createPlayerManagementService({
      ...game,
      db,
      emailAccounts,
      platformAdminEmails: ["pinned@example.test"],
      authentik: {
        ...signIns,
        listUsers: async () =>
          [...users.values()].map((user) => ({
            ...user,
            uuid: `uuid-${user.pk}`,
            username: `player${user.pk}@example.test`,
            name: "",
            email: `player${user.pk}@example.test`,
            isActive: true,
            isSuperuser: false,
            type: "external",
            dateJoined: "2026-01-01T00:00:00.000Z",
          })),
        listSourceConnections: async () => [],
        listSessions: async () => [],
      } as unknown as AuthentikAdminClient,
    });
  const gm = async () => {
    const row = await somebody().player();
    await db.update(schema.players).set({ isGm: true }).where(eq(schema.players.id, row.id));
    return row.id;
  };
  const ask = async (who: ReturnType<typeof somebody>, playerId: string, change = {}) =>
    staffPages().deleteAccount({
      playerId,
      targetKey: `ak-${who.pk}`,
      reason: "They wrote on Monday",
      confirm: who.email,
      ...change,
    });

  it("takes the same as doing it themselves, and says who did it and why", async () => {
    const [tess, staff] = [somebody(), await gm()];
    const player = await tess.player();
    await tess.character("Tess", "A secret");
    expect((await staffPages().getPlayerDetail(`ak-${tess.pk}`))?.canDeleteAccount).toBe(true);

    expect(await ask(tess, staff, { confirm: ` ${tess.email.toUpperCase()} ` })).toMatchObject({
      ok: true,
    });
    expect(users.has(tess.pk)).toBe(false);
    const row = await db.query.players.findFirst({ where: eq(schema.players.id, player.id) });
    expect(row).toMatchObject({ email: "", displayName: "Deleted player", identityActive: false });
    const [character] = await db.query.characters.findMany({
      where: eq(schema.characters.playerId, player.id),
    });
    expect(character).toMatchObject({ notes: null, status: "retired" });
    const audit = await db.query.playerAdminAudit.findMany({
      where: eq(schema.playerAdminAudit.targetPlayerId, player.id),
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorPlayerId: staff, reason: "They wrote on Monday" });
    await expect(tess.player()).rejects.toThrow("deletion");

    // The empty row can't be deleted a second time.
    const again = await staffPages().getPlayerDetail(`db-${player.id}`);
    expect(again?.canDeleteAccount).toBe(false);
    expect(await ask(tess, staff, { targetKey: `db-${player.id}` })).toMatchObject({
      statusCode: 404,
    });
  });

  it("tells the game too", async () => {
    const [tess, staff] = [somebody(), await gm()];
    const player = await tess.player();
    const told: string[] = [];
    const accountDeleted = async (_tx: unknown, who: { playerId: string }) =>
      void told.push(who.playerId);
    const done = await staffPages(true, { accountDeleted }).deleteAccount({
      playerId: staff,
      targetKey: `ak-${tess.pk}`,
      reason: "They wrote on Monday",
      confirm: tess.email,
    });
    expect(done).toMatchObject({ ok: true });
    expect(told).toEqual([player.id]);
  });

  it("wants a GM, a reason without the address, and the address", async () => {
    const [tess, helper, staff] = [somebody(), somebody(), await gm()];
    await tess.player();
    const helperRow = await helper.player();
    await db
      .update(schema.players)
      .set({ isStaff: true })
      .where(eq(schema.players.id, helperRow.id));
    expect(await ask(tess, helperRow.id)).toMatchObject({ statusCode: 403 });
    expect(await ask(tess, staff, { reason: " " })).toMatchObject({ statusCode: 400 });
    expect(await ask(tess, staff, { reason: `From ${tess.email}` })).toMatchObject({
      message: expect.stringContaining("out of the reason"),
    });
    for (const confirm of ["", "DELETE", helper.email]) {
      expect(await ask(tess, staff, { confirm })).toMatchObject({ statusCode: 400 });
    }
    expect(users.has(tess.pk)).toBe(true);
    expect((await tess.player()).email).toBe(tess.email);
  });

  it("refuses staff, accounts made by hand, somebody banned and somebody with a home", async () => {
    const staff = await gm();
    const [other, byHand, banned, owner] = [somebody(), somebody("users"), somebody(), somebody()];
    const refused = async (who: ReturnType<typeof somebody>, title: string) => {
      expect(await ask(who, staff)).toMatchObject({ statusCode: 409, title });
      expect(users.has(who.pk)).toBe(true);
    };
    const otherRow = await other.player();
    await db.update(schema.players).set({ isGm: true }).where(eq(schema.players.id, otherRow.id));
    await refused(other, "Not a player's account");
    await byHand.player();
    await refused(byHand, "Not a player's account");
    expect((await staffPages().getPlayerDetail(`ak-${byHand.pk}`))?.canDeleteAccount).toBe(false);

    await db.insert(schema.playerBans).values({
      playerId: (await banned.player()).id,
      reason: "Test",
      issuedByPlayerId: staff,
    });
    await refused(banned, "They are banned");
    await db.insert(schema.plotClaims).values({
      roomPath: "maps/test.wam",
      areaId: "00000000-0000-4000-8000-000000000002",
      areaName: "home-2",
      playerId: (await owner.player()).id,
      plotType: "home",
    });
    await refused(owner, "They have a home");
  });

  it("changes nothing when the sign-in can't be deleted", async () => {
    const [tess, staff] = [somebody(), await gm()];
    await tess.player();
    deleteUser = async () => {
      throw new AuthentikAdminError("delete user failed", "delete user failed", 502);
    };
    expect(await ask(tess, staff)).toMatchObject({ statusCode: 503 });
    expect((await tess.player()).email).toBe(tess.email);
  });

  it("isn't there where people don't sign up with an address", async () => {
    const [tess, staff] = [somebody(), await gm()];
    await tess.player();
    const pages = staffPages(false);
    expect((await pages.getPlayerDetail(`ak-${tess.pk}`))?.canDeleteAccount).toBe(false);
    const tried = await pages.deleteAccount({
      playerId: staff,
      targetKey: `ak-${tess.pk}`,
      reason: "Test",
      confirm: tess.email,
    });
    expect(tried).toMatchObject({ statusCode: 409 });
    expect(users.has(tess.pk)).toBe(true);
  });
});

describe("the database it may run on", () => {
  it("is one made from the engine's own tables, or nobody is let in", async () => {
    await db.execute(sql`drop table drizzle.__engine_migrations`);
    const refused = site(undefined);
    try {
      await expect(refused.ready()).rejects.toThrow("its own sign-in");
    } finally {
      await markAsEngine();
      await refused.close();
    }
  });

  it("knows one with a login that may not look at the migrations", async () => {
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local role pg_monitor`);
      await expect(tx.execute(sql`select from drizzle.__engine_migrations`)).rejects.toThrow();
    });
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local role pg_monitor`);
      await assertEngineDatabase(tx as unknown as typeof db);
    });
  });

  it("can't be on in a game that signs people in itself", () => {
    const guild = { name: "guild", open: () => ({ outsideIdentity: guildIdentity }) };
    expect(() => site(undefined, guild)).toThrow("signs people in itself");
  });
});
