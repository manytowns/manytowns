/**
 * The rooms of a map that is in the game, as one thing: registered when it is put there,
 * opened to players and shut together, and following it when a later version changes them.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { schema, type Db } from "@manytowns/db";
import {
  builtMapPath,
  builtPlacePath,
  isBuiltRoomOf,
} from "@manytowns/wa-maps/src/plan/built-paths.ts";
import type { MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import { pathsBehindDoors } from "../../doors.ts";
import type { BuiltMap } from "../../map-builder/build-map.ts";
import { arrivalRegistryPath, playerReachability, type DbRoomInv } from "./inventory.ts";
import { TAKEN_OFF_ITS_MAP } from "../../registry/manifest-activation.ts";
import { ofMap, roomAuditState, writeRoomAudit, type ManagerRoom } from "./registry.ts";

/** How a map stands with players. */
export interface MapAccess {
  /** Whether players can go to it. */
  open: boolean;
  /** Its rooms players would be turned away from, by name, but for the ones behind a lock. */
  shut: string[];
  /** Its locked doors that open for nobody yet. */
  keyless: { id: string; name: string }[];
}

/** Why a map cannot be opened or shut, in words for whoever pressed the button. */
export class MapAccessError extends Error {
  override name = "MapAccessError";
}

/** What to ask before the rooms players are kept out of are opened. */
export function openingAsks(name: string, shut: readonly string[]): string {
  const others = shut.filter((room) => room !== name);
  return `Open "${name}" to players${others.length ? `, with ${others.join(", ")}` : ""}? It goes on their travel list. Locked rooms stay locked.`;
}

export function mapAccess(
  slug: string,
  rooms: readonly DbRoomInv[],
  keyless: MapAccess["keyless"],
): MapAccess {
  const own = rooms.filter(
    (room) => room.worldIsDefault && !room.retiredAt && isBuiltRoomOf(slug, room.path),
  );
  const blocked = own.filter((room) => playerReachability(room).state === "blocked");
  const main = builtMapPath(slug);
  return {
    open: own.some(({ path }) => path === main) && !blocked.some(({ path }) => path === main),
    shut: blocked.map(({ name }) => name),
    keyless,
  };
}

async function defaultWorld(db: Db): Promise<string> {
  const world = await db.query.worlds.findFirst({
    columns: { id: true },
    where: and(eq(schema.worlds.isDefault, true), isNull(schema.worlds.retiredAt)),
  });
  if (!world) throw new Error("there is no default world to register the map in");
  return world.id;
}

const activeRooms = (db: Db, world: string, slug: string): Promise<ManagerRoom[]> =>
  db.query.rooms.findMany({
    where: and(eq(schema.rooms.worldId, world), isNull(schema.rooms.retiredAt), ofMap(slug)),
    orderBy: asc(schema.rooms.path),
  });

/** Change a room and note who did it and why. */
async function change(
  db: Db,
  room: ManagerRoom,
  set: Partial<ManagerRoom>,
  audit: { actorId: string; action: string; reason: string },
): Promise<void> {
  const [now] = await db
    .update(schema.rooms)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(schema.rooms.id, room.id))
    .returning();
  await writeRoomAudit(db, {
    roomId: room.id,
    actorKind: "staff",
    actorPlayerId: audit.actorId,
    action: audit.action,
    fromState: roomAuditState(room),
    toState: roomAuditState(now!),
    reason: audit.reason,
  });
}

/** What the last version of a map called its rooms, by address. */
function calledBefore(slug: string, plan: MapPlan | null): Map<string, [string, string]> {
  if (!plan) return new Map();
  return new Map([
    [builtMapPath(slug), [plan.name, plan.summary ?? plan.description]],
    ...plan.rooms.map((room): [string, [string, string]] => [
      builtPlacePath(slug, room.address ?? room.key),
      [room.name, room.description],
    ]),
  ]);
}

/**
 * Make the registry's rooms those of the map that was just built. Whatever staff set on
 * the Rooms page stays. Runs before the map's doors are recorded, so it still sees which
 * rooms were behind one. Answers with the id of the map's own room.
 */
export async function recordMapRooms(
  tx: Db,
  map: { slug: string; name: string; builtPlan: MapPlan | null },
  built: BuiltMap,
  actorId: string,
): Promise<string | null> {
  const world = await defaultWorld(tx);
  const audit = { actorId, reason: `Map builder: ${map.name}` };
  // Staff can walk it at once. Opening it to players is a step of its own. "merge"
  // keeps what staff place in it from the game.
  const added = await tx
    .insert(schema.rooms)
    .values(
      built.rooms.map((room) => ({
        worldId: world,
        path: room.path,
        name: room.name,
        description: room.description,
        visibility: "staff" as const,
        isEntry: false,
        isListed: false,
        overlayPolicy: "merge" as const,
        source: "staff" as const,
      })),
    )
    .onConflictDoNothing({ target: [schema.rooms.worldId, schema.rooms.path] })
    .returning();
  for (const room of added) {
    await writeRoomAudit(tx, {
      roomId: room.id,
      actorKind: "staff",
      actorPlayerId: actorId,
      action: "create",
      toState: roomAuditState(room),
      reason: audit.reason,
    });
  }

  // A room taken off the map goes, and one put back comes back.
  const still = new Map(built.rooms.map((room) => [room.path, room]));
  for (const room of await activeRooms(tx, world, map.slug)) {
    if (still.has(room.path)) continue;
    const gone = { retiredAt: new Date(), retiredReason: TAKEN_OFF_ITS_MAP, isListed: false };
    await change(tx, room, gone, { ...audit, action: "retire" });
  }
  const back = await tx.query.rooms.findMany({
    where: and(
      eq(schema.rooms.worldId, world),
      inArray(schema.rooms.path, [...still.keys()]),
      eq(schema.rooms.retiredReason, TAKEN_OFF_ITS_MAP),
    ),
  });
  for (const room of back) {
    // It comes back shut, whatever it was, and then follows the map like a new one.
    const { name, description } = still.get(room.path)!;
    const set = {
      name,
      description,
      retiredAt: null,
      retiredReason: null,
      visibility: "staff",
      hubId: null,
    } as const;
    await change(tx, room, set, { ...audit, action: "restore" });
  }

  // Names follow the map, unless staff gave the room another on the Rooms page.
  const before = calledBefore(map.slug, map.builtPlan);
  const rooms = await activeRooms(tx, world, map.slug);
  for (const room of rooms) {
    const { name, description } = still.get(room.path)!;
    const [oldName, oldDescription] = before.get(room.path) ?? [];
    const set = {
      ...(room.name === oldName && name !== oldName ? { name } : {}),
      ...(room.description === oldDescription && description !== oldDescription
        ? { description }
        : {}),
    };
    if (Object.keys(set).length) await change(tx, room, set, { ...audit, action: "update" });
  }
  const [oldName] = before.get(builtMapPath(map.slug)) ?? [];
  if (oldName && oldName !== map.name) {
    const { hubs } = schema;
    await tx
      .update(hubs)
      .set({ name: map.name, updatedAt: new Date() })
      .where(and(eq(hubs.worldId, world), eq(hubs.slug, map.slug), eq(hubs.name, oldName)));
  }

  // A room new to a map that is open is open too, but never one a door leads or led to.
  const main = rooms.find(({ path }) => path === builtMapPath(map.slug));
  if (main?.visibility === "public" && main.hubId) {
    const fresh = new Set([...added, ...back].map(({ id }) => id));
    const locked = await pathsBehindDoors(tx);
    for (const { targetPath } of built.doors) if (targetPath) locked.add(targetPath);
    for (const room of await activeRooms(tx, world, map.slug)) {
      if (!fresh.has(room.id) || locked.has(room.path)) continue;
      const set = { visibility: "public", hubId: main.hubId } as const;
      await change(tx, room, set, { ...audit, action: "update" });
    }
  }
  return main?.id ?? null;
}

/** The hub a map's rooms are grouped under for players: its own room's, or a new one. */
async function hubFor(db: Db, world: string, slug: string, main: ManagerRoom): Promise<string> {
  const { hubs } = schema;
  let hub = await db.query.hubs.findFirst({
    where: main.hubId ? eq(hubs.id, main.hubId) : and(eq(hubs.worldId, world), eq(hubs.slug, slug)),
  });
  if (!hub) {
    [hub] = await db
      .insert(hubs)
      .values({ worldId: world, slug, name: main.name, visibility: "public", source: "staff" })
      .returning();
  }
  if (hub!.visibility !== "public" || hub!.retiredAt) {
    throw new MapAccessError(
      `Players can't see the hub "${hub!.name}". Give the room "${main.name}" another one on the Rooms page first.`,
    );
  }
  return hub!.id;
}

async function mapRooms(db: Db, slug: string) {
  const world = await defaultWorld(db);
  const rooms = await activeRooms(db, world, slug);
  const main = rooms.find(({ path }) => path === builtMapPath(slug));
  if (!main) throw new MapAccessError("That map has no room in the game, or its room is retired.");
  const locked = await pathsBehindDoors(db);
  return { world, main, free: rooms.filter(({ path }) => !locked.has(path)) };
}

/** Let players into a map: all of its rooms but the ones behind a locked door. */
export async function openMap(db: Db, slug: string, actorId: string): Promise<void> {
  const { world, main, free } = await mapRooms(db, slug);
  const hubId = await hubFor(db, world, slug, main);
  const audit = { actorId, action: "update", reason: "Opened to players on the Maps page" };
  for (const room of free) {
    const set = {
      visibility: "public",
      hubId: room.hubId ?? hubId,
      // Players pick the map itself on the travel list, and walk to its rooms.
      ...(room.id === main.id ? { isEntry: true, isListed: true } : {}),
    } as const;
    await change(db, room, set, audit);
  }
}

/** Keep players out of a map again. */
export async function shutMap(
  db: Db,
  slug: string,
  actorId: string,
  startRoomUrl: string,
): Promise<void> {
  const { free } = await mapRooms(db, slug);
  const arrival = arrivalRegistryPath(startRoomUrl);
  if (free.some(({ path }) => path === arrival)) {
    throw new MapAccessError("Every player arrives on this map, so it has to stay open.");
  }
  const audit = { actorId, action: "update", reason: "Shut to players on the Maps page" };
  for (const room of free) {
    if (room.visibility === "staff") continue;
    await change(db, room, { visibility: "staff" }, audit);
  }
}
