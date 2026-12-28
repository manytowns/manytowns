import { and, eq, inArray, isNull, schema, sql, type Db } from "@manytowns/db";
import { isCanonicalRoomStoragePath, MAX_ROOM_STORAGE_PATH_LENGTH } from "./room-path.ts";

export const ROOM_MANIFEST_SCHEMA_VERSION = "room-manifest@1" as const;
export const MAX_ROOM_MANIFEST_BYTES = 1_000_000;
export const MAX_ROOM_MANIFEST_ROOMS = 4_096;
export const MAX_ROOM_MANIFEST_PATH_LENGTH = MAX_ROOM_STORAGE_PATH_LENGTH;
export const MAX_ROOM_MANIFEST_NAME_LENGTH = 200;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;

export interface RoomManifestEntry {
  path: string;
  name?: string;
}

export interface RoomManifest {
  schemaVersion: typeof ROOM_MANIFEST_SCHEMA_VERSION;
  rooms: RoomManifestEntry[];
}

export type RoomManifestParseResult =
  { ok: true; manifest: RoomManifest } | { ok: false; error: string };

function hasOnlyKeys(value: object, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

const MANIFEST_KEYS = new Set(["schemaVersion", "rooms"]);
const ROOM_KEYS = new Set(["path", "name"]);

/**
 * Parse the compiler's activation contract. Paths follow wa-maps' canonical
 * map-storage key rules, including safe dots and uppercase characters. URL/path
 * ambiguity stays outside the registry boundary: traversal, encoded separators,
 * backslashes, controls, queries, fragments, and duplicate keys all fail closed.
 */
export function parseRoomManifest(raw: string | undefined): RoomManifestParseResult {
  if (!raw || !raw.trim()) {
    return { ok: false, error: "Paste the manifest JSON first." };
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_ROOM_MANIFEST_BYTES) {
    return { ok: false, error: "The manifest is too large." };
  }

  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch {
    return { ok: false, error: "The manifest is not valid JSON." };
  }
  return parseRoomManifestDocument(document);
}

/** Validate an already-decoded JSON body against the same strict @1 contract. */
export function parseRoomManifestDocument(document: unknown): RoomManifestParseResult {
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    return { ok: false, error: "The manifest must be a JSON object." };
  }
  if (!hasOnlyKeys(document, MANIFEST_KEYS)) {
    return { ok: false, error: "The manifest contains fields not defined by room-manifest@1." };
  }

  const candidate = document as { schemaVersion?: unknown; rooms?: unknown };
  if (candidate.schemaVersion !== ROOM_MANIFEST_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `The manifest schemaVersion must be ${ROOM_MANIFEST_SCHEMA_VERSION}.`,
    };
  }
  if (!Array.isArray(candidate.rooms)) {
    return { ok: false, error: "The manifest needs a `rooms` array." };
  }
  if (candidate.rooms.length === 0) {
    return { ok: false, error: "The manifest has no rooms." };
  }
  if (candidate.rooms.length > MAX_ROOM_MANIFEST_ROOMS) {
    return { ok: false, error: "The manifest has too many rooms." };
  }

  const rooms: RoomManifestEntry[] = [];
  const paths = new Set<string>();
  for (const room of candidate.rooms) {
    if (!room || typeof room !== "object" || Array.isArray(room)) {
      return { ok: false, error: "Every manifest room must be an object." };
    }
    if (!hasOnlyKeys(room, ROOM_KEYS)) {
      return {
        ok: false,
        error: "A manifest room contains fields not defined by room-manifest@1.",
      };
    }
    const { path, name } = room as { path?: unknown; name?: unknown };
    if (
      typeof path !== "string" ||
      // A release ships only its own maps, never one built on the Maps page.
      !path.startsWith("maps/") ||
      !isCanonicalRoomStoragePath(path)
    ) {
      return {
        ok: false,
        error: "Every room needs a canonical path shaped like maps/…/room.wam.",
      };
    }
    if (paths.has(path)) {
      return { ok: false, error: "Manifest room paths must be unique." };
    }
    paths.add(path);

    if (name !== undefined) {
      if (typeof name !== "string") {
        return { ok: false, error: "Room names must be strings when present." };
      }
      const normalizedName = name.trim();
      if (
        normalizedName.length === 0 ||
        normalizedName.length > MAX_ROOM_MANIFEST_NAME_LENGTH ||
        CONTROL_CHARACTERS.test(normalizedName)
      ) {
        return { ok: false, error: "Room names must be non-empty and at most 200 characters." };
      }
      rooms.push({ path, name: normalizedName });
    } else {
      rooms.push({ path });
    }
  }

  return {
    ok: true,
    manifest: { schemaVersion: ROOM_MANIFEST_SCHEMA_VERSION, rooms },
  };
}

export interface ManifestRegistryRoom {
  id: string;
  path: string;
  name: string;
  source: "compiler" | "staff" | "module" | "claimed";
  retiredAt: Date | null;
  retiredReason?: string | null;
}

/** Why a room is retired that staff took off its map on the Maps page. */
export const TAKEN_OFF_ITS_MAP = "Taken off its map.";

export interface ManifestActivationPlan {
  toCreate: RoomManifestEntry[];
  matched: ManifestRegistryRoom[];
  retiredCollisions: ManifestRegistryRoom[];
  orphaned: ManifestRegistryRoom[];
}

/**
 * Plan against rows from one world only. Retired rows are retained as blockers, but for a
 * room staff took off the town on the Maps page: the manifest still lists it, the build
 * does not have it, and it stays retired.
 */
export function planRoomManifestActivation(
  worldRooms: ManifestRegistryRoom[],
  manifestRooms: RoomManifestEntry[],
): ManifestActivationPlan {
  const rowsByPath = new Map(worldRooms.map((room) => [room.path, room]));
  const manifestPaths = new Set(manifestRooms.map((room) => room.path));
  const toCreate: RoomManifestEntry[] = [];
  const matched: ManifestRegistryRoom[] = [];
  const retiredCollisions: ManifestRegistryRoom[] = [];

  for (const entry of manifestRooms) {
    const row = rowsByPath.get(entry.path);
    if (!row) toCreate.push(entry);
    else if (row.retiredAt && row.retiredReason === TAKEN_OFF_ITS_MAP) continue;
    else if (row.retiredAt) retiredCollisions.push(row);
    else matched.push(row);
  }

  const orphaned = worldRooms.filter(
    (room) =>
      room.source === "compiler" && room.retiredAt === null && !manifestPaths.has(room.path),
  );
  orphaned.sort((left, right) => left.path.localeCompare(right.path));
  return { toCreate, matched, retiredCollisions, orphaned };
}

export type ManifestActivationErrorCode =
  "default-world-state" | "target-world-mismatch" | "retired-collision" | "missing-active-room";

export class ManifestActivationError extends Error {
  constructor(
    readonly code: ManifestActivationErrorCode,
    message: string,
    readonly count: number,
  ) {
    super(message);
    this.name = "ManifestActivationError";
  }
}

export interface ManifestActivationResult {
  manifestCount: number;
  matchedCount: number;
  created: RoomManifestEntry[];
  orphaned: ManifestRegistryRoom[];
}

async function loadWorldRooms(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  worldId: string,
): Promise<ManifestRegistryRoom[]> {
  return tx
    .select({
      id: schema.rooms.id,
      path: schema.rooms.path,
      name: schema.rooms.name,
      source: schema.rooms.source,
      retiredAt: schema.rooms.retiredAt,
      retiredReason: schema.rooms.retiredReason,
    })
    .from(schema.rooms)
    .where(eq(schema.rooms.worldId, worldId));
}

/**
 * Atomically activate one compiler manifest in the sole active default world.
 * Existing active rows (including staff-triaged metadata) are never updated.
 * Retired path collisions fail the whole transaction, and compiler orphans are
 * reported for staff review but never retired automatically.
 */
export async function activateRoomManifest(
  db: Db,
  manifest: RoomManifest,
  target?: { worldId: string; worldSlug: string },
): Promise<ManifestActivationResult> {
  return db.transaction(async (tx) => {
    // Activation is rare and registry writes are small. Serializing room writers
    // closes the check/insert/verify race, including manager retire operations.
    await tx.execute(sql`LOCK TABLE ${schema.rooms} IN SHARE ROW EXCLUSIVE MODE`);

    const worlds = await tx
      .select({ id: schema.worlds.id, slug: schema.worlds.slug })
      .from(schema.worlds)
      .where(and(eq(schema.worlds.isDefault, true), isNull(schema.worlds.retiredAt)))
      .for("update");
    if (worlds.length !== 1) {
      throw new ManifestActivationError(
        "default-world-state",
        "Exactly one active default world is required before manifest activation.",
        worlds.length,
      );
    }
    const world = worlds[0]!;
    if (target && (target.worldId !== world.id || target.worldSlug !== world.slug)) {
      throw new ManifestActivationError(
        "target-world-mismatch",
        "The active default world does not match the signed release target.",
        1,
      );
    }
    const worldId = world.id;
    const before = await loadWorldRooms(tx, worldId);
    const plan = planRoomManifestActivation(before, manifest.rooms);
    if (plan.retiredCollisions.length > 0) {
      throw new ManifestActivationError(
        "retired-collision",
        `${plan.retiredCollisions.length} manifest path(s) collide with retired registry rows. Restore or rename them before activation.`,
        plan.retiredCollisions.length,
      );
    }

    let inserted: Array<{ path: string }> = [];
    if (plan.toCreate.length > 0) {
      inserted = await tx
        .insert(schema.rooms)
        .values(
          plan.toCreate.map((entry) => ({
            worldId,
            hubId: null,
            moduleId: null,
            path: entry.path,
            name: entry.name ?? entry.path,
            description: "",
            visibility: "staff" as const,
            isEntry: false,
            isListed: false,
            editorVisible: true,
            sortOrder: 0,
            // "merge" by doctrine (migration 0037): an activation-created
            // world room must never default into the deploy-wipe direction —
            // staff editor work survives unless a room opts OUT explicitly.
            overlayPolicy: "merge" as const,
            source: "compiler" as const,
          })),
        )
        .onConflictDoNothing({ target: [schema.rooms.worldId, schema.rooms.path] })
        .returning({ path: schema.rooms.path });
    }

    const after = await loadWorldRooms(tx, worldId);
    const verification = planRoomManifestActivation(after, manifest.rooms);
    if (verification.retiredCollisions.length > 0 || verification.toCreate.length > 0) {
      const missingCount = verification.retiredCollisions.length + verification.toCreate.length;
      throw new ManifestActivationError(
        "missing-active-room",
        "Manifest activation did not produce an active registry row for every compiler path.",
        missingCount,
      );
    }

    const insertedPaths = new Set(inserted.map((row) => row.path));

    // 3C: every activation stamps manifest presence — a room whose stamp
    // stops advancing is orphaned from the build even while its stale served
    // file still answers 200 (the audit's ephemeral-orphan-report finding).
    const manifestPaths = manifest.rooms.map((entry) => entry.path);
    if (manifestPaths.length > 0) {
      await tx
        .update(schema.rooms)
        .set({ lastSeenInManifestAt: new Date() })
        .where(and(eq(schema.rooms.worldId, worldId), inArray(schema.rooms.path, manifestPaths)));
    }
    // Created rows get an append-only system audit entry.
    if (insertedPaths.size > 0) {
      const createdRows = await tx
        .select({ id: schema.rooms.id, path: schema.rooms.path })
        .from(schema.rooms)
        .where(
          and(eq(schema.rooms.worldId, worldId), inArray(schema.rooms.path, [...insertedPaths])),
        );
      await tx.insert(schema.roomRegistryAudit).values(
        createdRows.map((row) => ({
          roomId: row.id,
          actorKind: "system" as const,
          actorPlayerId: null,
          action: "manifest_created",
          toState: { path: row.path, visibility: "staff", isListed: false },
        })),
      );
    }

    return {
      manifestCount: manifest.rooms.length,
      matchedCount: manifest.rooms.length - insertedPaths.size,
      created: manifest.rooms.filter((entry) => insertedPaths.has(entry.path)),
      orphaned: verification.orphaned,
    };
  });
}
