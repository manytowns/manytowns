import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { conductReportCategory, conductReportStatus } from "./enums.ts";
import { players } from "./players.ts";

/**
 * Reporting a PERSON, as opposed to reporting a bug.
 *
 * Deliberately NOT a fourth `feedbackItems` type, even though the triage
 * machinery is right there. Feedback items sync to public GitHub issues, carry
 * vote counts, and have a player-visible board. A harassment report must never
 * become a public issue by a staff mis-click, is not a popularity contest, and
 * is staff-only always. The correct reuse is pattern-level — rate limiting,
 * the triage state machine, the notification pipeline — not table-level.
 *
 * This also gives the whisper consent flow something real to point at.
 * `POST /chat/whisper/attach-to-report` has shipped taking a `reportId`, but
 * the only reports with ids were BUG reports, so a player had nothing
 * appropriate to attach a harassment conversation to, and
 * `whisper_escrow.unseal_report_id` carried no foreign key at all. Both are
 * closed here.
 *
 * DISCLOSURE (owner decision 2026-08-12): triaging staff see the reporter —
 * a report needs a contactable reporter for needs-info. The SUBJECT never
 * learns who reported them, and learns nothing on filing; if an action is
 * taken they are told the action only, recorded in `subjectNotifiedAt`.
 */
export const conductReports = pgTable(
  "conduct_reports",
  {
    /**
     * uuid, not bigint: `whisper_escrow.unseal_report_id` is already a uuid
     * column in shipped rows, and this is what it now references.
     */
    id: uuid("id").primaryKey().defaultRandom(),
    reporterPlayerId: uuid("reporter_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    subjectPlayerId: uuid("subject_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    category: conductReportCategory("category").notNull(),
    /** The reporter's own account. Immutable once filed (guard trigger). */
    body: text("body").notNull(),
    /** Where it happened, when known — free text from the client, not trusted. */
    roomUrl: text("room_url"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    status: conductReportStatus("status").notNull().default("new"),
    /**
     * The whisper conversation the reporter chose to attach (pair + UTC day).
     * Nullable: most reports have none. Attaching is the participant's consent
     * act — it is what unseals that thread, and nothing else unseals it.
     */
    whisperThreadKey: text("whisper_thread_key"),
    /**
     * Set only when the SUBJECT has been told an action was taken. Never
     * carries who reported them; its presence is the record that the
     * "on action only" disclosure rule was honoured.
     */
    subjectNotifiedAt: timestamp("subject_notified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("conduct_reports_status_created_idx").on(t.status, t.createdAt),
    index("conduct_reports_subject_idx").on(t.subjectPlayerId, t.createdAt),
    index("conduct_reports_reporter_idx").on(t.reporterPlayerId, t.createdAt),
    check("conduct_reports_body_nonempty", sql`btrim(${t.body}) <> ''`),
    // Self-reporting is not a thing, and allowing it would let a player unseal
    // their own whispers by naming themselves as subject.
    check("conduct_reports_not_self", sql`${t.reporterPlayerId} <> ${t.subjectPlayerId}`),
  ],
);

/**
 * Staff working notes, append-only and separate from the report.
 *
 * Separate rather than a mutable column so triage history cannot be quietly
 * rewritten: what a moderator concluded last week stays legible next to what
 * they concluded today, which is what makes an appeal answerable.
 */
export const conductReportNotes = pgTable(
  "conduct_report_notes",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    reportId: uuid("report_id")
      .notNull()
      .references(() => conductReports.id, { onDelete: "restrict" }),
    authorPlayerId: uuid("author_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    body: text("body").notNull(),
    /** The status this note accompanied, when it recorded a transition. */
    statusAtNote: conductReportStatus("status_at_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("conduct_report_notes_report_created_idx").on(t.reportId, t.createdAt),
    check("conduct_report_notes_body_nonempty", sql`btrim(${t.body}) <> ''`),
  ],
);
