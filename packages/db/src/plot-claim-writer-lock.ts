import { sql } from "drizzle-orm";
import type { Db } from "./index.ts";

type DbTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

const PLOT_CLAIM_WRITER_LOCK_CLASS_ID = 1146244943;
const PLOT_CLAIM_WRITER_LOCK_OBJECT_ID = 1347174723;

/** Serialize every transaction that writes retained plot-claim history. */
export async function acquirePlotClaimWriterLock(tx: DbTransaction): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(${PLOT_CLAIM_WRITER_LOCK_CLASS_ID}, ${PLOT_CLAIM_WRITER_LOCK_OBJECT_ID})`,
  );
}
