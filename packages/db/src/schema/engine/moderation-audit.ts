import { sql } from "drizzle-orm";
import { bigint, check, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { players } from "./players.ts";

/**
 * Append-only ledger of moderation actions that read or expose private player
 * content. Distinct from `room_registry_audit` on purpose: that table is the
 * ROOM registry's history, and writing moderation events there (with a
 * sentinel room id) would corrupt the meaning of a ledger staff read for a
 * different question.
 *
 * The first writer is the owner-only whisper break-glass, whose typed REASON
 * had nowhere durable to live before this table existed — the escrow row
 * records who unsealed and how, but not why. Any future action that lets a
 * staff member see something a player intended to be private belongs here too.
 *
 * `subjectId` is deliberately loose text (a whisper thread key today) and
 * carries no foreign key: the ledger must outlive whatever it describes,
 * including content deleted by retention.
 */
export const moderationAudit = pgTable(
  "moderation_audit",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    actorPlayerId: uuid("actor_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    /** e.g. "whisper_break_glass". */
    action: text("action").notNull(),
    /** e.g. "whisper_thread". */
    subjectKind: text("subject_kind").notNull(),
    subjectId: text("subject_id").notNull(),
    /** Required: an action of this kind without a stated why is not auditable. */
    reason: text("reason").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("moderation_audit_actor_created_idx").on(t.actorPlayerId, t.createdAt),
    index("moderation_audit_subject_idx").on(t.subjectKind, t.subjectId),
    check("moderation_audit_action_nonempty", sql`btrim(${t.action}) <> ''`),
    check("moderation_audit_reason_nonempty", sql`btrim(${t.reason}) <> ''`),
  ],
);
