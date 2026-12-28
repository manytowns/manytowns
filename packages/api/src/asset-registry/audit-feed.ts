import { and, asc, desc, eq, schema, sql, type Db } from "@manytowns/db";

export type RegistryAuditActorKind = "system" | "staff";

export interface RegistryAuditFeedFilter {
  actorKind?: "system";
  actorPlayerId?: string;
  action?: string;
  /** Inclusive lower bound. */
  createdFrom?: Date;
  /** Exclusive upper bound. */
  createdBefore?: Date;
  /** Immutable ledger ceiling carried between page-number requests. */
  maxAuditId?: bigint;
  page: number;
  pageSize: number;
}

export interface RegistryAuditActorOption {
  id: string;
  displayName: string;
}

export interface RegistryAuditFeedEntry {
  id: string;
  assetId: string;
  assetType: "avatar_layer" | "world_prop" | null;
  assetDisplayName: string | null;
  assetManifestKey: string | null;
  actorKind: RegistryAuditActorKind;
  /** Mirrors per-asset history: current player display name, falling back to actor kind. */
  actor: string;
  actorPlayerId: string | null;
  action: string;
  field: string | null;
  oldValue: unknown;
  newValue: unknown;
  fromState: unknown;
  toState: unknown;
  reason: string | null;
  at: Date;
}

export interface RegistryAuditFeedResult {
  items: RegistryAuditFeedEntry[];
  total: number;
  page: number;
  pageSize: number;
  snapshotMaxId: string;
  actors: RegistryAuditActorOption[];
  actions: string[];
}

export interface RegistryAuditFeedService {
  listRegistryAudit(filter: RegistryAuditFeedFilter): Promise<RegistryAuditFeedResult>;
}

function whereFor(filter: RegistryAuditFeedFilter, snapshotMaxId: bigint) {
  const actor = filter.actorPlayerId
    ? eq(schema.assetRegistryAudit.actorPlayerId, filter.actorPlayerId)
    : filter.actorKind === "system"
      ? eq(schema.assetRegistryAudit.actorKind, "system")
      : undefined;
  const action = filter.action ? eq(schema.assetRegistryAudit.action, filter.action) : undefined;
  const createdFrom = filter.createdFrom
    ? sql`${schema.assetRegistryAudit.createdAt} >= ${filter.createdFrom}`
    : undefined;
  const createdBefore = filter.createdBefore
    ? sql`${schema.assetRegistryAudit.createdAt} < ${filter.createdBefore}`
    : undefined;
  const withinSnapshot = sql`${schema.assetRegistryAudit.id} <= ${snapshotMaxId}`;
  return and(actor, action, createdFrom, createdBefore, withinSnapshot);
}

/**
 * Cross-asset, read-only view over the immutable registry audit ledger.
 *
 * The asset join remains nullable because the allowed hard-delete path retains
 * its audit rows. Actor display names deliberately follow the per-asset history
 * convention: the current player name wins, then the durable actor kind.
 */
export function createRegistryAuditFeedService(db: Db): RegistryAuditFeedService {
  return {
    async listRegistryAudit(filter): Promise<RegistryAuditFeedResult> {
      const pageSize = Math.min(100, Math.max(1, Math.trunc(filter.pageSize)));
      const requestedPage = Math.max(1, Math.trunc(filter.page));
      // Capture a ledger-wide immutable ceiling before counting. Inserts that
      // commit between page requests (or between this query and the reads below)
      // receive larger identity values and cannot shift this page-number view.
      const [maxRow] = await db
        .select({ id: sql<string | null>`max(${schema.assetRegistryAudit.id})::text` })
        .from(schema.assetRegistryAudit);
      const currentMaxId = BigInt(maxRow?.id ?? "0");
      const requestedMaxId =
        filter.maxAuditId !== undefined && filter.maxAuditId >= 0n
          ? filter.maxAuditId
          : currentMaxId;
      const snapshotMaxId = requestedMaxId < currentMaxId ? requestedMaxId : currentMaxId;
      const where = whereFor(filter, snapshotMaxId);
      const [countRow] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(schema.assetRegistryAudit)
        .where(where);
      const total = countRow?.total ?? 0;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const page = Math.min(requestedPage, totalPages);

      const [rows, actors, actions] = await Promise.all([
        db
          .select({
            id: schema.assetRegistryAudit.id,
            assetId: schema.assetRegistryAudit.assetId,
            assetType: schema.assetRegistry.assetType,
            assetDisplayName: schema.assetRegistry.displayName,
            assetManifestKey: schema.assetRegistry.manifestKey,
            actorKind: schema.assetRegistryAudit.actorKind,
            actorPlayerId: schema.assetRegistryAudit.actorPlayerId,
            actorName: schema.players.displayName,
            action: schema.assetRegistryAudit.action,
            field: schema.assetRegistryAudit.field,
            oldValue: schema.assetRegistryAudit.oldValue,
            newValue: schema.assetRegistryAudit.newValue,
            fromState: schema.assetRegistryAudit.fromState,
            toState: schema.assetRegistryAudit.toState,
            reason: schema.assetRegistryAudit.reason,
            at: schema.assetRegistryAudit.createdAt,
          })
          .from(schema.assetRegistryAudit)
          .leftJoin(
            schema.assetRegistry,
            eq(schema.assetRegistryAudit.assetId, schema.assetRegistry.id),
          )
          .leftJoin(schema.players, eq(schema.assetRegistryAudit.actorPlayerId, schema.players.id))
          .where(where)
          .orderBy(desc(schema.assetRegistryAudit.createdAt), desc(schema.assetRegistryAudit.id))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        db
          .selectDistinct({
            id: schema.players.id,
            displayName: schema.players.displayName,
          })
          .from(schema.assetRegistryAudit)
          .innerJoin(schema.players, eq(schema.assetRegistryAudit.actorPlayerId, schema.players.id))
          .orderBy(asc(schema.players.displayName), asc(schema.players.id)),
        db
          .selectDistinct({ action: schema.assetRegistryAudit.action })
          .from(schema.assetRegistryAudit)
          .orderBy(asc(schema.assetRegistryAudit.action)),
      ]);

      return {
        items: rows.map((row) => ({
          id: row.id.toString(),
          assetId: row.assetId,
          assetType: row.assetType,
          assetDisplayName: row.assetDisplayName,
          assetManifestKey: row.assetManifestKey,
          actorKind: row.actorKind,
          actor: row.actorName ?? row.actorKind,
          actorPlayerId: row.actorPlayerId,
          action: row.action,
          field: row.field,
          oldValue: row.oldValue,
          newValue: row.newValue,
          fromState: row.fromState,
          toState: row.toState,
          reason: row.reason,
          at: row.at,
        })),
        total,
        page,
        pageSize,
        snapshotMaxId: snapshotMaxId.toString(),
        actors,
        actions: actions.map(({ action }) => action),
      };
    },
  };
}
