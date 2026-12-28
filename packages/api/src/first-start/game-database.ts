/**
 * A game's own tables, beside the engine's. The game keeps them as SQL files in its `migrations`
 * folder, and its start.sh puts them in place before the server starts, by the database's owner: the
 * server itself signs in with fewer rights, and can't make a table.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createDb, databaseUrl } from "@manytowns/db";

/** Any number: whoever holds it is the only one at this. */
const LOCK_KEY = 0x47414d45;
/** What the server's sign-in may do (packages/db/migrations/engine/0001_guards_and_grants.sql). */
const SERVER = "manytowns_api_runtime";

/** Tables, views and sequences the game made just now and gave the server no rights on itself. */
const WITHOUT_RIGHTS = `
  select format('%I.%I', nspname, relname) as name, relkind as kind
    from pg_class join pg_namespace on pg_namespace.oid = relnamespace
   where nspname = 'public' and relkind in ('r', 'p', 'v', 'm', 'S') and pg_class.oid <> all($1)
     and case when relkind = 'S' then not has_sequence_privilege('${SERVER}', pg_class.oid, 'usage')
              else not has_any_column_privilege('${SERVER}', pg_class.oid, 'select, insert, update')
         end`;
const RIGHTS: Record<string, string> = {
  S: "usage, select on sequence",
  v: "select on table",
  m: "select on table",
};

/**
 * Runs each file that hasn't run here before, in the order of their names: all of them or, when one
 * fails, none. Safe to run again. Gives back the names of those it ran.
 */
export async function startGameDatabase({
  url = databaseUrl(),
  migrations,
}: {
  /** The database as its owner. It has the engine's tables already. Default: DATABASE_URL. */
  url?: string;
  /** The folder. It has to be there, or a server built without it would start with no tables. */
  migrations: string;
}): Promise<string[]> {
  const files = readdirSync(migrations)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => {
      const text = readFileSync(join(migrations, name), "utf8");
      return { name, text, hash: createHash("sha256").update(text).digest("hex") };
    });
  const { pool } = createDb(url);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock($1)", [LOCK_KEY]);
    const { rows: made } = await client.query<{ engine: boolean; other: boolean }>(
      `select to_regclass('drizzle.__engine_migrations') is not null as engine,
              to_regclass('drizzle.__drizzle_migrations') is not null as other`,
    );
    if (!made[0]?.engine) throw new Error("The engine's own tables have to be there first.");
    if (made[0].other) throw new Error("This game's tables were made in another way (Drizzle's).");
    await client.query(
      `create table if not exists drizzle.__game_migrations
         (name text primary key, hash text not null, ran_at timestamptz not null default now())`,
    );
    const { rows: before } = await client.query<{ name: string; hash: string }>(
      "select name, hash from drizzle.__game_migrations",
    );
    const ran = new Map(before.map(({ name, hash }) => [name, hash]));
    for (const { name } of before) {
      if (!files.some((file) => file.name === name))
        throw new Error(`${name} ran here before and is gone. Put it back.`);
    }
    const { rows: known } = await client.query<{ oid: string }>("select oid from pg_class");

    const fresh = files.filter(({ name }) => !ran.has(name));
    for (const { name, hash } of files) {
      if (ran.has(name) && ran.get(name) !== hash)
        throw new Error(`${name} changed after it ran here. Put the change in a file of its own.`);
    }
    for (const { name, text, hash } of fresh) {
      await client.query(text).catch((error: Error) => {
        throw new Error(`${name}: ${error.message}`, { cause: error });
      });
      await client.query("insert into drizzle.__game_migrations (name, hash) values ($1, $2)", [
        name,
        hash,
      ]);
    }
    const { rows: closed } = await client.query<{ name: string; kind: string }>(WITHOUT_RIGHTS, [
      known.map(({ oid }) => oid),
    ]);
    for (const { name, kind } of closed) {
      const rights = RIGHTS[kind] ?? "select, insert, update, delete on table";
      await client.query(`grant ${rights} ${name} to ${SERVER}`);
    }
    await client.query("commit");
    return fresh.map(({ name }) => name);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}
