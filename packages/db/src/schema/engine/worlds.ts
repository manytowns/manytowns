import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { overlayPolicy, registryAuditActorKind, roomSource, roomVisibility } from "./enums.ts";
import { players } from "./players.ts";
import { modules } from "./events.ts";

/**
 * The room registry — Map Manager. A canonical, DB-backed replacement
 * for a hardcoded list:
 * worlds → hubs → rooms.
 *
 * ONE source of truth for "what rooms exist": navigable rooms (source "compiler",
 * seeded from world-registry and later reconciled from the compiler's room
 * manifest), staff-created rooms ("staff", via the manager UI), and module
 * antechambers ("module", linked to their owning module). Module ACCESS gating
 * still lives in /api/room/access checkModuleGate — unchanged; this
 * table only unifies the registry, not the gate.
 *
 * NOTE (do not edit world-registry.ts to switch consumers over): it is inside the
 * compiler-fingerprint closure (packages/db/src is too — this file changing forces
 * a golden re-bless). world-registry.ts stays as the differential-test oracle.
 */
export const worlds = pgTable(
  "worlds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    description: text("description"),
    // The world boundary is still one hardcoded group in
    // /api/room/access, so multi-world is dormant scaffolding until a
    // later phase makes group/world per-room. Exactly one default world.
    isDefault: boolean("is_default").notNull().default(false),
    /** Whether players have an out-of-character chat across all towns. Staff switch it in the game. */
    allTownsChat: boolean("all_towns_chat").notNull().default(true),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // At most one default world (partial unique — only rows where is_default).
    uniqueIndex("worlds_one_default").on(t.isDefault).where(sql`${t.isDefault}`),
  ],
);

export const hubs = pgTable(
  "hubs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    worldId: uuid("world_id")
      .notNull()
      .references(() => worlds.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    visibility: roomVisibility("visibility").notNull().default("public"),
    sortOrder: integer("sort_order").notNull().default(0),
    source: roomSource("source").notNull().default("staff"),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("hubs_world_slug_unique").on(t.worldId, t.slug),
    // Composite-FK target for rooms.(worldId, hubId).
    unique("hubs_world_id_id_unique").on(t.worldId, t.id),
    index("hubs_world_idx").on(t.worldId),
  ],
);

export const rooms = pgTable(
  "rooms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    worldId: uuid("world_id")
      .notNull()
      .references(() => worlds.id, { onDelete: "cascade" }),
    // Nullable: gated module antechambers (and future dynamic rooms) need not
    // belong to a navigable hub. The composite FK below is MATCH SIMPLE, so a null
    // hubId is simply unenforced (the room has no hub).
    hubId: uuid("hub_id"),
    // Unification link: a module antechamber is a room with source "module" +
    // moduleId set + path = the module's wa_room_slug. On module delete we unlink
    // (keep the row so the manager can retire it), never cascade-delete the room.
    moduleId: uuid("module_id").references(() => modules.id, { onDelete: "set null" }),
    // "maps/*.wam" (no leading slash) — the game room join key AND the map-storage
    // object key the reconciliation view joins against.
    path: text("path").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    visibility: roomVisibility("visibility").notNull().default("public"),
    // Mirror RoomDefinition semantics: only listed===false / editorVisible===false
    // exclude, so both default true; entry defaults false.
    isEntry: boolean("is_entry").notNull().default(false),
    isListed: boolean("is_listed").notNull().default(true),
    editorVisible: boolean("editor_visible").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    source: roomSource("source").notNull().default("staff"),
    // How the deploy treats this room's .wam overlay. Defaults to
    // 'regenerate' (today's wipe-on-deploy) so existing rooms are unchanged until
    // staff opt one into 'merge'/'frozen' to keep in-game edits across deploys.
    // Default "merge": a room created outside the world spec (activation
    // drafts, manual rows) must never default to the wipe direction — staff
    // editor work survives deploys unless a room OPTS INTO regenerate (QA
    // rooms do, explicitly, via the spec).
    overlayPolicy: overlayPolicy("overlay_policy").notNull().default("merge"),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    // Staff-supplied justification captured at retire time (mirrors the asset
    // registries, assets.ts retiredReason) — the retire UI requires a reason, so
    // it must be persisted rather than discarded. Cleared on restore.
    retiredReason: text("retired_reason"),
    /** Stamped by every manifest activation that lists this room's path —
     * a room whose stamp stops advancing is orphaned from the build even
     * while its stale served file still answers 200. */
    lastSeenInManifestAt: timestamp("last_seen_in_manifest_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("rooms_world_path_unique").on(t.worldId, t.path),
    index("rooms_world_hub_idx").on(t.worldId, t.hubId),
    index("rooms_module_idx").on(t.moduleId),
    foreignKey({
      name: "rooms_hub_fk",
      columns: [t.worldId, t.hubId],
      foreignColumns: [hubs.worldId, hubs.id],
    }).onDelete("cascade"),
  ],
);

/**
 * Authoritative room-registry history (audit 3C — the asset_registry_audit
 * pattern applied to rooms): visibility flips, entry/listing changes,
 * retire/restore, and activation-created rows are player-facing
 * access-control changes and must be attributable. `roomId` intentionally is
 * not a foreign key (audit history outlives any future hard delete); the
 * immutable trigger (migration guard) blocks UPDATE, DELETE, and TRUNCATE.
 */
export const roomRegistryAudit = pgTable(
  "room_registry_audit",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    roomId: uuid("room_id").notNull(),
    actorKind: registryAuditActorKind("actor_kind").notNull(),
    actorPlayerId: uuid("actor_player_id").references(() => players.id, {
      onDelete: "restrict",
    }),
    action: text("action").notNull(),
    fromState: jsonb("from_state").$type<Record<string, unknown>>(),
    toState: jsonb("to_state").$type<Record<string, unknown>>(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("room_registry_audit_room_created_idx").on(t.roomId, t.createdAt),
    index("room_registry_audit_actor_created_idx").on(t.actorPlayerId, t.createdAt),
    check("room_registry_audit_action_nonempty", sql`btrim(${t.action}) <> ''`),
  ],
);
