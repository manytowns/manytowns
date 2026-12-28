/**
 * Mirror the exact, published personal-area ownership snapshot
 * into retained platform history.
 *
 * The input is the WAM byte set extracted from a digest-validated release
 * archive. Only rooms carrying a supported `vendor.manytowns.plotType` marker
 * are authoritative for plot claims. This keeps sandbox personal areas out of
 * the ledger and makes removing a formerly typed room an explicit release.
 */
import {
  acquirePlotClaimWriterLock,
  and,
  createDb,
  eq,
  inArray,
  isNull,
  schema,
  sql,
  type Db,
} from "@manytowns/db";
import {
  assertPlotClassificationParity,
  isPlotTypeV1,
  type PlotClassificationManifestV1,
  type PlotTypeV1,
} from "../src/plot-classification-contract.ts";
import type { OverlayWam } from "./merge-overlays.ts";

export interface WamByteSnapshot {
  /** Canonical registry paths, for example maps/interiors/millbrook/foo.wam. */
  inventoryPaths: readonly string[];
  /** Exact bytes from the same immutable archive as inventoryPaths. */
  snapshotBytes: ReadonlyMap<string, Buffer>;
}

export interface ObservedPlotClaim {
  roomPath: string;
  areaId: string;
  areaName: string;
  ownerId: string;
  plotType: PlotTypeV1;
}

export interface AuthoritativePlotRoom {
  roomPath: string;
  plotType: PlotTypeV1;
}

export interface ObservedPlotClaimSnapshot {
  claims: ObservedPlotClaim[];
  /** Every archive room explicitly marked as a plot, including empty rooms. */
  authoritativeRooms: AuthoritativePlotRoom[];
}

export interface ResolvedPlotClaim extends ObservedPlotClaim {
  playerId: string;
}

export interface PreparedPlotClaimReconciliation {
  claims: ResolvedPlotClaim[];
  authoritativeRooms: AuthoritativePlotRoom[];
  observed: number;
}

export interface ActivePlotClaim {
  id: string;
  roomPath: string;
  areaId: string;
  areaName: string;
  playerId: string;
  plotType: PlotTypeV1;
}

export interface PlotClaimPersistenceResult {
  inserted: number;
  released: number;
  active: ActivePlotClaim[];
}

export interface PlotClaimApplySnapshotOptions {
  /**
   * Re-prove the candidate while the database writer lock is held. A release
   * client can time out after map-storage persisted bytes while this API call
   * is still running; the final proof prevents that orphaned request from
   * overwriting a newer publication's claim snapshot.
   */
  assertStillAuthoritative?: () => Promise<void>;
  /** Deterministic test seam. Production reconciliation uses the database clock. */
  testReconciledAt?: Date;
}

export interface PlotClaimStore {
  /** Resolve the stable game `userUuid`, never the mutable OIDC subject. */
  resolvePlayers(ownerIds: readonly string[]): Promise<Map<string, string>>;
  applySnapshot(
    claims: readonly ResolvedPlotClaim[],
    authoritativeRooms: ReadonlyMap<string, PlotTypeV1>,
    options?: PlotClaimApplySnapshotOptions,
  ): Promise<PlotClaimPersistenceResult>;
}

export interface PlotClaimQuotaViolation {
  playerId: string;
  plotType: PlotTypeV1;
  claims: ActivePlotClaim[];
}

export interface PlotClaimReconciliationResult extends PlotClaimPersistenceResult {
  observed: number;
  violations: PlotClaimQuotaViolation[];
}

interface ParsedPlotWam extends OverlayWam {
  vendor?: unknown;
}

// Areas drawn by hand are UUIDv4 and compiler areas are deterministic
// UUIDv5. PostgreSQL stores area_id as uuid, so reject every other spelling or
// version while publication is still read-only.
const PLOT_AREA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function bytewiseSort(values: readonly string[]): string[] {
  return [...values].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
}

function parseWam(bytes: Buffer, roomPath: string): ParsedPlotWam {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw new Error(
      `plot-claim reconciliation cannot parse archive WAM ${roomPath}: ${(error as Error).message}`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`plot-claim reconciliation found a non-object archive WAM ${roomPath}`);
  }
  return parsed as ParsedPlotWam;
}

function archivePlotType(wam: ParsedPlotWam, roomPath: string): PlotTypeV1 | null {
  if (wam.vendor === undefined) return null;
  if (wam.vendor === null || typeof wam.vendor !== "object" || Array.isArray(wam.vendor)) {
    throw new Error(`plot-claim reconciliation found invalid vendor metadata in ${roomPath}`);
  }
  const manytowns = (wam.vendor as { manytowns?: unknown }).manytowns;
  if (manytowns === undefined) return null;
  if (manytowns === null || typeof manytowns !== "object" || Array.isArray(manytowns)) {
    throw new Error(
      `plot-claim reconciliation found invalid vendor.manytowns metadata in ${roomPath}`,
    );
  }
  const plotType = (manytowns as { plotType?: unknown }).plotType;
  if (plotType === undefined) return null;
  if (!isPlotTypeV1(plotType)) {
    throw new Error(
      `plot-claim reconciliation found unsupported vendor.manytowns.plotType in ${roomPath}`,
    );
  }
  return plotType;
}

function personalAreaProperty(
  area: { id?: unknown; properties?: unknown },
  roomPath: string,
): { ownerId?: unknown } | undefined {
  if (!Array.isArray(area.properties)) return undefined;
  const properties = area.properties.filter(
    (property): property is { type: string; ownerId?: unknown } =>
      property !== null &&
      typeof property === "object" &&
      (property as { type?: unknown }).type === "personalAreaPropertyData",
  );
  if (properties.length > 1) {
    throw new Error(
      `plot-claim reconciliation found duplicate personal-area properties on ${roomPath} area ${String(area.id)}`,
    );
  }
  return properties[0];
}

/** Extract the authoritative plot-room set and every non-null owner from it. */
export function observedPlotClaimSnapshot(
  snapshot: WamByteSnapshot,
  classificationManifest?: PlotClassificationManifestV1,
): ObservedPlotClaimSnapshot {
  if (classificationManifest) {
    assertPlotClassificationParity(classificationManifest, snapshot);
  }
  const sortedPaths = bytewiseSort(snapshot.inventoryPaths);
  if (
    sortedPaths.length !== new Set(sortedPaths).size ||
    snapshot.snapshotBytes.size !== sortedPaths.length ||
    [...snapshot.snapshotBytes.keys()].some((path) => !sortedPaths.includes(path))
  ) {
    throw new Error("plot-claim reconciliation archive WAM inventory and byte set do not match");
  }

  const claims: ObservedPlotClaim[] = [];
  const classifiedRooms: ReadonlyMap<string, PlotTypeV1> | null = classificationManifest
    ? new Map(classificationManifest.rooms.map((room) => [room.path, room.plotType]))
    : null;
  const authoritativeRooms: AuthoritativePlotRoom[] = [];
  for (const roomPath of sortedPaths) {
    const bytes = snapshot.snapshotBytes.get(roomPath);
    if (!bytes || bytes.byteLength === 0) {
      throw new Error(`plot-claim reconciliation archive is missing WAM bytes for ${roomPath}`);
    }
    const wam = parseWam(bytes, roomPath);
    const plotType = classifiedRooms?.get(roomPath) ?? archivePlotType(wam, roomPath);
    if (!plotType) continue;
    authoritativeRooms.push({ roomPath, plotType });

    if (!Array.isArray(wam.areas)) {
      throw new Error(`plot-claim reconciliation found invalid areas in plot WAM ${roomPath}`);
    }
    const seenAreaIds = new Set<string>();
    for (const area of wam.areas) {
      const property = personalAreaProperty(area, roomPath);
      if (!property) continue;
      if (typeof area.id !== "string" || !PLOT_AREA_UUID.test(area.id)) {
        throw new Error(
          `plot-claim reconciliation found a non-canonical v4/v5 area UUID in ${roomPath}`,
        );
      }
      if (seenAreaIds.has(area.id)) {
        throw new Error(
          `plot-claim reconciliation found duplicate personal area ${area.id} in ${roomPath}`,
        );
      }
      seenAreaIds.add(area.id);
      if (property.ownerId === null || property.ownerId === undefined) continue;
      if (
        typeof property.ownerId !== "string" ||
        property.ownerId.length === 0 ||
        property.ownerId.length > 512 ||
        [...property.ownerId].some((character) => {
          const codePoint = character.codePointAt(0)!;
          return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
        }) ||
        property.ownerId !== property.ownerId.trim()
      ) {
        throw new Error(
          `plot-claim reconciliation found an invalid ownerId on ${roomPath} area ${area.id}`,
        );
      }
      if (
        typeof area.name !== "string" ||
        area.name.length === 0 ||
        area.name !== area.name.trim()
      ) {
        throw new Error(
          `plot-claim reconciliation found a claimed area without a stable name in ${roomPath} (${area.id})`,
        );
      }
      claims.push({
        roomPath,
        areaId: area.id,
        areaName: area.name,
        ownerId: property.ownerId,
        plotType,
      });
    }
  }
  claims.sort(
    (left, right) =>
      left.roomPath.localeCompare(right.roomPath) || left.areaId.localeCompare(right.areaId),
  );
  return { claims, authoritativeRooms };
}

/** Convenience view used by focused extraction tests and audit tooling. */
export function observedPlotClaims(
  snapshot: WamByteSnapshot,
  classificationManifest?: PlotClassificationManifestV1,
): ObservedPlotClaim[] {
  return observedPlotClaimSnapshot(snapshot, classificationManifest).claims;
}

function activeKey(claim: Pick<ActivePlotClaim, "roomPath" | "areaId">): string {
  return JSON.stringify([claim.roomPath, claim.areaId]);
}

/**
 * Production persistence adapter. The advisory lock serializes release and
 * reconcile-only writers; SERIALIZABLE isolation also rejects uncoordinated
 * concurrent writers rather than producing a misleading success count.
 */
export function createDatabasePlotClaimStore(db: Db): PlotClaimStore {
  return {
    async resolvePlayers(ownerIds) {
      if (ownerIds.length === 0) return new Map();
      const rows = await db
        .select({ id: schema.players.id, ownerId: schema.players.gameUserUuid })
        .from(schema.players)
        .where(inArray(schema.players.gameUserUuid, [...ownerIds]));
      return new Map(rows.map((row) => [row.ownerId, row.id]));
    },

    async applySnapshot(claims, authoritativeRooms, options = {}) {
      // This set comes from every WAM in the complete digest-validated release
      // archive, not from only the rooms that currently carry an owner. Thus an
      // active plot absent from desired is authoritatively unclaimed/removed;
      // recovery must prove that complete archive inventory live before calling.
      for (const claim of claims) {
        if (authoritativeRooms.get(claim.roomPath) !== claim.plotType) {
          throw new Error(
            `resolved plot claim does not match its authoritative plot-room type: ${claim.roomPath}`,
          );
        }
      }
      return db.transaction(async (tx) => {
        await tx.execute(sql.raw("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"));
        await acquirePlotClaimWriterLock(tx);

        // This must run after taking the writer lock and before reading or
        // changing claim history. If publication B replaced A after A's
        // map-storage client timed out, orphaned A now sees B and rolls back.
        await options.assertStillAuthoritative?.();

        const timestampResult = await tx.execute(sql`SELECT clock_timestamp() AS reconciled_at`);
        const rawTimestamp = (
          timestampResult.rows[0] as { reconciled_at?: Date | string } | undefined
        )?.reconciled_at;
        const databaseTimestamp =
          rawTimestamp instanceof Date
            ? rawTimestamp
            : typeof rawTimestamp === "string"
              ? new Date(rawTimestamp)
              : null;
        if (!databaseTimestamp || Number.isNaN(databaseTimestamp.getTime())) {
          throw new Error("plot-claim reconciliation could not read the database clock");
        }
        const reconciledAt = options.testReconciledAt ?? databaseTimestamp;

        const activeRows = (await tx
          .select({
            id: schema.plotClaims.id,
            roomPath: schema.plotClaims.roomPath,
            areaId: schema.plotClaims.areaId,
            areaName: schema.plotClaims.areaName,
            playerId: schema.plotClaims.playerId,
            plotType: schema.plotClaims.plotType,
          })
          .from(schema.plotClaims)
          .where(isNull(schema.plotClaims.releasedAt))) as ActivePlotClaim[];
        const desiredByKey = new Map(claims.map((claim) => [activeKey(claim), claim]));
        const activeByKey = new Map(activeRows.map((claim) => [activeKey(claim), claim]));
        const releaseIds = activeRows
          .filter((active) => {
            const desired = desiredByKey.get(activeKey(active));
            return (
              desired === undefined ||
              desired.playerId !== active.playerId ||
              desired.plotType !== active.plotType
            );
          })
          .map((active) => active.id);

        const releasedRows =
          releaseIds.length === 0
            ? []
            : await tx
                .update(schema.plotClaims)
                .set({ releasedAt: reconciledAt })
                .where(
                  and(
                    inArray(schema.plotClaims.id, releaseIds),
                    isNull(schema.plotClaims.releasedAt),
                  ),
                )
                .returning({ id: schema.plotClaims.id });

        const inserts = claims.filter((claim) => {
          const active = activeByKey.get(activeKey(claim));
          return (
            active === undefined ||
            active.playerId !== claim.playerId ||
            active.plotType !== claim.plotType
          );
        });
        const insertedRows =
          inserts.length === 0
            ? []
            : await tx
                .insert(schema.plotClaims)
                .values(
                  inserts.map((claim) => ({
                    roomPath: claim.roomPath,
                    areaId: claim.areaId,
                    areaName: claim.areaName,
                    playerId: claim.playerId,
                    plotType: claim.plotType,
                    claimedAt: reconciledAt,
                  })),
                )
                .returning({ id: schema.plotClaims.id });

        // A stable compiler label may change without changing plot identity.
        for (const claim of claims) {
          const active = activeByKey.get(activeKey(claim));
          if (
            active &&
            active.playerId === claim.playerId &&
            active.plotType === claim.plotType &&
            active.areaName !== claim.areaName
          ) {
            await tx
              .update(schema.plotClaims)
              .set({ areaName: claim.areaName })
              .where(
                and(eq(schema.plotClaims.id, active.id), isNull(schema.plotClaims.releasedAt)),
              );
          }
        }

        const finalActive = (await tx
          .select({
            id: schema.plotClaims.id,
            roomPath: schema.plotClaims.roomPath,
            areaId: schema.plotClaims.areaId,
            areaName: schema.plotClaims.areaName,
            playerId: schema.plotClaims.playerId,
            plotType: schema.plotClaims.plotType,
          })
          .from(schema.plotClaims)
          .where(isNull(schema.plotClaims.releasedAt))) as ActivePlotClaim[];
        finalActive.sort(
          (left, right) =>
            left.roomPath.localeCompare(right.roomPath) || left.areaId.localeCompare(right.areaId),
        );
        return {
          inserted: insertedRows.length,
          released: releasedRows.length,
          active: finalActive,
        };
      });
    },
  };
}

export function plotClaimQuotaViolations(
  activeClaims: readonly ActivePlotClaim[],
): PlotClaimQuotaViolation[] {
  const byPlayerAndType = new Map<string, ActivePlotClaim[]>();
  for (const claim of activeClaims) {
    const key = JSON.stringify([claim.playerId, claim.plotType]);
    const claims = byPlayerAndType.get(key) ?? [];
    claims.push(claim);
    byPlayerAndType.set(key, claims);
  }
  return [...byPlayerAndType.entries()]
    .filter(([, claims]) => claims.length > 1)
    .map(([, claims]) => ({
      playerId: claims[0]!.playerId,
      plotType: claims[0]!.plotType,
      claims: [...claims].sort(
        (left, right) =>
          left.roomPath.localeCompare(right.roomPath) || left.areaId.localeCompare(right.areaId),
      ),
    }))
    .sort(
      (left, right) =>
        left.playerId.localeCompare(right.playerId) || left.plotType.localeCompare(right.plotType),
    );
}

/** Read-only identity preflight. No plot_claims row is mutated here. */
export async function preparePlotClaimReconciliation(options: {
  archiveSnapshot: WamByteSnapshot;
  classificationManifest?: PlotClassificationManifestV1;
  databaseUrl?: string;
  store?: Pick<PlotClaimStore, "resolvePlayers">;
}): Promise<PreparedPlotClaimReconciliation> {
  const observed = observedPlotClaimSnapshot(
    options.archiveSnapshot,
    options.classificationManifest,
  );
  const ownerIds = [...new Set(observed.claims.map((claim) => claim.ownerId))].sort();
  if (ownerIds.length === 0) {
    return {
      claims: [],
      authoritativeRooms: observed.authoritativeRooms,
      observed: 0,
    };
  }
  let pool: ReturnType<typeof createDb>["pool"] | undefined;
  const store =
    options.store ??
    (() => {
      const database = createDb(options.databaseUrl);
      pool = database.pool;
      return createDatabasePlotClaimStore(database.db);
    })();
  try {
    const players = await store.resolvePlayers(ownerIds);
    const unresolved = ownerIds.filter((ownerId) => !players.has(ownerId));
    if (unresolved.length > 0) {
      throw new Error(
        "plot-claim reconciliation cannot resolve ownerId(s) to " +
          `players.game_user_uuid: ${unresolved.join(", ")}`,
      );
    }
    return {
      claims: observed.claims.map((claim) => ({
        ...claim,
        playerId: players.get(claim.ownerId)!,
      })),
      authoritativeRooms: observed.authoritativeRooms,
      observed: observed.claims.length,
    };
  } finally {
    await pool?.end();
  }
}

/** Apply one already-resolved archive snapshot after map-storage accepts it. */
export async function finalizePlotClaimReconciliation(options: {
  prepared: PreparedPlotClaimReconciliation;
  databaseUrl?: string;
  store?: Pick<PlotClaimStore, "applySnapshot">;
  assertStillAuthoritative?: () => Promise<void>;
  testReconciledAt?: Date;
}): Promise<PlotClaimReconciliationResult> {
  let pool: ReturnType<typeof createDb>["pool"] | undefined;
  const store =
    options.store ??
    (() => {
      const database = createDb(options.databaseUrl);
      pool = database.pool;
      return createDatabasePlotClaimStore(database.db);
    })();
  try {
    const persisted = await store.applySnapshot(
      options.prepared.claims,
      new Map(options.prepared.authoritativeRooms.map((room) => [room.roomPath, room.plotType])),
      {
        ...(options.assertStillAuthoritative
          ? { assertStillAuthoritative: options.assertStillAuthoritative }
          : {}),
        ...(options.testReconciledAt ? { testReconciledAt: options.testReconciledAt } : {}),
      },
    );
    return {
      ...persisted,
      observed: options.prepared.observed,
      violations: plotClaimQuotaViolations(persisted.active),
    };
  } finally {
    await pool?.end();
  }
}

/** Idempotent read-resolve-apply helper used by the explicit recovery path. */
export async function reconcilePlotClaims(options: {
  archiveSnapshot: WamByteSnapshot;
  classificationManifest?: PlotClassificationManifestV1;
  databaseUrl?: string;
  store?: PlotClaimStore;
  assertStillAuthoritative?: () => Promise<void>;
  testReconciledAt?: Date;
}): Promise<PlotClaimReconciliationResult> {
  const prepared = await preparePlotClaimReconciliation({
    archiveSnapshot: options.archiveSnapshot,
    ...(options.classificationManifest
      ? { classificationManifest: options.classificationManifest }
      : {}),
    ...(options.databaseUrl ? { databaseUrl: options.databaseUrl } : {}),
    ...(options.store ? { store: options.store } : {}),
  });
  return finalizePlotClaimReconciliation({
    prepared,
    ...(options.databaseUrl ? { databaseUrl: options.databaseUrl } : {}),
    ...(options.store ? { store: options.store } : {}),
    ...(options.assertStillAuthoritative
      ? { assertStillAuthoritative: options.assertStillAuthoritative }
      : {}),
    ...(options.testReconciledAt ? { testReconciledAt: options.testReconciledAt } : {}),
  });
}
