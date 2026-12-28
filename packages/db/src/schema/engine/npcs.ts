import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { npcLifecycle } from "./enums.ts";

/** One ordered, environment-presented line. It is not player speech. */
export interface NpcDialogueLine {
  text: string;
}

/** Inclusive start and exclusive end encoded as ISO timestamps by registry callers. */
export interface NpcAbsoluteScheduleWindow {
  startsAt: string;
  endsAt: string;
}

/** A recurring inclusive-start, exclusive-end window in the world time zone. */
export interface NpcDailyScheduleWindow {
  kind: "daily";
  startTime: string;
  endTime: string;
}

export type NpcScheduleWindow = NpcAbsoluteScheduleWindow | NpcDailyScheduleWindow;

/**
 * Layer-1 NPC registry.
 *
 * These rows drive local map-script presentation only. They deliberately do
 * not reference players: a layer-1 NPC has no account, browser, presence,
 * movement, or speech identity.
 */
export const npcs = pgTable(
  "npcs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull().unique(),
    displayName: text("display_name").notNull(),
    roomPath: text("room_path").notNull(),
    areaName: text("area_name").notNull(),
    lines: jsonb("lines").$type<NpcDialogueLine[]>().notNull(),
    lifecycle: npcLifecycle("lifecycle").notNull().default("always"),
    scheduleWindow: jsonb("schedule_window").$type<NpcScheduleWindow>(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("npcs_room_path_idx").on(t.roomPath),
    check("npcs_key_slug", sql`${t.key} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check("npcs_display_name_nonempty", sql`btrim(${t.displayName}) <> ''`),
    check("npcs_room_path_nonempty", sql`btrim(${t.roomPath}) <> ''`),
    check("npcs_area_name_nonempty", sql`btrim(${t.areaName}) <> ''`),
    check(
      "npcs_lines_nonempty_array",
      sql`jsonb_typeof(${t.lines}) = 'array' AND jsonb_array_length(${t.lines}) > 0`,
    ),
    check(
      "npcs_lines_entries_valid",
      sql`NOT jsonb_path_exists(${t.lines}, '$[*] ? (@.type() != "object" || !exists(@.text) || @.text.type() != "string" || @.text like_regex "^[[:space:]]*$")')`,
    ),
    check(
      "npcs_schedule_window_lifecycle",
      sql`(${t.lifecycle} = 'scheduled') = (${t.scheduleWindow} IS NOT NULL)`,
    ),
    check(
      "npcs_schedule_window_valid",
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
    check("npcs_updated_after_created", sql`${t.updatedAt} >= ${t.createdAt}`),
  ],
);
