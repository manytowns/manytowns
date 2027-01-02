import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { schema } from "@manytowns/db";
import { afterAll, beforeAll, expect, it } from "vitest";
import { NO_GAME } from "../src/game/game.ts";
import { TEST_PROXY_ASSERTION_HEADERS } from "./internal-secret-fixture.ts";
import { app, config, db, startApiHarness, stopApiHarness } from "./support/api-harness.ts";

beforeAll(() =>
  startApiHarness(NO_GAME, async (pool) => {
    const engine = drizzle(pool, { schema });
    await migrate(engine, {
      migrationsFolder: fileURLToPath(new URL("../../db/migrations/engine", import.meta.url)),
    });
    return engine;
  }),
);
afterAll(stopApiHarness);

const staff = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "engine-staff",
  "x-authentik-email": "platform-admin@example.com",
  "x-authentik-username": "staff",
};

it("starts on engine migrations alone without seeding a world, room, plan or NPC", async () => {
  for (const table of [
    schema.worlds,
    schema.rooms,
    schema.mapPlans,
    schema.npcRuntimes,
    schema.npcScenarios,
  ]) {
    expect(await db.select().from(table)).toEqual([]);
  }
  const page = await app.inject({ url: "/manager/maps", headers: staff });
  expect(page.statusCode).toBe(200);
  expect(page.body).toContain('name="base" value="empty" checked');
  expect(page.body).not.toContain('name="start"');
});

it("creates empty ground without requiring or inventing a town", async () => {
  const started = await app.inject({
    method: "POST",
    url: "/manager/maps",
    headers: { ...staff, origin: config.appExternalUrl },
    payload: { name: "Field", base: "empty", width: "30", height: "20" },
  });
  expect(started.statusCode, started.body).toBe(302);
  const [saved] = await db.select().from(schema.mapPlans);
  expect(saved).toMatchObject({ slug: "field", name: "Field", builtVersion: null });
  expect(saved?.plan).toMatchObject({ width: 30, height: 20, areas: [], rooms: [], buildings: [] });
  expect(await db.select().from(schema.worlds)).toEqual([]);
  expect(await db.select().from(schema.rooms)).toEqual([]);
});
