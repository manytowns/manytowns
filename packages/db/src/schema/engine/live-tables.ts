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
    /**
     * What they were up or down by when the last round ended. Null: they sat down before tables
     * kept this, so there is nothing yet to compare with.
     */
    counted: integer("counted"),
    /** How much of that the game has moved into or out of their bag. */
    moved: integer("moved").notNull().default(0),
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

/**
 * Every round that is over: who won, for the game to hear and for people nearby to see. `result` is
 * what the game is told, and `told_at` is empty until it was.
 */
export const liveTableResults = pgTable(
  "live_table_results",
  {
    tableId: uuid("table_id")
      .notNull()
      .references(() => liveTables.id, { onDelete: "cascade" }),
    round: integer("round").notNull(),
    result: jsonb("result").$type<unknown>().notNull(),
    /** What stands over somebody's head for a moment, by character. Null: nothing worth it. */
    says: jsonb("says").$type<Record<string, string>>(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    toldAt: timestamp("told_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tableId, t.round] }),
    index("live_table_results_at_idx").on(t.at),
    index("live_table_results_untold_idx")
      .on(t.tableId)
      .where(sql`${t.toldAt} is null`),
  ],
);

/** Local currency that a round moves, and whether the game has done it. */
export const liveTablePayments = pgTable(
  "live_table_payments",
  {
    /** The key the game knows it by. */
    id: uuid("id").primaryKey().defaultRandom(),
    tableId: uuid("table_id")
      .notNull()
      .references(() => liveTables.id, { onDelete: "cascade" }),
    round: integer("round").notNull(),
    /** Who sat there, by character. Null: the house. */
    fromCharacterId: uuid("from_character_id").references(() => characters.id, {
      onDelete: "cascade",
    }),
    toCharacterId: uuid("to_character_id").references(() => characters.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
    /** "refused": the game said no, so it stays owed. */
    state: text("state").$type<"due" | "paid" | "refused">().notNull().default("due"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("live_table_payments_table_idx").on(t.tableId),
    index("live_table_payments_due_idx")
      .on(t.tableId)
      .where(sql`${t.state} = 'due'`),
    check("live_table_payments_state_known", sql`${t.state} in ('due', 'paid', 'refused')`),
    check("live_table_payments_amount_above_zero", sql`${t.amount} > 0`),
    check(
      "live_table_payments_has_somebody",
      sql`${t.fromCharacterId} is not null or ${t.toCharacterId} is not null`,
    ),
  ],
);

/** The house rules of one table in a room, as staff set them. Without a row, everything goes. */
export const liveTablePlaces = pgTable(
  "live_table_places",
  {
    roomPath: text("room_path").notNull(),
    areaName: text("area_name").notNull(),
    house: jsonb("house").$type<unknown>().notNull(),
    updatedByPlayerId: uuid("updated_by_player_id").references(() => players.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.roomPath, t.areaName] })],
);

/** A tournament at the game tables: people sign up, lose and are out, until one is left. */
export const tournaments = pgTable(
  "tournaments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    game: text("game").notNull(),
    /** The rules every match has. */
    setup: jsonb("setup").$type<unknown>().notNull(),
    /** What the winner gets, in staff's words. */
    prize: text("prize"),
    /** The most at one table, and how many games it takes to win there. */
    seats: integer("seats").notNull(),
    wins: integer("wins").notNull().default(1),
    state: text("state").$type<"open" | "running" | "over" | "stopped">().notNull().default("open"),
    createdByPlayerId: uuid("created_by_player_id").references(() => players.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** When the game heard who won. */
    toldAt: timestamp("told_at", { withTimezone: true }),
  },
  (t) => [
    index("tournaments_created_idx").on(t.createdAt),
    check("tournaments_state_known", sql`${t.state} in ('open', 'running', 'over', 'stopped')`),
    check("tournaments_seats_valid", sql`${t.seats} between 2 and 5`),
    check("tournaments_wins_valid", sql`${t.wins} between 1 and 5`),
    check(
      "tournaments_ended_when_over",
      sql`(${t.state} in ('over', 'stopped')) = (${t.endedAt} is not null)`,
    ),
  ],
);

export const tournamentPeople = pgTable(
  "tournament_people",
  {
    tournamentId: uuid("tournament_id")
      .notNull()
      .references(() => tournaments.id, { onDelete: "cascade" }),
    characterId: uuid("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    /** The name they signed up with. */
    name: text("name").notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tournamentId, t.characterId] }),
    // One person can't play against themselves.
    uniqueIndex("tournament_people_one_per_player").on(t.tournamentId, t.playerId),
  ],
);

/** One table's worth of people in one round. Somebody alone in it goes through without playing. */
export const tournamentMatches = pgTable(
  "tournament_matches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tournamentId: uuid("tournament_id")
      .notNull()
      .references(() => tournaments.id, { onDelete: "cascade" }),
    round: integer("round").notNull(),
    place: integer("place").notNull(),
    characterIds: uuid("character_ids").array().notNull(),
    winnerCharacterId: uuid("winner_character_id"),
    /** Where it is played now, or was. */
    tableId: uuid("table_id").references(() => liveTables.id, { onDelete: "set null" }),
    readyAt: timestamp("ready_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("tournament_matches_one_per_place").on(t.tournamentId, t.round, t.place),
    index("tournament_matches_table_idx").on(t.tableId),
    check(
      "tournament_matches_winner_played",
      sql`${t.winnerCharacterId} is null or ${t.winnerCharacterId} = any(${t.characterIds})`,
    ),
  ],
);
