import { and, eq, isNull, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import { isBehindDoor, pathsBehindDoors } from "../doors.ts";
import { sharedRoom } from "../visitors/copies.ts";
import {
  moduleDoorOf,
  mapStorageRoomUrl,
  mapStorageWamUrl,
  ROOM_TAGS,
  type SameWorldRequest,
  type ShortMapDescription,
} from "../world-registry.ts";
import { roomStoragePathFromUrl } from "./room-path.ts";

/**
 * DB-backed room registry (Map Manager). Reproduces the frozen
 * world-registry.ts `roomsFromSameWorld` / `ROOM_TAGS` over the default world's DB
 * rows, so `/api/room/sameWorld` + `/api/room/tags` read the manageable registry
 * instead of the hardcoded arrays. world-registry.ts stays frozen (it is in the
 * compiler-fingerprint closure) and is the DIFFERENTIAL-TEST ORACLE this module is
 * proven byte-for-byte equal to.
 *
 * Faithful reproduction: one query fetches the default world's non-retired, HUB'D
 * rooms — the innerJoin on hubs excludes gated module rooms (never in the
 * frozen ROOMS) — then the filter / sort / projection run in JS with the EXACT
 * frozen logic. The sort stays in JS (String.localeCompare), never a SQL ORDER BY,
 * to avoid a DB-collation ≠ JS-localeCompare mismatch on the name tiebreak.
 */

/** Static — the same value the frozen registry returns. */
export async function roomTags(): Promise<readonly string[]> {
  return ROOM_TAGS;
}

export type RoomAccessDecision =
  /** A room behind a lobby door: the schedule says whose it is now (game-host.ts). */
  | { kind: "module" }
  /** A room behind a door: players need a pass from having opened one. */
  | { kind: "door"; registered: boolean }
  | { kind: "ordinary"; access: "public" | "denied" };

/**
 * Resolve one map-storage path into the authority that owns its access decision.
 *
 * A room behind a lobby door answers to the game's schedule, even when its registry
 * row has not been materialized yet. Every other path is an ordinary room
 * and fails closed unless it is an active public compiler/staff room attached to an
 * active public hub in the active default world. Listing flags deliberately do not
 * affect direct arrival: an unlisted public room may still be reached by its URL.
 *
 * A room that a door leads to answers to the door alone, whatever its visibility says,
 * so staff cannot open it to everybody by mistake.
 */
export async function roomAccessDecisionByPath(db: Db, path: string): Promise<RoomAccessDecision> {
  if (moduleDoorOf(path)) return { kind: "module" };

  const rows = await db
    .select({
      source: schema.rooms.source,
      visibility: schema.rooms.visibility,
      roomRetiredAt: schema.rooms.retiredAt,
      worldRetiredAt: schema.worlds.retiredAt,
      hubId: schema.hubs.id,
      hubVisibility: schema.hubs.visibility,
      hubRetiredAt: schema.hubs.retiredAt,
    })
    .from(schema.rooms)
    .innerJoin(
      schema.worlds,
      and(eq(schema.worlds.id, schema.rooms.worldId), eq(schema.worlds.isDefault, true)),
    )
    .leftJoin(
      schema.hubs,
      and(eq(schema.hubs.worldId, schema.rooms.worldId), eq(schema.hubs.id, schema.rooms.hubId)),
    )
    .where(eq(schema.rooms.path, path))
    .limit(1);
  const room = rows[0];
  if (await isBehindDoor(db, path)) {
    return {
      kind: "door",
      registered: room !== undefined && room.roomRetiredAt === null && room.worldRetiredAt === null,
    };
  }
  const isPublic =
    room !== undefined &&
    (room.source === "compiler" || room.source === "staff") &&
    room.visibility === "public" &&
    room.roomRetiredAt === null &&
    room.worldRetiredAt === null &&
    room.hubId !== null &&
    room.hubVisibility === "public" &&
    room.hubRetiredAt === null;

  return { kind: "ordinary", access: isPublic ? "public" : "denied" };
}

/** What staff called the room at this path, or its module. */
export async function roomNameByPath(db: Db, asked: string): Promise<string | undefined> {
  const path = sharedRoom(asked);
  const [room] = await db
    .select({ name: schema.rooms.name })
    .from(schema.rooms)
    .innerJoin(
      schema.worlds,
      and(eq(schema.worlds.id, schema.rooms.worldId), eq(schema.worlds.isDefault, true)),
    )
    .where(eq(schema.rooms.path, path))
    .limit(1);
  if (room) return room.name;
  // The rooms behind the lobby's doors have no row; what is in them changes.
  const door = moduleDoorOf(path);
  return door ? `Module room ${door}` : undefined;
}

interface RegistryRoomRow {
  path: string;
  name: string;
  description: string;
  visibility: "public" | "staff";
  isEntry: boolean;
  isListed: boolean;
  editorVisible: boolean;
  sortOrder: number;
  hubSlug: string;
  hubName: string;
}

/** Copied verbatim from world-registry.ts (module-private there) to stay decoupled. */
function shouldShowStaffRooms(
  tags?: string | string[],
  bypassTagFilter?: string | boolean,
): boolean {
  if (bypassTagFilter === true || bypassTagFilter === "true") return true;
  const tagSet = new Set(
    (Array.isArray(tags) ? tags : tags ? [tags] : [])
      .flatMap((tag) => tag.split(","))
      .map((tag) => tag.trim())
      .filter(Boolean),
  );
  return tagSet.has("admin") || tagSet.has("editor");
}

export async function roomsFromSameWorldDb(
  db: Db,
  args: SameWorldRequest & { config: Pick<ApiConfig, "playUrl" | "publicMapStorageUrl"> },
): Promise<ShortMapDescription[]> {
  const rows: RegistryRoomRow[] = await db
    .select({
      path: schema.rooms.path,
      name: schema.rooms.name,
      description: schema.rooms.description,
      visibility: schema.rooms.visibility,
      isEntry: schema.rooms.isEntry,
      isListed: schema.rooms.isListed,
      editorVisible: schema.rooms.editorVisible,
      sortOrder: schema.rooms.sortOrder,
      hubSlug: schema.hubs.slug,
      hubName: schema.hubs.name,
    })
    .from(schema.rooms)
    .innerJoin(
      schema.worlds,
      and(
        eq(schema.worlds.id, schema.rooms.worldId),
        eq(schema.worlds.isDefault, true),
        isNull(schema.worlds.retiredAt),
      ),
    )
    // innerJoin on hubs drops hubless module rooms (never in frozen ROOMS).
    .innerJoin(
      schema.hubs,
      and(eq(schema.hubs.id, schema.rooms.hubId), isNull(schema.hubs.retiredAt)),
    )
    .where(isNull(schema.rooms.retiredAt));

  // Exact reproduction of roomsFromSameWorld (world-registry.ts:188-200). The DB
  // NOT NULL boolean columns already carry the frozen `?? true` / `?? false`
  // defaults (applied by the 0011 seed), so the comparisons match 1:1.
  const currentPath = roomStoragePathFromUrl(args.roomUrl, args.config);
  const currentRoom = currentPath ? rows.find((room) => room.path === currentPath) : undefined;
  const staffView = shouldShowStaffRooms(args.tags, args.bypassTagFilter);
  const behindDoors = await pathsBehindDoors(db);

  const candidates = rows
    .filter((room) => {
      if (staffView) return room.editorVisible !== false;
      if (room.visibility !== "public" || room.isListed === false) return false;
      if (behindDoors.has(room.path)) return false;
      if (!currentRoom) return room.isEntry === true;
      return room.hubSlug === currentRoom.hubSlug || room.isEntry === true;
    })
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

  const includeHubName = new Set(candidates.map((room) => room.hubSlug)).size > 1;
  return candidates.map((room) => ({
    name: includeHubName ? `${room.hubName} / ${room.name}` : room.name,
    roomUrl: mapStorageRoomUrl(room.path),
    wamUrl: mapStorageWamUrl(room.path, args.config),
    description: room.description,
  }));
}
