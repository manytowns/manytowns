import { boolean, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { players } from "./players.ts";

/**
 * Who a player has muted. The browser hides by name; this is what lets a mute follow
 * the person into a disguise. One made against a disguise covers only that person's
 * disguises, so that it can't be used to find out who is behind one.
 */
export const playerMutes = pgTable(
  "player_mutes",
  {
    muterId: uuid("muter_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    mutedId: uuid("muted_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    ofDisguise: boolean("of_disguise").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.muterId, t.mutedId, t.name] })],
);
