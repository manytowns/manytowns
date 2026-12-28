import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { players } from "./players.ts";
import { runnerKits } from "./runner-kits.ts";

/**
 * The NPC card a runner has handed to a player. The row is what lets someone who
 * is not staff read one card out of `runner_kits`, and nothing else in it.
 *
 * A player holds one card at a time, so a new one replaces the last. The card is
 * read from the kit each time, never copied: it follows a corrected import, and
 * goes away with the game.
 */
export const runnerKitCards = pgTable(
  "runner_kit_cards",
  {
    playerId: uuid("player_id")
      .primaryKey()
      .references(() => players.id, { onDelete: "cascade" }),
    kitId: uuid("kit_id")
      .notNull()
      .references(() => runnerKits.id, { onDelete: "cascade" }),
    /** Ids inside `runner_kits.modules`; a later import may no longer have them. */
    moduleId: text("module_id").notNull(),
    npcId: text("npc_id").notNull(),
    /** The character name the runner picked, to show in the kit. */
    characterName: text("character_name").notNull(),
    handedByPlayerId: uuid("handed_by_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    handedAt: timestamp("handed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("runner_kit_cards_kit_idx").on(t.kitId)],
);
