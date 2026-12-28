/**
 * /api/room/access — fail-closed direct-arrival policy for map-storage rooms.
 * Ordinary players may enter only active public compiler/staff rooms in active
 * public hubs. Recognized module paths keep their signup/assigned-GM/staff gate,
 * while platform staff/global GMs retain an ordinary-path diagnostic bypass.
 */
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, databaseUrl, eq, schema } from "@manytowns/db";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";
import { moduleDoorPath } from "../src/world-registry.ts";
import { seedHostedGame } from "./support/hosted-game.ts";
import { fillTestWorld } from "./support/test-world.ts";

const TEST_DB = "platform_test_room_vis";
const TOKEN = TEST_ADMIN_API_TOKEN;
const PLAY = "http://play.manytowns.localhost";
const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TOKEN,
  PUBLIC_MAP_STORAGE_URL: "http://play.manytowns.localhost/map-storage",
  PLAY_URL: PLAY,
  START_ROOM_URL: "/_/global/example.com/start.tmj",
} as NodeJS.ProcessEnv);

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
  await db.insert(schema.players).values([
    {
      authentikSub: "vis-staff@test",
      email: "vis-staff@test",
      displayName: "Staffer",
      isStaff: true,
    },
    { authentikSub: "vis-player@test", email: "vis-player@test", displayName: "Player" },
    {
      authentikSub: "vis-global-gm@test",
      email: "vis-global-gm@test",
      displayName: "Global GM",
      isGm: true,
    },
  ]);
  app = buildApp({ config, db });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

const access = (userIdentifier: string, playUri: string) =>
  app.inject({
    method: "GET",
    url: `/api/room/access?${new URLSearchParams({ userIdentifier, playUri })}`,
    headers: { authorization: TOKEN },
  });

const STAFF_ROOM = `${PLAY}/~/maps/zoo/lobby.wam`; // seeded visibility='staff', source='compiler'
const PUBLIC_ROOM = `${PLAY}/~/maps/interiors/shelter.wam`; // seeded visibility='public'
const PUBLIC_UNLISTED_GATEHOUSE = `${PLAY}/~/maps/interiors/old-gatehouse.wam`; // canonical public direct target
const UNKNOWN_ROOM = `${PLAY}/~/maps/unknown/nope.wam`; // no registry row
const REGISTRY_DENIED = {
  status: "error",
  type: "unauthorized",
  code: "STAFF_ONLY_ROOM",
  title: "Staff area",
  subtitle: "This room is restricted to staff.",
  details: "This is a staff-only area. Talk to staff if you believe you should have access.",
};

const expectAccessGatePassed = (res: Awaited<ReturnType<typeof access>>) => {
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ status: "error", type: "redirect" });
};

const expectOrdinaryDenied = (res: Awaited<ReturnType<typeof access>>) => {
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual(REGISTRY_DENIED);
};

describe("/api/room/access — fail-closed map-storage access", () => {
  it("rejects a malformed playUri without throwing", async () => {
    const res = await access("vis-player@test", "not a URL");
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "BAD_REQUEST" });
  });

  it("uses the uniform ordinary-room denial for a staff-visibility room", async () => {
    const res = await access("vis-player@test", STAFF_ROOM);
    expectOrdinaryDenied(res);
  });

  it.each(["vis-staff@test", "vis-global-gm@test"])(
    "lets privileged identity %s diagnose restricted and unknown ordinary paths",
    async (identifier) => {
      expectAccessGatePassed(await access(identifier, STAFF_ROOM));
      expectAccessGatePassed(await access(identifier, UNKNOWN_ROOM));
    },
  );

  it("keeps global /_/ URLs outside the registry policy", async () => {
    const res = await access("vis-player@test", `${PLAY}/_/global/maps.example.org/office.tmj`);
    expectAccessGatePassed(res);
  });

  it("denies a nested /~/ marker that cannot be a canonical global room", async () => {
    const res = await access("vis-player@test", `${PLAY}/_/global/x/~/maps/zoo/lobby.wam`);
    expectOrdinaryDenied(res);
  });

  it("allows an active public compiler room in an active public hub", async () => {
    const res = await access("vis-player@test", PUBLIC_ROOM);
    expectAccessGatePassed(res);
  });

  it("allows the canonical unlisted checkpoint interior by direct URL", async () => {
    const [checkpoint] = await db
      .select({
        visibility: schema.rooms.visibility,
        isEntry: schema.rooms.isEntry,
        isListed: schema.rooms.isListed,
        editorVisible: schema.rooms.editorVisible,
        source: schema.rooms.source,
      })
      .from(schema.rooms)
      .where(eq(schema.rooms.path, "maps/interiors/old-gatehouse.wam"));
    expect(checkpoint).toEqual({
      visibility: "public",
      isEntry: false,
      isListed: false,
      editorVisible: true,
      source: "compiler",
    });
    expectAccessGatePassed(await access("vis-player@test", PUBLIC_UNLISTED_GATEHOUSE));
  });

  it("denies an unregistered ordinary path", async () => {
    const res = await access("vis-player@test", UNKNOWN_ROOM);
    expectOrdinaryDenied(res);
  });

  it("allows an unlisted active public staff room by direct URL", async () => {
    const world = (await db.query.worlds.findFirst({
      where: eq(schema.worlds.isDefault, true),
    }))!;
    const hub = (await db.query.hubs.findFirst({
      where: and(eq(schema.hubs.worldId, world.id), eq(schema.hubs.slug, "oldtown")),
    }))!;
    const path = "maps/staff/unlisted public-雪.wam";
    await db.insert(schema.rooms).values({
      worldId: world.id,
      hubId: hub.id,
      path,
      name: "Unlisted Public Staff Room",
      visibility: "public",
      isEntry: false,
      isListed: false,
      source: "staff",
      sortOrder: 0,
    });
    try {
      const res = await access("vis-player@test", `${PLAY}/~/${path}`);
      expectAccessGatePassed(res);
    } finally {
      await db.delete(schema.rooms).where(eq(schema.rooms.path, path));
    }
  });

  it("denies retired rooms and rooms whose default world is retired", async () => {
    const world = (await db.query.worlds.findFirst({
      where: eq(schema.worlds.isDefault, true),
    }))!;
    const path = "maps/interiors/shelter.wam";

    await db.update(schema.rooms).set({ retiredAt: new Date() }).where(eq(schema.rooms.path, path));
    try {
      expectOrdinaryDenied(await access("vis-player@test", `${PLAY}/~/${path}`));
    } finally {
      await db.update(schema.rooms).set({ retiredAt: null }).where(eq(schema.rooms.path, path));
    }

    await db
      .update(schema.worlds)
      .set({ retiredAt: new Date() })
      .where(eq(schema.worlds.id, world.id));
    try {
      expectOrdinaryDenied(await access("vis-player@test", PUBLIC_ROOM));
    } finally {
      await db.update(schema.worlds).set({ retiredAt: null }).where(eq(schema.worlds.id, world.id));
    }
  });

  it("denies public rooms in staff or retired hubs", async () => {
    const world = (await db.query.worlds.findFirst({
      where: eq(schema.worlds.isDefault, true),
    }))!;
    const staffHub = (await db.query.hubs.findFirst({
      where: and(eq(schema.hubs.worldId, world.id), eq(schema.hubs.slug, "builder-gallery")),
    }))!;
    const publicHub = (await db.query.hubs.findFirst({
      where: and(eq(schema.hubs.worldId, world.id), eq(schema.hubs.slug, "oldtown")),
    }))!;
    const staffHubPath = "maps/test/public-in-staff-hub.wam";

    await db.insert(schema.rooms).values({
      worldId: world.id,
      hubId: staffHub.id,
      path: staffHubPath,
      name: "Public Room In Staff Hub",
      visibility: "public",
      source: "compiler",
    });
    try {
      expectOrdinaryDenied(await access("vis-player@test", `${PLAY}/~/${staffHubPath}`));
    } finally {
      await db.delete(schema.rooms).where(eq(schema.rooms.path, staffHubPath));
    }

    await db
      .update(schema.hubs)
      .set({ retiredAt: new Date() })
      .where(eq(schema.hubs.id, publicHub.id));
    try {
      expectOrdinaryDenied(await access("vis-player@test", PUBLIC_ROOM));
    } finally {
      await db.update(schema.hubs).set({ retiredAt: null }).where(eq(schema.hubs.id, publicHub.id));
    }
  });

  it.each([
    ["module", "maps/modules/stale-registry-row.wam"],
    ["claimed", "maps/claimed/unactivated-room.wam"],
  ] as const)("denies an ordinary source='%s' registry row", async (source, path) => {
    const world = (await db.query.worlds.findFirst({
      where: eq(schema.worlds.isDefault, true),
    }))!;
    const hub = (await db.query.hubs.findFirst({
      where: and(eq(schema.hubs.worldId, world.id), eq(schema.hubs.slug, "oldtown")),
    }))!;
    await db.insert(schema.rooms).values({
      worldId: world.id,
      hubId: hub.id,
      path,
      name: "Inactive Authority Room",
      visibility: "public",
      source,
    });
    try {
      expectOrdinaryDenied(await access("vis-player@test", `${PLAY}/~/${path}`));
    } finally {
      await db.delete(schema.rooms).where(eq(schema.rooms.path, path));
    }
  });

  it("denies a public compiler room without a hub", async () => {
    const world = (await db.query.worlds.findFirst({
      where: eq(schema.worlds.isDefault, true),
    }))!;
    const path = "maps/test/hubless-compiler.wam";
    await db.insert(schema.rooms).values({
      worldId: world.id,
      hubId: null,
      path,
      name: "Hubless Compiler Room",
      visibility: "public",
      source: "compiler",
    });
    try {
      expectOrdinaryDenied(await access("vis-player@test", `${PLAY}/~/${path}`));
    } finally {
      await db.delete(schema.rooms).where(eq(schema.rooms.path, path));
    }
  });

  it("preserves the recognized module gate and does not grant its global-GM bypass", async () => {
    const assignedGm = (await db.query.players.findFirst({
      where: eq(schema.players.authentikSub, "vis-player@test"),
    }))!;
    const { game } = await seedHostedGame(db, [
      { name: "Recognized Access Module", startsIn: -5, door: 8, gmPlayerId: assignedGm.id },
    ]);
    const path = moduleDoorPath(8);
    try {
      expectAccessGatePassed(await access("vis-player@test", `${PLAY}/~/${path}`));
      expectAccessGatePassed(await access("vis-staff@test", `${PLAY}/~/${path}`));

      const denied = await access("vis-global-gm@test", `${PLAY}/~/${path}`);
      expect(denied.statusCode).toBe(200);
      expect(denied.json()).toMatchObject({
        status: "error",
        type: "unauthorized",
        code: "MODULE_SIGNUP_REQUIRED",
      });
    } finally {
      await db.delete(schema.events).where(eq(schema.events.id, game.id));
    }
  });
});
