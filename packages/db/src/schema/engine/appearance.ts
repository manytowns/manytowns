import {
  boolean,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { characters } from "./characters.ts";
import { bodyBase } from "./enums.ts";

/**
 * The SERIALIZED appearance, 1:1 with character.
 * A compact layer/color id set — NOT pixels — from which lpc2woka's
 * `build_sheet()` re-derives the WOKA sheet deterministically. Postgres is the
 * record; the PNG is a derived cache keyed by a hash of this row.
 *
 * `layers` is a DATA-DRIVEN map keyed by ULPC `type_name` (Increment 2):
 *   { [typeName: string]: { stem, color } | null }
 *   e.g. { hair: {stem,color}, clothes: {...}, legs: {...}, shoes: {...},
 *          hat: {...}|null, wounds?: string[] }
 * `stem` is a `sheet_definitions` filename (the compositor's def key); `color`
 * is one of that def's variants. Legacy rows use the old slot keys
 * (torso/feet/headwear) — normalized to clothes/shoes/hat by `appearanceForDerive`
 * (no migration). DDL is unchanged (free-form jsonb).
 */
export const characterAppearanceColumns = {
  characterId: uuid("character_id")
    .primaryKey()
    .references(() => characters.id, { onDelete: "cascade" }),
  bodyBase: bodyBase("body_base").notNull().default("human"),
  // LPC base frame (male/female/…), orthogonal to bodyBase's undeath state.
  // The player's own choice.
  bodyType: text("body_type").notNull().default("male"),
  skinTint: text("skin_tint").notNull(),
  layers: jsonb("layers").notNull(),
  /** The palette the look was made from: the game's for this character, or the plain one. */
  paletteClass: text("palette_class").notNull().default("wasteland_grime"),
  /** False when the player's skin is outside what the game expects of this character (advisory). */
  matchesPhysrep: boolean("matches_physrep").notNull().default(true),
  // A whole drawn body that build_sheet renders in place of body and head; null for none.
  markerBody: text("marker_body"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
};

export const characterAppearance = pgTable("character_appearance", characterAppearanceColumns);
