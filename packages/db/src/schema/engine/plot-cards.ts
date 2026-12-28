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
  uuid,
} from "drizzle-orm/pg-core";
import { characters } from "./characters.ts";
import { players } from "./players.ts";

/** What a card says to some characters only. */
export interface PlotCardPart {
  /** Who can read it, by a key of the game's. Cards that are written have it by this name. */
  lore: string;
  text: string;
}

/**
 * Something to read that staff leave in a room (plot-cards.ts). A card can be for some
 * players only; the others are never told that it is there. Anybody who sees it reads the
 * front; each part is sent only to a character with its key who chose to read it.
 */
export const plotCardColumns = {
  id: uuid("id").primaryKey().defaultRandom(),
  /** For staff. Players never see it. */
  name: text("name").notNull(),
  front: text("front").notNull(),
  /** What lies there: one of CARD_LOOKS, or "person:" and the id of a town NPC. */
  look: text("look").notNull().default("paper"),
  /** Who is told that it is there: these characters, or everybody when it is empty. */
  seenBy: jsonb("seen_by").$type<string[]>().notNull().default([]),
  /** "maps/*.wam" of the room it lies in, and where, in map pixels. Null: not placed. */
  roomPath: text("room_path"),
  x: integer("x"),
  y: integer("y"),
  createdBy: uuid("created_by").references(() => players.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  more: jsonb("more").$type<PlotCardPart[]>().notNull().default([]),
  /** Characters with this key are told that it is there. Never both this and `seenBy`. */
  seenKey: text("seen_lore"),
};

export const plotCards = pgTable("plot_cards", plotCardColumns, (t) => [
  index("plot_cards_room_idx").on(t.roomPath),
  check("plot_cards_name_nonempty", sql`btrim(${t.name}) <> ''`),
  check("plot_cards_front_nonempty", sql`btrim(${t.front}) <> ''`),
  check(
    "plot_cards_placed_together",
    sql`(${t.roomPath} is null) = (${t.x} is null) and (${t.roomPath} is null) = (${t.y} is null)`,
  ),
  check("plot_cards_seen_one_way", sql`${t.seenKey} is null or ${t.seenBy} = '[]'::jsonb`),
]);

/** Who has read a card, and which of its parts they opened. */
export const plotCardReadColumns = {
  cardId: uuid("card_id")
    .notNull()
    .references(() => plotCards.id, { onDelete: "cascade" }),
  characterId: uuid("character_id")
    .notNull()
    .references(() => characters.id, { onDelete: "cascade" }),
  readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  openedKeys: jsonb("lores").$type<string[]>().notNull().default([]),
};

export const plotCardReads = pgTable("plot_card_reads", plotCardReadColumns, (t) => [
  primaryKey({ columns: [t.cardId, t.characterId] }),
]);
