/**
 * GET /chat/travel.json — the panel Travel tab's data source. Room-token/forward-auth
 * gated via chatPlayer; staffView derived ONLY from the verified identity, never a
 * query param (the leak trap the frozen same-world sibling falls into).
 */
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { signRoomToken } from "../src/room-token.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_PROXY_ASSERTION_HEADERS,
  TEST_REQUIRED_SECRETS,
} from "./internal-secret-fixture.ts";
import { seedHostedGame } from "./support/hosted-game.ts";
import { fillTestWorld } from "./support/test-world.ts";

const TEST_DB = "platform_test_travel_route";
const STAFF_EMAIL = "staff@travel.test";
const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  PLAY_URL: "http://play.manytowns.localhost",
  PUBLIC_MAP_STORAGE_URL: "http://play.manytowns.localhost/map-storage",
  PLATFORM_ADMIN_EMAILS: STAFF_EMAIL,
} as NodeJS.ProcessEnv);

const staffHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "staff-sub",
  "x-authentik-email": STAFF_EMAIL,
  "x-authentik-username": "staffy",
};
const playerHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "player-sub",
  "x-authentik-email": "nobody@travel.test",
  "x-authentik-username": "nobody",
};

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  const adminUrl = databaseUrl();
  adminPool = new pg.Pool({ connectionString: adminUrl });
  await adminPool.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool.query(`CREATE DATABASE ${TEST_DB}`);
  const testUrl = new URL(adminUrl);
  testUrl.pathname = `/${TEST_DB}`;
  pool = new pg.Pool({ connectionString: testUrl.toString() });
  db = drizzle(pool, { schema });
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../db/migrations/engine", import.meta.url)),
  });
  await fillTestWorld(db);
  app = buildApp({ config, db });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

const get = (headers: Record<string, string>, query = "") =>
  app.inject({ method: "GET", url: `/chat/travel.json${query}`, headers });

describe("GET /chat/travel.json", () => {
  it("401s an anonymous request", async () => {
    const res = await get({});
    expect(res.statusCode).toBe(401);
  });

  it("gives a player only the public hubs, no room enumeration", async () => {
    const res = await get(playerHeaders);
    expect(res.statusCode).toBe(200);
    const tree = res.json();
    expect(tree.staffView).toBe(false);
    expect(tree.personalModules).toBe(true);
    expect(tree.hubs.map((h: { slug: string }) => h.slug)).toEqual([
      "oldtown",
      "module-staging",
      "audio-yard",
    ]);
    expect(tree.modules).toEqual([]);
  });

  it("gives staff the full tree including staff hubs", async () => {
    const res = await get(staffHeaders);
    expect(res.statusCode).toBe(200);
    const tree = res.json();
    expect(tree.staffView).toBe(true);
    expect(tree.personalModules).toBe(false);
    const slugs = tree.hubs.map((h: { slug: string }) => h.slug);
    expect(slugs).toContain("builder-gallery");
    expect(slugs).toContain("pipeline-lab");
  });

  it("never derives staffView from query params (no bypass)", async () => {
    // A player who forges the leak-trap params of the sibling switcher stays a player.
    const res = await get(playerHeaders, "?tags=admin&bypassTagFilter=true");
    const tree = res.json();
    expect(tree.staffView).toBe(false);
    expect(tree.hubs.map((h: { slug: string }) => h.slug)).not.toContain("builder-gallery");
  });

  it("threads the verified room-token player into module discovery", async () => {
    // Provision through the trusted forward-auth path, then prove the cookie-free
    // room token resolves that exact player's signup rather than a request value.
    await get(playerHeaders);
    const player = (await db.query.players.findFirst({
      where: eq(schema.players.email, "nobody@travel.test"),
    }))!;
    const [character] = await db
      .insert(schema.characters)
      .values({ playerId: player.id, name: "Token Traveller" })
      .returning();
    const { game, moduleId } = await seedHostedGame(db, [
      {
        name: "Token Gate",
        description: "Only the verified token holder sees this.",
        startsIn: 5,
        door: 1,
      },
    ]);
    await db.insert(schema.moduleSignups).values({
      moduleId: moduleId("Token Gate"),
      characterId: character!.id,
      status: "attended",
    });

    try {
      const token = signRoomToken(
        player.authentikSub,
        config.roomTokenSecret,
        Date.now(),
        undefined,
        { sessionVersion: player.roomTokenVersion },
      );
      const res = await get({ "x-room-token": token });
      expect(res.statusCode).toBe(200);
      expect(res.json().personalModules).toBe(true);
      expect(res.json().modules).toEqual([
        expect.objectContaining({
          name: "Token Gate",
          description: "Only the verified token holder sees this.",
          roomUrl: "/~/maps/modules/door-1.wam",
        }),
      ]);
    } finally {
      await db.delete(schema.events).where(eq(schema.events.id, game.id));
      await db.delete(schema.characters).where(eq(schema.characters.id, character!.id));
    }
  });

  it("gives a global GM only assigned modules while preserving ordinary diagnostics", async () => {
    const [gm] = await db
      .insert(schema.players)
      .values({
        authentikSub: `travel-global-gm-${crypto.randomUUID()}`,
        email: `travel-global-gm-${crypto.randomUUID()}@example.com`,
        displayName: "Global Travel GM",
        isGm: true,
      })
      .returning();
    const { game } = await seedHostedGame(db, [
      { name: "Assigned Global GM Gate", startsIn: 5, door: 1, gmPlayerId: gm!.id },
      { name: "Unassigned Global GM Gate", startsIn: 5, door: 2 },
    ]);

    try {
      const token = signRoomToken(gm!.authentikSub, config.roomTokenSecret, Date.now(), undefined, {
        sessionVersion: gm!.roomTokenVersion,
      });
      const res = await get({ "x-room-token": token });
      expect(res.statusCode).toBe(200);
      const tree = res.json();
      expect(tree.staffView).toBe(true);
      expect(tree.personalModules).toBe(true);
      expect(tree.hubs.map((hub: { slug: string }) => hub.slug)).toContain("builder-gallery");
      expect(tree.modules.map((mod: { name: string }) => mod.name)).toEqual([
        "Assigned Global GM Gate",
      ]);
    } finally {
      await db.delete(schema.events).where(eq(schema.events.id, game.id));
      await db.delete(schema.players).where(eq(schema.players.id, gm!.id));
    }
  });
});

describe("cross-context chat POST", () => {
  it("accepts a valid room token without browser Origin or Referer headers", async () => {
    // This is not a test of the endpoint it calls. It pins a property of the chat scope:
    // the panel is a third-party iframe, so its POSTs carry no browser Origin/Referer and
    // no session cookie, and the room token alone must authenticate them. Re-point it if
    // this route ever retires; do not remove it.
    const token = signRoomToken(
      "room-token-chat@example.com",
      config.roomTokenSecret,
      Date.now(),
      undefined,
      { roomId: "maps/demo/mainstreet.wam" },
    );
    const response = await app.inject({
      method: "POST",
      url: "/chat/conduct/report",
      headers: {
        "content-type": "application/json",
        "x-room-token": token,
      },
      payload: {
        target: "Nobody Present",
        body: "Test-only report",
      },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "unknown_target" });
  });
});
