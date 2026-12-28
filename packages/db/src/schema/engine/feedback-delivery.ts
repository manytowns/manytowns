import { sql } from "drizzle-orm";
import {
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
import { assetRegistry } from "./assets.ts";
import {
  feedbackItems,
  feedbackNotifications,
  feedbackStatus,
} from "./feedback.ts";
import { players } from "./players.ts";

export const feedbackGithubDeliveryResult = pgEnum("feedback_github_delivery_result", [
  "processed",
  "duplicate",
  "ignored",
  "stale",
  "conflict",
]);

export const feedbackNotificationDeliveryState = pgEnum(
  "feedback_notification_delivery_state",
  ["pending", "leased", "delivered", "suppressed", "dead"],
);

/** Latest safe, prose-free projection for one canonical GitHub issue. */
export const feedbackGithubIssueStates = pgTable(
  "feedback_github_issue_states",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repositoryId: text("repository_id").notNull(),
    repositoryFullName: text("repository_full_name").notNull(),
    issueNumber: integer("issue_number").notNull(),
    issueNodeId: text("issue_node_id").notNull(),
    issueState: text("issue_state").notNull(),
    stateReason: text("state_reason"),
    reservedLabels: jsonb("reserved_labels").$type<string[]>().notNull().default([]),
    mappedStatus: feedbackStatus("mapped_status"),
    mappedReason: text("mapped_reason"),
    mapVersion: text("map_version").notNull(),
    issueUpdatedAt: timestamp("issue_updated_at", { withTimezone: true }).notNull(),
    lastDeliveryId: text("last_delivery_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("feedback_github_issue_repo_number_unique").on(t.repositoryId, t.issueNumber),
    unique("feedback_github_issue_repo_node_unique").on(t.repositoryId, t.issueNodeId),
    index("feedback_github_issue_dispatch_idx").on(t.mappedStatus, t.issueUpdatedAt),
    check("feedback_github_issue_repository_nonempty", sql`btrim(${t.repositoryId}) <> ''`),
    check(
      "feedback_github_issue_repository_name_nonempty",
      sql`btrim(${t.repositoryFullName}) <> ''`,
    ),
    check("feedback_github_issue_number_positive", sql`${t.issueNumber} > 0`),
    check("feedback_github_issue_node_nonempty", sql`btrim(${t.issueNodeId}) <> ''`),
    check("feedback_github_issue_state_known", sql`${t.issueState} IN ('open', 'closed')`),
    check(
      "feedback_github_issue_labels_array",
      sql`jsonb_typeof(${t.reservedLabels}) = 'array'`,
    ),
    check("feedback_github_issue_map_version_nonempty", sql`btrim(${t.mapVersion}) <> ''`),
    check("feedback_github_issue_delivery_nonempty", sql`btrim(${t.lastDeliveryId}) <> ''`),
    check("feedback_github_issue_updated_after_created", sql`${t.updatedAt} >= ${t.createdAt}`),
  ],
);

/** Replay/security ledger. Raw payloads and GitHub prose are never retained. */
export const feedbackGithubDeliveries = pgTable(
  "feedback_github_deliveries",
  {
    deliveryId: text("delivery_id").primaryKey(),
    payloadSha256: text("payload_sha256").notNull(),
    event: text("event").notNull(),
    action: text("action"),
    repositoryId: text("repository_id"),
    issueNumber: integer("issue_number"),
    result: feedbackGithubDeliveryResult("result").notNull(),
    resultCode: text("result_code").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("feedback_github_deliveries_received_idx").on(t.receivedAt),
    check("feedback_github_delivery_id_nonempty", sql`btrim(${t.deliveryId}) <> ''`),
    check(
      "feedback_github_delivery_sha256_format",
      sql`${t.payloadSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check("feedback_github_delivery_event_nonempty", sql`btrim(${t.event}) <> ''`),
    check(
      "feedback_github_delivery_repository_nonempty",
      sql`${t.repositoryId} IS NULL OR btrim(${t.repositoryId}) <> ''`,
    ),
    check(
      "feedback_github_delivery_issue_positive",
      sql`${t.issueNumber} IS NULL OR ${t.issueNumber} > 0`,
    ),
    check("feedback_github_delivery_result_code_nonempty", sql`btrim(${t.resultCode}) <> ''`),
    check(
      "feedback_github_delivery_processed_after_received",
      sql`${t.processedAt} >= ${t.receivedAt}`,
    ),
  ],
);

/** Tables of the old Matrix chat, this one and the next two. Nothing reads or writes them since
 * R253; they stay for what is in them. Verified local MXID cache; never populated from an untrusted client payload. */
export const playerMatrixIdentities = pgTable(
  "player_matrix_identities",
  {
    playerId: uuid("player_id")
      .primaryKey()
      .references(() => players.id, { onDelete: "cascade" }),
    mxid: text("mxid").notNull(),
    providerKey: text("provider_key").notNull(),
    externalId: text("external_id").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("player_matrix_identities_mxid_unique").on(t.mxid),
    unique("player_matrix_identities_provider_external_unique").on(
      t.providerKey,
      t.externalId,
    ),
    check("player_matrix_identity_mxid_format", sql`${t.mxid} ~ '^@[^:]+:[^:]+$'`),
    check("player_matrix_identity_provider_nonempty", sql`btrim(${t.providerKey}) <> ''`),
    check("player_matrix_identity_external_nonempty", sql`btrim(${t.externalId}) <> ''`),
    check("player_matrix_identity_updated_after_verified", sql`${t.updatedAt} >= ${t.verifiedAt}`),
  ],
);

/** Opt-in is global; each subscription snapshots it when a delivery is queued. */
export const feedbackMatrixPreferences = pgTable(
  "feedback_matrix_preferences",
  {
    playerId: uuid("player_id")
      .primaryKey()
      .references(() => players.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  () => [],
);

/** Best-effort in-world heartbeat; absence is not treated as identity evidence. */
export const feedbackPlayerPresence = pgTable("feedback_player_presence", {
  playerId: uuid("player_id")
    .primaryKey()
    .references(() => players.id, { onDelete: "cascade" }),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Transactional outbox for fixed-content Matrix server notices. */
export const feedbackNotificationDeliveries = pgTable(
  "feedback_notification_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    notificationId: uuid("notification_id")
      .references(() => feedbackNotifications.id, { onDelete: "set null" }),
    channel: text("channel").notNull().default("matrix"),
    state: feedbackNotificationDeliveryState("state").notNull().default("pending"),
    playerId: uuid("player_id").references(() => players.id, { onDelete: "set null" }),
    notBefore: timestamp("not_before", { withTimezone: true }).notNull(),
    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull(),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    matrixTxnId: text("matrix_txn_id").notNull(),
    externalEventId: text("external_event_id"),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    unique("feedback_notification_delivery_channel_unique").on(t.notificationId, t.channel),
    unique("feedback_notification_delivery_txn_unique").on(t.matrixTxnId),
    index("feedback_notification_delivery_claim_idx").on(
      t.state,
      t.nextAttemptAt,
      t.notBefore,
    ),
    check("feedback_notification_delivery_channel_matrix", sql`${t.channel} = 'matrix'`),
    check(
      "feedback_notification_delivery_attempt_nonnegative",
      sql`${t.attemptCount} >= 0`,
    ),
    check(
      "feedback_notification_delivery_lease_pair",
      sql`(${t.state} = 'leased' AND ${t.leaseToken} IS NOT NULL AND
          ${t.leaseExpiresAt} IS NOT NULL) OR
        (${t.state} <> 'leased' AND ${t.leaseToken} IS NULL AND
          ${t.leaseExpiresAt} IS NULL)`,
    ),
    check(
      "feedback_notification_delivery_txn_nonempty",
      sql`btrim(${t.matrixTxnId}) <> ''`,
    ),
    check(
      "feedback_notification_delivery_delivered_fields",
      sql`${t.state} <> 'delivered' OR
        (${t.deliveredAt} IS NOT NULL AND ${t.externalEventId} IS NOT NULL)`,
    ),
    check(
      "feedback_notification_delivery_finished_fields",
      sql`${t.state} NOT IN ('delivered', 'suppressed', 'dead') OR ${t.finishedAt} IS NOT NULL`,
    ),
  ],
);

/** Append-only, sanitized delivery attempt history. */
export const feedbackNotificationDeliveryAttempts = pgTable(
  "feedback_notification_delivery_attempts",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    deliveryId: uuid("delivery_id")
      .notNull()
      .references(() => feedbackNotificationDeliveries.id, { onDelete: "restrict" }),
    attemptNumber: integer("attempt_number").notNull(),
    outcome: text("outcome").notNull(),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("feedback_notification_attempt_number_unique").on(
      t.deliveryId,
      t.attemptNumber,
    ),
    index("feedback_notification_attempt_delivery_idx").on(t.deliveryId, t.createdAt),
    check("feedback_notification_attempt_positive", sql`${t.attemptNumber} > 0`),
    check("feedback_notification_attempt_outcome_nonempty", sql`btrim(${t.outcome}) <> ''`),
  ],
);

/** Links a vetted handoff to compiler-discovered registry output after review. */
export const feedbackAssetOutputs = pgTable(
  "feedback_asset_outputs",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => feedbackItems.id, { onDelete: "restrict" }),
    assetRegistryId: uuid("asset_registry_id")
      .notNull()
      .references(() => assetRegistry.id, { onDelete: "restrict" }),
    sourceSpineSha256: text("source_spine_sha256").notNull(),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
    linkedBy: uuid("linked_by").references(() => players.id, { onDelete: "set null" }),
  },
  (t) => [
    primaryKey({
      name: "feedback_asset_outputs_item_registry_pk",
      columns: [t.itemId, t.assetRegistryId],
    }),
    check(
      "feedback_asset_outputs_spine_sha256_format",
      sql`${t.sourceSpineSha256} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);
