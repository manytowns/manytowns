import { pathToFileURL } from "node:url";
import { createDb, eq, schema, sql, type Db } from "@manytowns/db";

export interface ClearedNpcFailure {
  key: string;
  displayName: string;
  /** The failure being cleared, kept so the deploy log retains the evidence. */
  lastError: string | null;
}

/**
 * Clear every terminally failed cast member so a deploy does not end with a
 * silently empty world.
 *
 * A deploy stops the platform for longer than the supervisor's three-rung
 * restart ladder, so cast members spend their whole budget on an outage they
 * did not cause and go terminal — and nothing retries a terminal runtime
 * (packages/spatial-bot/src/supervisor.ts keeps the terminal set until a row
 * change clears it). The reset written here is the same one the staff
 * "Clear failure and relaunch" button performs.
 *
 * Deliberately scoped to `state = 'failed'`: touching a healthy row would bump
 * `updatedAt`, which the supervisor reads as a configuration revision and
 * answers by restarting a browser that was working fine.
 *
 * Genuinely broken cast members are cleared too and will re-fail on their own
 * within a few minutes, so every cleared key and its error is returned for the
 * caller to log — the deploy record keeps the evidence the reset discards.
 */
export async function clearFailedNpcRuntimes(db: Db): Promise<ClearedNpcFailure[]> {
  return db.transaction(async (tx) => {
    // Read the failures BEFORE clearing them: UPDATE ... RETURNING hands back
    // post-update values, so returning lastError from the write reports the
    // null it just wrote and throws away the evidence this sweep exists to
    // preserve. FOR UPDATE keeps the set stable across the two statements.
    const failing = await tx
      .select({
        key: schema.npcRuntimes.key,
        displayName: schema.npcRuntimes.displayName,
        lastError: schema.npcRuntimes.lastError,
      })
      .from(schema.npcRuntimes)
      .where(eq(schema.npcRuntimes.state, "failed"))
      .for("update");
    if (failing.length === 0) return [];
    await tx
      .update(schema.npcRuntimes)
      .set({ state: "stopped", lastError: null, restartCount: 0, updatedAt: sql`now()` })
      .where(eq(schema.npcRuntimes.state, "failed"));
    return failing;
  });
}

async function main(): Promise<void> {
  const { db, pool } = createDb(process.env.DATABASE_URL);
  try {
    const cleared = await clearFailedNpcRuntimes(db);
    console.log(
      JSON.stringify({
        schemaVersion: "npc-clear-failures@1",
        cleared: cleared.length,
        runtimes: cleared,
      }),
    );
  } finally {
    await pool.end();
  }
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(entrypoint).href) {
  main().catch((error: unknown) => {
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`NPC failure sweep failed (${name}).`);
    process.exitCode = 1;
  });
}
