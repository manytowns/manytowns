/**
 * The engine's own database: the tables every game needs. A game that adds columns to them, or
 * tables of its own, does it in a package of its own with `widen` (./schema/widen.ts).
 */
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { databaseUrl } from "./env.ts";
import * as schema from "./schema/engine/index.ts";

export * as schema from "./schema/engine/index.ts";
export type { RadioBlock, TownWordSettings } from "./schema/engine/index.ts";
export * from "./operators.ts";
export { databaseUrl, environmentValue } from "./env.ts";
export { acquirePlotClaimWriterLock } from "./plot-claim-writer-lock.ts";
export { startEngineDatabase } from "./start-engine-database.ts";

export type Db = ReturnType<typeof createDb>["db"];

/** Create a pooled Drizzle client. Caller owns the pool lifecycle. */
export function createDb(url: string = databaseUrl()) {
  const pool = new pg.Pool({ connectionString: url });
  const db = drizzle(pool, { schema });
  return { db, pool };
}
