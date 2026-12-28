import {
  foreignKey,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { characterStatus } from "./enums.ts";
import { players } from "./players.ts";

export const characterColumns = {
  id: uuid("id").primaryKey().defaultRandom(),
  playerId: uuid("player_id")
    .notNull()
    .references(() => players.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  notes: text("notes"),
  status: characterStatus("status").notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const characters = pgTable(
  "characters",
  characterColumns,
  (t) => [
    unique("characters_player_name_unique").on(t.playerId, t.name),
    unique("characters_player_id_id_unique").on(t.playerId, t.id),
  ],
);

export const playerCharacterSelections = pgTable(
  "player_character_selections",
  {
    playerId: uuid("player_id")
      .primaryKey()
      .references(() => players.id, { onDelete: "cascade" }),
    characterId: uuid("character_id").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "player_character_selections_character_owner_fk",
      columns: [t.playerId, t.characterId],
      foreignColumns: [characters.playerId, characters.id],
    }).onDelete("cascade"),
  ],
);
