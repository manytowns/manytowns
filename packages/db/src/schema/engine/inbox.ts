import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { players } from "./players.ts";

/**
 * What staff wrote to players out of character (packages/api/src/staff-messages.ts). It lies in
 * each one's inbox for 30 days, or until staff take it back.
 */
export const staffMessages = pgTable(
  "staff_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fromPlayerId: uuid("from_player_id").references(() => players.id, { onDelete: "set null" }),
    /** Who it went to, in words, as staff picked them. */
    sentTo: text("sent_to").notNull(),
    /** How many that was. An account that is gone later still counts. */
    sentCount: integer("sent_count").notNull(),
    body: text("body").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    takenBackAt: timestamp("taken_back_at", { withTimezone: true }),
  },
  (t) => [
    index("staff_messages_sent_idx").on(t.sentAt),
    check("staff_messages_body_nonempty", sql`btrim(${t.body}) <> ''`),
  ],
);

export const staffMessagePlayers = pgTable(
  "staff_message_players",
  {
    messageId: uuid("message_id")
      .notNull()
      .references(() => staffMessages.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    /** When they first had their inbox open with it in there. */
    seenAt: timestamp("seen_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.playerId] }),
    index("staff_message_players_player_idx").on(t.playerId),
  ],
);

/**
 * Up to when a player has seen their inbox. What is in it is read from where it happened
 * (packages/api/src/inbox.ts), so nothing else is kept for it.
 */
export const inboxVisits = pgTable("inbox_visits", {
  playerId: uuid("player_id")
    .primaryKey()
    .references(() => players.id, { onDelete: "cascade" }),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
});
