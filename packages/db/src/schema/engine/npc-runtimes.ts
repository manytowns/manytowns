import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { characters } from "./characters.ts";
import { npcRuntimeState } from "./enums.ts";
import type { NpcScheduleWindow } from "./npcs.ts";
import { players } from "./players.ts";

/**
 * Layer-2 NPC browser runtimes.
 *
 * These rows bind a supervised browser to one system-actor account and one of
 * that account's characters. They remain separate from the layer-1 `npcs`
 * presentation registry, whose dialogue and area constraints do not describe
 * a browser actor.
 */
export const npcRuntimes = pgTable(
  "npc_runtimes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull().unique(),
    displayName: text("display_name").notNull(),
    playerId: uuid("player_id").notNull(),
    /** Internal constant used by the composite FK to require an NPC player. */
    playerIsNpc: boolean("player_is_npc").notNull().default(true),
    characterId: uuid("character_id").notNull(),
    roomPath: text("room_path").notNull(),
    scenarioKey: text("scenario_key").notNull(),
    /**
     * When this runtime should be standing. Null means "whenever it is on
     * duty" — there is no separate flag for that, because there is nothing a
     * flag would add that the absence of a window does not already say.
     */
    scheduleWindow: jsonb("schedule_window").$type<NpcScheduleWindow>(),
    /**
     * A summon: be at this station, until this moment, because this person put
     * you there. Deliberately its OWN window rather than reusing
     * `schedule_window`.
     *
     * There used to be a `lifecycle` enum of always/scheduled/summoned, and a
     * summon set it to "summoned" while overwriting `schedule_window` with its
     * own bounds. Both were irreversible: nothing wrote the lifecycle back, and
     * the schedule it replaced was simply gone. That column was also entirely
     * derivable from these fields — an active summon, else a schedule, else
     * always — so it described the data rather than adding to it, and its check
     * constraints tied it to exactly the columns that would derive it.
     *
     * An overlay expires and the runtime returns to its own shift, because
     * nothing about that shift was ever touched.
     */
    summonStartsAt: timestamp("summon_starts_at", { withTimezone: true }),
    summonEndsAt: timestamp("summon_ends_at", { withTimezone: true }),
    /**
     * Whether this summon should take the runtime back OFF duty when it ends.
     * Summoning must set `enabled` (the supervisor launches nothing else), so
     * without this record a summon of an off-duty NPC would leave it standing
     * shifts forever — the same overwrite-what-you-borrowed bug the summon
     * window columns exist to prevent for the schedule. True means "restore
     * off duty"; the lazy apply flips it false once honored; an explicit staff
     * duty toggle also clears it, because a human's answer outranks a
     * posting's bookkeeping.
     */
    summonRestoresEnabled: boolean("summon_restores_enabled"),
    stationX: integer("station_x"),
    stationY: integer("station_y"),
    stationFacing: text("station_facing").$type<"north" | "south" | "east" | "west">(),
    summonedByPlayerId: uuid("summoned_by_player_id"),
    possessedByPlayerId: uuid("possessed_by_player_id"),
    possessionStartedAt: timestamp("possession_started_at", { withTimezone: true }),
    possessionExpiresAt: timestamp("possession_expires_at", { withTimezone: true }),
    possessionReason: text("possession_reason"),
    /** Exact server-issued Authentik session bound through the supervisor API. */
    supervisorSessionUuid: uuid("supervisor_session_uuid").unique(),
    requireAudience: boolean("require_audience").notNull().default(true),
    speechGapSeconds: integer("speech_gap_seconds"),
    startOffsetSeconds: integer("start_offset_seconds"),
    enabled: boolean("enabled").notNull().default(false),
    state: npcRuntimeState("state").notNull().default("stopped"),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    lastError: text("last_error"),
    restartCount: integer("restart_count").notNull().default(0),
    /**
     * Fencing token for the browser launch that currently owns this runtime.
     * A supervisor reserves a fresh id BEFORE creating a browser, and every
     * later status report for that launch must present it. Without this, any
     * supervisor holding the shared token could acknowledge another
     * supervisor's stop, because status writes were keyed only by runtime key.
     * Null means no launch holds the runtime. The newest reservation always
     * wins so a crashed supervisor cannot strand the row forever.
     */
    supervisorLaunchId: uuid("supervisor_launch_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("npc_runtimes_room_path_idx").on(t.roomPath),
    foreignKey({
      name: "npc_runtimes_npc_player_fk",
      columns: [t.playerId, t.playerIsNpc],
      foreignColumns: [players.id, players.isNpc],
    }).onDelete("restrict"),
    foreignKey({
      name: "npc_runtimes_character_owner_fk",
      columns: [t.playerId, t.characterId],
      foreignColumns: [characters.playerId, characters.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "npc_runtimes_summoned_by_player_fk",
      columns: [t.summonedByPlayerId],
      foreignColumns: [players.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "npc_runtimes_possessed_by_player_fk",
      columns: [t.possessedByPlayerId],
      foreignColumns: [players.id],
    }).onDelete("restrict"),
    check("npc_runtimes_key_slug", sql`${t.key} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check("npc_runtimes_display_name_nonempty", sql`btrim(${t.displayName}) <> ''`),
    check("npc_runtimes_player_is_npc_true", sql`${t.playerIsNpc} = true`),
    check("npc_runtimes_room_path_nonempty", sql`btrim(${t.roomPath}) <> ''`),
    check("npc_runtimes_scenario_key_slug", sql`${t.scenarioKey} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check(
      "npc_runtimes_last_error_nonempty",
      sql`${t.lastError} IS NULL OR btrim(${t.lastError}) <> ''`,
    ),
    check(
      "npc_runtimes_schedule_window_valid",
      sql`${t.scheduleWindow} IS NULL OR CASE
        WHEN jsonb_typeof(${t.scheduleWindow}) = 'object'
          AND NOT (${t.scheduleWindow} ? 'kind')
          AND jsonb_typeof(${t.scheduleWindow}->'startsAt') = 'string'
          AND jsonb_typeof(${t.scheduleWindow}->'endsAt') = 'string'
        THEN (${t.scheduleWindow}->>'startsAt')::timestamptz
          < (${t.scheduleWindow}->>'endsAt')::timestamptz
        WHEN jsonb_typeof(${t.scheduleWindow}) = 'object'
          AND jsonb_typeof(${t.scheduleWindow}->'kind') = 'string'
          AND ${t.scheduleWindow}->>'kind' = 'daily'
          AND jsonb_typeof(${t.scheduleWindow}->'startTime') = 'string'
          AND jsonb_typeof(${t.scheduleWindow}->'endTime') = 'string'
        THEN ${t.scheduleWindow}->>'startTime' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          AND ${t.scheduleWindow}->>'endTime' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          AND ${t.scheduleWindow}->>'startTime' <> ${t.scheduleWindow}->>'endTime'
        ELSE false
      END`,
    ),
    check(
      "npc_runtimes_summon_all_or_none",
      sql`(${t.summonStartsAt} IS NULL AND ${t.summonEndsAt} IS NULL
           AND ${t.stationX} IS NULL AND ${t.stationY} IS NULL
           AND ${t.stationFacing} IS NULL AND ${t.summonedByPlayerId} IS NULL
           AND ${t.summonRestoresEnabled} IS NULL)
        OR (${t.summonStartsAt} IS NOT NULL AND ${t.summonEndsAt} IS NOT NULL
           AND ${t.stationX} IS NOT NULL AND ${t.stationY} IS NOT NULL
           AND ${t.stationFacing} IS NOT NULL AND ${t.summonedByPlayerId} IS NOT NULL
           AND ${t.summonRestoresEnabled} IS NOT NULL)`,
    ),
    check(
      "npc_runtimes_summon_window_ordered",
      sql`${t.summonStartsAt} IS NULL OR ${t.summonEndsAt} > ${t.summonStartsAt}`,
    ),
    check(
      "npc_runtimes_summon_window_finite",
      sql`${t.summonStartsAt} IS NULL
        OR (isfinite(${t.summonStartsAt}) AND isfinite(${t.summonEndsAt}))`,
    ),
    check(
      "npc_runtimes_summon_window_bounded",
      sql`${t.summonStartsAt} IS NULL
        OR ${t.summonEndsAt} <= ${t.summonStartsAt} + interval '1 day'`,
    ),
    check(
      "npc_runtimes_station_coordinates_nonnegative",
      sql`(${t.stationX} IS NULL OR ${t.stationX} >= 0)
        AND (${t.stationY} IS NULL OR ${t.stationY} >= 0)`,
    ),
    check(
      "npc_runtimes_station_facing_valid",
      sql`${t.stationFacing} IS NULL OR ${t.stationFacing} IN ('north', 'south', 'east', 'west')`,
    ),
    check(
      "npc_runtimes_possession_all_or_none",
      sql`(${t.possessedByPlayerId} IS NULL
          AND ${t.possessionStartedAt} IS NULL
          AND ${t.possessionExpiresAt} IS NULL
          AND ${t.possessionReason} IS NULL)
        OR (${t.possessedByPlayerId} IS NOT NULL
          AND ${t.possessionStartedAt} IS NOT NULL
          AND ${t.possessionExpiresAt} IS NOT NULL
          AND ${t.possessionReason} IS NOT NULL)`,
    ),
    check(
      "npc_runtimes_possession_expires_after_started",
      sql`${t.possessionStartedAt} IS NULL
        OR ${t.possessionExpiresAt} > ${t.possessionStartedAt}`,
    ),
    check(
      "npc_runtimes_possession_timestamps_finite",
      sql`${t.possessionStartedAt} IS NULL
        OR (isfinite(${t.possessionStartedAt}) AND isfinite(${t.possessionExpiresAt}))`,
    ),
    check(
      "npc_runtimes_possession_duration_bounded",
      sql`${t.possessionStartedAt} IS NULL
        OR ${t.possessionExpiresAt} <= ${t.possessionStartedAt} + interval '1 day'`,
    ),
    check(
      "npc_runtimes_possession_reason_nonempty",
      sql`${t.possessionReason} IS NULL OR btrim(${t.possessionReason}) <> ''`,
    ),
    check(
      "npc_runtimes_possession_reason_bounded",
      sql`${t.possessionReason} IS NULL OR char_length(${t.possessionReason}) <= 500`,
    ),
    check(
      "npc_runtimes_possession_excludes_supervisor_session",
      sql`${t.possessedByPlayerId} IS NULL OR ${t.supervisorSessionUuid} IS NULL`,
    ),
    check(
      "npc_runtimes_speech_gap_seconds_nonnegative",
      sql`${t.speechGapSeconds} IS NULL OR ${t.speechGapSeconds} >= 0`,
    ),
    check(
      "npc_runtimes_start_offset_seconds_nonnegative",
      sql`${t.startOffsetSeconds} IS NULL OR ${t.startOffsetSeconds} >= 0`,
    ),
    check("npc_runtimes_restart_count_nonnegative", sql`${t.restartCount} >= 0`),
    check("npc_runtimes_updated_after_created", sql`${t.updatedAt} >= ${t.createdAt}`),
  ],
);
