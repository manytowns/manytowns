/**
 * The deploy-time failure sweep: it must return every terminally failed cast
 * member to duty and touch nothing else. The "nothing else" half is the load-
 * bearing one — an updatedAt bump on a healthy row reads as a configuration
 * revision and restarts a browser that was working.
 */
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, databaseUrl, schema } from "@manytowns/db";
import { clearFailedNpcRuntimes } from "../src/npc-clear-failures-cli.ts";

const TEST_DB = "platform_test_npc_sweep";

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
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

async function seed() {
  const [npcPlayer] = await db
    .insert(schema.players)
    .values({
      authentikSub: "npc-sweep-sub",
      email: "npc-sweep@example.test",
      displayName: "Sweep NPC account",
      isNpc: true,
    })
    .returning();
  const [character] = await db
    .insert(schema.characters)
    .values({ playerId: npcPlayer!.id, name: "Sweep character" })
    .returning();
  await db.insert(schema.npcRuntimes).values([
    {
      key: "sweep-failed",
      displayName: "Failed cast member",
      playerId: npcPlayer!.id,
      characterId: character!.id,
      roomPath: "/~/maps/millbrook.wam",
      scenarioKey: "wick-gate",
      enabled: true,
      state: "failed",
      lastError: "NPC movement driver did not appear within 30000ms.",
      restartCount: 3,
    },
    {
      key: "sweep-running",
      displayName: "Healthy cast member",
      playerId: npcPlayer!.id,
      characterId: character!.id,
      roomPath: "/~/maps/millbrook.wam",
      scenarioKey: "wick-gate",
      enabled: true,
      state: "running",
      restartCount: 1,
    },
    {
      key: "sweep-stopped",
      displayName: "Off-duty cast member",
      playerId: npcPlayer!.id,
      characterId: character!.id,
      roomPath: "/~/maps/millbrook.wam",
      scenarioKey: "wick-gate",
      enabled: false,
      state: "stopped",
    },
  ]);
}

describe("clearFailedNpcRuntimes", () => {
  beforeAll(seed);

  it("should return the failed runtime to duty and report what it cleared", async () => {
    const before = await db
      .select({ key: schema.npcRuntimes.key, updatedAt: schema.npcRuntimes.updatedAt })
      .from(schema.npcRuntimes)
      .orderBy(asc(schema.npcRuntimes.key));
    const untouchedBefore = new Map(before.map((row) => [row.key, row.updatedAt.valueOf()]));

    const cleared = await clearFailedNpcRuntimes(db);

    expect(cleared).toEqual([
      {
        key: "sweep-failed",
        displayName: "Failed cast member",
        // The error the reset discards is handed back so the deploy log keeps it.
        lastError: "NPC movement driver did not appear within 30000ms.",
      },
    ]);

    const rows = await db
      .select({
        key: schema.npcRuntimes.key,
        state: schema.npcRuntimes.state,
        lastError: schema.npcRuntimes.lastError,
        restartCount: schema.npcRuntimes.restartCount,
        enabled: schema.npcRuntimes.enabled,
        updatedAt: schema.npcRuntimes.updatedAt,
      })
      .from(schema.npcRuntimes)
      .orderBy(asc(schema.npcRuntimes.key));
    const swept = rows.find((row) => row.key === "sweep-failed")!;
    expect(swept.state).toBe("stopped");
    expect(swept.lastError).toBeNull();
    expect(swept.restartCount).toBe(0);
    // Duty is untouched: the sweep restores the budget, it does not decide who stands.
    expect(swept.enabled).toBe(true);
    expect(swept.updatedAt.valueOf()).toBeGreaterThan(untouchedBefore.get("sweep-failed")!);

    for (const key of ["sweep-running", "sweep-stopped"]) {
      const row = rows.find((candidate) => candidate.key === key)!;
      expect(row.updatedAt.valueOf()).toBe(untouchedBefore.get(key));
    }
    expect(rows.find((row) => row.key === "sweep-running")!.restartCount).toBe(1);
  });

  it("should be a no-op when nothing is failed", async () => {
    expect(await clearFailedNpcRuntimes(db)).toEqual([]);
  });
});
