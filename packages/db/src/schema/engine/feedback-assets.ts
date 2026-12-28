import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  check,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { feedbackItems } from "./feedback.ts";
import { players } from "./players.ts";

export const feedbackAssetRoute = pgEnum("feedback_asset_route", [
  "avatar_layer",
  "world_prop",
]);

export const feedbackAssetClassificationState = pgEnum(
  "feedback_asset_classification_state",
  ["classified", "needs_manual_classification"],
);

export const feedbackAssetLicenseDecision = pgEnum("feedback_asset_license_decision", [
  "approved",
  "rejected",
]);

export const feedbackAssetSourceUse = pgEnum("feedback_asset_source_use", [
  "direct_source",
  "reference_only",
  "derivative_reference",
  "concept_only",
  "commissioned_original",
]);

export const feedbackAssetHandoffState = pgEnum("feedback_asset_handoff_state", [
  "prepared",
  "claimed",
  "accepted",
  "rejected",
  "superseded",
]);

/** Structured intake facts; legacy string-encoded rows remain fail-closed. */
export const feedbackAssetRequests = pgTable(
  "feedback_asset_requests",
  {
    itemId: uuid("item_id")
      .primaryKey()
      .references(() => feedbackItems.id, { onDelete: "cascade" }),
    route: feedbackAssetRoute("route"),
    placementUse: text("placement_use"),
    playerReferenceUrl: text("player_reference_url"),
    playerLicenseClaim: text("player_license_claim"),
    classificationState: feedbackAssetClassificationState("classification_state")
      .notNull()
      .default("needs_manual_classification"),
    classifiedBy: uuid("classified_by").references(() => players.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("feedback_asset_requests_classification_idx").on(
      t.classificationState,
      t.createdAt,
    ),
    check(
      "feedback_asset_requests_classified_fields",
      sql`${t.classificationState} <> 'classified' OR (
        ${t.route} IS NOT NULL AND ${t.placementUse} IS NOT NULL AND
        btrim(${t.placementUse}) <> ''
      )`,
    ),
    check(
      "feedback_asset_requests_optional_nonempty",
      sql`(${t.placementUse} IS NULL OR btrim(${t.placementUse}) <> '') AND
        (${t.playerReferenceUrl} IS NULL OR btrim(${t.playerReferenceUrl}) <> '') AND
        (${t.playerLicenseClaim} IS NULL OR btrim(${t.playerLicenseClaim}) <> '')`,
    ),
    check(
      "feedback_asset_requests_updated_after_created",
      sql`${t.updatedAt} >= ${t.createdAt}`,
    ),
  ],
);

/** Append-only provenance decision. Corrections supersede; they never rewrite. */
export const feedbackAssetLicenseReviews = pgTable(
  "feedback_asset_license_reviews",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => feedbackItems.id, { onDelete: "restrict" }),
    supersedesReviewId: bigint("supersedes_review_id", { mode: "bigint" }).references(
      (): AnyPgColumn => feedbackAssetLicenseReviews.id,
      { onDelete: "restrict" },
    ),
    route: feedbackAssetRoute("route").notNull(),
    decision: feedbackAssetLicenseDecision("decision").notNull(),
    curatorBrief: text("curator_brief").notNull(),
    sourceUse: feedbackAssetSourceUse("source_use"),
    originUrls: jsonb("origin_urls").$type<string[]>().notNull().default([]),
    offeredLicenses: jsonb("offered_licenses").$type<string[]>().notNull().default([]),
    licenseEvidenceUrls: jsonb("license_evidence_urls").$type<string[]>().notNull().default([]),
    proposedElectedLicense: text("proposed_elected_license"),
    authors: jsonb("authors").$type<string[]>().notNull().default([]),
    attributionUrls: jsonb("attribution_urls").$type<string[]>().notNull().default([]),
    evidenceRef: text("evidence_ref"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    sourceSha256: text("source_sha256"),
    policyVersion: text("policy_version").notNull(),
    reviewerId: uuid("reviewer_id").references(() => players.id, {
      onDelete: "restrict",
    }),
    reviewerActor: text("reviewer_actor").notNull(),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("feedback_asset_license_review_supersedes_unique").on(t.supersedesReviewId),
    index("feedback_asset_license_reviews_item_created_idx").on(t.itemId, t.createdAt),
    check(
      "feedback_asset_license_review_not_self_superseding",
      sql`${t.supersedesReviewId} IS NULL OR ${t.supersedesReviewId} <> ${t.id}`,
    ),
    check(
      "feedback_asset_license_review_brief_bounded",
      sql`btrim(${t.curatorBrief}) <> '' AND char_length(${t.curatorBrief}) <= 4000`,
    ),
    check(
      "feedback_asset_license_review_json_arrays",
      sql`jsonb_typeof(${t.originUrls}) = 'array' AND
        jsonb_typeof(${t.offeredLicenses}) = 'array' AND
        jsonb_typeof(${t.licenseEvidenceUrls}) = 'array' AND
        jsonb_typeof(${t.authors}) = 'array' AND
        jsonb_typeof(${t.attributionUrls}) = 'array'`,
    ),
    check(
      "feedback_asset_license_review_approved_fields",
      sql`${t.decision} <> 'approved' OR (
        ${t.sourceUse} IS NOT NULL AND jsonb_array_length(${t.originUrls}) > 0 AND
        jsonb_array_length(${t.offeredLicenses}) > 0 AND
        jsonb_array_length(${t.licenseEvidenceUrls}) > 0 AND
        ${t.proposedElectedLicense} IS NOT NULL AND
        btrim(${t.proposedElectedLicense}) <> '' AND
        jsonb_array_length(${t.authors}) > 0 AND
        jsonb_array_length(${t.attributionUrls}) > 0 AND
        ${t.evidenceRef} IS NOT NULL AND btrim(${t.evidenceRef}) <> '' AND
        ${t.verifiedAt} IS NOT NULL AND
        (${t.sourceUse} <> 'direct_source' OR ${t.sourceSha256} IS NOT NULL)
      )`,
    ),
    check(
      "feedback_asset_license_review_sha256_format",
      sql`${t.sourceSha256} IS NULL OR ${t.sourceSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "feedback_asset_license_review_actor_nonempty",
      sql`btrim(${t.reviewerActor}) <> ''`,
    ),
    check("feedback_asset_license_review_reason_nonempty", sql`btrim(${t.reason}) <> ''`),
    check("feedback_asset_license_review_policy_nonempty", sql`btrim(${t.policyVersion}) <> ''`),
  ],
);

/** Digest-bound curator packet; it is not an asset import or publication. */
export const feedbackAssetHandoffs = pgTable(
  "feedback_asset_handoffs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => feedbackItems.id, { onDelete: "restrict" }),
    reviewId: bigint("review_id", { mode: "bigint" })
      .notNull()
      .references(() => feedbackAssetLicenseReviews.id, { onDelete: "restrict" }),
    route: feedbackAssetRoute("route").notNull(),
    contractVersion: text("contract_version").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    payloadSha256: text("payload_sha256").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    state: feedbackAssetHandoffState("state").notNull().default("prepared"),
    preparedBy: uuid("prepared_by").references(() => players.id, {
      onDelete: "set null",
    }),
    claimedBy: text("claimed_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("feedback_asset_handoff_review_unique").on(t.reviewId),
    index("feedback_asset_handoff_state_created_idx").on(t.state, t.createdAt),
    check(
      "feedback_asset_handoff_contract_version",
      sql`${t.contractVersion} = 'asset-request-handoff@1'`,
    ),
    check("feedback_asset_handoff_payload_object", sql`jsonb_typeof(${t.payload}) = 'object'`),
    check(
      "feedback_asset_handoff_payload_sha256_format",
      sql`${t.payloadSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "feedback_asset_handoff_idempotency_nonempty",
      sql`btrim(${t.idempotencyKey}) <> ''`,
    ),
    check(
      "feedback_asset_handoff_claimed_fields",
      sql`(${t.state} = 'prepared' AND ${t.claimedBy} IS NULL) OR
        (${t.state} <> 'prepared' AND ${t.claimedBy} IS NOT NULL AND btrim(${t.claimedBy}) <> '')`,
    ),
    check("feedback_asset_handoff_updated_after_created", sql`${t.updatedAt} >= ${t.createdAt}`),
  ],
);

/** Append-only handoff lifecycle; external acceptance cannot be silently erased. */
export const feedbackAssetHandoffEvents = pgTable(
  "feedback_asset_handoff_events",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    handoffId: uuid("handoff_id")
      .notNull()
      .references(() => feedbackAssetHandoffs.id, { onDelete: "restrict" }),
    action: text("action").notNull(),
    actor: text("actor").notNull(),
    fromState: feedbackAssetHandoffState("from_state"),
    toState: feedbackAssetHandoffState("to_state").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("feedback_asset_handoff_events_handoff_idx").on(t.handoffId, t.createdAt),
    check("feedback_asset_handoff_event_action_nonempty", sql`btrim(${t.action}) <> ''`),
    check("feedback_asset_handoff_event_actor_nonempty", sql`btrim(${t.actor}) <> ''`),
  ],
);
