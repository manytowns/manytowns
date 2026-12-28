import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { players } from "./players.ts";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/**
 * Pictures people have added to the game as placeable props.
 *
 * A player's picture waits for staff. Everyone can see a waiting one in the list,
 * marked as pending, but nobody can place it. Staff and GM pictures are approved
 * as they arrive, so their reviewer is the person who sent them.
 *
 * A saved map refers to a picture as prefab `art:<id>`, so an approved row is
 * hidden rather than deleted: hiding takes every placed copy out of the game and
 * showing it again brings them back.
 */
export const playerArt = pgTable(
  "player_art",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    /** Who sent it, by the name the game showed for them at the time. */
    creditName: text("credit_name").notNull(),
    /** Who made it, when that is somebody other than the sender. */
    artistName: text("artist_name"),
    name: text("name").notNull(),
    /** How it sits in the world, which sets what it blocks and what it draws over. */
    sit: text("sit").$type<"stand" | "flat" | "wall" | "table">().notNull(),
    /** The finished sprite, a PNG that fills whole 32 px tiles. */
    sprite: bytea("sprite").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    /** What they started from, for the reviewer and for "Fix and send again". */
    picture: bytea("picture").notNull(),
    state: text("state").$type<"waiting" | "approved" | "turned_down">().notNull(),
    /** Why it was turned down, shown to the sender. */
    reason: text("reason"),
    /** Shown to staff only. */
    reviewedByPlayerId: uuid("reviewed_by_player_id").references(() => players.id, {
      onDelete: "set null",
    }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    hidden: boolean("hidden").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("player_art_player_idx").on(t.playerId),
    index("player_art_state_idx").on(t.state),
    check("player_art_credit_name_nonempty", sql`btrim(${t.creditName}) <> ''`),
    check("player_art_name_nonempty", sql`btrim(${t.name}) <> ''`),
    check("player_art_sit_known", sql`${t.sit} in ('stand', 'flat', 'wall', 'table')`),
    check("player_art_state_known", sql`${t.state} in ('waiting', 'approved', 'turned_down')`),
    check(
      "player_art_size_whole_tiles",
      sql`${t.width} between 32 and 160 and ${t.width} % 32 = 0 and ${t.height} between 32 and 160 and ${t.height} % 32 = 0`,
    ),
    check("player_art_reviewed_iff_decided", sql`(${t.state} = 'waiting') = (${t.reviewedAt} is null)`),
    check(
      "player_art_reason_iff_turned_down",
      sql`(${t.state} = 'turned_down') = (${t.reason} is not null)`,
    ),
    check("player_art_hidden_only_approved", sql`${t.state} = 'approved' or not ${t.hidden}`),
  ],
);
