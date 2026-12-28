import { index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { players } from "./players.ts";

/**
 * Player-facing release notes, authored by staff and keyed by release version.
 *
 * Deliberately independent of the release-gate tables: the api runtime is
 * REVOKED from every `release_*` table (migration 0030) because a compromised
 * game API must not be able to inspect or forge gate state. This feed is
 * therefore authored content the api owns outright, not a projection of the
 * signed release record. The archive-embedded changelog remains the
 * owner-facing, cryptographically bound artifact; this is what players read.
 *
 * `releaseVersion` is an opaque display string here — it is NOT validated
 * against the ledger, because doing so would require exactly the release-table
 * access this design refuses. Staff own its correctness.
 */
export const releaseNotes = pgTable(
  "release_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // One row per version; staff edit in place rather than accumulating drafts.
    releaseVersion: text("release_version").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    // Null until staff publish. Players see published rows only; the column is
    // the publish record, so "when did players first see this" is answerable.
    publishedAt: timestamp("published_at", { withTimezone: true }),
    authoredByPlayerId: uuid("authored_by_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    /** Who last SAVED the note (authoredByPlayerId stays the origin author —
     * release-notes.ts documents why it never mutates). */
    lastEditedByPlayerId: uuid("last_edited_by_player_id").references(() => players.id, {
      onDelete: "restrict",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("release_notes_release_version_unique").on(t.releaseVersion),
    // The feed orders by version, never by publish time: the live version label
    // is semver-max, not latest-finalized, so ordering by date would let the two
    // surfaces disagree after any out-of-order publish.
    index("release_notes_published_idx").on(t.publishedAt),
  ],
);
