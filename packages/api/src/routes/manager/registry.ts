import { and, asc, desc, eq, inArray, isNull, schema, sql, type Db } from "@manytowns/db";
import { builtMapPath, builtRoomsPrefix } from "@manytowns/wa-maps/src/plan/built-paths.ts";
import { townSlug } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import type { DbRoomInv } from "./inventory.ts";

/** A form field may arrive as an array when its key repeats — the manager
 * scope's urlencoded parser preserves duplicates so bulk `ids` checkboxes all
 * survive. Scalar consumers read the LAST value via formValue(), which keeps
 * the hidden-false + checkbox-true boolean idiom working unchanged. */
export type FormField = string | string[];

export function formValue(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    const last = value[value.length - 1];
    return typeof last === "string" ? last : undefined;
  }
  return typeof value === "string" ? value : undefined;
}

export interface RoomForm {
  worldId?: FormField;
  hubId?: FormField;
  path?: FormField;
  name?: FormField;
  description?: FormField;
  visibility?: FormField;
  isEntry?: FormField;
  isListed?: FormField;
  editorVisible?: FormField;
  sortOrder?: FormField;
  overlayPolicy?: FormField;
  expectedUpdatedAt?: FormField;
}

export interface HubForm {
  worldId?: FormField;
  slug?: FormField;
  name?: FormField;
  visibility?: FormField;
}

export type ManagerWorld = Pick<typeof schema.worlds.$inferSelect, "id" | "slug" | "name">;
export type ManagerRoom = typeof schema.rooms.$inferSelect;
export type ManagerHub = Pick<typeof schema.hubs.$inferSelect, "id" | "worldId" | "slug" | "name">;

export interface NewStaffHub {
  worldId: string;
  slug: string;
  name: string;
  visibility: "public" | "staff";
}

const OVERLAY_POLICIES = ["regenerate", "merge", "frozen"] as const;

export function normalizeRoomForm(body: RoomForm) {
  const hubId = formValue(body.hubId)?.trim();
  const overlayPolicy = formValue(body.overlayPolicy) ?? "";
  return {
    worldId: formValue(body.worldId)?.trim() || "",
    hubId: hubId ? hubId : null,
    path: formValue(body.path)?.trim() || "",
    name: formValue(body.name)?.trim() || "",
    description: formValue(body.description)?.trim() ?? "",
    visibility: formValue(body.visibility) === "staff" ? ("staff" as const) : ("public" as const),
    // Each boolean is a hidden "false" + a checkbox "true" (see checkbox()), so a
    // value is ALWAYS sent — when checked the pair arrives as ["false","true"]
    // and formValue's last-wins resolves it, matching the old parser behavior.
    isEntry: formValue(body.isEntry) === "true",
    isListed: formValue(body.isListed) === "true",
    editorVisible: formValue(body.editorVisible) === "true",
    sortOrder: Number.isFinite(Number(formValue(body.sortOrder)))
      ? Number(formValue(body.sortOrder))
      : 0,
    // Fail-safe default: an unknown/absent value means today's wipe-on-deploy.
    overlayPolicy: (OVERLAY_POLICIES as readonly string[]).includes(overlayPolicy)
      ? (overlayPolicy as (typeof OVERLAY_POLICIES)[number])
      : "regenerate",
  };
}

export type NormalizedRoomForm = ReturnType<typeof normalizeRoomForm>;

/** The rooms of a map made on the Maps page, by their addresses. */
export const ofMap = (slug: string) =>
  sql`(${schema.rooms.path} = ${builtMapPath(slug)} or starts_with(${schema.rooms.path}, ${builtRoomsPrefix(slug)}))`;

export async function loadRooms(db: Db): Promise<DbRoomInv[]> {
  return db
    .select({
      id: schema.rooms.id,
      worldSlug: schema.worlds.slug,
      worldName: schema.worlds.name,
      hubSlug: schema.hubs.slug,
      hubName: schema.hubs.name,
      path: schema.rooms.path,
      name: schema.rooms.name,
      visibility: schema.rooms.visibility,
      isEntry: schema.rooms.isEntry,
      isListed: schema.rooms.isListed,
      editorVisible: schema.rooms.editorVisible,
      sortOrder: schema.rooms.sortOrder,
      source: schema.rooms.source,
      retiredAt: schema.rooms.retiredAt,
      overlayPolicy: schema.rooms.overlayPolicy,
      hubVisibility: schema.hubs.visibility,
      hubRetiredAt: schema.hubs.retiredAt,
      worldRetiredAt: schema.worlds.retiredAt,
      worldIsDefault: schema.worlds.isDefault,
      mapPlanId: sql<
        string | null
      >`(select ${schema.mapPlans.id} from ${schema.mapPlans} where starts_with(${schema.rooms.path}, 'built/' || ${schema.mapPlans.slug} || '/')
        or (${schema.mapPlans.slug} = ${townSlug()} and ${ofMap(townSlug())}))`,
      behindDoor: sql<boolean>`exists (select from ${schema.doors} where ${schema.doors.targetPath} = ${schema.rooms.path})`,
    })
    .from(schema.rooms)
    .innerJoin(schema.worlds, eq(schema.worlds.id, schema.rooms.worldId))
    .leftJoin(schema.hubs, eq(schema.hubs.id, schema.rooms.hubId))
    .orderBy(asc(schema.worlds.slug), asc(schema.rooms.sortOrder), asc(schema.rooms.path));
}

export async function loadWorlds(db: Db): Promise<ManagerWorld[]> {
  return db.select().from(schema.worlds).orderBy(asc(schema.worlds.slug));
}

export async function loadHubs(db: Db): Promise<ManagerHub[]> {
  return db
    .select({
      id: schema.hubs.id,
      worldId: schema.hubs.worldId,
      slug: schema.hubs.slug,
      name: schema.hubs.name,
    })
    .from(schema.hubs)
    .orderBy(asc(schema.hubs.sortOrder), asc(schema.hubs.slug));
}

export async function loadRoomById(db: Db, id: string): Promise<ManagerRoom | undefined> {
  const [room] = await db.select().from(schema.rooms).where(eq(schema.rooms.id, id)).limit(1);
  return room;
}

export async function createStaffRoom(db: Db, form: NormalizedRoomForm): Promise<string> {
  const inserted = await db
    .insert(schema.rooms)
    .values({
      worldId: form.worldId,
      hubId: form.hubId,
      path: form.path,
      name: form.name,
      description: form.description,
      visibility: form.visibility,
      isEntry: form.isEntry,
      isListed: form.isListed,
      editorVisible: form.editorVisible,
      sortOrder: form.sortOrder,
      overlayPolicy: form.overlayPolicy,
      source: "staff",
    })
    .returning({ id: schema.rooms.id });
  return inserted[0]!.id;
}

// Optimistic concurrency without a schema change: the write only lands when the
// row's updatedAt still matches the value the edit form was rendered against, so
// two concurrent staff edits cannot silently overwrite each other. The DB stores
// microseconds but pg surfaces millisecond Dates, so seeded/default-now() rows
// would never round-trip an exact equality — both sides compare ms-truncated.
export async function updateRoom(
  db: Db,
  id: string,
  form: NormalizedRoomForm,
  expectedUpdatedAt: string,
): Promise<boolean> {
  const updated = await db
    .update(schema.rooms)
    .set({
      hubId: form.hubId,
      name: form.name,
      description: form.description,
      visibility: form.visibility,
      isEntry: form.isEntry,
      isListed: form.isListed,
      editorVisible: form.editorVisible,
      sortOrder: form.sortOrder,
      overlayPolicy: form.overlayPolicy,
      // Always advance past the expected version (the repository nextMutationTime
      // idiom), so a replayed form can never re-match its own save.
      updatedAt: new Date(Math.max(Date.now(), new Date(expectedUpdatedAt).getTime() + 1)),
    })
    .where(
      and(
        eq(schema.rooms.id, id),
        sql`date_trunc('milliseconds', ${schema.rooms.updatedAt}) = ${new Date(expectedUpdatedAt)}`,
      ),
    )
    .returning({ id: schema.rooms.id });
  return updated.length > 0;
}

// Persist the staff-supplied reason and only act on a currently-active room, so a
// stale/already-retired id is reported (returns false) instead of a silent no-op
// that the UI would still announce as success.
/** The registry-facing projection recorded in audit from/to states. */
export function roomAuditState(room: {
  name: string;
  visibility: string;
  isEntry: boolean;
  isListed: boolean;
  editorVisible: boolean;
  sortOrder: number;
  hubId?: string | null;
  overlayPolicy?: string;
  retiredAt?: Date | null;
}): Record<string, unknown> {
  return {
    name: room.name,
    visibility: room.visibility,
    isEntry: room.isEntry,
    isListed: room.isListed,
    editorVisible: room.editorVisible,
    sortOrder: room.sortOrder,
    hubId: room.hubId ?? null,
    overlayPolicy: room.overlayPolicy ?? null,
    retired: room.retiredAt != null,
  };
}

export interface RoomAuditEntry {
  roomId: string;
  actorKind: "system" | "staff";
  actorPlayerId?: string | null;
  action: string;
  fromState?: Record<string, unknown> | null;
  toState?: Record<string, unknown> | null;
  reason?: string | null;
}

/** Append-only registry history (3C — the asset-audit pattern on rooms).
 * Never throws into the caller's write path: an audit insert failure is
 * logged by the caller, not allowed to roll back the user's change, because
 * the table's immutability trigger makes partial retries safe. */
export async function writeRoomAudit(db: Db, entry: RoomAuditEntry): Promise<void> {
  await db.insert(schema.roomRegistryAudit).values({
    roomId: entry.roomId,
    actorKind: entry.actorKind,
    actorPlayerId: entry.actorPlayerId ?? null,
    action: entry.action,
    fromState: entry.fromState ?? null,
    toState: entry.toState ?? null,
    reason: entry.reason ?? null,
  });
}

export async function loadRoomAudit(
  db: Db,
  roomId: string,
  limit = 20,
): Promise<
  Array<{
    action: string;
    actorKind: string;
    actorName: string | null;
    fromState: Record<string, unknown> | null;
    toState: Record<string, unknown> | null;
    reason: string | null;
    createdAt: Date;
  }>
> {
  const rows = await db
    .select({
      action: schema.roomRegistryAudit.action,
      actorKind: schema.roomRegistryAudit.actorKind,
      actorName: schema.players.displayName,
      fromState: schema.roomRegistryAudit.fromState,
      toState: schema.roomRegistryAudit.toState,
      reason: schema.roomRegistryAudit.reason,
      createdAt: schema.roomRegistryAudit.createdAt,
    })
    .from(schema.roomRegistryAudit)
    .leftJoin(schema.players, eq(schema.players.id, schema.roomRegistryAudit.actorPlayerId))
    .where(eq(schema.roomRegistryAudit.roomId, roomId))
    .orderBy(desc(schema.roomRegistryAudit.createdAt))
    .limit(limit);
  return rows;
}

/** Bulk visibility/listing writers (the /rooms/bulk route): direct updates
 * on CURRENT state — bulk deliberately skips per-row OCC (the prop-assets
 * precedent), and the route excludes the arrival room before calling. */
export async function bulkSetRoomVisibility(
  db: Db,
  ids: string[],
  visibility: "public" | "staff",
): Promise<number> {
  if (!ids.length) return 0;
  const rows = await db
    .update(schema.rooms)
    .set({ visibility, updatedAt: new Date() })
    .where(and(inArray(schema.rooms.id, ids), isNull(schema.rooms.retiredAt)))
    .returning({ id: schema.rooms.id });
  return rows.length;
}

export async function bulkSetRoomListed(db: Db, ids: string[], isListed: boolean): Promise<number> {
  if (!ids.length) return 0;
  const rows = await db
    .update(schema.rooms)
    .set({ isListed, updatedAt: new Date() })
    .where(and(inArray(schema.rooms.id, ids), isNull(schema.rooms.retiredAt)))
    .returning({ id: schema.rooms.id });
  return rows.length;
}

export async function bulkRetireRooms(db: Db, ids: string[], reason: string): Promise<number> {
  if (!ids.length) return 0;
  const rows = await db
    .update(schema.rooms)
    .set({ retiredAt: new Date(), retiredReason: reason, isListed: false, updatedAt: new Date() })
    .where(and(inArray(schema.rooms.id, ids), isNull(schema.rooms.retiredAt)))
    .returning({ id: schema.rooms.id });
  return rows.length;
}

export async function retireRoom(db: Db, id: string, reason: string): Promise<boolean> {
  const retired = await db
    .update(schema.rooms)
    .set({ retiredAt: new Date(), retiredReason: reason, updatedAt: new Date() })
    .where(and(eq(schema.rooms.id, id), isNull(schema.rooms.retiredAt)))
    .returning({ id: schema.rooms.id });
  return retired.length > 0;
}

export async function createStaffHub(db: Db, input: NewStaffHub): Promise<void> {
  await db.insert(schema.hubs).values({
    worldId: input.worldId,
    slug: input.slug,
    name: input.name,
    visibility: input.visibility,
    source: "staff",
  });
}
