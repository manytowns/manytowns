import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { characters } from "./characters.ts";
import { doors } from "./doors.ts";
import { plotClaims } from "./plot-claims.ts";

/** Who may open the door of somebody's place: anybody, whoever has a key, or its owner alone. */
export const HOME_LETS_IN = ["anyone", "keys", "owner"] as const;
export type HomeLetsIn = (typeof HOME_LETS_IN)[number];

/**
 * What a character made of the home or shop they claimed. The claim itself is in the room's
 * map and in plot_claims; this row goes when the claim ends.
 */
export const homes = pgTable(
  "homes",
  {
    claimId: uuid("claim_id")
      .primaryKey()
      .references(() => plotClaims.id, { onDelete: "cascade" }),
    /** A claim is a player's; the place, its door and its keys are one character's. */
    characterId: uuid("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    /** What everybody reads at the door. */
    name: text("name").notNull(),
    /** Null for a place without a door of its own, which nobody can lock. */
    doorId: uuid("door_id")
      .unique()
      .references(() => doors.id, { onDelete: "set null" }),
    letsIn: text("lets_in").$type<HomeLetsIn>().notNull().default("anyone"),
    /** The sign of a shop. */
    isOpen: boolean("is_open").notNull().default(false),
    offers: text("offers").notNull().default(""),
  },
  (t) => [
    index("homes_character_idx").on(t.characterId),
    check("homes_name_nonempty", sql`btrim(${t.name}) <> ''`),
    check("homes_lets_in_known", sql`${t.letsIn} in ('anyone', 'keys', 'owner')`),
  ],
);
