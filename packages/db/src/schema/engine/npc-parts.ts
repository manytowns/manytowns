import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { characters } from "./characters.ts";
import { events } from "./events.ts";
import { npcRuntimes } from "./npc-runtimes.ts";
import { players } from "./players.ts";
import { runnerKits } from "./runner-kits.ts";

/**
 * An NPC somebody can play. What it is comes from exactly one place:
 *
 * - `runtime_id`: a town NPC that walks its own rounds until a person steps in.
 * - `character_id`: town folk with no rounds, met on the road and kept.
 * - `kit_id` + `cast_key`: one of a game's cast, by its name in the runner's kit.
 *   The kit stays the source of its notes and stat card.
 * - `kind`: one of the ready-made townsfolk (`npc-parts.ts` in the api).
 */
export const npcParts = pgTable(
  "npc_parts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runtimeId: uuid("runtime_id")
      .unique()
      .references(() => npcRuntimes.id, { onDelete: "cascade" }),
    characterId: uuid("character_id")
      .unique()
      .references(() => characters.id, { onDelete: "restrict" }),
    kitId: uuid("kit_id").references(() => runnerKits.id, { onDelete: "cascade" }),
    castKey: text("cast_key"),
    kind: text("kind").unique(),
    /** Staff's words for town folk; the others bring their own. */
    line: text("line").notNull().default(""),
    howToPlay: text("how_to_play").notNull().default(""),
    /** The player who last gave the part up, until it is assigned again. */
    handedBackBy: uuid("handed_back_by").references(() => players.id, { onDelete: "set null" }),
    /** Taken out of town folk. The row stays: past plays still name it. */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("npc_parts_cast_unique").on(t.kitId, t.castKey),
    check(
      "npc_parts_one_source",
      sql`num_nonnulls(${t.runtimeId}, ${t.characterId}, ${t.kitId}, ${t.kind}) = 1
        AND (${t.kitId} IS NULL) = (${t.castKey} IS NULL)`,
    ),
  ],
);

/** Who staff picked to play an NPC: at every game, or at one. */
export const npcAssignments = pgTable(
  "npc_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    partId: uuid("part_id")
      .notNull()
      .references(() => npcParts.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    everyGame: boolean("every_game").notNull(),
    /** The one game it is for. Null for a game's cast, which is only in that game. */
    eventId: uuid("event_id").references(() => events.id, { onDelete: "cascade" }),
    assignedBy: uuid("assigned_by").references(() => players.id, { onDelete: "set null" }),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("npc_assignments_every_game_unique")
      .on(t.partId)
      .where(sql`${t.everyGame}`),
    unique("npc_assignments_once")
      .on(t.partId, t.playerId, t.everyGame, t.eventId)
      .nullsNotDistinct(),
    index("npc_assignments_player_idx").on(t.playerId),
    check("npc_assignments_scope", sql`NOT (${t.everyGame} AND ${t.eventId} IS NOT NULL)`),
  ],
);

/**
 * One person playing one NPC, from stepping in to stepping out. Rows are kept: a
 * report about an NPC has to reach whoever was playing it when it happened.
 */
export const npcPlays = pgTable(
  "npc_plays",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    partId: uuid("part_id").references(() => npcParts.id, { onDelete: "set null" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    characterId: uuid("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    /** The name everybody saw. */
    name: text("name").notNull(),
    /** Where the player's own character stood, to come back to. */
    roomPath: text("room_path").notNull(),
    ownX: doublePrecision("own_x"),
    ownY: doublePrecision("own_y"),
    /** Where the next page load puts them; cleared once it has. */
    arriveX: doublePrecision("arrive_x"),
    arriveY: doublePrecision("arrive_y"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    /** Their game says it is still here every half minute. */
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedBy: text("ended_by").$type<"player" | "staff" | "game-over" | "gone" | "died">(),
    /** When the player's next page load said why it ended. */
    toldAt: timestamp("told_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("npc_plays_one_per_player")
      .on(t.playerId)
      .where(sql`${t.endedAt} IS NULL`),
    uniqueIndex("npc_plays_one_per_character")
      .on(t.characterId)
      .where(sql`${t.endedAt} IS NULL`),
    index("npc_plays_player_idx").on(t.playerId, t.startedAt),
    index("npc_plays_name_idx").on(sql`lower(${t.name})`),
    check("npc_plays_ended_pair", sql`(${t.endedAt} IS NULL) = (${t.endedBy} IS NULL)`),
    check(
      "npc_plays_ended_by_known",
      sql`${t.endedBy} IN ('player', 'staff', 'game-over', 'gone', 'died')`,
    ),
  ],
);

/** "What to remember": each saved version, newest last, so staff can put one back. */
export const npcNotes = pgTable(
  "npc_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    partId: uuid("part_id")
      .notNull()
      .references(() => npcParts.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    writtenBy: uuid("written_by").references(() => players.id, { onDelete: "set null" }),
    writtenAt: timestamp("written_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("npc_notes_part_idx").on(t.partId, t.writtenAt),
    check("npc_notes_length", sql`char_length(${t.body}) <= 600`),
  ],
);
