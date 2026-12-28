import { fileURLToPath, pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { databaseUrl } from "./env.ts";
import { worlds } from "./schema/engine/worlds.ts";

const MIGRATIONS_FOLDER = fileURLToPath(new URL("../migrations/engine", import.meta.url));
/** Kept apart from `__drizzle_migrations`, which a game's own migrations use. */
const MIGRATIONS_TABLE = "__engine_migrations";
const START_LOCK_KEY = 0x454e474e;

/**
 * Make or update a database that has only the engine's tables, with one empty world in it.
 * Safe to run again. It refuses a database that was not started this way, so it can never
 * touch a game's own.
 */
export async function startEngineDatabase({
  url = databaseUrl(),
  worldSlug = "main",
  worldName = "Manytowns",
}: { url?: string; worldSlug?: string; worldName?: string } = {}): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [START_LOCK_KEY]);
    const { rows } = await client.query<{ started: boolean; tables: number }>(
      `select to_regclass('drizzle.${MIGRATIONS_TABLE}') is not null as started,
              (select count(*)::int from pg_catalog.pg_tables where schemaname = 'public') as tables`,
    );
    if (!rows[0]?.started && rows[0]?.tables !== 0) {
      throw new Error(
        "This database already has tables that the engine did not make. Start with an empty one.",
      );
    }
    const db = drizzle(client);
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER, migrationsTable: MIGRATIONS_TABLE });
    const existing = await db.select({ id: worlds.id }).from(worlds).limit(1);
    if (existing.length === 0) {
      await db.insert(worlds).values({ slug: worldSlug, name: worldName, isDefault: true });
    }
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startEngineDatabase({
    worldSlug: process.env.WORLD_SLUG,
    worldName: process.env.WORLD_NAME,
  });
  process.stdout.write("The database has the engine's tables and one empty world.\n");
}
