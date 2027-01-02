import { fileURLToPath, pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

/** A dedicated, empty database. Apply the engine schema without seeding a town. */
export async function startCoordinatorDatabase(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    // Same lock as the engine initializer; never race it on one database.
    await client.query("select pg_advisory_lock($1)", [0x454e474e]);
    const { rows } = await client.query<{ started: boolean; tables: number }>(
      `select to_regclass('drizzle.__coordinator_migrations') is not null as started,
         (select count(*)::int from pg_catalog.pg_tables where schemaname = 'public') as tables`,
    );
    if (!rows[0]?.started && rows[0]?.tables !== 0) {
      throw new Error("The coordinator needs its own empty database; this one already has tables.");
    }
    await migrate(drizzle(client), {
      migrationsFolder: fileURLToPath(new URL("../../../db/migrations/engine", import.meta.url)),
      migrationsTable: "__coordinator_migrations",
    });
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  await startCoordinatorDatabase(process.env.DATABASE_URL);
  process.stdout.write("The coordinator schema is ready. No town was created.\n");
}
