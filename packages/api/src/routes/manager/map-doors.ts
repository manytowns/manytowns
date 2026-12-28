/**
 * Doors drawn on the Maps page. The map's plan says where each one is, where it leads
 * and what opens it; its keys, guests, log and whether staff left it open belong to
 * the row in `doors`, which stays the same one however the door is moved or renamed.
 */
import { posix } from "node:path";
import { and, eq, isNull, ne, or, schema, sql, type Db } from "@manytowns/db";
import { builtMapDirectory, builtPlacePath } from "@manytowns/wa-maps/src/plan/bundle.ts";
import type { BuiltDoor } from "@manytowns/wa-maps/src/plan/built-doors.ts";
import { atAddresses, openerValue } from "@manytowns/wa-maps/src/plan/doors.ts";
import { OUTDOORS, placeOf, type MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import type { DoorRules } from "../../doors.ts";
import { findHomeDoor, giveHomeDoor, keepHomeDoor } from "../../home-doors.ts";
import { hideDoor, isArrival, openerGroups, removeDoor } from "./doors.ts";

/** What only the server can tell is wrong with a map's doors, or undefined. */
export async function mapDoorProblem(
  db: Db,
  startRoomUrl: string,
  game: DoorRules,
  map: { id: string; slug: string; plan: MapPlan },
): Promise<string | undefined> {
  const plan = atAddresses(map.plan);
  const inside = (key: string) => builtPlacePath(map.slug, key);
  const doors = [
    { path: inside(OUTDOORS), areas: plan.areas },
    ...plan.rooms.map((room) => ({ path: inside(room.key), areas: room.areas })),
  ].flatMap(({ path, areas }) =>
    areas.flatMap(({ lock, exit, name }) => (lock ? [{ path, area: name, lock, exit }] : [])),
  );
  if (!doors.length) return undefined;

  const known = new Set(
    (await openerGroups(game)).flatMap(({ options }) => options.map(({ value }) => value)),
  );
  const rooms = await db.query.rooms.findMany({ where: isNull(schema.rooms.retiredAt) });
  for (const { path, area, lock, exit } of doors) {
    if (lock.opensFor.some((opener) => !known.has(openerValue(opener)))) {
      return `Something that opens "${lock.name}" is not on the list any more. Take it off the door.`;
    }
    if (exit) {
      const key = placeOf(exit.url);
      const target =
        key === undefined ? posix.join(builtMapDirectory(map.slug), exit.url) : inside(key);
      const room = rooms.find((candidate) => candidate.path === target);
      if (room && isArrival(room, startRoomUrl)) {
        return `Players arrive in ${room.name}, so the door "${lock.name}" can't be locked.`;
      }
    }
    const typed = and(isNull(schema.doors.mapPlanId), eq(schema.doors.roomPath, path));
    const taken = await db.query.doors.findFirst({
      where: and(typed, eq(schema.doors.areaName, area)),
    });
    const own = await db.query.doors.findFirst({
      where: and(eq(schema.doors.mapPlanId, map.id), eq(schema.doors.planKey, lock.key)),
    });
    if (taken && own) {
      return `The Doors page already has a door at "${area}", "${taken.name}". Delete it there or rename this spot.`;
    }
    if (lock.hidden) {
      const [other] = await db
        .select({ name: schema.doors.name })
        .from(schema.doors)
        .innerJoin(schema.doorSecrets, eq(schema.doorSecrets.doorId, schema.doors.id))
        .where(and(typed, ne(schema.doors.areaName, area)));
      if (other) {
        return `The room "${lock.name}" is in already has a hidden door, "${other.name}", made on the Doors page.`;
      }
    }
  }
  return undefined;
}

/** Somebody claimed the room before it had a door that locks. */
async function giveToWhoeverLivesThere(tx: Db, doorId: string, roomPath: string): Promise<void> {
  const { homes, plotClaims } = schema;
  const [found] = await tx
    .select({ home: homes, area: plotClaims.areaName, playerId: plotClaims.playerId })
    .from(homes)
    .innerJoin(plotClaims, eq(plotClaims.id, homes.claimId))
    .where(and(eq(plotClaims.roomPath, roomPath), isNull(plotClaims.releasedAt)));
  if (!found || found.home.doorId) return;
  const place = { roomPath, areaName: found.area, isAlone: true };
  if ((await findHomeDoor(tx, place)) !== doorId) return;
  await giveHomeDoor(tx, doorId, found.home, found.playerId);
  await tx.update(homes).set({ doorId }).where(eq(homes.claimId, found.home.claimId));
}

/** Make the game's doors those of the map that was just built. */
export async function recordMapDoors(
  tx: Db,
  mapPlanId: string,
  built: readonly BuiltDoor[],
): Promise<void> {
  const { doors } = schema;
  const had = await tx.query.doors.findMany({ where: eq(doors.mapPlanId, mapPlanId) });
  const kept = new Set(built.map(({ key }) => key));
  for (const door of had) if (!kept.has(door.planKey!)) await removeDoor(tx, door);
  // Two doors may have swapped names, and no two rows may share one even for a moment.
  await tx
    .update(doors)
    .set({ areaName: sql`${doors.id}::text` })
    .where(eq(doors.mapPlanId, mapPlanId));

  for (const { key, hidden, opensFor, isHome, ...at } of built) {
    // A door typed on the Doors page for this very spot becomes the map's, keys and all.
    const [mine] = await tx
      .select({ id: doors.id })
      .from(doors)
      .where(
        or(
          and(eq(doors.mapPlanId, mapPlanId), eq(doors.planKey, key)),
          and(
            isNull(doors.mapPlanId),
            eq(doors.roomPath, at.roomPath),
            eq(doors.areaName, at.areaName),
          ),
        ),
      )
      .orderBy(sql`${doors.mapPlanId} is null`)
      .limit(1);
    const set = { ...at, opensFor: [...opensFor], mapPlanId, planKey: key };
    let id = mine?.id;
    if (id) {
      await tx
        .update(doors)
        // A changed hidden door starts shut, like one changed on the Doors page.
        .set({ ...set, ...(hidden ? { openedAt: null } : {}), updatedAt: new Date() })
        .where(eq(doors.id, id));
    } else {
      // The front door of a home stands open until somebody lives there.
      const [row] = await tx
        .insert(doors)
        .values({ ...set, unlocked: isHome })
        .returning({ id: doors.id });
      id = row!.id;
    }
    const home = await keepHomeDoor(tx, id);
    if (home) {
      const now = home === "lost" ? { unlocked: isHome } : { name: home.name };
      await tx.update(doors).set(now).where(eq(doors.id, id));
    }
    if (isHome) await giveToWhoeverLivesThere(tx, id, at.targetPath!);
    await hideDoor(tx, id, hidden);
  }
}
