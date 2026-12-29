import { and, desc, eq, inArray, schema, sql, type Db } from "@manytowns/db";
import { getCatalog, type Catalog } from "../lpc-catalog.ts";
import {
  AVATAR_PRESENTATION_CATEGORIES,
  type AvatarAssetAdminService,
  type AvatarAssetAuditEntry,
  type AvatarAssetDeleteDraftMutation,
  type AvatarAssetDetail,
  type AvatarAssetDriftSummary,
  type AvatarAssetLicenseMutation,
  type AvatarAssetListFilter,
  type AvatarAssetListResult,
  type AvatarAssetMetadataMutation,
  type AvatarAssetMutationResult,
  type AvatarAssetSummary,
  type AvatarAssetTransitionMutation,
  type AvatarPresentationCategory,
} from "../routes/manager/avatar-assets.ts";
import { batchesOf } from "./batches.ts";
import {
  avatarManifestFromCatalog,
  avatarManifestIdentityFromCatalogItem,
  avatarSourceSpineIssues,
  planAvatarManifestActivation,
  type AvatarManifestActivationPlan,
} from "./manifest.ts";
import { projectEffectiveAvatarLayers } from "./projection.ts";
import {
  canHardDeleteAvatarRecord,
  validateAdditiveAvatarLicenseUpdate,
  validateAvatarDiscoveryTagUpdate,
} from "./governance.ts";
import type { AvatarRegistryRecord } from "./types.ts";
import { createRegistryAuditFeedService } from "./audit-feed.ts";

type AssetRow = typeof schema.assetRegistry.$inferSelect;
type AssetTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
type MutationFailure = Exclude<AvatarAssetMutationResult, { ok: true }>;

const PRESENTATION_CATEGORIES = new Set<string>(AVATAR_PRESENTATION_CATEGORIES);

function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Invalid avatar registry row: ${message}`);
}

/** Convert Drizzle's nullable polymorphic row into the pure avatar policy shape. */
export function avatarRegistryRecordFromRow(row: AssetRow): AvatarRegistryRecord {
  invariant(row.assetType === "avatar_layer", `${row.manifestKey} is not an avatar layer`);
  invariant(row.typeName, `${row.manifestKey} has no typeName`);
  invariant(row.zPositions, `${row.manifestKey} has no zPositions`);
  invariant(row.supportedBodyTypes, `${row.manifestKey} has no supportedBodyTypes`);
  invariant(row.sourceTags, `${row.manifestKey} has no sourceTags`);
  invariant(row.requiredTags, `${row.manifestKey} has no requiredTags`);
  invariant(row.variants, `${row.manifestKey} has no variants`);
  invariant(row.matchBodyColor !== null, `${row.manifestKey} has no matchBodyColor`);
  const record: AvatarRegistryRecord = {
    manifestKey: row.manifestKey,
    assetType: "avatar_layer",
    displayName: row.displayName,
    presentationCategory: row.presentationCategory,
    tags: [...row.tags],
    availabilityState: row.availabilityState,
    moderationState: row.moderationState,
    healthStatus: row.healthStatus,
    tier: row.tier,
    licenseShareAlike: row.licenseShareAlike,
    licenseAdditions: [...row.licenseAddl],
    source: row.source,
    typeName: row.typeName,
    zPositions: [...row.zPositions],
    supportedBodyTypes: [...row.supportedBodyTypes],
    requiredTags: [...row.requiredTags],
    sourceTags: [...row.sourceTags],
    variants: [...row.variants],
    matchBodyColor: row.matchBodyColor,
  };
  // The database keeps what a part was when it came in. A game may change its own afterwards, and
  // somebody approves that before it is in the game's list, so for those the list says what it is.
  const item = getCatalog().items[row.manifestKey];
  if (!item?.isOwn) return record;
  const now = avatarManifestIdentityFromCatalogItem(row.manifestKey, item);
  return {
    ...record,
    licenseShareAlike: now.forcesShareAlike,
    typeName: now.typeName,
    zPositions: [...now.zPositions],
    supportedBodyTypes: [...now.supportedBodyTypes],
    requiredTags: [...now.requiredTags],
    sourceTags: [...now.sourceTags],
    variants: [...now.variants],
    matchBodyColor: now.matchBodyColor,
  };
}

export async function loadAvatarRegistryRows(db: Db): Promise<AssetRow[]> {
  return db
    .select()
    .from(schema.assetRegistry)
    .where(eq(schema.assetRegistry.assetType, "avatar_layer"));
}

interface AvatarWearerCountRow extends Record<string, unknown> {
  stem: string;
  wearerCount: number;
}

/** Counts distinct players for every saved avatar stem in one read-only SQL query. */
async function loadAvatarWearerCounts(db: Db): Promise<Map<string, number>> {
  const result = await db.execute<AvatarWearerCountRow>(sql`
    SELECT
      layer.layer_value ->> 'stem' AS stem,
      COUNT(DISTINCT ${schema.characters.playerId})::integer AS "wearerCount"
    FROM ${schema.characterAppearance}
    INNER JOIN ${schema.characters}
      ON ${schema.characters.id} = ${schema.characterAppearance.characterId}
    CROSS JOIN LATERAL jsonb_each(${schema.characterAppearance.layers})
      AS layer(slot_name, layer_value)
    WHERE jsonb_typeof(layer.layer_value) = 'object'
      AND COALESCE(layer.layer_value ->> 'stem', '') <> ''
    GROUP BY layer.layer_value ->> 'stem'
  `);
  return new Map(result.rows.map((row) => [row.stem, Number(row.wearerCount)]));
}

export async function loadAvatarRegistryRecords(db: Db): Promise<AvatarRegistryRecord[]> {
  return (await loadAvatarRegistryRows(db)).map(avatarRegistryRecordFromRow);
}

async function lockAvatarRegistryMutation(tx: AssetTransaction): Promise<void> {
  // Policy changes are rare staff operations. A self-conflicting table lock keeps
  // fallback checks, activation, and all row mutations in one global order, which
  // prevents last-fallback write skew and lock-order deadlocks.
  await tx.execute(sql`LOCK TABLE ${schema.assetRegistry} IN SHARE ROW EXCLUSIVE MODE`);
}

function nextMutationTime(row: AssetRow): Date {
  return new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
}

function auditSnapshot(row: AssetRow): Record<string, unknown> {
  return {
    manifestKey: row.manifestKey,
    displayName: row.displayName,
    presentationCategory: row.presentationCategory,
    tags: row.tags,
    aliases: row.aliases,
    availabilityState: row.availabilityState,
    moderationState: row.moderationState,
    tier: row.tier,
    healthStatus: row.healthStatus,
    healthReasons: row.healthReasons,
    licenseShareAlike: row.licenseShareAlike,
    licenseAddl: row.licenseAddl,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    retiredAt: row.retiredAt?.toISOString() ?? null,
    retiredReason: row.retiredReason,
  };
}

async function appendAudit(
  tx: AssetTransaction,
  input: {
    assetId: string;
    actorKind: "system" | "staff";
    actorPlayerId?: string | null;
    action: string;
    fromState?: Record<string, unknown> | null;
    toState?: Record<string, unknown> | null;
    field?: string | null;
    oldValue?: unknown;
    newValue?: unknown;
    reason?: string | null;
  },
): Promise<void> {
  await tx.insert(schema.assetRegistryAudit).values({
    assetId: input.assetId,
    actorKind: input.actorKind,
    actorPlayerId: input.actorPlayerId ?? null,
    action: input.action,
    fromState: input.fromState ?? null,
    toState: input.toState ?? null,
    field: input.field ?? null,
    oldValue: input.oldValue ?? null,
    newValue: input.newValue ?? null,
    reason: input.reason ?? null,
  });
}

function healthReason(plan: AvatarManifestActivationPlan, manifestKey: string): string {
  const drift = plan.sourceSpineDrift.find((entry) => entry.registry.manifestKey === manifestKey);
  return drift
    ? `immutable catalog spine drift: ${drift.issues.join(", ")}`
    : "identity is absent from the current LPC catalog";
}

export interface AvatarManifestActivationResult {
  mode: "baseline" | "incremental";
  manifestCount: number;
  createdCount: number;
  matchedCount: number;
  orphanedCount: number;
  immutableSpineDriftCount: number;
}

/**
 * Reconcile the generated LPC catalog into the runtime registry atomically.
 * The first empty-registry activation preserves today's live behavior; every
 * later identity is a healthy but unpublished draft, but for a game's own, which somebody
 * approved before it came into the game's list. Missing identities and
 * immutable drift are retained and marked for staff review, never overwritten.
 */
export async function activateAvatarManifest(
  catalog: Catalog,
  db: Db,
): Promise<AvatarManifestActivationResult> {
  const manifest = avatarManifestFromCatalog(catalog);
  return db.transaction(async (tx) => {
    await lockAvatarRegistryMutation(tx);
    const beforeRows = await tx
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.assetType, "avatar_layer"));
    const before = beforeRows.map(avatarRegistryRecordFromRow);
    const mode = before.length === 0 ? "baseline" : "incremental";
    const plan = planAvatarManifestActivation(manifest, before, mode);
    const now = new Date();

    const inserted: AssetRow[] = [];
    for (const batch of batchesOf(plan.toCreate)) {
      const added = await tx
        .insert(schema.assetRegistry)
        .values(
          batch.map((record) => ({
            assetType: "avatar_layer" as const,
            manifestKey: record.manifestKey,
            source: "compiler" as const,
            displayName: record.displayName,
            presentationCategory: record.presentationCategory,
            tags: [...record.tags],
            availabilityState: record.availabilityState,
            moderationState: record.moderationState,
            tier: record.tier,
            healthStatus: record.healthStatus,
            healthReasons: [],
            overlayPolicy: "regenerate" as const,
            licenseShareAlike: record.licenseShareAlike,
            licenseAddl: [...record.licenseAdditions],
            typeName: record.typeName,
            zPositions: [...record.zPositions],
            supportedBodyTypes: [...record.supportedBodyTypes],
            sourceTags: [...record.sourceTags],
            requiredTags: [...record.requiredTags],
            variants: [...record.variants],
            matchBodyColor: record.matchBodyColor,
            aliases: [],
            publishedAt: record.moderationState === "live" ? now : null,
            createdAt: now,
            updatedAt: now,
          })),
        )
        .onConflictDoNothing({
          target: [schema.assetRegistry.assetType, schema.assetRegistry.manifestKey],
        })
        .returning();
      inserted.push(...added);
      for (const row of added) {
        await appendAudit(tx, {
          assetId: row.id,
          actorKind: "system",
          action: mode === "baseline" ? "manifest_baseline" : "manifest_discovered",
          toState: auditSnapshot(row),
        });
      }
    }

    const rowsByKey = new Map(beforeRows.map((row) => [row.manifestKey, row]));
    for (const update of plan.healthUpdates) {
      const oldRow = rowsByKey.get(update.manifestKey);
      if (!oldRow) continue;
      const [updated] = await tx
        .update(schema.assetRegistry)
        .set({
          healthStatus: update.to,
          healthReasons: update.to === "healthy" ? [] : [healthReason(plan, update.manifestKey)],
          updatedBy: null,
          updatedAt: nextMutationTime(oldRow),
        })
        .where(eq(schema.assetRegistry.id, oldRow.id))
        .returning();
      invariant(updated, `health update lost ${update.manifestKey}`);
      await appendAudit(tx, {
        assetId: updated.id,
        actorKind: "system",
        action: "manifest_health",
        fromState: auditSnapshot(oldRow),
        toState: auditSnapshot(updated),
        field: "healthStatus",
        oldValue: update.from,
        newValue: update.to,
        reason: update.reason,
      });
    }

    const afterRows = await tx
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.assetType, "avatar_layer"));
    const verification = planAvatarManifestActivation(
      manifest,
      afterRows.map(avatarRegistryRecordFromRow),
      "incremental",
    );
    if (verification.toCreate.length > 0) {
      throw new Error(
        `Avatar manifest activation did not create ${verification.toCreate.length} identity row(s).`,
      );
    }
    return {
      mode,
      manifestCount: manifest.length,
      createdCount: inserted.length,
      matchedCount: manifest.length - inserted.length,
      orphanedCount: verification.orphaned.length + verification.retiredOrphans.length,
      immutableSpineDriftCount: verification.sourceSpineDrift.length,
    };
  });
}

function presentationCategory(value: string): AvatarPresentationCategory {
  invariant(PRESENTATION_CATEGORIES.has(value), `unsupported presentation category ${value}`);
  return value as AvatarPresentationCategory;
}

function rowVersion(row: AssetRow): string {
  return row.updatedAt.toISOString();
}

function rowSummary(row: AssetRow, wearerCounts: ReadonlyMap<string, number>): AvatarAssetSummary {
  const record = avatarRegistryRecordFromRow(row);
  return {
    id: row.id,
    manifestKey: row.manifestKey,
    displayName: row.displayName,
    presentationCategory: presentationCategory(row.presentationCategory),
    tags: [...row.tags],
    availabilityState: row.availabilityState,
    moderationState: row.moderationState,
    tier: row.tier,
    source: row.source,
    typeName: record.typeName,
    wearerCount: wearerCounts.get(row.manifestKey) ?? 0,
    healthStatus: row.healthStatus,
    version: rowVersion(row),
    updatedAt: row.updatedAt,
  };
}

function driftSummary(catalog: Catalog, rows: AssetRow[]): AvatarAssetDriftSummary {
  const records = rows.map(avatarRegistryRecordFromRow);
  const plan = planAvatarManifestActivation(
    avatarManifestFromCatalog(catalog),
    records,
    rows.length === 0 ? "baseline" : "incremental",
  );
  const rowByKey = new Map(rows.map((row) => [row.manifestKey, row]));
  return {
    missingRegistry: plan.toCreate.map((row) => ({ manifestKey: row.manifestKey })),
    orphaned: [...plan.orphaned, ...plan.retiredOrphans].map((row) => ({
      manifestKey: row.manifestKey,
      assetId: rowByKey.get(row.manifestKey)?.id,
      detail: row.availabilityState === "retired" ? "retired identity missing" : "identity missing",
    })),
    immutableSpine: plan.sourceSpineDrift.map((entry) => ({
      manifestKey: entry.registry.manifestKey,
      assetId: rowByKey.get(entry.registry.manifestKey)?.id,
      detail: entry.issues.join(", "),
    })),
  };
}

function mutationFailure(
  statusCode: MutationFailure["statusCode"],
  title: string,
  message: string,
): MutationFailure {
  return { ok: false, statusCode, title, message };
}

async function mutationContext(
  tx: AssetTransaction,
  id: string,
  actorPlayerId: string,
  expectedVersion: string,
): Promise<{ ok: true; row: AssetRow } | MutationFailure> {
  const [actor] = await tx
    .select({ isStaff: schema.players.isStaff, isGm: schema.players.isGm })
    .from(schema.players)
    .where(eq(schema.players.id, actorPlayerId))
    .for("update");
  if (!actor?.isStaff && !actor?.isGm) {
    return mutationFailure(
      403,
      "Staff access changed",
      "Your staff authority is no longer active.",
    );
  }
  const [row] = await tx
    .select()
    .from(schema.assetRegistry)
    .where(and(eq(schema.assetRegistry.id, id), eq(schema.assetRegistry.assetType, "avatar_layer")))
    .for("update");
  if (!row) return mutationFailure(404, "Asset not found", "No such avatar asset registry row.");
  if (rowVersion(row) !== expectedVersion) {
    return mutationFailure(
      409,
      "Asset changed",
      "Someone changed this asset after the page loaded. Reload and review the latest state.",
    );
  }
  return { ok: true, row };
}

async function publicFallbackProblem(
  tx: AssetTransaction,
  row: AssetRow,
  catalog: Catalog,
): Promise<string | null> {
  const record = avatarRegistryRecordFromRow(row);
  if (!catalog.items[row.manifestKey]) return null;
  const registryRows = (
    await tx
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.assetType, "avatar_layer"))
  )
    .filter((candidate) => candidate.id !== row.id)
    .map(avatarRegistryRecordFromRow);
  const uncovered = record.supportedBodyTypes.filter((bodyType) => {
    const projection = projectEffectiveAvatarLayers({
      catalog,
      registryRows,
      authority: "public",
      storedLayers: {
        [record.typeName]: {
          stem: record.manifestKey,
          color: record.variants[0] ?? "",
        },
      },
      bodyType,
      skinTint: "light",
      // A character that validly saved this source necessarily provided at
      // least these tags elsewhere. Candidate self-tags are added by projection.
      baseTags: record.requiredTags,
    });
    return !projection.layers[record.typeName];
  });
  return uncovered.length > 0
    ? `This is the last compatible public fallback in slot ${record.typeName} for: ${uncovered.join(", ")}. Publish another fallback first.`
    : null;
}

async function writeStaffAudit(
  tx: AssetTransaction,
  before: AssetRow,
  after: AssetRow,
  actorPlayerId: string,
  action: string,
  options: {
    field?: string;
    oldValue?: unknown;
    newValue?: unknown;
    reason?: string;
  } = {},
): Promise<void> {
  await appendAudit(tx, {
    assetId: after.id,
    actorKind: "staff",
    actorPlayerId,
    action,
    fromState: auditSnapshot(before),
    toState: auditSnapshot(after),
    ...options,
  });
}

function metadataError(input: AvatarAssetMetadataMutation): string | null {
  if (
    !input.displayName.trim() ||
    input.displayName.trim().length > 200 ||
    /[\u0000-\u001f\u007f]/u.test(input.displayName)
  ) {
    return "Display name is invalid.";
  }
  if (!PRESENTATION_CATEGORIES.has(input.presentationCategory)) {
    return "Presentation category is invalid.";
  }
  if (!(["public", "staff", "gm"] as string[]).includes(input.tier)) {
    return "Audience tier is invalid.";
  }
  return null;
}

export function createAvatarAssetAdminService(db: Db, catalog: Catalog): AvatarAssetAdminService {
  return {
    registryAuditFeed: createRegistryAuditFeedService(db),
    async listAvatars(filter: AvatarAssetListFilter): Promise<AvatarAssetListResult> {
      const [rows, wearerCounts] = await Promise.all([
        loadAvatarRegistryRows(db),
        loadAvatarWearerCounts(db),
      ]);
      const q = filter.q.toLowerCase();
      const filtered = rows
        .filter((row) => {
          if (
            filter.presentationCategory &&
            row.presentationCategory !== filter.presentationCategory
          )
            return false;
          if (filter.status && row.availabilityState !== filter.status) return false;
          if (filter.tier && row.tier !== filter.tier) return false;
          if (filter.source && row.source !== filter.source) return false;
          if (filter.health && row.healthStatus !== filter.health) return false;
          if (!q) return true;
          return [row.manifestKey, row.displayName, ...row.aliases, ...row.tags]
            .join(" ")
            .toLowerCase()
            .includes(q);
        })
        .sort(
          (left, right) =>
            left.displayName.localeCompare(right.displayName) ||
            left.manifestKey.localeCompare(right.manifestKey),
        );
      const start = (filter.page - 1) * filter.pageSize;
      return {
        items: filtered
          .slice(start, start + filter.pageSize)
          .map((row) => rowSummary(row, wearerCounts)),
        total: filtered.length,
        page: filter.page,
        pageSize: filter.pageSize,
        drift: driftSummary(catalog, rows),
      };
    },

    async getAvatarsForBulk(ids: readonly string[]): Promise<AvatarAssetSummary[]> {
      if (ids.length === 0) return [];
      const [rows, wearerCounts] = await Promise.all([
        db
          .select()
          .from(schema.assetRegistry)
          .where(
            and(
              eq(schema.assetRegistry.assetType, "avatar_layer"),
              inArray(schema.assetRegistry.id, [...ids]),
            ),
          ),
        loadAvatarWearerCounts(db),
      ]);
      return rows.map((row) => rowSummary(row, wearerCounts));
    },

    async getAvatarDetail(id: string): Promise<AvatarAssetDetail | null> {
      const [row] = await db
        .select()
        .from(schema.assetRegistry)
        .where(
          and(eq(schema.assetRegistry.id, id), eq(schema.assetRegistry.assetType, "avatar_layer")),
        );
      if (!row) return null;
      const [auditRows, wearerCounts] = await Promise.all([
        db
          .select({
            id: schema.assetRegistryAudit.id,
            action: schema.assetRegistryAudit.action,
            actorKind: schema.assetRegistryAudit.actorKind,
            actorName: schema.players.displayName,
            field: schema.assetRegistryAudit.field,
            oldValue: schema.assetRegistryAudit.oldValue,
            newValue: schema.assetRegistryAudit.newValue,
            fromState: schema.assetRegistryAudit.fromState,
            toState: schema.assetRegistryAudit.toState,
            reason: schema.assetRegistryAudit.reason,
            at: schema.assetRegistryAudit.createdAt,
          })
          .from(schema.assetRegistryAudit)
          .leftJoin(schema.players, eq(schema.assetRegistryAudit.actorPlayerId, schema.players.id))
          .where(eq(schema.assetRegistryAudit.assetId, row.id))
          .orderBy(desc(schema.assetRegistryAudit.createdAt), desc(schema.assetRegistryAudit.id)),
        loadAvatarWearerCounts(db),
      ]);
      const record = avatarRegistryRecordFromRow(row);
      const auditHistory: AvatarAssetAuditEntry[] = auditRows.map((entry) => ({
        id: entry.id.toString(),
        action: entry.action,
        actor: entry.actorName ?? entry.actorKind,
        field: entry.field,
        oldValue: entry.oldValue,
        newValue: entry.newValue,
        fromState: entry.fromState,
        toState: entry.toState,
        reason: entry.reason,
        at: entry.at,
      }));
      return {
        ...rowSummary(row, wearerCounts),
        aliases: [...row.aliases],
        region: catalog.items[row.manifestKey]?.region ?? null,
        sourceTags: [...record.sourceTags],
        requiredTags: [...record.requiredTags],
        supportedBodyTypes: [...record.supportedBodyTypes],
        zPositions: [...record.zPositions],
        variants: [...record.variants],
        licenseShareAlike: row.licenseShareAlike,
        licenseAddl: [...row.licenseAddl],
        publishedAt: row.publishedAt,
        auditHistory,
        canDeleteDraft:
          row.source === "staff" &&
          row.publishedAt === null &&
          row.moderationState === "draft" &&
          row.availabilityState === "draft",
      };
    },

    async updateAvatarMetadata(
      input: AvatarAssetMetadataMutation,
    ): Promise<AvatarAssetMutationResult> {
      return db.transaction(async (tx) => {
        await lockAvatarRegistryMutation(tx);
        const context = await mutationContext(
          tx,
          input.id,
          input.actorPlayerId,
          input.expectedVersion,
        );
        if (!context.ok) return context;
        const problem = metadataError(input);
        if (problem) return mutationFailure(400, "Invalid metadata", problem);
        const before = context.row;
        const tags = validateAvatarDiscoveryTagUpdate(before.tags, input.tags);
        if (!tags.ok) {
          return mutationFailure(400, "Invalid metadata", tags.errors.join(" "));
        }
        const displayName = input.displayName.trim();
        if (
          before.tier === "public" &&
          input.tier !== "public" &&
          before.availabilityState === "live" &&
          before.healthStatus === "healthy"
        ) {
          const fallback = await publicFallbackProblem(tx, before, catalog);
          if (fallback) return mutationFailure(422, "Fallback required", fallback);
        }
        const aliases =
          displayName !== before.displayName && !before.aliases.includes(before.displayName)
            ? [...before.aliases, before.displayName]
            : before.aliases;
        if (aliases.length > 32) {
          return mutationFailure(
            422,
            "Alias limit reached",
            "This asset has too many prior names.",
          );
        }
        const changed =
          displayName !== before.displayName ||
          input.presentationCategory !== before.presentationCategory ||
          input.tier !== before.tier ||
          JSON.stringify(tags.value) !== JSON.stringify(before.tags);
        if (!changed) return { ok: true };
        const [after] = await tx
          .update(schema.assetRegistry)
          .set({
            displayName,
            presentationCategory: input.presentationCategory,
            tags: tags.value,
            tier: input.tier,
            aliases,
            updatedBy: input.actorPlayerId,
            updatedAt: nextMutationTime(before),
          })
          .where(eq(schema.assetRegistry.id, before.id))
          .returning();
        invariant(after, `metadata update lost ${before.manifestKey}`);
        await writeStaffAudit(tx, before, after, input.actorPlayerId, "metadata_update");
        return { ok: true };
      });
    },

    async addAvatarLicense(input: AvatarAssetLicenseMutation): Promise<AvatarAssetMutationResult> {
      return db.transaction(async (tx) => {
        await lockAvatarRegistryMutation(tx);
        const context = await mutationContext(
          tx,
          input.id,
          input.actorPlayerId,
          input.expectedVersion,
        );
        if (!context.ok) return context;
        const addition = { kind: input.addition.kind, value: input.addition.value.trim() };
        if (
          context.row.licenseAddl.some(
            (entry) => entry.kind === addition.kind && entry.value === addition.value,
          )
        ) {
          return mutationFailure(409, "Already recorded", "That license metadata already exists.");
        }
        const validated = validateAdditiveAvatarLicenseUpdate(
          {
            licenseShareAlike: context.row.licenseShareAlike,
            licenseAdditions: context.row.licenseAddl,
          },
          {
            licenseShareAlike: context.row.licenseShareAlike,
            licenseAdditions: [...context.row.licenseAddl, addition],
          },
        );
        if (!validated.ok) {
          return mutationFailure(400, "Invalid license metadata", validated.errors.join(" "));
        }
        const [after] = await tx
          .update(schema.assetRegistry)
          .set({
            licenseAddl: [...validated.value.licenseAdditions],
            updatedBy: input.actorPlayerId,
            updatedAt: nextMutationTime(context.row),
          })
          .where(eq(schema.assetRegistry.id, context.row.id))
          .returning();
        invariant(after, `license update lost ${context.row.manifestKey}`);
        await writeStaffAudit(tx, context.row, after, input.actorPlayerId, "license_append", {
          field: "licenseAddl",
          oldValue: context.row.licenseAddl,
          newValue: after.licenseAddl,
        });
        return { ok: true };
      });
    },

    async transitionAvatar(
      input: AvatarAssetTransitionMutation,
    ): Promise<AvatarAssetMutationResult> {
      return db.transaction(async (tx) => {
        await lockAvatarRegistryMutation(tx);
        const context = await mutationContext(
          tx,
          input.id,
          input.actorPlayerId,
          input.expectedVersion,
        );
        if (!context.ok) return context;
        const before = context.row;
        const now = nextMutationTime(before);
        const reason = input.reason?.trim();
        if (
          reason &&
          (reason.length > 1_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(reason))
        ) {
          return mutationFailure(400, "Invalid reason", "Reason is too long or contains controls.");
        }
        let set: Partial<typeof schema.assetRegistry.$inferInsert>;
        switch (input.action) {
          case "publish":
            if (
              before.availabilityState !== "draft" ||
              before.moderationState !== "draft" ||
              before.healthStatus !== "healthy"
            ) {
              return mutationFailure(
                422,
                "Cannot publish",
                "Only a healthy moderated draft can be published.",
              );
            }
            set = {
              availabilityState: "live",
              moderationState: "live",
              ...(before.publishedAt === null
                ? { publishedAt: now, publishedBy: input.actorPlayerId }
                : {}),
            };
            break;
          case "enable":
            if (
              before.availabilityState !== "disabled" ||
              before.moderationState !== "live" ||
              before.publishedAt === null ||
              before.healthStatus !== "healthy"
            ) {
              return mutationFailure(
                422,
                "Cannot enable",
                "Only a healthy published asset can be enabled.",
              );
            }
            set = { availabilityState: "live" };
            break;
          case "disable": {
            if (before.availabilityState !== "live" || before.moderationState !== "live") {
              return mutationFailure(422, "Cannot disable", "Only a live asset can be disabled.");
            }
            const fallback = await publicFallbackProblem(tx, before, catalog);
            if (fallback) return mutationFailure(422, "Fallback required", fallback);
            set = { availabilityState: "disabled" };
            break;
          }
          case "revoke": {
            if (
              !["live", "disabled"].includes(before.availabilityState) ||
              before.moderationState !== "live" ||
              before.publishedAt === null ||
              !reason
            ) {
              return mutationFailure(
                422,
                "Cannot revoke approval",
                "Only a published asset can have approval revoked, and a reason is required.",
              );
            }
            if (before.availabilityState === "live") {
              const fallback = await publicFallbackProblem(tx, before, catalog);
              if (fallback) return mutationFailure(422, "Fallback required", fallback);
            }
            set = { availabilityState: "draft", moderationState: "draft" };
            break;
          }
          case "retire": {
            const validDraft =
              before.availabilityState === "draft" && before.moderationState === "draft";
            const validPublished =
              ["live", "disabled"].includes(before.availabilityState) &&
              before.moderationState === "live" &&
              before.publishedAt !== null;
            if ((!validDraft && !validPublished) || !reason) {
              return mutationFailure(
                422,
                "Cannot retire",
                "Only a draft or published asset can be retired, and a reason is required.",
              );
            }
            if (before.availabilityState === "live") {
              const fallback = await publicFallbackProblem(tx, before, catalog);
              if (fallback) return mutationFailure(422, "Fallback required", fallback);
            }
            set = {
              availabilityState: "retired",
              retiredAt: now,
              retiredBy: input.actorPlayerId,
              retiredReason: reason,
            };
            break;
          }
          case "restore":
            if (
              before.availabilityState !== "retired" ||
              !["draft", "live"].includes(before.moderationState)
            ) {
              return mutationFailure(
                422,
                "Cannot restore",
                "Only a retired asset can be restored.",
              );
            }
            set = {
              availabilityState: before.moderationState === "live" ? "disabled" : "draft",
              retiredAt: null,
              retiredBy: null,
              retiredReason: null,
            };
            break;
        }
        const [after] = await tx
          .update(schema.assetRegistry)
          .set({ ...set, updatedBy: input.actorPlayerId, updatedAt: now })
          .where(eq(schema.assetRegistry.id, before.id))
          .returning();
        invariant(after, `transition lost ${before.manifestKey}`);
        await writeStaffAudit(tx, before, after, input.actorPlayerId, input.action, {
          field: input.action === "revoke" ? "moderationState" : "availabilityState",
          oldValue: input.action === "revoke" ? before.moderationState : before.availabilityState,
          newValue: input.action === "revoke" ? after.moderationState : after.availabilityState,
          reason,
        });
        return { ok: true };
      });
    },

    async deleteAvatarDraft(
      input: AvatarAssetDeleteDraftMutation,
    ): Promise<AvatarAssetMutationResult> {
      return db.transaction(async (tx) => {
        await lockAvatarRegistryMutation(tx);
        const context = await mutationContext(
          tx,
          input.id,
          input.actorPlayerId,
          input.expectedVersion,
        );
        if (!context.ok) return context;
        const row = context.row;
        if (
          !canHardDeleteAvatarRecord(avatarRegistryRecordFromRow(row), row.publishedAt !== null)
        ) {
          return mutationFailure(
            422,
            "Cannot delete",
            "Only a never-published staff draft can be deleted.",
          );
        }
        const reason = input.reason.trim();
        if (
          !reason ||
          reason.length > 1_000 ||
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(reason)
        ) {
          return mutationFailure(400, "Reason required", "A deletion reason is required.");
        }
        await appendAudit(tx, {
          assetId: row.id,
          actorKind: "staff",
          actorPlayerId: input.actorPlayerId,
          action: "delete_draft",
          fromState: auditSnapshot(row),
          reason,
        });
        await tx.delete(schema.assetRegistry).where(eq(schema.assetRegistry.id, row.id));
        return { ok: true };
      });
    },
  };
}
