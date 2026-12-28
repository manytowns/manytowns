import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { plotType } from "./enums.ts";
import { players } from "./players.ts";

/**
 * Durable history mirrored from the game's personal-area ownership.
 *
 * The game remains the live claim authority. A release reconciliation
 * opens a row when a served area gains an owner and closes it by setting
 * `releasedAt`; rows are never deleted. `areaId`, not the editor-mutable area
 * name, is the compiler identity used with exact geometry to match claims
 * across releases.
 */
export const plotClaims = pgTable(
  "plot_claims",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Map-storage registry key, for example maps/interiors/town/foo.wam. */
    roomPath: text("room_path").notNull(),
    /** Deterministic compiler area UUID; scoped by roomPath and exact geometry. */
    areaId: uuid("area_id").notNull(),
    /** Stable compiler-facing label retained for staff presentation. */
    areaName: text("area_name").notNull(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    plotType: plotType("plot_type").notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (t) => [
    // A physical plot can have only one current owner. Historical rows remain
    // after release, so uniqueness applies only to the active slice.
    uniqueIndex("plot_claims_active_area_unique")
      .on(t.roomPath, t.areaId)
      .where(sql`${t.releasedAt} IS NULL`),
    // Deliberately not unique: the game can allow a second plot of one
    // type, and the reconciler reports that violation without dropping either.
    index("plot_claims_active_player_idx")
      .on(t.playerId, t.plotType)
      .where(sql`${t.releasedAt} IS NULL`),
    // The FK must be supportable across retained history, not only active rows.
    index("plot_claims_player_idx").on(t.playerId),
    // Staff history lookup for one physical plot in chronological order.
    index("plot_claims_area_history_idx").on(t.roomPath, t.areaId, t.claimedAt),
    check("plot_claims_room_path_nonempty", sql`btrim(${t.roomPath}) <> ''`),
    check("plot_claims_area_name_nonempty", sql`btrim(${t.areaName}) <> ''`),
    check(
      "plot_claims_release_chronology",
      sql`${t.releasedAt} IS NULL OR ${t.releasedAt} >= ${t.claimedAt}`,
    ),
  ],
);
