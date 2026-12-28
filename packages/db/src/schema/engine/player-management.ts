import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  jsonb,
  integer,
  pgEnum,
  pgTable,
  pgView,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { players } from "./players.ts";

export const playerBanScope = pgEnum("player_ban_scope", ["world", "room"]);

/**
 * Durable platform moderation authority. What the game shows only mirrors it;
 * room entry always evaluates these rows directly so a restart cannot lift a ban.
 */
export const playerBans = pgTable(
  "player_bans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    scope: playerBanScope("scope").notNull().default("world"),
    /** Full canonical play URI for a room-scoped ban; null for world scope. */
    roomUrl: text("room_url"),
    reason: text("reason").notNull(),
    issuedByPlayerId: uuid("issued_by_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    liftedAt: timestamp("lifted_at", { withTimezone: true }),
    liftedByPlayerId: uuid("lifted_by_player_id").references(() => players.id, {
      onDelete: "restrict",
    }),
    liftedReason: text("lifted_reason"),
  },
  (t) => [
    index("player_bans_player_active_idx").on(t.playerId, t.liftedAt, t.expiresAt),
    index("player_bans_room_active_idx").on(t.roomUrl, t.liftedAt, t.expiresAt),
    check("player_bans_reason_nonempty", sql`btrim(${t.reason}) <> ''`),
    check(
      "player_bans_scope_room_pair",
      sql`(${t.scope} = 'world' AND ${t.roomUrl} IS NULL) OR
          (${t.scope} = 'room' AND ${t.roomUrl} IS NOT NULL AND btrim(${t.roomUrl}) <> '')`,
    ),
    check(
      "player_bans_expiry_after_issue",
      sql`${t.expiresAt} IS NULL OR ${t.expiresAt} > ${t.issuedAt}`,
    ),
    check(
      "player_bans_lift_fields",
      sql`(${t.liftedAt} IS NULL AND ${t.liftedByPlayerId} IS NULL AND ${t.liftedReason} IS NULL) OR
          (${t.liftedAt} IS NOT NULL AND ${t.liftedByPlayerId} IS NOT NULL AND
           ${t.liftedReason} IS NOT NULL AND btrim(${t.liftedReason}) <> '')`,
    ),
    check(
      "player_bans_lift_after_issue",
      sql`${t.liftedAt} IS NULL OR ${t.liftedAt} >= ${t.issuedAt}`,
    ),
  ],
);

/**
 * Append-only staff action history. External Authentik/game/Matrix operations use
 * a shared correlation id and separate requested/succeeded/failed rows so a
 * remote write is never misrepresented as transactionally coupled to Postgres.
 */
export const playerAdminAudit = pgTable(
  "player_admin_audit",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    correlationId: uuid("correlation_id").notNull().defaultRandom(),
    actorPlayerId: uuid("actor_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    targetPlayerId: uuid("target_player_id").references(() => players.id, {
      // Audit rows are immutable; deleting an audited platform identity is an
      // explicit tombstoning problem, not an FK-driven audit rewrite.
      onDelete: "restrict",
    }),
    /** Retains a nonsecret identity key even when no platform row exists. */
    targetAuthentikSub: text("target_authentik_sub"),
    action: text("action").notNull(),
    outcome: text("outcome").notNull().default("succeeded"),
    before: jsonb("before"),
    after: jsonb("after"),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("player_admin_audit_target_created_idx").on(t.targetPlayerId, t.createdAt),
    index("player_admin_audit_actor_created_idx").on(t.actorPlayerId, t.createdAt),
    index("player_admin_audit_correlation_idx").on(t.correlationId, t.createdAt),
    index("player_admin_audit_target_sub_action_created_idx").on(
      t.targetAuthentikSub,
      t.action,
      t.createdAt,
    ),
    index("player_admin_audit_action_outcome_created_idx").on(
      t.action,
      t.outcome,
      t.createdAt,
    ),
    check("player_admin_audit_action_nonempty", sql`btrim(${t.action}) <> ''`),
    check(
      "player_admin_audit_outcome_known",
      sql`${t.outcome} IN ('requested', 'succeeded', 'failed')`,
    ),
    check("player_admin_audit_reason_nonempty", sql`btrim(${t.reason}) <> ''`),
    check(
      "player_admin_audit_target_present",
      sql`${t.targetPlayerId} IS NOT NULL OR coalesce(btrim(${t.targetAuthentikSub}), '') <> ''`,
    ),
  ],
);

/** Latest successful room-access observation, used only as degraded presence. */
export const playerRoomPresence = pgTable(
  "player_room_presence",
  {
    playerId: uuid("player_id")
      .primaryKey()
      .references(() => players.id, { onDelete: "cascade" }),
    roomUrl: text("room_url").notNull(),
    lastAccessAt: timestamp("last_access_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("player_room_presence_access_idx").on(t.lastAccessAt),
    check("player_room_presence_room_nonempty", sql`btrim(${t.roomUrl}) <> ''`),
    check(
      "player_room_presence_updated_after_access",
      sql`${t.updatedAt} >= ${t.lastAccessAt}`,
    ),
  ],
);

/**
 * SQL-backed roster read model. Authentik remains an API sweep, while platform
 * counts and degraded presence are computed once in Postgres instead of loading
 * entire supporting tables into every manager request.
 */
export const playerManagementPlatformSummary = pgView(
  "player_management_platform_summary",
  {
    playerId: uuid("player_id").notNull(),
    characterCount: integer("character_count").notNull(),
    activeBanCount: integer("active_ban_count").notNull(),
    roomUrl: text("room_url"),
    roomObservedAt: timestamp("room_observed_at", { withTimezone: true }),
    feedbackObservedAt: timestamp("feedback_observed_at", { withTimezone: true }),
  },
).as(sql`
  SELECT
    player.id AS player_id,
    (
      SELECT count(*)::integer
      FROM characters AS character
      WHERE character.player_id = player.id
    ) AS character_count,
    (
      SELECT count(*)::integer
      FROM player_bans AS ban
      WHERE ban.player_id = player.id
        AND ban.lifted_at IS NULL
        AND (ban.expires_at IS NULL OR ban.expires_at > CURRENT_TIMESTAMP)
    ) AS active_ban_count,
    room.room_url,
    room.last_access_at AS room_observed_at,
    feedback.last_seen_at AS feedback_observed_at
  FROM players AS player
  LEFT JOIN player_room_presence AS room ON room.player_id = player.id
  LEFT JOIN feedback_player_presence AS feedback ON feedback.player_id = player.id
`);

/**
 * Platform half of the cross-store identity lint. Authentik remains an API
 * sweep, while canonical platform anchors are projected by SQL so lint never
 * grows into an application-side scan of unrelated player tables.
 */
export const playerIdentityLintPlatform = pgView("player_identity_lint_platform", {
  id: uuid("id").notNull(),
  authentikSub: text("authentik_sub").notNull(),
  email: text("email").notNull(),
  displayName: text("display_name").notNull(),
  isStaff: boolean("is_staff").notNull(),
  isGm: boolean("is_gm").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
}).as(sql`
  SELECT
    player.id,
    player.authentik_sub,
    player.email,
    player.display_name,
    player.is_staff,
    player.is_gm,
    player.created_at,
    player.updated_at
  FROM players AS player
`);
