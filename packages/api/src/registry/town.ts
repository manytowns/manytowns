import { and, eq, isNotNull, schema, type Db } from "@manytowns/db";
import { moduleDoorOf } from "../world-registry.ts";

const { doors, rooms, worlds } = schema;

/** How many doors deep a room may lie behind the last one that has a town. */
const DEEPEST = 4;

async function hubOf(db: Db, path: string): Promise<string | null> {
  const [room] = await db
    .select({ hubId: rooms.hubId })
    .from(rooms)
    .innerJoin(worlds, and(eq(worlds.id, rooms.worldId), eq(worlds.isDefault, true)))
    .where(and(eq(rooms.path, path), isNotNull(rooms.hubId)))
    .limit(1);
  return room?.hubId ?? null;
}

/**
 * Which town a room belongs to: the group staff put it in on the Maps page. The rooms modules are
 * run in belong to the town whose lounge their doors are in, and a room behind a door, when it is
 * in no group, to the town the door is in. Any other room is a town by itself.
 */
export async function townOf(db: Db, path: string, lounge?: string): Promise<string> {
  let at = moduleDoorOf(path) ? (lounge ?? path) : path;
  for (let deep = 0; deep < DEEPEST; deep++) {
    const hub = await hubOf(db, at);
    if (hub) return hub;
    const door = await db.query.doors.findFirst({
      columns: { roomPath: true },
      where: eq(doors.targetPath, at),
      orderBy: doors.id,
    });
    if (!door) break;
    at = door.roomPath;
  }
  return path;
}
