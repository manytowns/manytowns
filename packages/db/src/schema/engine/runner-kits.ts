import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { players } from "./players.ts";

/**
 * One game's modules for the in-game runner's kit: runner sheets and the stat
 * cards of their NPCs, readable by staff and GMs only.
 *
 * Staff write them in the game, or import a file from mt-utils' Modules page. What is on
 * when, and who signed up, is in `modules`; a sheet goes with the module of its id or name.
 *
 * `modules` holds the cleaned form the panel renders (KitModule in the api's
 * rp-kit-file.ts), never the uploaded file. Imports merge into it by module id.
 */
export const runnerKits = pgTable(
  "runner_kits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The id the file gives the game; one row per game. */
    gameKey: text("game_key").notNull().unique("runner_kits_game_key_unique"),
    gameName: text("game_name").notNull(),
    /** The wall-clock start as the file gives it (no zone); used for ordering. */
    startsAt: text("starts_at"),
    modules: jsonb("modules").$type<unknown[]>().notNull(),
    importedByPlayerId: uuid("imported_by_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("runner_kits_game_key_nonempty", sql`btrim(${t.gameKey}) <> ''`),
    check("runner_kits_game_name_nonempty", sql`btrim(${t.gameName}) <> ''`),
    check("runner_kits_modules_array", sql`jsonb_typeof(${t.modules}) = 'array'`),
    check("runner_kits_updated_after_created", sql`${t.updatedAt} >= ${t.createdAt}`),
  ],
);
