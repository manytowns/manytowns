import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { conductReports } from "./conduct-reports.ts";
import { whisperUnsealKind } from "./enums.ts";
import { players } from "./players.ts";

/**
 * Consent-gated whisper escrow (owner decision 2026-08-11: option C with
 * break-glass). One row per relayed whisper, ciphertext only — the api
 * encrypts with a key derived from a host secret + the row's salt, so the
 * database alone can never read a whisper. Rows are sealed by default and
 * become staff-readable ONLY through one of two unseal paths:
 *
 *   - `report`: a PARTICIPANT files a report naming the conversation; the
 *     report unseals that thread for triage.
 *   - `break_glass`: the owner-only emergency unseal — always actor-attributed
 *     and written loudly to the audit surface by the unsealing route.
 *
 * Aging: rows past `expiresAt` are deleted unread by the retention job. The
 * migration guard permits DELETE only on expired rows and blocks UPDATE of
 * everything except the unseal columns — content and participants are
 * immutable from the moment of escrow.
 *
 * This table ships EMPTY in the 3C schema batch; its writers land with the
 * whisper relay (PR-IC-3).
 */
export const whisperEscrow = pgTable(
  "whisper_escrow",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    /** Deterministic conversation key: sorted participant pair + UTC day. */
    threadKey: text("thread_key").notNull(),
    senderPlayerId: uuid("sender_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    recipientPlayerId: uuid("recipient_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    /**
     * What each of them was called in the conversation, on a private
     * out-of-character message. Null on an in-character whisper, which its two
     * people can't read back.
     */
    senderName: text("sender_name"),
    recipientName: text("recipient_name"),
    /** AES-256-GCM ciphertext, base64; key = HKDF(host secret, keySalt). */
    ciphertext: text("ciphertext").notNull(),
    nonce: text("nonce").notNull(),
    keySalt: text("key_salt").notNull(),
    /**
     * WHICH host secret sealed this row. Without it, rotating the secret would
     * permanently orphan every escrowed whisper — including one a player later
     * attaches to a report, which is exactly when it matters most. The api
     * carries a keyring (current version for new rows, older versions kept for
     * reads), so a rotation re-keys forward instead of destroying history.
     */
    keyVersion: integer("key_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** The consent window: unreported rows age out unread. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    unsealedAt: timestamp("unsealed_at", { withTimezone: true }),
    unsealKind: whisperUnsealKind("unseal_kind"),
    /**
     * The conduct report that unsealed the thread (report path only).
     *
     * This carried no foreign key until conduct reports existed — the column
     * shipped pointing at nothing checkable, because the only reports with ids
     * were bug reports. Now an unseal must name a real report.
     */
    unsealReportId: uuid("unseal_report_id").references(() => conductReports.id, {
      onDelete: "restrict",
    }),
    unsealedByPlayerId: uuid("unsealed_by_player_id").references(() => players.id, {
      onDelete: "restrict",
    }),
  },
  (t) => [
    index("whisper_escrow_thread_created_idx").on(t.threadKey, t.createdAt),
    index("whisper_escrow_expires_idx").on(t.expiresAt),
    index("whisper_escrow_sender_private_idx")
      .on(t.senderPlayerId, t.id)
      .where(sql`${t.senderName} IS NOT NULL`),
    index("whisper_escrow_recipient_private_idx")
      .on(t.recipientPlayerId, t.id)
      .where(sql`${t.senderName} IS NOT NULL`),
    check(
      "whisper_escrow_names_together",
      sql`(${t.senderName} IS NULL) = (${t.recipientName} IS NULL)`,
    ),
    check("whisper_escrow_ciphertext_nonempty", sql`btrim(${t.ciphertext}) <> ''`),
    check("whisper_escrow_key_version_positive", sql`${t.keyVersion} > 0`),
    // An unseal is all-or-nothing: kind and timestamp travel together.
    check(
      "whisper_escrow_unseal_consistent",
      sql`(${t.unsealedAt} IS NULL) = (${t.unsealKind} IS NULL)`,
    ),
  ],
);
