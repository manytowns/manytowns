import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { players } from "./players.ts";

/**
 * What was said in the chat panel, kept for 30 days.
 *
 *   - `ooc`: out of character, to everybody in one town, or in all of them.
 *   - `room`: out of character, to everybody in one room. Kept for a day.
 *   - `announcement`: from staff, shown at the top of the panel in one town or in all of them.
 *   - `ic`: said or yelled in a room, so somebody arriving can read back what
 *     was said within earshot of where they stand.
 *
 * Private messages are not here: they are sealed in `whisper_escrow`.
 */
export const chatMessageColumns = {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  lane: text("lane", { enum: ["ooc", "room", "announcement", "ic"] }).notNull(),
  playerId: uuid("player_id")
    .notNull()
    .references(() => players.id, { onDelete: "cascade" }),
  /** As the others saw them when they said it. */
  name: text("name").notNull(),
  /** False while they wore a disguise or played an NPC, so a mute can tell. */
  isOwnName: boolean("is_own_name").notNull().default(true),
  body: text("body").notNull(),
  /** The sender's own id for the line, so sending it again doesn't say it twice. */
  txn: text("txn").notNull(),
  /** Not for `ic` and `room`: the town it was written in (registry/town.ts in the api). Null for all towns. */
  town: text("town"),
  /** Where it was written or said, for `ic` and `room`. */
  roomId: text("room_id"),
  /** `ic` only: how loud, and from which spot. */
  verb: text("verb", { enum: ["say", "yell"] }),
  x: doublePrecision("x"),
  y: doublePrecision("y"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  /** Taken down by staff. */
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removedBy: uuid("removed_by").references(() => players.id, { onDelete: "set null" }),
};

export const chatMessages = pgTable(
  "chat_messages",
  chatMessageColumns,
  (t) => [
    unique("chat_messages_player_txn_unique").on(t.playerId, t.txn),
    index("chat_messages_lane_idx").on(t.lane, t.town, t.id),
    index("chat_messages_room_idx")
      .on(t.roomId, t.lane, t.id)
      .where(sql`${t.roomId} is not null`),
    index("chat_messages_at_idx").on(t.at),
    index("chat_messages_removed_idx")
      .on(t.removedAt)
      .where(sql`${t.removedAt} is not null`),
    check("chat_messages_body_nonempty", sql`btrim(${t.body}) <> ''`),
    check("chat_messages_lane_known", sql`${t.lane} in ('ooc', 'room', 'announcement', 'ic')`),
    check(
      "chat_messages_room_placed",
      sql`(${t.lane} in ('ic', 'room')) = (${t.roomId} is not null)`,
    ),
    check("chat_messages_room_townless", sql`${t.roomId} is null or ${t.town} is null`),
    check(
      "chat_messages_ic_placed",
      sql`(${t.lane} = 'ic') = (${t.verb} is not null and ${t.x} is not null and ${t.y} is not null)`,
    ),
  ],
);

/** Somebody staff stopped from writing out of character, to everybody or in private. */
export const chatSilences = pgTable(
  "chat_silences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    issuedBy: uuid("issued_by").references(() => players.id, { onDelete: "set null" }),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    /** Null lasts until staff lift it. */
    until: timestamp("until", { withTimezone: true }),
    liftedAt: timestamp("lifted_at", { withTimezone: true }),
  },
  (t) => [
    index("chat_silences_player_idx").on(t.playerId, t.issuedAt),
    check("chat_silences_reason_nonempty", sql`btrim(${t.reason}) <> ''`),
  ],
);
