/**
 * worldTreeForPlayer — the player travel-picker tree over a throwaway seeded DB.
 * Asserts the hub-first, fail-closed model: players see only public hubs and their
 * ENTRY rooms (multi-gate), never non-entry/staff rooms; staff get the full tree
 * including zero-entry hubs and hubless module antechambers.
 */
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, eq, inArray, schema } from "@manytowns/db";
import { loadConfig } from "../src/config.ts";
import { worldTreeForPlayer } from "../src/registry/travel-tree.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";
import { seedHostedGame } from "./support/hosted-game.ts";
import { fillTestWorld } from "./support/test-world.ts";

const TEST_DB = "platform_test_travel_tree";
const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  PLAY_URL: "http://play.manytowns.localhost",
  PUBLIC_MAP_STORAGE_URL: "http://play.manytowns.localhost/map-storage",
} as NodeJS.ProcessEnv);

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;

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
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("worldTreeForPlayer — player view (hub-first, fail-closed)", () => {
  it("shows only public hubs, one entry each, and never enumerates rooms", async () => {
    const tree = await worldTreeForPlayer(db, { staffView: false, isStaff: false, config });
    expect(tree.world).toBe("Test / Dev");
    expect(tree.staffView).toBe(false);
    expect(tree.hubs.map((h) => h.slug)).toEqual(["oldtown", "module-staging", "audio-yard"]);
    for (const h of tree.hubs) expect(h.rooms).toEqual([]); // players get entries only
    expect(tree.modules).toEqual([]);
    const oldtown = tree.hubs.find((h) => h.slug === "oldtown")!;
    expect(oldtown.description).toBe("The Oldtown hub and primary social space.");
    expect(oldtown.entries.map((r) => r.name)).toEqual(["Main Street"]);
    expect(oldtown.entries[0]!.roomUrl).toBe("/~/maps/demo/mainstreet.wam");
    expect(oldtown.entries[0]!.description).toBe("Oldtown's main drag and primary entry.");
  });

  it("hides non-entry public rooms — a forgotten flag hides, never exposes", async () => {
    const tree = await worldTreeForPlayer(db, { staffView: false, isStaff: false, config });
    const shown = tree.hubs.flatMap((h) => h.entries.map((r) => r.name));
    expect(shown).not.toContain("Shelter"); // isEntry=false
    expect(shown).not.toContain("Crossroads"); // isEntry=false
    expect(shown).not.toContain("Old Gatehouse"); // public but unlisted/non-entry
  });

  it("supports multiple entry points per hub (multi-gate)", async () => {
    await db
      .update(schema.rooms)
      .set({ isEntry: true })
      .where(eq(schema.rooms.path, "maps/demo/crossroads.wam"));
    try {
      const tree = await worldTreeForPlayer(db, { staffView: false, isStaff: false, config });
      const oldtown = tree.hubs.find((h) => h.slug === "oldtown")!;
      expect(oldtown.entries.map((r) => r.name)).toEqual(["Main Street", "Crossroads"]);
    } finally {
      await db
        .update(schema.rooms)
        .set({ isEntry: false })
        .where(eq(schema.rooms.path, "maps/demo/crossroads.wam"));
    }
  });

  it("marks the current room from a /~/ room url", async () => {
    const tree = await worldTreeForPlayer(db, {
      staffView: false,
      isStaff: false,
      currentRoomUrl: "/~/maps/demo/mainstreet.wam",
      config,
    });
    expect(tree.currentPath).toBe("maps/demo/mainstreet.wam");
    const main = tree.hubs
      .find((h) => h.slug === "oldtown")!
      .entries.find((r) => r.name === "Main Street")!;
    expect(main.isCurrent).toBe(true);
  });

  it("lists exactly the open rooms of signed-up, attended, and assigned-GM modules", async () => {
    const [player] = await db
      .insert(schema.players)
      .values({
        authentikSub: `travel-player-${crypto.randomUUID()}`,
        email: `travel-player-${crypto.randomUUID()}@example.com`,
        displayName: "Travel Player",
      })
      .returning();
    const [character] = await db
      .insert(schema.characters)
      .values({ playerId: player!.id, name: "Gate Runner" })
      .returning();
    const { game, moduleId } = await seedHostedGame(db, [
      { name: "Signed Gate", description: "A signed-up destination.", startsIn: -5, door: 1 },
      { name: "Attended Gate", description: "An attended destination.", startsIn: 5, door: 2 },
      { name: "Waitlisted Gate", startsIn: 5, door: 3 },
      { name: "Withdrawn Gate", startsIn: 5, door: 4 },
      {
        name: "Assigned GM Gate",
        description: "A destination assigned to this GM.",
        startsIn: 5,
        door: 5,
        gmPlayerId: player!.id,
      },
      { name: "Other Gate", startsIn: 5, door: 6 },
      { name: "Later Gate", startsIn: 60, door: 7, doorPinned: true, gmPlayerId: player!.id },
      { name: "Untimed Gate", gmPlayerId: player!.id },
    ]);
    const signups = await db
      .insert(schema.moduleSignups)
      .values([
        {
          moduleId: moduleId("Signed Gate"),
          characterId: character!.id,
          status: "signed_up",
        },
        {
          moduleId: moduleId("Attended Gate"),
          characterId: character!.id,
          status: "attended",
        },
        {
          moduleId: moduleId("Waitlisted Gate"),
          characterId: character!.id,
          status: "waitlisted",
        },
        {
          moduleId: moduleId("Withdrawn Gate"),
          characterId: character!.id,
          status: "withdrawn",
        },
      ])
      .returning();
    const world = (await db.query.worlds.findFirst({
      where: eq(schema.worlds.isDefault, true),
    }))!;
    const oldtown = (await db.query.hubs.findFirst({
      where: eq(schema.hubs.slug, "oldtown"),
    }))!;
    const filteredHubPaths = [
      "maps/modules/door-1.wam",
      "maps/claimed/player-camp.wam",
      "maps/modules/stale-registry-row.wam",
    ];
    await db.insert(schema.rooms).values([
      {
        worldId: world.id,
        hubId: oldtown.id,
        moduleId: moduleId("Signed Gate"),
        path: filteredHubPaths[0]!,
        name: "Signed Gate Duplicate",
        visibility: "public",
        isEntry: true,
        isListed: true,
        source: "module",
      },
      {
        worldId: world.id,
        hubId: oldtown.id,
        path: filteredHubPaths[1]!,
        name: "Claimed Player Camp",
        visibility: "public",
        isEntry: true,
        isListed: true,
        source: "claimed",
      },
      {
        worldId: world.id,
        hubId: oldtown.id,
        path: filteredHubPaths[2]!,
        name: "Stale Module Registry Row",
        visibility: "public",
        isEntry: true,
        isListed: true,
        source: "module",
      },
    ]);

    try {
      const tree = await worldTreeForPlayer(db, {
        staffView: false,
        isStaff: false,
        playerId: player!.id,
        config,
      });
      expect(tree.personalModules).toBe(true);
      expect(tree.modules.map((mod) => mod.name)).toEqual([
        "Assigned GM Gate",
        "Attended Gate",
        "Signed Gate",
      ]);
      expect(tree.modules.map((mod) => mod.description)).toEqual([
        "A destination assigned to this GM.",
        "An attended destination.",
        "A signed-up destination.",
      ]);
      expect(tree.modules.every((mod) => mod.source === "module")).toBe(true);
      const ordinaryHubPaths = tree.hubs.flatMap((hub) =>
        [...hub.entries, ...hub.rooms].map((room) => room.path),
      );
      for (const path of filteredHubPaths) expect(ordinaryHubPaths).not.toContain(path);

      const globalGm = await worldTreeForPlayer(db, {
        staffView: true,
        isStaff: false,
        playerId: player!.id,
        config,
      });
      expect(globalGm.personalModules).toBe(true);
      expect(globalGm.hubs.map((hub) => hub.slug)).toContain("builder-gallery");
      expect(globalGm.modules.map((mod) => mod.name)).toEqual([
        "Assigned GM Gate",
        "Attended Gate",
        "Signed Gate",
      ]);
      expect(globalGm.modules.map((mod) => mod.name)).not.toContain("Other Gate");
      const globalGmOldtown = globalGm.hubs.find((hub) => hub.slug === "oldtown")!;
      expect(globalGmOldtown.rooms.map((room) => room.path)).not.toContain(
        "maps/modules/door-1.wam",
      );
      expect(globalGmOldtown.rooms.map((room) => room.path)).toEqual(
        expect.arrayContaining(filteredHubPaths.slice(1)),
      );

      const signedSignup = signups.find((signup) => signup.moduleId === moduleId("Signed Gate"))!;
      await db
        .update(schema.moduleSignups)
        .set({ status: "withdrawn" })
        .where(eq(schema.moduleSignups.id, signedSignup.id));
      const revoked = await worldTreeForPlayer(db, {
        staffView: false,
        isStaff: false,
        playerId: player!.id,
        config,
      });
      expect(revoked.modules.map((mod) => mod.name)).not.toContain("Signed Gate");
      expect(
        revoked.hubs.flatMap((hub) => [...hub.entries, ...hub.rooms]).map((room) => room.path),
      ).not.toContain("maps/modules/door-1.wam");

      const missingIdentity = await worldTreeForPlayer(db, {
        staffView: false,
        isStaff: false,
        config,
      });
      expect(missingIdentity.modules).toEqual([]);
    } finally {
      await db.delete(schema.rooms).where(inArray(schema.rooms.path, filteredHubPaths));
      await db.delete(schema.events).where(eq(schema.events.id, game.id));
      await db.delete(schema.characters).where(eq(schema.characters.id, character!.id));
      await db.delete(schema.players).where(eq(schema.players.id, player!.id));
    }
  });
});

describe("worldTreeForPlayer — staff view (full tree)", () => {
  it("adds staff hubs and enumerates every room", async () => {
    const tree = await worldTreeForPlayer(db, { staffView: true, isStaff: true, config });
    expect(tree.staffView).toBe(true);
    expect(tree.personalModules).toBe(false);
    const slugs = tree.hubs.map((h) => h.slug);
    expect(slugs).toContain("builder-gallery");
    expect(slugs).toContain("pipeline-lab");
    const gallery = tree.hubs.find((h) => h.slug === "builder-gallery")!;
    expect(gallery.visibility).toBe("staff");
    expect(gallery.rooms).toHaveLength(8); // The Zoo + 7 halls
    expect(gallery.entries.map((r) => r.name)).toEqual(["The Zoo"]);
    const oldtown = tree.hubs.find((h) => h.slug === "oldtown")!;
    expect(oldtown.rooms.map((room) => room.name)).toEqual([
      "Main Street",
      "Tenement Hall",
      "Shelter",
      "Crossroads",
      "Old Gatehouse",
    ]);
    expect(oldtown.entries.map((room) => room.name)).toEqual(["Main Street"]);
  });

  it("renders a zero-entry hub honestly (pipeline-lab has no isEntry room)", async () => {
    const tree = await worldTreeForPlayer(db, { staffView: true, isStaff: true, config });
    const lab = tree.hubs.find((h) => h.slug === "pipeline-lab")!;
    expect(lab.entries).toEqual([]);
    expect(lab.rooms.map((r) => r.name)).toEqual(["Build Sandbox", "Generator Test Room"]);
  });

  it("surfaces hubless module antechambers to staff only", async () => {
    const world = (await db.query.worlds.findFirst({
      where: eq(schema.worlds.isDefault, true),
    }))!;
    const { game } = await seedHostedGame(db, [
      { name: "Unmaterialized Staff Module", startsIn: 5, door: 1 },
    ]);
    await db.insert(schema.rooms).values({
      worldId: world.id,
      hubId: null,
      path: "maps/modules/test-ante.wam",
      name: "Test Antechamber",
      visibility: "staff",
      isEntry: false,
      isListed: false,
      source: "module",
      sortOrder: 5,
    });
    try {
      const staff = await worldTreeForPlayer(db, { staffView: true, isStaff: true, config });
      expect(staff.modules.map((r) => r.name)).toContain("Test Antechamber");
      expect(staff.modules.map((r) => r.name)).not.toContain("Unmaterialized Staff Module");
      const globalGm = await worldTreeForPlayer(db, {
        staffView: true,
        isStaff: false,
        playerId: crypto.randomUUID(),
        config,
      });
      expect(globalGm.personalModules).toBe(true);
      expect(globalGm.modules.map((r) => r.name)).not.toContain("Test Antechamber");
      expect(globalGm.modules.map((r) => r.name)).not.toContain("Unmaterialized Staff Module");
      const player = await worldTreeForPlayer(db, {
        staffView: false,
        isStaff: false,
        config,
      });
      expect(player.modules).toEqual([]);
    } finally {
      await db.delete(schema.rooms).where(eq(schema.rooms.path, "maps/modules/test-ante.wam"));
      await db.delete(schema.events).where(eq(schema.events.id, game.id));
    }
  });
});
