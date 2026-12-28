import {
  boolean,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * A player account = an Authentik identity. Players own characters; crafting
 * hours and reward caps are PER PLAYER, not per character.
 */
export const playerColumns = {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Current Authentik OIDC `sub`; a provisional one may converge. */
  authentikSub: text("authentik_sub").notNull().unique(),
  /**
   * Durable game identity written into personal-area ownerId.
   *
   * Existing rows and omitted inserts retain the initial Authentik subject
   * that the game receives. Unlike authentikSub, this value never changes when a
   * provisional subject converges onto a canonical OIDC subject.
   */
  gameUserUuid: text("game_user_uuid")
    .notNull()
    .$defaultFn(() => sql`NULL`)
    .unique(),
  /** Canonical lowercase identity email. The functional index also rejects case collisions. */
  email: text("email").notNull(),
  displayName: text("display_name").notNull(),
  isStaff: boolean("is_staff").notNull().default(false),
  isGm: boolean("is_gm").notNull().default(false),
  isNpc: boolean("is_npc").notNull().default(false),
  /** Local fail-closed mirror for manager-controlled Authentik activation. */
  identityActive: boolean("identity_active").notNull().default(true),
  /** Rotated whenever staff revoke browser/room-token authority. */
  roomTokenVersion: integer("room_token_version").notNull().default(0),
  /** Cleared only by a fresh trusted forward-auth request after revocation. */
  roomTokenReauthRequired: boolean("room_token_reauth_required").notNull().default(false),
  /** Authentik `auth_time` must be strictly newer than this revocation boundary. */
  roomTokenReauthAfter: timestamp("room_token_reauth_after", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /**
   * A retired NPC identity that could not be deleted outright.
   *
   * Retirement deletes the account and every row that is purely this NPC's
   * own footprint, then deletes the player too — unless something retained
   * still points at it, which the schema enforces with ON DELETE restrict
   * nearly everywhere. A player report, a whisper, or a staff audit row is
   * exactly the history that must survive the NPC it describes, so the row
   * stays and carries this instead. See player_admin_audit.target_player_id:
   * "deleting an audited platform identity is an explicit tombstoning
   * problem". This column is that tombstone.
   */
  retiredAt: timestamp("retired_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const players = pgTable(
  "players",
  playerColumns,
  (t) => [
    unique("players_id_is_npc_unique").on(t.id, t.isNpc),
    uniqueIndex("players_email_lower_unique")
      .on(sql`lower(${t.email})`)
      .where(sql`btrim(${t.email}) <> ''`),
    check("players_email_canonical", sql`${t.email} = lower(btrim(${t.email}))`),
    check(
      "players_game_user_uuid_valid",
      sql`char_length(${t.gameUserUuid}) BETWEEN 1 AND 512
          AND ${t.gameUserUuid} = btrim(${t.gameUserUuid})
          AND ${t.gameUserUuid} !~ '[[:cntrl:]]'`,
    ),
    // Retirement is the NPC lifecycle. A human account leaves through the
    // player-management paths, which have their own review and appeal shape;
    // letting this flag reach one would hide a person with no such review.
    check("players_retired_is_npc", sql`${t.retiredAt} IS NULL OR ${t.isNpc} = true`),
    check("players_room_token_version_nonnegative", sql`${t.roomTokenVersion} >= 0`),
    check(
      "players_room_token_reauth_pair",
      sql`${t.roomTokenReauthRequired} = (${t.roomTokenReauthAfter} IS NOT NULL)`,
    ),
  ],
);

