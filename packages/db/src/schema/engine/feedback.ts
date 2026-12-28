import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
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
import { players } from "./players.ts";

export const feedbackType = pgEnum("feedback_type", ["bug", "feature", "asset"]);

export const feedbackStatus = pgEnum("feedback_status", [
  "new",
  "triaged",
  "linked",
  "shipped",
  "declined",
  "duplicate",
]);

export const feedbackVisibility = pgEnum("feedback_visibility", ["staff", "public"]);

export const feedbackNotificationKind = pgEnum("feedback_notification_kind", [
  "needs_info",
  "shipped",
  "declined",
  "reopened",
]);

export const feedbackGithubSyncMode = pgEnum("feedback_github_sync_mode", [
  "follow",
  "manual",
]);

export const feedbackStatusSource = pgEnum("feedback_status_source", [
  "platform",
  "github",
]);

export interface FeedbackCoordinates {
  x: number;
  y: number;
}

export type FeedbackAuditState = Record<string, unknown>;

/**
 * Durable player-facing report/request story. A fingerprinted bug can collect
 * multiple occurrences and reporters without losing the original story.
 * GitHub identity is deliberately limited to issue number + opaque node id;
 * reporter identity never leaves this collection layer.
 */
export const feedbackItems = pgTable(
  "feedback_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: feedbackType("type").notNull(),
    status: feedbackStatus("status").notNull().default("new"),
    // Fail closed when a caller omits the type-dependent default. Intake routes
    // explicitly publish feature/asset requests; bugs can never become public.
    visibility: feedbackVisibility("visibility").notNull().default("staff"),

    reporterAuthentikSub: text("reporter_authentik_sub").notNull(),
    persona: text("persona").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    category: text("category").notNull(),
    fingerprint: text("fingerprint"),

    // Route-specific capture policy determines each field's trust level. Keep
    // context nullable so a capture/integration failure never discards the
    // player's durable report.
    roomId: text("room_id"),
    buildId: text("build_id"),
    coords: jsonb("coords").$type<FeedbackCoordinates>(),
    userAgent: text("user_agent"),

    referenceImageRef: text("reference_image_ref"),
    licenseNote: text("license_note"),

    linkedIssueNumber: integer("linked_issue_number"),
    linkedIssueNodeId: text("linked_issue_node_id"),
    githubSyncMode: feedbackGithubSyncMode("github_sync_mode").notNull().default("follow"),
    statusSource: feedbackStatusSource("status_source").notNull().default("platform"),
    mergedIntoId: uuid("merged_into_id").references(
      (): AnyPgColumn => feedbackItems.id,
      { onDelete: "restrict" },
    ),

    occurrenceCount: integer("occurrence_count").notNull().default(1),
    voteCount: integer("vote_count").notNull().default(0),
    weightedSignal: integer("weighted_signal").notNull().default(0),
    declineReason: text("decline_reason"),
    shippedAt: timestamp("shipped_at", { withTimezone: true }),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => players.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("feedback_items_fingerprint_unique").on(t.fingerprint),
    index("feedback_items_triage_idx").on(t.status, t.type, t.createdAt),
    index("feedback_items_public_idx").on(t.visibility, t.type, t.status, t.createdAt),
    index("feedback_items_reporter_created_idx").on(t.reporterAuthentikSub, t.createdAt),
    index("feedback_items_linked_issue_idx").on(t.linkedIssueNumber),
    index("feedback_items_merged_into_idx").on(t.mergedIntoId),
    check(
      "feedback_items_bug_staff_only",
      sql`${t.type} <> 'bug' OR ${t.visibility} = 'staff'`,
    ),
    check(
      "feedback_items_reporter_nonempty",
      sql`btrim(${t.reporterAuthentikSub}) <> ''`,
    ),
    check("feedback_items_persona_nonempty", sql`btrim(${t.persona}) <> ''`),
    check("feedback_items_title_nonempty", sql`btrim(${t.title}) <> ''`),
    check("feedback_items_body_nonempty", sql`btrim(${t.body}) <> ''`),
    check("feedback_items_category_nonempty", sql`btrim(${t.category}) <> ''`),
    check(
      "feedback_items_fingerprint_format",
      sql`${t.fingerprint} IS NULL OR ${t.fingerprint} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "feedback_items_optional_context_nonempty",
      sql`(${t.roomId} IS NULL OR btrim(${t.roomId}) <> '') AND
        (${t.buildId} IS NULL OR btrim(${t.buildId}) <> '') AND
        (${t.userAgent} IS NULL OR btrim(${t.userAgent}) <> '')`,
    ),
    check(
      "feedback_items_coords_shape",
      sql`${t.coords} IS NULL OR (
        jsonb_typeof(${t.coords}) = 'object' AND
        jsonb_typeof(${t.coords} -> 'x') = 'number' AND
        jsonb_typeof(${t.coords} -> 'y') = 'number'
      )`,
    ),
    check(
      "feedback_items_link_pair",
      sql`(${t.linkedIssueNumber} IS NULL AND ${t.linkedIssueNodeId} IS NULL) OR (
        ${t.linkedIssueNumber} > 0 AND
        ${t.linkedIssueNodeId} IS NOT NULL AND btrim(${t.linkedIssueNodeId}) <> ''
      )`,
    ),
    check(
      "feedback_items_linked_status_has_issue",
      sql`${t.status} <> 'linked' OR ${t.linkedIssueNumber} IS NOT NULL`,
    ),
    check(
      "feedback_items_duplicate_target",
      sql`(${t.status} = 'duplicate' AND ${t.mergedIntoId} IS NOT NULL) OR
        (${t.status} <> 'duplicate' AND ${t.mergedIntoId} IS NULL)`,
    ),
    check(
      "feedback_items_not_merged_into_self",
      sql`${t.mergedIntoId} IS NULL OR ${t.mergedIntoId} <> ${t.id}`,
    ),
    check("feedback_items_occurrence_positive", sql`${t.occurrenceCount} > 0`),
    check("feedback_items_vote_count_nonnegative", sql`${t.voteCount} >= 0`),
    check("feedback_items_weighted_signal_nonnegative", sql`${t.weightedSignal} >= 0`),
    check(
      "feedback_items_decline_reason",
      sql`(${t.status} = 'declined' AND ${t.declineReason} IS NOT NULL AND
          btrim(${t.declineReason}) <> '') OR
        (${t.status} <> 'declined' AND ${t.declineReason} IS NULL)`,
    ),
    check("feedback_items_updated_after_created", sql`${t.updatedAt} >= ${t.createdAt}`),
  ],
);

/** All distinct players whose occurrences were folded into one feedback story. */
export const feedbackReporters = pgTable(
  "feedback_reporters",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => feedbackItems.id, { onDelete: "cascade" }),
    authentikSub: text("authentik_sub").notNull(),
    persona: text("persona").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: "feedback_reporters_item_sub_pk",
      columns: [t.itemId, t.authentikSub],
    }),
    index("feedback_reporters_sub_created_idx").on(t.authentikSub, t.createdAt),
    check("feedback_reporters_sub_nonempty", sql`btrim(${t.authentikSub}) <> ''`),
    check("feedback_reporters_persona_nonempty", sql`btrim(${t.persona}) <> ''`),
  ],
);

/** One authenticated player vote per public feature/asset request. */
export const feedbackVotes = pgTable(
  "feedback_votes",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => feedbackItems.id, { onDelete: "cascade" }),
    authentikSub: text("authentik_sub").notNull(),
    segmentKey: text("segment_key").notNull().default("community"),
    weightMilli: integer("weight_milli").notNull().default(1000),
    policyVersion: text("policy_version").notNull().default("segment-v1"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: "feedback_votes_item_sub_pk",
      columns: [t.itemId, t.authentikSub],
    }),
    index("feedback_votes_sub_created_idx").on(t.authentikSub, t.createdAt),
    check("feedback_votes_sub_nonempty", sql`btrim(${t.authentikSub}) <> ''`),
    check("feedback_votes_segment_nonempty", sql`btrim(${t.segmentKey}) <> ''`),
    check("feedback_votes_weight_bounded", sql`${t.weightMilli} BETWEEN 1 AND 10000`),
    check("feedback_votes_policy_nonempty", sql`btrim(${t.policyVersion}) <> ''`),
  ],
);

/** Notification audience; reporters and voters are automatically subscribed. */
export const feedbackSubscriptions = pgTable(
  "feedback_subscriptions",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => feedbackItems.id, { onDelete: "cascade" }),
    authentikSub: text("authentik_sub").notNull(),
    /** Of the old Matrix chat; unused since R253. */
    matrixDmEnabled: boolean("matrix_dm_enabled").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: "feedback_subscriptions_item_sub_pk",
      columns: [t.itemId, t.authentikSub],
    }),
    index("feedback_subscriptions_sub_created_idx").on(t.authentikSub, t.createdAt),
    check("feedback_subscriptions_sub_nonempty", sql`btrim(${t.authentikSub}) <> ''`),
  ],
);

/**
 * Player wording retained when a duplicate is merged into the surviving item.
 * sourceItemId makes the preservation idempotent and auditable.
 */
export const feedbackComments = pgTable(
  "feedback_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => feedbackItems.id, { onDelete: "cascade" }),
    sourceItemId: uuid("source_item_id").references(() => feedbackItems.id, {
      onDelete: "restrict",
    }),
    authorAuthentikSub: text("author_authentik_sub").notNull(),
    persona: text("persona").notNull(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("feedback_comments_source_item_unique").on(t.sourceItemId),
    index("feedback_comments_item_created_idx").on(t.itemId, t.createdAt),
    check(
      "feedback_comments_author_nonempty",
      sql`btrim(${t.authorAuthentikSub}) <> ''`,
    ),
    check("feedback_comments_persona_nonempty", sql`btrim(${t.persona}) <> ''`),
    check("feedback_comments_body_nonempty", sql`btrim(${t.body}) <> ''`),
    check(
      "feedback_comments_distinct_source",
      sql`${t.sourceItemId} IS NULL OR ${t.sourceItemId} <> ${t.itemId}`,
    ),
  ],
);

/**
 * Append-only history for triage, linking, merging, status, and undo actions.
 * Undo writes a compensating row; it never rewrites the original decision.
 */
export const feedbackAudit = pgTable(
  "feedback_audit",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => feedbackItems.id, { onDelete: "restrict" }),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    fromState: jsonb("from_state").$type<FeedbackAuditState>(),
    toState: jsonb("to_state").$type<FeedbackAuditState>(),
    field: text("field"),
    oldValue: jsonb("old_value"),
    newValue: jsonb("new_value"),
    reason: text("reason"),
    reversesAuditId: bigint("reverses_audit_id", { mode: "bigint" }).references(
      (): AnyPgColumn => feedbackAudit.id,
      { onDelete: "restrict" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("feedback_audit_reverses_unique").on(t.reversesAuditId),
    index("feedback_audit_item_created_idx").on(t.itemId, t.createdAt),
    index("feedback_audit_actor_created_idx").on(t.actor, t.createdAt),
    check("feedback_audit_actor_nonempty", sql`btrim(${t.actor}) <> ''`),
    check("feedback_audit_action_nonempty", sql`btrim(${t.action}) <> ''`),
    check(
      "feedback_audit_not_self_reversing",
      sql`${t.reversesAuditId} IS NULL OR ${t.reversesAuditId} <> ${t.id}`,
    ),
  ],
);

/** Unread in-panel notices for needs-info and terminal status changes. */
export const feedbackNotifications = pgTable(
  "feedback_notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => feedbackItems.id, { onDelete: "cascade" }),
    recipientAuthentikSub: text("recipient_authentik_sub").notNull(),
    kind: feedbackNotificationKind("kind").notNull(),
    message: text("message"),
    recipientPlayerId: uuid("recipient_player_id").references(() => players.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: text("revoked_reason"),
  },
  (t) => [
    index("feedback_notifications_recipient_unread_idx").on(
      t.recipientAuthentikSub,
      t.readAt,
      t.createdAt,
    ),
    index("feedback_notifications_item_created_idx").on(t.itemId, t.createdAt),
    check(
      "feedback_notifications_recipient_nonempty",
      sql`btrim(${t.recipientAuthentikSub}) <> ''`,
    ),
    check(
      "feedback_notifications_message_required",
      sql`${t.kind} IN ('shipped', 'reopened') OR
        (${t.message} IS NOT NULL AND btrim(${t.message}) <> '')`,
    ),
    check(
      "feedback_notifications_read_after_created",
      sql`${t.readAt} IS NULL OR ${t.readAt} >= ${t.createdAt}`,
    ),
    check(
      "feedback_notifications_revoked_pair",
      sql`(${t.revokedAt} IS NULL AND ${t.revokedReason} IS NULL) OR
        (${t.revokedAt} IS NOT NULL AND ${t.revokedAt} >= ${t.createdAt} AND
          ${t.revokedReason} IS NOT NULL AND btrim(${t.revokedReason}) <> '')`,
    ),
  ],
);
