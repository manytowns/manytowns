import { and, desc, eq, schema, sql, type Db } from "@manytowns/db";
import type {
  PropAssetAdminService,
  PropAssetAuditEntry,
  PropAssetDetail,
  PropAssetListFilter,
  PropAssetListResult,
  PropAssetMetadataMutation,
  PropAssetMutationResult,
  PropAssetServedCatalogStatus,
} from "../routes/manager/prop-assets.ts";
import { batchesOf } from "./batches.ts";
import type { WorldPropManifest, WorldPropManifestItem } from "./prop-manifest.ts";
import type { WorldPropRegistryPolicyRecord } from "./prop-policy.ts";
import type { PropPresentationTaxonomy } from "./prop-taxonomy.ts";

type AssetRow = typeof schema.assetRegistry.$inferSelect;
type AssetTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
type MutationFailure = Exclude<PropAssetMutationResult, { ok: true }>;

const CATEGORY = /^mt-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const MULTILINE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
/** Registry ids are UUIDs; anything else cannot name a row, so never reaches the database. */
const ASSET_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const LICENSE_LIMITS = { license: 120, author: 200, url: 2_048, note: 1_000 } as const;
const MAX_LICENSE_ADDITIONS = 64;
const UNAVAILABLE_PROP_IMAGE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='64' height='64' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' fill='%2323262b'/%3E%3Cpath d='M16 16l32 32m0-32L16 48' stroke='%23ba6b57' stroke-width='5'/%3E%3C/svg%3E";

function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Invalid world-prop registry state: ${message}`);
}

function lexical(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function itemMap(manifest: WorldPropManifest): Map<string, WorldPropManifestItem> {
  return new Map(manifest.items.map((item) => [item.manifestKey, item]));
}

export function worldPropRegistryPolicyRecordFromRow(row: AssetRow): WorldPropRegistryPolicyRecord {
  invariant(row.assetType === "world_prop", `${row.manifestKey} is not a world prop`);
  return {
    manifestKey: row.manifestKey,
    assetType: row.assetType,
    displayName: row.displayName,
    presentationCategory: row.presentationCategory,
    tags: [...row.tags],
    availabilityState: row.availabilityState,
    moderationState: row.moderationState,
    healthStatus: row.healthStatus,
    tier: row.tier,
    licenseShareAlike: row.licenseShareAlike,
    currentSourceSpineSha256: row.currentSourceSpineSha256,
    reviewedSourceSpineSha256: row.reviewedSourceSpineSha256,
  };
}

export async function loadWorldPropRegistryRows(db: Db): Promise<AssetRow[]> {
  return db
    .select()
    .from(schema.assetRegistry)
    .where(eq(schema.assetRegistry.assetType, "world_prop"));
}

export async function loadWorldPropRegistryPolicyRecords(
  db: Db,
): Promise<WorldPropRegistryPolicyRecord[]> {
  return (await loadWorldPropRegistryRows(db)).map(worldPropRegistryPolicyRecordFromRow);
}

export async function loadWorldPropRegistryPolicyRecord(
  db: Db,
  manifestKey: string,
): Promise<WorldPropRegistryPolicyRecord | null> {
  const [row] = await db
    .select()
    .from(schema.assetRegistry)
    .where(
      and(
        eq(schema.assetRegistry.assetType, "world_prop"),
        eq(schema.assetRegistry.manifestKey, manifestKey),
      ),
    )
    .limit(1);
  return row ? worldPropRegistryPolicyRecordFromRow(row) : null;
}

async function lockAssetRegistry(tx: AssetTransaction): Promise<void> {
  await tx.execute(sql`LOCK TABLE ${schema.assetRegistry} IN SHARE ROW EXCLUSIVE MODE`);
}

function nextMutationTime(row: AssetRow): Date {
  return new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
}

function rowVersion(row: AssetRow): string {
  return row.updatedAt.toISOString();
}

function auditSnapshot(row: AssetRow): Record<string, unknown> {
  return {
    manifestKey: row.manifestKey,
    displayName: row.displayName,
    presentationCategory: row.presentationCategory,
    tags: row.tags,
    availabilityState: row.availabilityState,
    moderationState: row.moderationState,
    tier: row.tier,
    healthStatus: row.healthStatus,
    healthReasons: row.healthReasons,
    licenseShareAlike: row.licenseShareAlike,
    licenseAddl: row.licenseAddl,
    currentSourceSpineSha256: row.currentSourceSpineSha256,
    reviewedSourceSpineSha256: row.reviewedSourceSpineSha256,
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

function failure(
  statusCode: MutationFailure["statusCode"],
  title: string,
  message: string,
): MutationFailure {
  return { ok: false, statusCode, title, message };
}

async function staffProblem(
  tx: AssetTransaction,
  actorPlayerId: string,
): Promise<MutationFailure | null> {
  const [actor] = await tx
    .select({ isStaff: schema.players.isStaff, isGm: schema.players.isGm })
    .from(schema.players)
    .where(eq(schema.players.id, actorPlayerId))
    .for("update");
  return actor?.isStaff || actor?.isGm
    ? null
    : failure(403, "Staff access changed", "Your staff authority is no longer active.");
}

/** A draft whose picture is the one that was reviewed. */
function canPublish(row: AssetRow, item: WorldPropManifestItem | undefined): boolean {
  return (
    item !== undefined &&
    row.availabilityState === "draft" &&
    row.moderationState === "draft" &&
    row.healthStatus === "healthy" &&
    row.currentSourceSpineSha256 === item.sourceDigest &&
    row.licenseShareAlike === item.licenseShareAlike &&
    row.currentSourceSpineSha256 === row.reviewedSourceSpineSha256
  );
}

/** One that was published once is a draft because somebody on staff took it back. */
const isNew = (row: AssetRow, item: WorldPropManifestItem | undefined): boolean =>
  row.publishedAt === null && canPublish(row, item);

async function mutationContext(
  tx: AssetTransaction,
  id: string,
  actorPlayerId: string,
  expectedVersion: string,
): Promise<{ ok: true; row: AssetRow } | MutationFailure> {
  const notStaff = await staffProblem(tx, actorPlayerId);
  if (notStaff) return notStaff;
  if (!ASSET_ID.test(id)) {
    return failure(404, "Asset not found", "No such world-prop registry row.");
  }
  const [row] = await tx
    .select()
    .from(schema.assetRegistry)
    .where(and(eq(schema.assetRegistry.id, id), eq(schema.assetRegistry.assetType, "world_prop")))
    .for("update");
  if (!row) return failure(404, "Asset not found", "No such world-prop registry row.");
  if (rowVersion(row) !== expectedVersion) {
    return failure(
      409,
      "Asset changed",
      "Someone changed this prop after the page loaded. Reload and review the latest state.",
    );
  }
  return { ok: true, row };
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

export interface WorldPropManifestActivationResult {
  mode: "baseline" | "incremental";
  manifestCount: number;
  createdCount: number;
  matchedCount: number;
  orphanedCount: number;
  pendingReviewCount: number;
}

/** What a prop is called until somebody names it: "ROCK_R00C00" as "Rock R00C00". */
const spelledOut = (prefabName: string): string =>
  prefabName
    .replace(/_/gu, " ")
    .replace(/[A-Z]+/gu, (word) => word[0]! + word.slice(1).toLowerCase());

/** Gives a prop the name it has since been given, unless staff chose one. The old one still finds it. */
async function withOwnName(
  tx: AssetTransaction,
  before: AssetRow,
  item: WorldPropManifestItem,
): Promise<AssetRow> {
  const { displayName, aliases } = before;
  if (displayName === item.displayName || displayName !== spelledOut(item.prefabName))
    return before;
  const [after] = await tx
    .update(schema.assetRegistry)
    .set({
      displayName: item.displayName,
      aliases: [...aliases.filter((name) => name !== displayName), displayName].slice(-32),
      updatedBy: null,
      updatedAt: nextMutationTime(before),
    })
    .where(eq(schema.assetRegistry.id, before.id))
    .returning();
  invariant(after, `activation lost ${before.manifestKey}`);
  await appendAudit(tx, {
    assetId: after.id,
    actorKind: "system",
    action: "manifest_renamed",
    fromState: auditSnapshot(before),
    toState: auditSnapshot(after),
    field: "displayName",
    oldValue: displayName,
    newValue: after.displayName,
  });
  return after;
}

/** Reconcile compiler identities without overwriting any staff-owned policy metadata. */
export async function activateWorldPropManifest(
  manifest: WorldPropManifest,
  db: Db,
  taxonomy?: PropPresentationTaxonomy,
): Promise<WorldPropManifestActivationResult> {
  const manifestItems = itemMap(manifest);
  invariant(
    !taxonomy || taxonomy.manifestSourceDigest === manifest.sourceDigest,
    "presentation taxonomy does not match the compiler manifest",
  );
  const taxonomyItems = taxonomy
    ? new Map(taxonomy.items.map((item) => [item.manifestKey, item]))
    : null;
  return db.transaction(async (tx) => {
    await lockAssetRegistry(tx);
    const beforeRows = await tx
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.assetType, "world_prop"));
    const mode = beforeRows.length === 0 ? "baseline" : "incremental";
    const now = new Date();
    const missing = manifest.items.filter(
      (item) => !beforeRows.some((row) => row.manifestKey === item.manifestKey),
    );
    const inserted: AssetRow[] = [];
    for (const batch of batchesOf(missing)) {
      const added = await tx
        .insert(schema.assetRegistry)
        .values(
          batch.map((item) => {
            const presentation = taxonomyItems?.get(item.manifestKey);
            invariant(
              !taxonomyItems || presentation,
              `presentation taxonomy is missing ${item.manifestKey}`,
            );
            return {
              assetType: "world_prop" as const,
              manifestKey: item.manifestKey,
              source: "compiler" as const,
              displayName: item.displayName,
              presentationCategory: presentation?.presentationCategory ?? item.presentationCategory,
              // The generated taxonomy supplies deterministic defaults for new identities only;
              // startup reconciliation never overwrites staff-owned presentation metadata.
              tags: presentation ? [...presentation.tags] : [],
              availabilityState: mode === "baseline" ? ("live" as const) : ("draft" as const),
              moderationState: mode === "baseline" ? ("live" as const) : ("draft" as const),
              tier: "public" as const,
              healthStatus: "healthy" as const,
              healthReasons: [],
              overlayPolicy: "regenerate" as const,
              licenseShareAlike: item.licenseShareAlike,
              licenseAddl: [],
              currentSourceSpineSha256: item.sourceDigest,
              reviewedSourceSpineSha256: item.sourceDigest,
              aliases: [],
              publishedAt: mode === "baseline" ? now : null,
              createdAt: now,
              updatedAt: now,
            };
          }),
        )
        .onConflictDoNothing({
          target: [schema.assetRegistry.assetType, schema.assetRegistry.manifestKey],
        })
        .returning();
      inserted.push(...added);
      if (added.length > 0) {
        await tx.insert(schema.assetRegistryAudit).values(
          added.map((row) => ({
            assetId: row.id,
            actorKind: "system" as const,
            action: mode === "baseline" ? "manifest_baseline" : "manifest_discovered",
            toState: auditSnapshot(row),
          })),
        );
      }
    }

    for (const row of beforeRows) {
      const item = manifestItems.get(row.manifestKey);
      const before = item ? await withOwnName(tx, row, item) : row;
      let healthStatus = before.healthStatus;
      let healthReasons = [...before.healthReasons];
      let currentSourceSpineSha256 = before.currentSourceSpineSha256;
      let action: string | null = null;
      let reason: string | null = null;

      if (!item) {
        if (before.healthStatus !== "orphaned") {
          healthStatus = "orphaned";
          healthReasons = ["identity is absent from the current world-prop manifest"];
          action = "manifest_orphaned";
          reason = "missing-from-manifest";
        }
      } else if (before.currentSourceSpineSha256 !== item.sourceDigest) {
        currentSourceSpineSha256 = item.sourceDigest;
        if (before.licenseShareAlike !== item.licenseShareAlike) {
          healthStatus = "invalid";
          healthReasons = [
            "immutable license provenance changed; a database migration is required",
          ];
          reason = "license-provenance-drift";
        } else {
          healthStatus = "pending";
          healthReasons = ["immutable source spine changed; explicit staff review is required"];
          reason = "source-spine-drift";
        }
        action = "manifest_source_changed";
      } else if (before.licenseShareAlike !== item.licenseShareAlike) {
        if (
          before.healthStatus !== "invalid" ||
          before.healthReasons[0] !==
            "immutable license provenance changed; a database migration is required"
        ) {
          healthStatus = "invalid";
          healthReasons = [
            "immutable license provenance changed; a database migration is required",
          ];
          action = "manifest_health";
          reason = "license-provenance-drift";
        }
      } else if (before.reviewedSourceSpineSha256 !== before.currentSourceSpineSha256) {
        if (before.healthStatus !== "pending") {
          healthStatus = "pending";
          healthReasons = ["immutable source spine changed; explicit staff review is required"];
          action = "manifest_health";
          reason = "source-spine-unreviewed";
        }
      } else if (before.healthStatus === "orphaned") {
        healthStatus = "healthy";
        healthReasons = [];
        action = "manifest_restored";
        reason = "identity-restored";
      }

      if (!action) continue;
      const [after] = await tx
        .update(schema.assetRegistry)
        .set({
          currentSourceSpineSha256,
          healthStatus,
          healthReasons,
          updatedBy: null,
          updatedAt: nextMutationTime(before),
        })
        .where(eq(schema.assetRegistry.id, before.id))
        .returning();
      invariant(after, `activation lost ${before.manifestKey}`);
      await appendAudit(tx, {
        assetId: after.id,
        actorKind: "system",
        action,
        fromState: auditSnapshot(before),
        toState: auditSnapshot(after),
        field: action === "manifest_source_changed" ? "currentSourceSpineSha256" : "healthStatus",
        oldValue:
          action === "manifest_source_changed"
            ? before.currentSourceSpineSha256
            : before.healthStatus,
        newValue:
          action === "manifest_source_changed"
            ? after.currentSourceSpineSha256
            : after.healthStatus,
        reason,
      });
    }

    const afterRows = await tx
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.assetType, "world_prop"));
    const afterByKey = new Map(afterRows.map((row) => [row.manifestKey, row]));
    for (const item of manifest.items) {
      if (!afterByKey.has(item.manifestKey)) {
        throw new Error(`World-prop manifest activation did not create ${item.manifestKey}.`);
      }
    }
    const orphanedCount = afterRows.filter((row) => !manifestItems.has(row.manifestKey)).length;
    const pendingReviewCount = afterRows.filter(
      (row) =>
        manifestItems.has(row.manifestKey) &&
        (row.currentSourceSpineSha256 !== manifestItems.get(row.manifestKey)!.sourceDigest ||
          row.currentSourceSpineSha256 !== row.reviewedSourceSpineSha256 ||
          row.healthStatus !== "healthy"),
    ).length;
    return {
      mode,
      manifestCount: manifest.items.length,
      createdCount: inserted.length,
      matchedCount: manifest.items.length - inserted.length,
      orphanedCount,
      pendingReviewCount,
    };
  });
}

function imageUrl(base: string, item: WorldPropManifestItem): string {
  return `${base.replace(/\/$/u, "")}/maps/collections/props/${item.imagePath}`;
}

function summary(row: AssetRow, item: WorldPropManifestItem | undefined, base: string) {
  return {
    id: row.id,
    manifestKey: row.manifestKey,
    sourceName: item?.sourceAtlas.path ?? "missing from compiler manifest",
    displayName: row.displayName,
    presentationCategory: row.presentationCategory,
    tags: [...row.tags],
    availabilityState: row.availabilityState,
    moderationState: row.moderationState,
    tier: row.tier,
    source: row.source,
    healthStatus: row.healthStatus,
    healthReasons: [...row.healthReasons],
    imagePath: item?.imagePath ?? "unavailable: missing from compiler manifest",
    imageUrl: item ? imageUrl(base, item) : UNAVAILABLE_PROP_IMAGE,
    className: item?.class ?? "missing",
    widthTiles: item?.geometry.width ?? 0,
    heightTiles: item?.geometry.height ?? 0,
    currentSourceSpineSha256: row.currentSourceSpineSha256,
    reviewedSourceSpineSha256: row.reviewedSourceSpineSha256,
    version: rowVersion(row),
    updatedAt: row.updatedAt,
  };
}

function metadataProblem(
  input: PropAssetMetadataMutation,
  controlledCategoryIds: ReadonlySet<string> | null,
): string | null {
  if (
    !input.displayName.trim() ||
    input.displayName.length > 200 ||
    CONTROL.test(input.displayName)
  ) {
    return "Display name is invalid.";
  }
  if (input.presentationCategory.length > 64 || !CATEGORY.test(input.presentationCategory)) {
    return "Category must be a lowercase mt-* slug no longer than 64 characters.";
  }
  if (controlledCategoryIds && !controlledCategoryIds.has(input.presentationCategory)) {
    return "Category must be selected from the configured prop taxonomy.";
  }
  if (!(["public", "staff", "gm"] as string[]).includes(input.tier)) {
    return "Audience tier is invalid.";
  }
  if (input.tags.length > 32) return "Use no more than 32 discovery tags.";
  const seen = new Set<string>();
  for (const tag of input.tags) {
    const key = tag.trim().toLowerCase();
    if (!key || tag.length > 64 || CONTROL.test(tag) || key.startsWith("sys:")) {
      return "A discovery tag is invalid or uses the reserved sys: namespace.";
    }
    if (seen.has(key)) return "Discovery tags must be unique.";
    seen.add(key);
  }
  return null;
}

function reasonProblem(reason: string | undefined, required: boolean): string | null {
  const value = reason?.trim() ?? "";
  if (required && !value) return "A reason is required.";
  if (value.length > 1_000 || MULTILINE_CONTROL.test(value)) return "Reason is invalid.";
  return null;
}

export function createWorldPropAssetAdminService(
  db: Db,
  manifest: WorldPropManifest,
  publicMapStorageUrl: string,
  loadServedCatalog: () => Promise<PropAssetServedCatalogStatus> = async () => ({
    state: "unreachable",
    expectedItemCount: manifest.itemCount,
    itemCount: null,
    differenceCount: 0,
    detail: "served catalog was not checked",
    drift: [],
  }),
  taxonomy?: PropPresentationTaxonomy,
): PropAssetAdminService {
  const items = itemMap(manifest);
  invariant(
    !taxonomy || taxonomy.manifestSourceDigest === manifest.sourceDigest,
    "presentation taxonomy does not match the compiler manifest",
  );
  const controlledCategoryIds = taxonomy
    ? new Set(taxonomy.categories.map((category) => category.id))
    : null;
  return {
    async listProps(filter: PropAssetListFilter): Promise<PropAssetListResult> {
      const [rows, servedCatalogResult] = await Promise.all([
        loadWorldPropRegistryRows(db),
        loadServedCatalog().catch((): PropAssetServedCatalogStatus => ({
          state: "unreachable",
          expectedItemCount: manifest.itemCount,
          itemCount: null,
          differenceCount: 0,
          detail: "served catalog check failed",
          drift: [],
        })),
      ]);
      const words = filter.q.toLowerCase().split(/\s+/u).filter(Boolean);
      const filtered = rows
        .filter((row) => {
          if (
            filter.presentationCategory &&
            row.presentationCategory !== filter.presentationCategory
          )
            return false;
          if (filter.status && row.availabilityState !== filter.status) return false;
          if (filter.tier && row.tier !== filter.tier) return false;
          if (filter.health && row.healthStatus !== filter.health) return false;
          if (filter.source && row.source !== filter.source) return false;
          if (!words.length) return true;
          // Every word must be found, in any order: "darkoak barrel" finds Barrel Darkoak.
          const haystack = [row.manifestKey, row.displayName, ...row.aliases, ...row.tags]
            .join(" ")
            .toLowerCase();
          return words.every((word) => haystack.includes(word));
        })
        .sort(
          (left, right) =>
            lexical(left.displayName, right.displayName) ||
            lexical(left.manifestKey, right.manifestKey),
        );
      // A page past the end shows the last page: approving or publishing everything
      // on the last page of a filtered list would otherwise land on an empty one.
      const lastPage = Math.max(1, Math.ceil(filtered.length / filter.pageSize));
      const page = Math.min(filter.page, lastPage);
      const start = (page - 1) * filter.pageSize;
      const rowKeys = new Set(rows.map((row) => row.manifestKey));
      const assetIdsByKey = new Map(rows.map((row) => [row.manifestKey, row.id]));
      const servedCatalog: PropAssetServedCatalogStatus = {
        ...servedCatalogResult,
        drift: servedCatalogResult.drift.map((entry) => ({
          ...entry,
          assetId: entry.assetId ?? assetIdsByKey.get(entry.manifestKey),
        })),
      };
      return {
        items: filtered
          .slice(start, start + filter.pageSize)
          .map((row) => summary(row, items.get(row.manifestKey), publicMapStorageUrl)),
        categories: [...new Set(rows.map((row) => row.presentationCategory))].sort(lexical),
        total: filtered.length,
        page,
        pageSize: filter.pageSize,
        unpublishedCount: rows.filter((row) => row.availabilityState === "draft").length,
        newCount: rows.filter((row) => isNew(row, items.get(row.manifestKey))).length,
        drift: {
          missingRegistry: manifest.items
            .filter((item) => !rowKeys.has(item.manifestKey))
            .map((item) => ({ manifestKey: item.manifestKey })),
          orphaned: rows
            .filter((row) => !items.has(row.manifestKey))
            .map((row) => ({ manifestKey: row.manifestKey, assetId: row.id })),
          sourceSpine: rows
            .filter((row) => {
              const item = items.get(row.manifestKey);
              return (
                item !== undefined &&
                (row.currentSourceSpineSha256 !== item.sourceDigest ||
                  row.reviewedSourceSpineSha256 !== row.currentSourceSpineSha256 ||
                  row.licenseShareAlike !== item.licenseShareAlike)
              );
            })
            .map((row) => ({
              manifestKey: row.manifestKey,
              assetId: row.id,
              detail: row.healthReasons.join("; "),
            })),
          servedCatalog,
        },
      };
    },

    async getPropDetail(id: string): Promise<PropAssetDetail | null> {
      if (!ASSET_ID.test(id)) return null;
      const [row] = await db
        .select()
        .from(schema.assetRegistry)
        .where(
          and(eq(schema.assetRegistry.id, id), eq(schema.assetRegistry.assetType, "world_prop")),
        );
      if (!row) return null;
      const item = items.get(row.manifestKey);
      const audits = await db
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
        .orderBy(desc(schema.assetRegistryAudit.createdAt), desc(schema.assetRegistryAudit.id))
        .limit(200);
      const auditHistory: PropAssetAuditEntry[] = audits.map((entry) => ({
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
        ...summary(row, item, publicMapStorageUrl),
        aliases: [...row.aliases],
        packName: item?.sourceAtlas.packName ?? "unavailable",
        footprintRows: item?.geometry.footprintRows ?? 0,
        footprint: item ? { ...item.geometry.footprint } : null,
        collisionGrid: item?.collisionGrid?.map((gridRow) => [...gridRow]) ?? null,
        sourceTags: item ? [...item.tags] : [],
        licenseShareAlike: row.licenseShareAlike,
        electedLicense: item?.electedLicense ?? "unavailable",
        licenseAddl: [...row.licenseAddl],
        publishedAt: row.publishedAt,
        auditHistory,
      };
    },

    async updatePropMetadata(input): Promise<PropAssetMutationResult> {
      return db.transaction(async (tx) => {
        await lockAssetRegistry(tx);
        const context = await mutationContext(
          tx,
          input.id,
          input.actorPlayerId,
          input.expectedVersion,
        );
        if (!context.ok) return context;
        const problem = metadataProblem(input, controlledCategoryIds);
        if (problem) return failure(400, "Invalid metadata", problem);
        const before = context.row;
        const displayName = input.displayName.trim();
        const tags = input.tags.map((tag) => tag.trim());
        const aliases =
          displayName !== before.displayName && !before.aliases.includes(before.displayName)
            ? [...before.aliases, before.displayName]
            : before.aliases;
        if (aliases.length > 32)
          return failure(422, "Alias limit reached", "Too many prior names.");
        if (
          displayName === before.displayName &&
          input.presentationCategory === before.presentationCategory &&
          input.tier === before.tier &&
          JSON.stringify(tags) === JSON.stringify(before.tags)
        ) {
          return { ok: true };
        }
        const [after] = await tx
          .update(schema.assetRegistry)
          .set({
            displayName,
            presentationCategory: input.presentationCategory,
            tags,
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

    async addPropLicense(input): Promise<PropAssetMutationResult> {
      return db.transaction(async (tx) => {
        await lockAssetRegistry(tx);
        const context = await mutationContext(
          tx,
          input.id,
          input.actorPlayerId,
          input.expectedVersion,
        );
        if (!context.ok) return context;
        const addition = { kind: input.addition.kind, value: input.addition.value.trim() };
        if (context.row.licenseAddl.length >= MAX_LICENSE_ADDITIONS) {
          return failure(
            422,
            "License limit reached",
            "This prop already has 64 license additions.",
          );
        }
        const limit = LICENSE_LIMITS[addition.kind];
        if (
          !addition.value ||
          addition.value.length > limit ||
          MULTILINE_CONTROL.test(addition.value)
        ) {
          return failure(400, "Invalid license metadata", "License metadata is invalid.");
        }
        if (addition.kind === "url") {
          try {
            const parsed = new URL(addition.value);
            if (
              !["http:", "https:"].includes(parsed.protocol) ||
              parsed.username !== "" ||
              parsed.password !== ""
            ) {
              throw new Error("unsupported URL");
            }
          } catch {
            return failure(
              400,
              "Invalid license metadata",
              "License URLs must be absolute HTTP(S) URLs without credentials.",
            );
          }
        }
        if (
          context.row.licenseAddl.some(
            (entry) => entry.kind === addition.kind && entry.value === addition.value,
          )
        ) {
          return failure(409, "Already recorded", "That license metadata already exists.");
        }
        const [after] = await tx
          .update(schema.assetRegistry)
          .set({
            licenseAddl: [...context.row.licenseAddl, addition],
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

    async transitionProp(input): Promise<PropAssetMutationResult> {
      return db.transaction(async (tx) => {
        await lockAssetRegistry(tx);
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
        const needsReason = input.action === "revoke" || input.action === "retire";
        const problem = reasonProblem(reason, needsReason);
        if (problem) return failure(400, "Invalid reason", problem);
        let set: Partial<typeof schema.assetRegistry.$inferInsert>;
        switch (input.action) {
          case "publish": {
            if (!canPublish(before, items.get(before.manifestKey))) {
              return failure(
                422,
                "Cannot publish",
                "Only a healthy reviewed draft can be published.",
              );
            }
            set = {
              availabilityState: "live",
              moderationState: "live",
              ...(before.publishedAt ? {} : { publishedAt: now, publishedBy: input.actorPlayerId }),
            };
            break;
          }
          case "enable": {
            const item = items.get(before.manifestKey);
            if (
              !item ||
              before.availabilityState !== "disabled" ||
              before.moderationState !== "live" ||
              before.healthStatus !== "healthy" ||
              before.currentSourceSpineSha256 !== item.sourceDigest ||
              before.licenseShareAlike !== item.licenseShareAlike ||
              before.currentSourceSpineSha256 !== before.reviewedSourceSpineSha256
            ) {
              return failure(
                422,
                "Cannot enable",
                "Only a healthy reviewed published prop can be enabled.",
              );
            }
            set = { availabilityState: "live" };
            break;
          }
          case "disable":
            if (before.availabilityState !== "live" || before.moderationState !== "live") {
              return failure(422, "Cannot disable", "Only a live prop can be disabled.");
            }
            set = { availabilityState: "disabled" };
            break;
          case "revoke":
            if (
              !["live", "disabled"].includes(before.availabilityState) ||
              before.moderationState !== "live" ||
              before.publishedAt === null
            ) {
              return failure(
                422,
                "Cannot revoke approval",
                "Only a published prop can be revoked.",
              );
            }
            set = { availabilityState: "draft", moderationState: "draft" };
            break;
          case "retire": {
            const draft =
              before.availabilityState === "draft" && before.moderationState === "draft";
            const published =
              ["live", "disabled"].includes(before.availabilityState) &&
              before.moderationState === "live" &&
              before.publishedAt !== null;
            if (!draft && !published)
              return failure(422, "Cannot retire", "This prop cannot be retired.");
            set = {
              availabilityState: "retired",
              retiredAt: now,
              retiredBy: input.actorPlayerId,
              retiredReason: reason,
            };
            break;
          }
          case "restore":
            if (before.availabilityState !== "retired") {
              return failure(422, "Cannot restore", "Only a retired prop can be restored.");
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

    async publishNewProps({ actorPlayerId }) {
      return db.transaction(async (tx) => {
        await lockAssetRegistry(tx);
        const notStaff = await staffProblem(tx, actorPlayerId);
        if (notStaff) return notStaff;
        const drafts = await tx
          .select()
          .from(schema.assetRegistry)
          .where(
            and(
              eq(schema.assetRegistry.assetType, "world_prop"),
              eq(schema.assetRegistry.availabilityState, "draft"),
            ),
          )
          .for("update");
        const fresh = drafts.filter((row) => isNew(row, items.get(row.manifestKey)));
        for (const before of fresh) {
          const now = nextMutationTime(before);
          const [after] = await tx
            .update(schema.assetRegistry)
            .set({
              availabilityState: "live",
              moderationState: "live",
              publishedAt: now,
              publishedBy: actorPlayerId,
              updatedBy: actorPlayerId,
              updatedAt: now,
            })
            .where(eq(schema.assetRegistry.id, before.id))
            .returning();
          invariant(after, `publishing lost ${before.manifestKey}`);
          await writeStaffAudit(tx, before, after, actorPlayerId, "publish", {
            field: "availabilityState",
            oldValue: before.availabilityState,
            newValue: after.availabilityState,
          });
        }
        return { ok: true, published: fresh.length };
      });
    },

    async reviewPropSpine(input): Promise<PropAssetMutationResult> {
      return db.transaction(async (tx) => {
        await lockAssetRegistry(tx);
        const context = await mutationContext(
          tx,
          input.id,
          input.actorPlayerId,
          input.expectedVersion,
        );
        if (!context.ok) return context;
        const reason = input.reason.trim();
        const problem = reasonProblem(reason, true);
        if (problem) return failure(400, "Reason required", problem);
        const before = context.row;
        const item = items.get(before.manifestKey);
        if (!item)
          return failure(422, "Cannot review", "This prop is missing from the compiler manifest.");
        if (before.currentSourceSpineSha256 !== item.sourceDigest) {
          return failure(
            409,
            "Manifest changed",
            "Run manifest activation and reload before reviewing.",
          );
        }
        if (
          before.licenseShareAlike !== item.licenseShareAlike ||
          before.healthStatus === "invalid"
        ) {
          return failure(
            422,
            "Cannot review",
            "License or structural drift requires an engineering fix.",
          );
        }
        if (
          before.reviewedSourceSpineSha256 === before.currentSourceSpineSha256 &&
          before.healthStatus === "healthy"
        ) {
          return { ok: true };
        }
        const [after] = await tx
          .update(schema.assetRegistry)
          .set({
            reviewedSourceSpineSha256: before.currentSourceSpineSha256,
            healthStatus: "healthy",
            healthReasons: [],
            updatedBy: input.actorPlayerId,
            updatedAt: nextMutationTime(before),
          })
          .where(eq(schema.assetRegistry.id, before.id))
          .returning();
        invariant(after, `spine review lost ${before.manifestKey}`);
        await writeStaffAudit(tx, before, after, input.actorPlayerId, "source_spine_review", {
          field: "reviewedSourceSpineSha256",
          oldValue: before.reviewedSourceSpineSha256,
          newValue: after.reviewedSourceSpineSha256,
          reason,
        });
        return { ok: true };
      });
    },
  };
}
