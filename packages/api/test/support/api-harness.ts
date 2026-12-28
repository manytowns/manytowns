import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { databaseUrl, schema } from "@manytowns/db";
import { buildApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import type { Game } from "../../src/game/game.ts";
import { createPlotClaimLifecycleService } from "../../src/plot-claim-lifecycle.ts";
import { testTown } from "./test-town.ts";
import { fillTestWorld } from "./test-world.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_AVATAR_INTERNAL_TOKEN,
  TEST_REQUIRED_SECRETS,
} from "../internal-secret-fixture.ts";

const TEST_DB = "platform_test_api";

export const TOKEN = TEST_ADMIN_API_TOKEN;
export const AVATAR_TOKEN = TEST_AVATAR_INTERNAL_TOKEN;
export const PLAY = "http://play.manytowns.localhost";

export const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TOKEN,
  PUBLIC_MAP_STORAGE_URL: `${PLAY}/map-storage`,
  PLAY_URL: PLAY,
  START_ROOM_URL: "/_/global/example.com/start.tmj",
  PLATFORM_ADMIN_EMAILS: "platform-admin@example.com, mt-oidc-bootstrap@example.com",
} as NodeJS.ProcessEnv);

let adminPool: pg.Pool;
let pool: pg.Pool;
export let db: ReturnType<typeof drizzle<typeof schema>>;
export let app: ReturnType<typeof buildApp>;

/** The engine's tables, with the world the engine's tests start from. */
async function engineTables(empty: pg.Pool) {
  const filled = drizzle(empty, { schema });
  await migrate(filled, {
    migrationsFolder: fileURLToPath(new URL("../../../db/migrations/engine", import.meta.url)),
  });
  await fillTestWorld(filled);
  return filled;
}

/**
 * A server with the engine's test town, unless a game is given. A game with tables of its own fills
 * the empty database itself.
 */
export async function startApiHarness(game: Game = testTown, fill = engineTables) {
  const adminUrl = databaseUrl();
  adminPool = new pg.Pool({ connectionString: adminUrl });
  await adminPool.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool.query(`CREATE DATABASE ${TEST_DB}`);

  const testUrl = new URL(adminUrl);
  testUrl.pathname = `/${TEST_DB}`;
  pool = new pg.Pool({ connectionString: testUrl.toString() });
  db = await fill(pool);
  const plotClaims = createPlotClaimLifecycleService(db, config);
  app = buildApp({
    config,
    db,
    game,
    plotClaims: {
      ...plotClaims,
      // The shared API contract harness has no map-storage process. Its game ban
      // shape cases use a no-claim finalizer; authoritative WAM release and the
      // production preparer are covered by the dedicated lifecycle cases.
      prepareWorldBanRelease: async () => async (_tx, input) => ({
        released: [],
        releasedAt: input.now ?? new Date(),
        furniturePolicy: "preserve",
      }),
    },
  });
  await app.ready();
}

export async function stopApiHarness() {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
}
