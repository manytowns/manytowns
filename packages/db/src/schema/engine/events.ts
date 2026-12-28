import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { moduleSignupStatus } from "./enums.ts";
import { characters } from "./characters.ts";
import type { DoorOpener } from "./doors.ts";
import { players } from "./players.ts";

/** What staff chose for one game about how the town hears what became of its modules. */
export interface TownWordSettings {
  /** The three places a line can go. Each works by itself. */
  board: boolean;
  caller: boolean;
  schedule: boolean;
  /** The NPC who calls the news, by its runtime key; null for the town's own crier. */
  callerKey: string | null;
  /** Said before each line. */
  intro: string;
  /** The caller's usual lines that it leaves out during this game. */
  leftOut: string[];
  /** Lines it says between the news during this game only. */
  added: string[];
}

/** A weekend-long virtual event. */
export const eventColumns = {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  startsOn: date("starts_on").notNull(),
  endsOn: date("ends_on").notNull(),
  /** Staff's notes for next time, on the game report. */
  notes: text("notes"),
  /** When the game runs. An event without them is a record, never the hosted game. */
  startsAt: timestamp("starts_at", { withTimezone: true }),
  endsAt: timestamp("ends_at", { withTimezone: true }),
  /** One line from staff to everybody in the game, until they take it down. */
  announcement: text("announcement"),
  announcedAt: timestamp("announced_at", { withTimezone: true }),
  /** Null until staff change something: everything on, and the caller's usual lines. */
  townWord: jsonb("town_word").$type<TownWordSettings>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const events = pgTable("events", eventColumns);

/**
 * One thing on a game's schedule. A module is played at a table and
 * meets here in the room behind one of the lobby's doors; the other kinds only tell
 * players what is on and where.
 */
export const moduleColumns = {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "cascade" }),
  kind: text("kind")
    .$type<"module" | "scene" | "social" | "break" | "meeting">()
    .notNull()
    .default("module"),
  name: text("name").notNull(),
  description: text("description"),
  /** Where everything but a module or a meeting happens, in words. */
  place: text("place"),
  /**
   * A meeting only: the group whose members get in, beside the people
   * staff picked (its sign-ups). Null: only the people staff picked.
   */
  openTo: jsonb("open_to").$type<DoorOpener | null>(),
  wave: integer("wave"),
  startsAt: timestamp("starts_at", { withTimezone: true }),
  endsAt: timestamp("ends_at", { withTimezone: true }),
  /** When its time last changed, and what it was before, for the inbox of who signed up. */
  retimedAt: timestamp("retimed_at", { withTimezone: true }),
  retimedFrom: timestamp("retimed_from", { withTimezone: true }),
  /** The lobby door it is behind. The server hands these out (game-schedule.ts). */
  door: integer("door"),
  doorPinned: boolean("door_pinned").notNull().default(false),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  /** What the town hears about it afterwards. */
  outcome: text("outcome"),
  /** When that line came in. Changing its words later leaves this alone. */
  outcomeAt: timestamp("outcome_at", { withTimezone: true }),
  /** For staff, on the game report: which of its sheet's endings it came to, in words. */
  ending: text("ending"),
  /** For staff, on the game report: what happened. */
  happened: text("happened"),
  capacity: integer("capacity").notNull().default(6),
  gmPlayerId: uuid("gm_player_id").references(() => players.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const modules = pgTable(
  "modules",
  moduleColumns,
  (t) => [
    check(
      "modules_capacity_range",
      // 99 says that there is no limit.
      sql`${t.capacity} >= 1 AND ${t.capacity} <= 99`,
    ),
    check(
      "modules_kind_known",
      sql`${t.kind} in ('module', 'scene', 'social', 'break', 'meeting')`,
    ),
    check("modules_open_to_meeting", sql`${t.openTo} is null or ${t.kind} = 'meeting'`),
  ],
);

/** Who is in a module. Staff add and remove people here. */
export const moduleSignupColumns = {
  id: uuid("id").primaryKey().defaultRandom(),
  moduleId: uuid("module_id")
    .notNull()
    .references(() => modules.id, { onDelete: "cascade" }),
  characterId: uuid("character_id")
    .notNull()
    .references(() => characters.id, { onDelete: "cascade" }),
  /** Staff taking somebody out leaves "withdrawn", so nothing puts them back by itself. */
  status: moduleSignupStatus("status").notNull().default("signed_up"),
  /** When the runner last called them to the table. */
  calledAt: timestamp("called_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
};

export const moduleSignups = pgTable(
  "module_signups",
  moduleSignupColumns,
  (t) => [unique("module_signups_module_character_unique").on(t.moduleId, t.characterId)],
);

/**
 * How long a player was in a game, and at which modules' tables, for staff's game report.
 * Their game says it is there every half minute. Nothing else of where they went is kept.
 */
export const gameAttendance = pgTable(
  "game_attendance",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    /** Who they last came as. */
    characterId: uuid("character_id").references(() => characters.id, { onDelete: "set null" }),
    seconds: integer("seconds").notNull().default(0),
    /** Seconds at the table of each module they played, by its id. */
    tables: jsonb("tables").$type<Record<string, number>>().notNull().default({}),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.playerId] })],
);

/** What a player said about a game once it was over. One who would rather not say has said nothing. */
export const gameFeedback = pgTable(
  "game_feedback",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    /** Kept so that nobody is asked twice. Staff are told it only when `isNamed`. */
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    /** In words, by the question's id (packages/api/src/game-feedback.ts). */
    said: jsonb("said")
      .$type<Record<string, string | string[] | Record<string, string>>>()
      .notNull(),
    isNamed: boolean("is_named").notNull().default(false),
    saidAt: timestamp("said_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.playerId] })],
);
