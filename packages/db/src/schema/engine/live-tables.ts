import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { characters } from "./characters.ts";
import { players } from "./players.ts";

/**
 * A game going on at a table in a room: who has the turn, and everything the game
 * needs to go on after a restart. The api's game-tables.ts plays it.
 *
 * `state` belongs to the game named in `game`. It holds hidden cards, so it is never
 * sent to a browser as it is.
 */
export const liveTables = pgTable(
  "live_tables",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** "maps/*.wam" of the room, and the map area people stand in to play. */
    roomPath: text("room_path").notNull(),
    areaName: text("area_name").notNull(),
    game: text("game").notNull(),
    /** For fun, one local currency a chip, or something in the players' own words. */
    stakes: text("stakes").$type<"fun" | "currency" | "own">().notNull(),
    stakesText: text("stakes_text"),
    state: jsonb("state").$type<unknown>().notNull(),
    /** Number of the last move, so a screen can tell whether anything changed. */
    moves: integer("moves").notNull().default(0),
    /** When whoever has the turn runs out of time; null when nobody has it. */
    turnEndsAt: timestamp("turn_ends_at", { withTimezone: true }),
    startedByPlayerId: uuid("started_by_player_id").references(() => players.id, {
      onDelete: "set null",
    }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    movedAt: timestamp("moved_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("live_tables_one_open_per_area")
      .on(t.roomPath, t.areaName)
      .where(sql`${t.closedAt} is null`),
    index("live_tables_started_idx").on(t.startedAt),
    check("live_tables_stakes_known", sql`${t.stakes} in ('fun', 'currency', 'own')`),
    check("live_tables_own_words", sql`(${t.stakes} = 'own') = (${t.stakesText} is not null)`),
  ],
);

/** Everybody who sat at a table, and how they stand. Kept after they leave. */
export const liveTableSeats = pgTable(
  "live_table_seats",
  {
    tableId: uuid("table_id")
      .notNull()
      .references(() => liveTables.id, { onDelete: "cascade" }),
    characterId: uuid("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    /** The name they played under. */
    name: text("name").notNull(),
    /** Chips taken, and what they are up or down by. */
    bought: integer("bought").notNull().default(0),
    balance: integer("balance").notNull().default(0),
    satAt: timestamp("sat_at", { withTimezone: true }).notNull().defaultNow(),
    leftAt: timestamp("left_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tableId, t.characterId] }),
    index("live_table_seats_player_idx").on(t.playerId, t.satAt),
    check("live_table_seats_bought_not_negative", sql`${t.bought} >= 0`),
  ],
);

/** Every move with the table as it stood after it, for staff to look back on. */
export const liveTableMoves = pgTable(
  "live_table_moves",
  {
    tableId: uuid("table_id")
      .notNull()
      .references(() => liveTables.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    /** Null when the clock made the move. */
    playerId: uuid("player_id").references(() => players.id, { onDelete: "set null" }),
    action: jsonb("action").$type<{ do: string }>().notNull(),
    state: jsonb("state").$type<unknown>().notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tableId, t.number] })],
);
