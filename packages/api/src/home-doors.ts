/** What a claimed home or shop does to the door it has (homes.ts makes the claims). */
import { eq, inArray, schema, type Db } from "@manytowns/db";
import type { PlotTypeV1 } from "@manytowns/wa-maps/src/plot-classification-contract.ts";

type Writer = Pick<Db, "select" | "update" | "delete">;

export const emptyName = (kind: PlotTypeV1) => `Empty ${kind === "market" ? "stall" : kind}`;

/** The map names the doorway of a place after it, so the two find each other. */
export const doorAreaOf = (areaName: string) => `${areaName}-door`;

/** Whether the owner has shut their door to everybody else, keys or not. */
export async function isOwnerOnly(db: Db, doorId: string): Promise<boolean> {
  const home = await db.query.homes.findFirst({
    columns: { letsIn: true },
    where: eq(schema.homes.doorId, doorId),
  });
  return home?.letsIn === "owner";
}

/** These claims are over: their doors stand open to anybody again, and nobody's key fits. */
export async function closeHomes(tx: Writer, claimIds: string[]): Promise<void> {
  const ended = await tx
    .select({ door: schema.homes.doorId, kind: schema.plotClaims.plotType })
    .from(schema.homes)
    .innerJoin(schema.plotClaims, eq(schema.plotClaims.id, schema.homes.claimId))
    .where(inArray(schema.homes.claimId, claimIds));
  for (const { door, kind } of ended) {
    if (!door) continue;
    await tx.delete(schema.doorPeople).where(eq(schema.doorPeople.doorId, door));
    await tx
      .update(schema.doors)
      .set({ name: emptyName(kind), unlocked: true })
      .where(eq(schema.doors.id, door));
  }
  await tx.delete(schema.homes).where(inArray(schema.homes.claimId, claimIds));
}
