/** What a claimed home or shop does to the door it has (homes.ts makes the claims). */
import { and, eq, inArray, isNull, not, schema, type Db } from "@manytowns/db";
import type { PlotTypeV1 } from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import { isOwnDoor } from "./visitors/copies.ts";

type Writer = Pick<Db, "select" | "insert" | "update" | "delete">;
type HomeLetsIn = schema.HomeLetsIn;

export const emptyName = (kind: PlotTypeV1) => `Empty ${kind === "market" ? "stall" : kind}`;

/** The map names the doorway of a place after it, so the two find each other. */
export const doorAreaOf = (areaName: string) => `${areaName}-door`;

/**
 * The door that is a place's own: the one in its doorway, or for the only place in a room, the
 * only door that leads to that room. A way in that staff keep for people of their choosing is
 * theirs, so nobody takes it over by claiming what is behind it.
 */
export async function findHomeDoor(
  tx: Pick<Db, "select">,
  place: { roomPath: string; areaName: string; isAlone: boolean },
): Promise<string | null> {
  const { doors, doorPeople, doorSecrets } = schema;
  const [inside] = await tx
    .select({ id: doors.id })
    .from(doors)
    .where(
      and(
        eq(doors.roomPath, place.roomPath),
        eq(doors.areaName, doorAreaOf(place.areaName)),
        isNull(doors.targetPath),
      ),
    );
  if (inside || !place.isAlone) return inside?.id ?? null;
  const ways = await tx
    .select({ door: doors, secret: doorSecrets.doorId })
    .from(doors)
    .leftJoin(doorSecrets, eq(doorSecrets.doorId, doors.id))
    .where(and(eq(doors.targetPath, place.roomPath), isOwnDoor))
    .limit(2);
  const [way] = ways;
  if (!way || ways.length > 1 || way.secret || way.door.opensFor.length > 0) return null;
  if (way.door.unlocked) return way.door.id;
  const [known] = await tx
    .select({ id: doorPeople.doorId })
    .from(doorPeople)
    .where(eq(doorPeople.doorId, way.door.id))
    .limit(1);
  return known ? null : way.door.id;
}

/** This door is one character's now, and nobody else has a key to it. */
export async function giveHomeDoor(
  tx: Writer,
  doorId: string,
  home: { characterId: string; name: string; letsIn: HomeLetsIn },
  byPlayerId: string,
): Promise<void> {
  const { doors, doorPeople } = schema;
  await tx.delete(doorPeople).where(eq(doorPeople.doorId, doorId));
  await tx.insert(doorPeople).values({
    ...{ doorId, characterId: home.characterId },
    ...{ role: "owner" as const, addedByPlayerId: byPlayerId },
  });
  await tx
    .update(doors)
    .set({ name: home.name, unlocked: home.letsIn === "anyone", openedAt: null })
    .where(eq(doors.id, doorId));
  await forgetVisitors(tx, doorId, home.letsIn);
}

/**
 * Whoever came in while more people were let in needs to be let in again. It throws nobody out:
 * they are asked for the next time they connect.
 */
export async function forgetVisitors(
  tx: Writer,
  doorId: string,
  letsIn: HomeLetsIn,
): Promise<void> {
  if (letsIn === "anyone") return;
  const { doors, doorPasses, doorPeople } = schema;
  const [door] = await tx
    .select({ targetPath: doors.targetPath })
    .from(doors)
    .where(eq(doors.id, doorId));
  if (!door?.targetPath) return;
  const welcome = tx
    .select({ id: doorPeople.characterId })
    .from(doorPeople)
    .where(
      and(
        eq(doorPeople.doorId, doorId),
        ...(letsIn === "owner" ? [eq(doorPeople.role, "owner" as const)] : []),
      ),
    );
  await tx
    .delete(doorPasses)
    .where(
      and(
        eq(doorPasses.targetPath, door.targetPath),
        not(inArray(doorPasses.characterId, welcome)),
      ),
    );
}

/**
 * The home this door belongs to, after staff changed the door. One that leads somewhere else now
 * is lost to its owner, and its keys are void.
 */
export async function keepHomeDoor(
  tx: Writer,
  doorId: string,
): Promise<{ name: string } | "lost" | null> {
  const { doors, doorPeople, homes, plotClaims } = schema;
  const [found] = await tx
    .select({ door: doors, name: homes.name, room: plotClaims.roomPath })
    .from(homes)
    .innerJoin(doors, eq(doors.id, homes.doorId))
    .innerJoin(plotClaims, eq(plotClaims.id, homes.claimId))
    .where(eq(doors.id, doorId));
  if (!found) return null;
  const { door, name, room } = found;
  if ((door.targetPath ?? door.roomPath) === room) return { name };
  await tx.update(homes).set({ doorId: null }).where(eq(homes.doorId, doorId));
  await tx.delete(doorPeople).where(eq(doorPeople.doorId, doorId));
  return "lost";
}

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
