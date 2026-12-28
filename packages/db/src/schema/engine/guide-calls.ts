import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { players } from "./players.ts";

/**
 * A player asking for a Guide. Only staff see it, and only until it ends: the player
 * takes it back, the Guide who took it marks it done, or the player leaves the game.
 */
export const guideCallColumns = {
  id: uuid("id").primaryKey().defaultRandom(),
  playerId: uuid("player_id")
    .notNull()
    .references(() => players.id, { onDelete: "cascade" }),
  why: text("why").$type<"rules" | "death" | "break" | "other">().notNull(),
  note: text("note"),
  /** The room they are in, so a Guide can go there. It follows them while they wait. */
  roomUrl: text("room_url").notNull(),
  calledAt: timestamp("called_at", { withTimezone: true }).notNull().defaultNow(),
  /** When their game last asked after it. A call nobody is waiting on any more is ended. */
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  takenBy: uuid("taken_by").references(() => players.id, { onDelete: "set null" }),
  takenAt: timestamp("taken_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  endedBy: text("ended_by").$type<"player" | "guide" | "gone">(),
};

export const guideCalls = pgTable("guide_calls", guideCallColumns, (t) => [
  uniqueIndex("guide_calls_one_open")
    .on(t.playerId)
    .where(sql`${t.endedAt} is null`),
  index("guide_calls_open_idx")
    .on(t.calledAt)
    .where(sql`${t.endedAt} is null`),
  check("guide_calls_why_known", sql`${t.why} in ('rules', 'death', 'break', 'other')`),
  check("guide_calls_ended_pair", sql`(${t.endedAt} is null) = (${t.endedBy} is null)`),
  check("guide_calls_ended_by_known", sql`${t.endedBy} in ('player', 'guide', 'gone')`),
]);
