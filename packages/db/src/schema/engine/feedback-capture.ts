import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { feedbackItems, type FeedbackCoordinates } from "./feedback.ts";
import { players } from "./players.ts";

export const feedbackAttachmentState = pgEnum("feedback_attachment_state", [
  "pending",
  "ready",
  "purged",
]);

export const feedbackRoadmapLane = pgEnum("feedback_roadmap_lane", [
  "considering",
  "planned",
  "in_progress",
]);

export interface FeedbackDiagnosticEntry {
  kind: "window_error" | "unhandled_rejection" | "console_error";
  message: string;
  stack?: string;
  timestampMs: number;
}

export interface FeedbackDiagnosticsPayload {
  version: "report-panel-diagnostics/v1";
  entries: FeedbackDiagnosticEntry[];
}

/**
 * One immutable context snapshot per player submission. Exact bug occurrences
 * get distinct capture IDs even when they fold into one durable story.
 */
export const feedbackCaptures = pgTable(
  "feedback_captures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => feedbackItems.id, { onDelete: "cascade" }),
    reporterAuthentikSub: text("reporter_authentik_sub").notNull(),
    roomId: text("room_id"),
    buildId: text("build_id"),
    coords: jsonb("coords").$type<FeedbackCoordinates>(),
    userAgent: text("user_agent"),
    diagnostics: jsonb("diagnostics").$type<FeedbackDiagnosticsPayload>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    screenshotUploadExpiresAt: timestamp("screenshot_upload_expires_at", {
      withTimezone: true,
    }).notNull(),
  },
  (t) => [
    index("feedback_captures_item_created_idx").on(t.itemId, t.createdAt),
    index("feedback_captures_reporter_created_idx").on(
      t.reporterAuthentikSub,
      t.createdAt,
    ),
    check(
      "feedback_captures_reporter_nonempty",
      sql`btrim(${t.reporterAuthentikSub}) <> ''`,
    ),
    check(
      "feedback_captures_optional_context_nonempty",
      sql`(${t.roomId} IS NULL OR btrim(${t.roomId}) <> '') AND
        (${t.buildId} IS NULL OR btrim(${t.buildId}) <> '') AND
        (${t.userAgent} IS NULL OR btrim(${t.userAgent}) <> '')`,
    ),
    check(
      "feedback_captures_coords_shape",
      sql`${t.coords} IS NULL OR (
        jsonb_typeof(${t.coords}) = 'object' AND
        jsonb_typeof(${t.coords} -> 'x') = 'number' AND
        jsonb_typeof(${t.coords} -> 'y') = 'number'
      )`,
    ),
    check(
      "feedback_captures_diagnostics_shape",
      sql`${t.diagnostics} IS NULL OR (
        jsonb_typeof(${t.diagnostics}) = 'object' AND
        ${t.diagnostics} ->> 'version' = 'report-panel-diagnostics/v1' AND
        jsonb_typeof(${t.diagnostics} -> 'entries') = 'array'
      )`,
    ),
    check(
      "feedback_captures_upload_after_created",
      sql`${t.screenshotUploadExpiresAt} >= ${t.createdAt}`,
    ),
  ],
);

/** Ciphertext metadata only. The encrypted PNG bytes live in feedback-media. */
export const feedbackAttachments = pgTable(
  "feedback_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    captureId: uuid("capture_id")
      .notNull()
      .references(() => feedbackCaptures.id, { onDelete: "cascade" }),
    state: feedbackAttachmentState("state").notNull().default("pending"),
    storageKey: text("storage_key"),
    plaintextSha256: text("plaintext_sha256"),
    byteCount: integer("byte_count"),
    width: integer("width"),
    height: integer("height"),
    encryptionVersion: integer("encryption_version"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    unique("feedback_attachments_capture_unique").on(t.captureId),
    unique("feedback_attachments_storage_key_unique").on(t.storageKey),
    index("feedback_attachments_state_expiry_idx").on(t.state, t.expiresAt),
    check(
      "feedback_attachments_storage_key_format",
      sql`${t.storageKey} IS NULL OR ${t.storageKey} ~ '^[0-9a-f]{64}\\.bin$'`,
    ),
    check(
      "feedback_attachments_sha256_format",
      sql`${t.plaintextSha256} IS NULL OR ${t.plaintextSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "feedback_attachments_dimensions_positive",
      sql`(${t.byteCount} IS NULL OR ${t.byteCount} > 0) AND
        (${t.width} IS NULL OR ${t.width} > 0) AND
        (${t.height} IS NULL OR ${t.height} > 0) AND
        (${t.encryptionVersion} IS NULL OR ${t.encryptionVersion} > 0)`,
    ),
    check(
      "feedback_attachments_ready_fields",
      sql`${t.state} <> 'ready' OR (
        ${t.storageKey} IS NOT NULL AND ${t.plaintextSha256} IS NOT NULL AND
        ${t.byteCount} IS NOT NULL AND ${t.width} IS NOT NULL AND
        ${t.height} IS NOT NULL AND ${t.encryptionVersion} IS NOT NULL AND
        ${t.readyAt} IS NOT NULL AND ${t.purgedAt} IS NULL
      )`,
    ),
    check(
      "feedback_attachments_purged_fields",
      sql`${t.state} <> 'purged' OR (
        ${t.storageKey} IS NULL AND ${t.plaintextSha256} IS NULL AND
        ${t.byteCount} IS NULL AND ${t.width} IS NULL AND ${t.height} IS NULL AND
        ${t.encryptionVersion} IS NULL AND ${t.purgedAt} IS NOT NULL
      )`,
    ),
    check(
      "feedback_attachments_timestamps",
      sql`${t.expiresAt} >= ${t.createdAt} AND
        (${t.readyAt} IS NULL OR ${t.readyAt} >= ${t.createdAt}) AND
        (${t.purgedAt} IS NULL OR ${t.purgedAt} >= ${t.createdAt})`,
    ),
  ],
);

/** Durable token buckets; actor keys are one-way HMACs, never raw subjects. */
export const feedbackRateBuckets = pgTable(
  "feedback_rate_buckets",
  {
    actorKey: text("actor_key").notNull(),
    action: text("action").notNull(),
    tokensMilli: bigint("tokens_milli", { mode: "number" }).notNull(),
    refilledAt: timestamp("refilled_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: "feedback_rate_buckets_actor_action_pk",
      columns: [t.actorKey, t.action],
    }),
    check("feedback_rate_buckets_actor_format", sql`${t.actorKey} ~ '^[0-9a-f]{64}$'`),
    check("feedback_rate_buckets_action_nonempty", sql`btrim(${t.action}) <> ''`),
    check("feedback_rate_buckets_tokens_nonnegative", sql`${t.tokensMilli} >= 0`),
    check("feedback_rate_buckets_updated_after_refill", sql`${t.updatedAt} >= ${t.refilledAt}`),
  ],
);

/** Optional staff-authored public roadmap projection; workflow state stays separate. */
export const feedbackRoadmapEntries = pgTable(
  "feedback_roadmap_entries",
  {
    itemId: uuid("item_id")
      .primaryKey()
      .references(() => feedbackItems.id, { onDelete: "cascade" }),
    lane: feedbackRoadmapLane("lane").notNull(),
    rank: integer("rank").notNull(),
    publicNote: text("public_note"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: uuid("published_by").references(() => players.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => players.id, { onDelete: "set null" }),
  },
  (t) => [
    index("feedback_roadmap_public_order_idx").on(t.publishedAt, t.lane, t.rank),
    check("feedback_roadmap_rank_nonnegative", sql`${t.rank} >= 0`),
    check(
      "feedback_roadmap_public_note_bounded",
      sql`${t.publicNote} IS NULL OR (
        btrim(${t.publicNote}) <> '' AND char_length(${t.publicNote}) <= 500
      )`,
    ),
    check(
      "feedback_roadmap_publish_pair",
      sql`${t.publishedBy} IS NULL OR ${t.publishedAt} IS NOT NULL`,
    ),
  ],
);
