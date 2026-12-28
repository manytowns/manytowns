import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  assetAuditActorKind,
  assetAvailabilityState,
  assetHealthStatus,
  assetModerationState,
  assetSource,
  assetTier,
  assetType,
  overlayPolicy,
} from "./enums.ts";
import { players } from "./players.ts";

export interface AssetLicenseAddition {
  kind: "license" | "author" | "url" | "note";
  value: string;
}

export type AssetAuditState = Record<string, unknown>;

/**
 * Runtime governance metadata over a frozen compiler/catalog identity.
 *
 * `manifestKey`, `assetType`, `source`, and avatar `typeName` are write-once.
 * `licenseShareAlike` is source provenance and is also immutable after insert.
 * Those invariants, additive-only `licenseAddl`, first-publication history, and
 * the narrow staff-draft hard-delete exception are enforced by the guard
 * migration rather than trusting an individual API route.
 *
 * Avatar z-order is deliberately an integer array: 103 of the current 599
 * catalog identities occupy multiple z bands, so a scalar z_pos would lose
 * compiler data. Runtime rendering continues to use the source catalog; these
 * columns are a reconcile/admin projection, not a replacement compiler spine.
 */
export const assetRegistry = pgTable(
  "asset_registry",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    assetType: assetType("asset_type").notNull(),
    manifestKey: text("manifest_key").notNull(),
    source: assetSource("source").notNull(),

    displayName: text("display_name").notNull(),
    presentationCategory: text("presentation_category").notNull(),
    // Staff-editable discovery tags. Functional LPC predicates use sourceTags.
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),

    availabilityState: assetAvailabilityState("availability_state")
      .notNull()
      .default("draft"),
    moderationState: assetModerationState("moderation_state").notNull().default("draft"),
    tier: assetTier("tier").notNull().default("public"),
    healthStatus: assetHealthStatus("health_status").notNull().default("pending"),
    healthReasons: text("health_reasons").array().notNull().default(sql`'{}'::text[]`),
    overlayPolicy: overlayPolicy("overlay_policy").notNull().default("regenerate"),

    // The catalog currently proves only this boolean. Structured provenance is
    // still compositor-owned; staff additions are supplemental and prefix-only.
    licenseShareAlike: boolean("license_share_alike").notNull(),
    licenseAddl: jsonb("license_addl")
      .$type<AssetLicenseAddition[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),

    // Compiler-owned world-prop identity fingerprint. Activation advances the
    // current hash when immutable render/placement data changes; staff must
    // explicitly acknowledge that revision before the asset becomes selectable
    // again. Nullable because avatar_layer rows use their typed spine columns.
    currentSourceSpineSha256: text("current_source_spine_sha256"),
    reviewedSourceSpineSha256: text("reviewed_source_spine_sha256"),

    // Avatar compiler/catalog spine. Nullable only because the table is shared
    // with future world_prop rows; the CHECK below requires every field for an
    // avatar_layer row.
    typeName: text("type_name"),
    zPositions: integer("z_positions").array(),
    supportedBodyTypes: text("supported_body_types").array(),
    sourceTags: text("source_tags").array(),
    requiredTags: text("required_tags").array(),
    // The current catalog has no explicit excludedBy field. Omitting it is
    // intentional: an empty projection would fabricate source data. Add a
    // compiler-owned column only when the catalog begins emitting that field.
    variants: text("variants").array(),
    matchBodyColor: boolean("match_body_color"),
    // Historical display names appended by the rename path. Identity remains
    // manifestKey; aliases are presentation/search compatibility only.
    aliases: text("aliases").array().notNull().default(sql`'{}'::text[]`),

    createdBy: uuid("created_by").references(() => players.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => players.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    // Set exactly once on first draft -> live publication. Together with source,
    // this represents the hard-delete eligibility rule without losing history.
    // First-publication authorship is immutable history. Restrict player deletion
    // instead of asking the immutable trigger to erase the author reference.
    publishedBy: uuid("published_by").references(() => players.id, { onDelete: "restrict" }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    retiredBy: uuid("retired_by").references(() => players.id, { onDelete: "set null" }),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    retiredReason: text("retired_reason"),
  },
  (t) => [
    unique("asset_registry_type_manifest_key_unique").on(t.assetType, t.manifestKey),
    index("asset_registry_policy_idx").on(
      t.assetType,
      t.moderationState,
      t.availabilityState,
      t.tier,
    ),
    index("asset_registry_presentation_category_idx").on(
      t.assetType,
      t.presentationCategory,
    ),
    check("asset_registry_manifest_key_nonempty", sql`btrim(${t.manifestKey}) <> ''`),
    check("asset_registry_display_name_nonempty", sql`btrim(${t.displayName}) <> ''`),
    check(
      "asset_registry_presentation_category_nonempty",
      sql`btrim(${t.presentationCategory}) <> ''`,
    ),
    check("asset_registry_tags_capped", sql`cardinality(${t.tags}) <= 32`),
    check("asset_registry_aliases_capped", sql`cardinality(${t.aliases}) <= 32`),
    check(
      "asset_registry_license_addl_array",
      sql`jsonb_typeof(${t.licenseAddl}) = 'array'`,
    ),
    check(
      "asset_registry_avatar_spine_complete",
      sql`${t.assetType} <> 'avatar_layer' OR (
        ${t.typeName} IS NOT NULL AND btrim(${t.typeName}) <> '' AND
        ${t.zPositions} IS NOT NULL AND cardinality(${t.zPositions}) > 0 AND
        ${t.supportedBodyTypes} IS NOT NULL AND cardinality(${t.supportedBodyTypes}) > 0 AND
        ${t.sourceTags} IS NOT NULL AND
        ${t.requiredTags} IS NOT NULL AND
        ${t.variants} IS NOT NULL AND cardinality(${t.variants}) > 0 AND
        ${t.matchBodyColor} IS NOT NULL
      )`,
    ),
    check(
      "asset_registry_world_prop_spine_complete",
      sql`${t.assetType} <> 'world_prop' OR (
        ${t.currentSourceSpineSha256} IS NOT NULL AND
        ${t.currentSourceSpineSha256} ~ '^[0-9a-f]{64}$' AND
        ${t.reviewedSourceSpineSha256} IS NOT NULL AND
        ${t.reviewedSourceSpineSha256} ~ '^[0-9a-f]{64}$'
      )`,
    ),
    check(
      "asset_registry_source_spine_sha256_format",
      sql`(
        ${t.currentSourceSpineSha256} IS NULL OR
        ${t.currentSourceSpineSha256} ~ '^[0-9a-f]{64}$'
      ) AND (
        ${t.reviewedSourceSpineSha256} IS NULL OR
        ${t.reviewedSourceSpineSha256} ~ '^[0-9a-f]{64}$'
      )`,
    ),
    check(
      "asset_registry_live_is_published",
      sql`${t.moderationState} <> 'live' OR ${t.publishedAt} IS NOT NULL`,
    ),
    check(
      "asset_registry_available_is_moderated",
      sql`${t.availabilityState} NOT IN ('live', 'disabled') OR ${t.moderationState} = 'live'`,
    ),
    check(
      "asset_registry_publisher_consistent",
      sql`${t.publishedAt} IS NOT NULL OR ${t.publishedBy} IS NULL`,
    ),
    check(
      "asset_registry_retirement_consistent",
      sql`(
        ${t.availabilityState} = 'retired' AND
        ${t.retiredAt} IS NOT NULL AND
        ${t.retiredReason} IS NOT NULL AND btrim(${t.retiredReason}) <> ''
      ) OR (
        ${t.availabilityState} <> 'retired' AND
        ${t.retiredAt} IS NULL AND
        ${t.retiredBy} IS NULL AND
        ${t.retiredReason} IS NULL
      )`,
    ),
  ],
);

/**
 * Authoritative asset governance history. `assetId` intentionally is not a
 * foreign key: the one allowed hard delete (a never-published staff draft) must
 * not erase or rewrite its audit history. The immutable trigger blocks UPDATE,
 * DELETE, and TRUNCATE on this table.
 */
export const assetRegistryAudit = pgTable(
  "asset_registry_audit",
  {
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    assetId: uuid("asset_id").notNull(),
    actorKind: assetAuditActorKind("actor_kind").notNull(),
    // Audit rows never mutate, including through FK side effects. This mirrors
    // the inventory ledger's explicit retention of referenced actors.
    actorPlayerId: uuid("actor_player_id").references(() => players.id, {
      onDelete: "restrict",
    }),
    action: text("action").notNull(),
    fromState: jsonb("from_state").$type<AssetAuditState>(),
    toState: jsonb("to_state").$type<AssetAuditState>(),
    field: text("field"),
    oldValue: jsonb("old_value"),
    newValue: jsonb("new_value"),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("asset_registry_audit_asset_created_idx").on(t.assetId, t.createdAt),
    index("asset_registry_audit_actor_created_idx").on(t.actorPlayerId, t.createdAt),
    check("asset_registry_audit_action_nonempty", sql`btrim(${t.action}) <> ''`),
  ],
);
