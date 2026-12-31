/** A game can approve only public outdoor geography, never a private room's stored art. */
import { and, eq, schema, sql, type Db } from "@manytowns/db";
import { isCanonicalRoomStoragePath } from "./registry/room-path.ts";

interface NavigationRoomRow {
  visibility: string;
  source: string;
  retiredAt: Date | null;
  moduleId: string | null;
  hubVisibility: string | null;
  hubRetiredAt: Date | null;
  worldRetiredAt: Date | null;
  behindDoor: boolean;
}

/** Null hub visibility includes hubless rooms and missing hubs, which fail closed. */
export function navigationRoomIsPublic(row: NavigationRoomRow | undefined): boolean {
  return (
    !!row &&
    row.visibility === "public" &&
    (row.source === "compiler" || row.source === "staff") &&
    row.retiredAt === null &&
    row.moduleId === null &&
    row.hubVisibility === "public" &&
    row.hubRetiredAt === null &&
    row.worldRetiredAt === null &&
    !row.behindDoor
  );
}

export function createNavigationRoomApproval(db: Db): (room: string) => Promise<boolean> {
  return async (room) => {
    if (
      !isCanonicalRoomStoragePath(room) ||
      /(?:^|\/)(?:interiors|homes|visits|modules)\//u.test(room)
    )
      return false;
    const { rooms, hubs, worlds, doors } = schema;
    const [row] = await db
      .select({
        visibility: rooms.visibility,
        source: rooms.source,
        retiredAt: rooms.retiredAt,
        moduleId: rooms.moduleId,
        hubVisibility: hubs.visibility,
        hubRetiredAt: hubs.retiredAt,
        worldRetiredAt: worlds.retiredAt,
        behindDoor: sql<boolean>`exists (select from ${doors} where ${doors.targetPath} = ${rooms.path})`,
      })
      .from(rooms)
      .innerJoin(worlds, and(eq(worlds.id, rooms.worldId), eq(worlds.isDefault, true)))
      .leftJoin(hubs, eq(hubs.id, rooms.hubId))
      .where(eq(rooms.path, room))
      .limit(1);
    return navigationRoomIsPublic(row);
  };
}
