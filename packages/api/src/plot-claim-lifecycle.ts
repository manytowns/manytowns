import { randomUUID } from "node:crypto";
import {
  acquirePlotClaimWriterLock,
  and,
  asc,
  eq,
  inArray,
  isNull,
  schema,
  sql,
  type Db,
} from "@manytowns/db";
import {
  plotTypeOfArea,
  type PlotTypeV1,
} from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import type { ApiConfig } from "./config.ts";
import { closeHomes } from "./home-doors.ts";
import {
  fetchServedWam,
  mapStorageRoot,
  ServedWamPathError,
  servedWamUrl,
  type ServedWam,
} from "./served-wam.ts";

const MAP_STORAGE_DEADLINE_MS = 15_000;
const MAP_STORAGE_SETTLEMENT_FENCE_DEADLINE_MS = 150_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

type PlotClaimDbTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
type PlotClaimReader = Pick<PlotClaimDbTransaction, "query" | "select">;
type PlotClaimAuditWriter = Pick<PlotClaimDbTransaction, "insert">;

type PlotReleaseAction = "plot.release.self" | "plot.release.staff" | "plot.release.world_ban";

export const PLOT_RELEASE_FURNITURE_POLICY = "preserve" as const;

export interface ActivePlotClaimView {
  id: string;
  roomPath: string;
  areaId: string;
  areaName: string;
  playerId: string;
  plotType: PlotTypeV1;
  claimedAt: Date;
}

export interface ActivePlotClaimAuthority extends ActivePlotClaimView {
  ownerId: string;
  targetAuthentikSub: string;
}

interface PlotClaimAuthorityHistory extends ActivePlotClaimAuthority {
  releasedAt: Date | null;
}

export interface PlotClaimReleaseResult {
  released: ActivePlotClaimView[];
  releasedAt: Date;
  furniturePolicy: typeof PLOT_RELEASE_FURNITURE_POLICY;
}

export interface WorldPlotClaimReleaseInput {
  actorPlayerId: string;
  targetPlayerId: string;
  reason: string;
  correlationId: string;
  now?: Date;
}

export type WorldPlotClaimRelease = (
  tx: PlotClaimDbTransaction,
  input: WorldPlotClaimReleaseInput,
) => Promise<PlotClaimReleaseResult>;

export type PrepareWorldPlotClaimRelease = (
  input: WorldPlotClaimReleaseInput,
) => Promise<WorldPlotClaimRelease>;

export interface PlotClaimLifecycleService {
  listActiveClaims(playerId: string): Promise<ActivePlotClaimView[]>;
  releaseOwnClaim(input: { playerId: string; claimId: string }): Promise<PlotClaimReleaseResult>;
  revokeClaim(input: {
    actorPlayerId: string;
    targetPlayerId: string;
    claimId: string;
    reason: string;
    /** The route knows them as staff already: at the demo's desk that isn't in the database. */
    isStaffHere?: boolean;
  }): Promise<PlotClaimReleaseResult>;
  prepareWorldBanRelease: PrepareWorldPlotClaimRelease;
}

export class PlotClaimLifecycleError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message = code,
  ) {
    super(message);
    this.name = "PlotClaimLifecycleError";
  }
}

interface PlotClaimLifecycleDependencies {
  fetchImpl?: typeof fetch;
}

function lifecycleReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const reason = value.trim();
  if (!reason || reason.length > 2_000 || CONTROL_CHARACTERS.test(reason)) return null;
  return reason;
}

function clearOwnerPatch(
  wam: ServedWam,
  claim: ActivePlotClaimAuthority,
): { state: "released" } | { state: "owned"; patch: unknown[] } {
  const kind = plotTypeOfArea(wam, claim.roomPath, claim.areaName);
  if (kind.type !== claim.plotType) {
    throw new PlotClaimLifecycleError("claim_authority_conflict", 409);
  }
  const matchingAreas = wam.areas.filter((area) => area.id === claim.areaId);
  if (matchingAreas.length !== 1) {
    throw new PlotClaimLifecycleError("claim_authority_conflict", 409);
  }
  const target = matchingAreas[0]!;
  if (!Array.isArray(target.properties)) {
    throw new PlotClaimLifecycleError("claim_authority_conflict", 409);
  }
  const personalPropertyIndexes = target.properties.flatMap((property, index) =>
    property !== null &&
    typeof property === "object" &&
    !Array.isArray(property) &&
    (property as { type?: unknown }).type === "personalAreaPropertyData"
      ? [index]
      : [],
  );
  if (personalPropertyIndexes.length !== 1) {
    throw new PlotClaimLifecycleError("claim_authority_conflict", 409);
  }
  const propertyIndex = personalPropertyIndexes[0]!;
  const property = target.properties[propertyIndex] as Record<string, unknown>;
  if (property.ownerId === null) return { state: "released" };
  if (property.ownerId !== claim.ownerId) {
    throw new PlotClaimLifecycleError("claim_owner_changed", 409);
  }
  const updatedProperties = target.properties.map((entry, index) =>
    index === propertyIndex ? { ...(entry as Record<string, unknown>), ownerId: null } : entry,
  );
  const updatedAreas = wam.areas.map((area) =>
    area === target ? { ...area, properties: updatedProperties } : area,
  );
  return {
    state: "owned",
    patch: [
      { op: "test", path: kind.at, value: claim.plotType },
      { op: "test", path: "/areas", value: wam.areas },
      { op: "replace", path: "/areas", value: updatedAreas },
    ],
  };
}

/**
 * Clear only the target area's owner through a type-bound array JSON Patch CAS.
 * A lost response is reconciled by re-reading: null is success, the old owner
 * is retryable, and a replacement non-null owner is never cleared.
 */
export async function clearServedPlotOwner(
  config: Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">,
  claim: ActivePlotClaimAuthority,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = servedWamUrl(mapStorageRoot(config), claim.roomPath);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const wam = await fetchServedWam(config, claim.roomPath, fetchImpl);
      const mutation = clearOwnerPatch(wam, claim);
      if (mutation.state === "released") return;
      const response = await fetchImpl(url, {
        method: "PATCH",
        credentials: "omit",
        headers: {
          Authorization: `Bearer ${config.mapStorageAuthenticationToken}`,
          "Content-Type": "application/json-patch+json",
        },
        body: JSON.stringify(mutation.patch),
        redirect: "error",
        signal: AbortSignal.timeout(MAP_STORAGE_DEADLINE_MS),
      });
      if (response.ok && !response.redirected) return;
    } catch (error) {
      if (error instanceof PlotClaimLifecycleError || error instanceof ServedWamPathError) {
        throw error;
      }
    }
  }
  // The second PATCH can cross map-storage's durable mutation point even when
  // its response is lost. Settle that ambiguity from the served authority
  // before reporting an outage; callers must never treat an applied clear as a
  // definitely failed operation and release its durable admission fence.
  try {
    const wam = await fetchServedWam(config, claim.roomPath, fetchImpl);
    if (clearOwnerPatch(wam, claim).state === "released") return;
  } catch (error) {
    if (error instanceof PlotClaimLifecycleError || error instanceof ServedWamPathError) {
      throw error;
    }
  }
  throw new PlotClaimLifecycleError("plot_release_unavailable", 503);
}

async function requireServedPlotReleased(
  config: Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">,
  claim: ActivePlotClaimAuthority,
  fetchImpl: typeof fetch,
): Promise<void> {
  servedWamUrl(mapStorageRoot(config), claim.roomPath);
  try {
    const wam = await fetchServedWam(config, claim.roomPath, fetchImpl);
    if (clearOwnerPatch(wam, claim).state === "released") return;
    // A retained retry must never clear a later claim by the same game identity.
    throw new PlotClaimLifecycleError("claim_projection_changed", 409);
  } catch (error) {
    if (error instanceof PlotClaimLifecycleError || error instanceof ServedWamPathError) {
      throw error;
    }
    throw new PlotClaimLifecycleError("plot_release_unavailable", 503);
  }
}

async function awaitMapStorageSettlementFence(
  config: Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">,
  fetchImpl: typeof fetch,
): Promise<void> {
  const url = new URL("internal/plot-claims/settlement-fence", mapStorageRoot(config));
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      credentials: "omit",
      headers: { Authorization: `Bearer ${config.mapStorageAuthenticationToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(MAP_STORAGE_SETTLEMENT_FENCE_DEADLINE_MS),
    });
    if (response.status === 204 && !response.redirected) return;
  } catch {
    // Surface one bounded lifecycle error; fetch exceptions may retain request
    // configuration and must not cross a player or staff response boundary.
  }
  throw new PlotClaimLifecycleError("plot_release_unavailable", 503);
}

const activeClaimSelection = {
  id: schema.plotClaims.id,
  roomPath: schema.plotClaims.roomPath,
  areaId: schema.plotClaims.areaId,
  areaName: schema.plotClaims.areaName,
  playerId: schema.plotClaims.playerId,
  plotType: schema.plotClaims.plotType,
  claimedAt: schema.plotClaims.claimedAt,
  releasedAt: schema.plotClaims.releasedAt,
  ownerId: schema.players.gameUserUuid,
  targetAuthentikSub: schema.players.authentikSub,
};

async function claimHistoryById(
  db: PlotClaimReader,
  claimId: string,
): Promise<PlotClaimAuthorityHistory | undefined> {
  if (!UUID.test(claimId)) return undefined;
  const rows = await db
    .select(activeClaimSelection)
    .from(schema.plotClaims)
    .innerJoin(schema.players, eq(schema.players.id, schema.plotClaims.playerId))
    .where(eq(schema.plotClaims.id, claimId))
    .limit(1);
  const row = rows[0];
  if (!row?.ownerId) return undefined;
  return row as PlotClaimAuthorityHistory;
}

async function activeClaimAtPlot(
  db: PlotClaimReader,
  roomPath: string,
  areaId: string,
): Promise<ActivePlotClaimAuthority | undefined> {
  const rows = await db
    .select(activeClaimSelection)
    .from(schema.plotClaims)
    .innerJoin(schema.players, eq(schema.players.id, schema.plotClaims.playerId))
    .where(
      and(
        eq(schema.plotClaims.roomPath, roomPath),
        eq(schema.plotClaims.areaId, areaId),
        isNull(schema.plotClaims.releasedAt),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row?.ownerId) return undefined;
  return row as ActivePlotClaimAuthority;
}

async function activeClaimsForPlayer(
  db: PlotClaimReader,
  playerId: string,
): Promise<ActivePlotClaimAuthority[]> {
  const rows = await db
    .select(activeClaimSelection)
    .from(schema.plotClaims)
    .innerJoin(schema.players, eq(schema.players.id, schema.plotClaims.playerId))
    .where(and(eq(schema.plotClaims.playerId, playerId), isNull(schema.plotClaims.releasedAt)))
    .orderBy(asc(schema.plotClaims.roomPath), asc(schema.plotClaims.areaId));
  return rows.filter((row) => Boolean(row.ownerId)).map((row) => row as ActivePlotClaimAuthority);
}

function publicClaim(claim: ActivePlotClaimAuthority): ActivePlotClaimView {
  return {
    id: claim.id,
    roomPath: claim.roomPath,
    areaId: claim.areaId,
    areaName: claim.areaName,
    playerId: claim.playerId,
    plotType: claim.plotType,
    claimedAt: claim.claimedAt,
  };
}

async function lockPlayerRows(
  tx: PlotClaimDbTransaction,
  playerIds: readonly string[],
): Promise<void> {
  for (const playerId of [...new Set(playerIds.map((id) => id.toLowerCase()))].sort()) {
    await tx.execute(sql`SELECT id FROM players WHERE id = ${playerId} FOR UPDATE`);
  }
}

async function databaseClock(tx: PlotClaimDbTransaction): Promise<Date> {
  const result = await tx.execute(sql`SELECT clock_timestamp() AS released_at`);
  const raw = (result.rows[0] as { released_at?: Date | string } | undefined)?.released_at;
  const timestamp = raw instanceof Date ? raw : typeof raw === "string" ? new Date(raw) : null;
  if (!timestamp || Number.isNaN(timestamp.getTime())) {
    throw new Error("plot claim lifecycle could not read the database clock");
  }
  return timestamp;
}

function sameClaimSet(
  before: readonly ActivePlotClaimAuthority[],
  after: readonly ActivePlotClaimAuthority[],
): boolean {
  return (
    before.length === after.length &&
    before.every((claim, index) => {
      const next = after[index];
      return (
        next?.id === claim.id &&
        next.roomPath === claim.roomPath &&
        next.areaId === claim.areaId &&
        next.plotType === claim.plotType &&
        next.ownerId === claim.ownerId
      );
    })
  );
}

function sameClaimIdentity(
  before: ActivePlotClaimAuthority,
  after: ActivePlotClaimAuthority,
): boolean {
  return (
    before.id === after.id &&
    before.playerId === after.playerId &&
    before.roomPath === after.roomPath &&
    before.areaId === after.areaId &&
    before.plotType === after.plotType &&
    before.ownerId === after.ownerId
  );
}

function claimAuditBefore(claim: ActivePlotClaimAuthority): Record<string, unknown> {
  return {
    claimId: claim.id,
    roomPath: claim.roomPath,
    areaId: claim.areaId,
    areaName: claim.areaName,
    plotType: claim.plotType,
    claimedAt: claim.claimedAt.toISOString(),
    ownerId: claim.ownerId,
  };
}

async function recordReleaseIntent(
  writer: PlotClaimAuditWriter,
  claims: readonly ActivePlotClaimAuthority[],
  input: {
    actorPlayerId: string;
    targetPlayerId: string;
    reason: string;
    action: PlotReleaseAction;
    correlationId: string;
  },
): Promise<void> {
  if (claims.length === 0) return;
  await writer.insert(schema.playerAdminAudit).values(
    claims.map((claim) => ({
      correlationId: input.correlationId,
      actorPlayerId: input.actorPlayerId,
      targetPlayerId: input.targetPlayerId,
      targetAuthentikSub: claim.targetAuthentikSub,
      action: input.action,
      outcome: "requested" as const,
      before: claimAuditBefore(claim),
      after: {
        ownerId: null,
        furniturePolicy: PLOT_RELEASE_FURNITURE_POLICY,
      },
      reason: input.reason,
    })),
  );
}

async function recordReleaseSuccess(
  writer: PlotClaimAuditWriter,
  claims: readonly ActivePlotClaimAuthority[],
  input: {
    actorPlayerId: string;
    targetPlayerId: string;
    reason: string;
    action: PlotReleaseAction;
    correlationId: string;
    releasedAt: Date;
    alreadyReleased?: boolean;
  },
): Promise<void> {
  if (claims.length === 0) return;
  await writer.insert(schema.playerAdminAudit).values(
    claims.map((claim) => ({
      correlationId: input.correlationId,
      actorPlayerId: input.actorPlayerId,
      targetPlayerId: input.targetPlayerId,
      targetAuthentikSub: claim.targetAuthentikSub,
      action: input.action,
      outcome: "succeeded" as const,
      before: claimAuditBefore(claim),
      after: {
        releasedAt: input.releasedAt.toISOString(),
        furniturePolicy: PLOT_RELEASE_FURNITURE_POLICY,
        ...(input.alreadyReleased ? { alreadyReleased: true } : {}),
      },
      reason: input.reason,
    })),
  );
}

async function closeClaims(
  tx: PlotClaimDbTransaction,
  claims: readonly ActivePlotClaimAuthority[],
  input: {
    actorPlayerId: string;
    targetPlayerId: string;
    reason: string;
    action: PlotReleaseAction;
    correlationId: string;
    releasedAt?: Date;
  },
): Promise<PlotClaimReleaseResult> {
  const releasedAt = input.releasedAt ?? (await databaseClock(tx));
  const ids = claims.map((claim) => claim.id);
  if (ids.length > 0) {
    const released = await tx
      .update(schema.plotClaims)
      .set({ releasedAt })
      .where(and(inArray(schema.plotClaims.id, ids), isNull(schema.plotClaims.releasedAt)))
      .returning({ id: schema.plotClaims.id });
    if (released.length !== claims.length) {
      throw new PlotClaimLifecycleError("claim_projection_changed", 409);
    }
    await closeHomes(tx, ids);
    await recordReleaseSuccess(tx, claims, { ...input, releasedAt });
  }
  return {
    released: claims.map(publicClaim),
    releasedAt,
    furniturePolicy: PLOT_RELEASE_FURNITURE_POLICY,
  };
}

export function createPlotClaimLifecycleService(
  db: Db,
  config: Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">,
  dependencies: PlotClaimLifecycleDependencies = {},
): PlotClaimLifecycleService {
  const fetchImpl = dependencies.fetchImpl ?? fetch;

  const releaseOne = async (input: {
    actorPlayerId: string;
    targetPlayerId: string;
    claimId: string;
    reason: string;
    action: "plot.release.self" | "plot.release.staff";
    requireModerator: boolean;
    isStaffHere?: boolean;
  }): Promise<PlotClaimReleaseResult> => {
    const observed = await claimHistoryById(db, input.claimId);
    if (!observed || observed.playerId !== input.targetPlayerId) {
      throw new PlotClaimLifecycleError("plot_claim_not_found", 404);
    }
    const actor = await db.query.players.findFirst({
      where: eq(schema.players.id, input.actorPlayerId),
    });
    if (!actor) throw new PlotClaimLifecycleError("plot_claim_not_found", 404);
    const mayModerate = (one: typeof actor) => input.isStaffHere || one.isStaff || one.isGm;
    if (input.requireModerator && !mayModerate(actor)) {
      throw new PlotClaimLifecycleError("moderator_permission_required", 403);
    }
    if (!input.requireModerator && actor.id !== observed.playerId) {
      throw new PlotClaimLifecycleError("plot_claim_not_found", 404);
    }

    const observedReplacement = observed.releasedAt
      ? await activeClaimAtPlot(db, observed.roomPath, observed.areaId)
      : undefined;
    if (observedReplacement?.ownerId === observed.ownerId) {
      throw new PlotClaimLifecycleError("claim_projection_changed", 409);
    }

    const correlationId = randomUUID();
    await recordReleaseIntent(db, [observed], {
      actorPlayerId: input.actorPlayerId,
      targetPlayerId: input.targetPlayerId,
      reason: input.reason,
      action: input.action,
      correlationId,
    });

    if (observed.releasedAt && !observedReplacement) {
      await requireServedPlotReleased(config, observed, fetchImpl);
    } else if (!observed.releasedAt) {
      await clearServedPlotOwner(config, observed, fetchImpl);
    }

    return db.transaction(async (tx) => {
      await tx.execute(sql.raw("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"));
      await acquirePlotClaimWriterLock(tx);
      await lockPlayerRows(tx, [input.actorPlayerId, input.targetPlayerId]);
      const lockedActor = await tx.query.players.findFirst({
        where: eq(schema.players.id, input.actorPlayerId),
      });
      if (!lockedActor || (input.requireModerator && !mayModerate(lockedActor))) {
        throw new PlotClaimLifecycleError("moderator_permission_required", 403);
      }
      const locked = await claimHistoryById(tx, input.claimId);
      if (
        !locked ||
        locked.playerId !== input.targetPlayerId ||
        !sameClaimIdentity(observed, locked)
      ) {
        throw new PlotClaimLifecycleError("claim_projection_changed", 409);
      }
      if (locked.releasedAt) {
        const replacement = await activeClaimAtPlot(tx, locked.roomPath, locked.areaId);
        if (replacement?.ownerId === locked.ownerId) {
          throw new PlotClaimLifecycleError("claim_projection_changed", 409);
        }
        await recordReleaseSuccess(tx, [locked], {
          actorPlayerId: input.actorPlayerId,
          targetPlayerId: input.targetPlayerId,
          reason: input.reason,
          action: input.action,
          correlationId,
          releasedAt: locked.releasedAt,
          alreadyReleased: true,
        });
        return {
          released: [publicClaim(locked)],
          releasedAt: locked.releasedAt,
          furniturePolicy: PLOT_RELEASE_FURNITURE_POLICY,
        };
      }
      if (observed.releasedAt) {
        throw new PlotClaimLifecycleError("claim_projection_changed", 409);
      }
      return closeClaims(tx, [locked], {
        actorPlayerId: input.actorPlayerId,
        targetPlayerId: input.targetPlayerId,
        reason: input.reason,
        action: input.action,
        correlationId,
      });
    });
  };

  return {
    async listActiveClaims(playerId) {
      if (!UUID.test(playerId)) return [];
      return (await activeClaimsForPlayer(db, playerId)).map(publicClaim);
    },

    async releaseOwnClaim(input) {
      return releaseOne({
        actorPlayerId: input.playerId,
        targetPlayerId: input.playerId,
        claimId: input.claimId,
        reason: "Player released their property plot.",
        action: "plot.release.self",
        requireModerator: false,
      });
    },

    async revokeClaim(input) {
      const reason = lifecycleReason(input.reason);
      if (!reason) throw new PlotClaimLifecycleError("invalid_release_reason", 400);
      if (input.actorPlayerId === input.targetPlayerId) {
        throw new PlotClaimLifecycleError("self_revoke_not_allowed", 403);
      }
      return releaseOne({
        actorPlayerId: input.actorPlayerId,
        targetPlayerId: input.targetPlayerId,
        claimId: input.claimId,
        reason,
        action: "plot.release.staff",
        requireModerator: true,
        isStaffHere: input.isStaffHere,
      });
    },

    async prepareWorldBanRelease(input) {
      const reason = lifecycleReason(input.reason);
      if (!reason) throw new PlotClaimLifecycleError("invalid_release_reason", 400);

      // createPlayerBan records this global intent before entering its
      // transaction. It blocks every new native claim by the target, including
      // when the player did not own a plot at the start of the ban.
      const banIntent = await db.query.playerAdminAudit.findFirst({
        where: and(
          eq(schema.playerAdminAudit.correlationId, input.correlationId),
          eq(schema.playerAdminAudit.targetPlayerId, input.targetPlayerId),
          eq(schema.playerAdminAudit.action, "player.ban"),
          eq(schema.playerAdminAudit.outcome, "requested"),
        ),
      });
      const banIntentAfter =
        banIntent?.after && typeof banIntent.after === "object" && !Array.isArray(banIntent.after)
          ? (banIntent.after as Record<string, unknown>)
          : null;
      if (banIntentAfter?.scope !== "world") {
        throw new PlotClaimLifecycleError("world_ban_intent_required", 503);
      }

      // These preflight reads use the root handle deliberately. The ban
      // transaction must not establish its SERIALIZABLE snapshot until after
      // the map-storage fence has drained any native claim that was authorized
      // just before the intent became visible.
      const actor = await db.query.players.findFirst({
        where: eq(schema.players.id, input.actorPlayerId),
      });
      if (!actor || (!actor.isStaff && !actor.isGm)) {
        throw new PlotClaimLifecycleError("moderator_permission_required", 403);
      }
      const target = await db.query.players.findFirst({
        where: eq(schema.players.id, input.targetPlayerId),
      });
      if (!target) throw new PlotClaimLifecycleError("plot_claim_not_found", 404);
      await awaitMapStorageSettlementFence(config, fetchImpl);
      const observed = await activeClaimsForPlayer(db, input.targetPlayerId);

      // This audit uses the root DB handle deliberately: it must commit before
      // the remote mutation and survive a later rollback of the ban transaction.
      await recordReleaseIntent(db, observed, {
        actorPlayerId: input.actorPlayerId,
        targetPlayerId: input.targetPlayerId,
        reason,
        action: "plot.release.world_ban",
        correlationId: input.correlationId,
      });

      for (const claim of observed) {
        await clearServedPlotOwner(config, claim, fetchImpl);
      }

      // Only now return the database finalizer. createPlayerBan opens its outer
      // transaction after this remote fence/mutation phase, so concurrent bans
      // cannot reserve the whole pool while a native claim needs one client to
      // reconcile and release map-storage's singleton permit.
      return async (tx, transactionInput) => {
        if (
          transactionInput.actorPlayerId !== input.actorPlayerId ||
          transactionInput.targetPlayerId !== input.targetPlayerId ||
          transactionInput.correlationId !== input.correlationId ||
          lifecycleReason(transactionInput.reason) !== reason
        ) {
          throw new PlotClaimLifecycleError("world_ban_preparation_changed", 503);
        }
        await tx.execute(sql.raw("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"));
        await acquirePlotClaimWriterLock(tx);
        await lockPlayerRows(tx, [input.actorPlayerId, input.targetPlayerId]);
        const locked = await activeClaimsForPlayer(tx, input.targetPlayerId);
        const lockedById = new Map(locked.map((claim) => [claim.id, claim]));
        if (
          locked.some((claim) => {
            const before = observed.find((candidate) => candidate.id === claim.id);
            return !before || !sameClaimIdentity(before, claim);
          })
        ) {
          throw new PlotClaimLifecycleError("claim_projection_changed", 409);
        }
        const alreadyReleased: PlotClaimAuthorityHistory[] = [];
        for (const claim of observed) {
          if (lockedById.has(claim.id)) continue;
          const history = await claimHistoryById(tx, claim.id);
          if (!history || !history.releasedAt || !sameClaimIdentity(claim, history)) {
            throw new PlotClaimLifecycleError("claim_projection_changed", 409);
          }
          const replacement = await activeClaimAtPlot(tx, claim.roomPath, claim.areaId);
          if (replacement?.ownerId === claim.ownerId) {
            throw new PlotClaimLifecycleError("claim_projection_changed", 409);
          }
          alreadyReleased.push(history);
        }
        if (
          !sameClaimSet(
            locked,
            observed.filter((claim) => lockedById.has(claim.id)),
          )
        ) {
          throw new PlotClaimLifecycleError("claim_projection_changed", 409);
        }
        const result = await closeClaims(tx, locked, {
          actorPlayerId: input.actorPlayerId,
          targetPlayerId: input.targetPlayerId,
          reason,
          action: "plot.release.world_ban",
          correlationId: input.correlationId,
        });
        for (const claim of alreadyReleased) {
          await recordReleaseSuccess(tx, [claim], {
            actorPlayerId: input.actorPlayerId,
            targetPlayerId: input.targetPlayerId,
            reason,
            action: "plot.release.world_ban",
            correlationId: input.correlationId,
            releasedAt: claim.releasedAt!,
            alreadyReleased: true,
          });
        }
        return {
          ...result,
          released: observed.map(publicClaim),
        };
      };
    },
  };
}
