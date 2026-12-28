import { randomUUID } from "node:crypto";
import { and, eq, or, schema, sql, type Db } from "@manytowns/db";
import { playerUuidInRoom } from "../npc-body.ts";
import { outsideIdentity } from "../outside-identity.ts";
import type {
  PrepareWorldPlotClaimRelease,
  WorldPlotClaimRelease,
} from "../plot-claim-lifecycle.ts";

const MAX_REASON_LENGTH = 2_000;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

export type PlayerBan = typeof schema.playerBans.$inferSelect;
export type PlayerRow = typeof schema.players.$inferSelect;
export type ModerationDbTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function worldBanTransactionClock(tx: ModerationDbTransaction): Promise<Date> {
  const result = await tx.execute(sql`SELECT clock_timestamp() AS issued_at`);
  const raw = (result.rows[0] as { issued_at?: Date | string } | undefined)?.issued_at;
  const timestamp = raw instanceof Date ? raw : typeof raw === "string" ? new Date(raw) : null;
  if (!timestamp || Number.isNaN(timestamp.getTime())) {
    throw new Error("moderation_database_clock_unavailable");
  }
  return timestamp;
}

export class ModerationCommitUnconfirmedError extends Error {
  constructor() {
    super("moderation_commit_outcome_unconfirmed");
    this.name = "ModerationCommitUnconfirmedError";
  }
}

export interface BanDecision {
  banned: boolean;
  ban?: PlayerBan;
}

export interface CreateBanInput {
  playerId: string;
  actorPlayerId: string;
  scope: "world" | "room";
  roomUrl?: string | null;
  reason: string;
  expiresAt?: Date | null;
  now?: Date;
  correlationId?: string;
}

export interface FallbackPresence {
  state: "recent" | "offline";
  source: "room-access" | "feedback-heartbeat" | "none";
  lastSeenAt: Date | null;
  /** A last-observed room is a hint only; fallback presence never proves online. */
  roomUrl: string | null;
}

export const FALLBACK_PRESENCE_RECENT_MS = 15 * 60_000;
export const PLAYER_REPORT_WINDOW_MS = 10 * 60_000;
export const PLAYER_REPORT_LIMIT = 5;
export const PLAYER_REPORT_DUPLICATE_MS = 60_000;

export function normalizeModerationReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const reason = value.trim();
  if (!reason || reason.length > MAX_REASON_LENGTH || CONTROL_CHARACTERS.test(reason)) return null;
  return reason;
}

export function canonicalRoomUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Read-only lookup for moderation endpoints: never creates an identity as a
 * side effect. This lookup is deliberately scoped to the current login domain:
 * GET ban/access seams send the current Authentik subject, and staff tooling may
 * use canonical email. Game callback UUIDs use the separate exact lookup below;
 * combining the two domains would be ambiguous after identity convergence.
 */
export async function findPlayerForModeration(
  db: Db,
  identifier: string,
): Promise<PlayerRow | undefined> {
  const normalized = identifier.trim().toLowerCase();
  if (!normalized) return undefined;
  return db.query.players.findFirst({
    where: or(
      eq(schema.players.authentikSub, identifier.trim()),
      and(
        sql`lower(${schema.players.email}) = ${normalized}`,
        sql`btrim(${schema.players.email}) <> ''`,
      ),
    ),
  });
}

/** Exact durable userUuid lookup for the game's in-world callbacks. */
export async function findPlayerForGameModeration(
  db: Db,
  gameUserUuid: string,
): Promise<PlayerRow | undefined> {
  const normalized = playerUuidInRoom(gameUserUuid.trim());
  if (!normalized) return undefined;
  return db.query.players.findFirst({
    where: eq(schema.players.gameUserUuid, normalized),
  });
}

export function banApplies(ban: PlayerBan, roomUrl: string, now = new Date()): boolean {
  if (ban.liftedAt || (ban.expiresAt && ban.expiresAt <= now)) return false;
  if (ban.scope === "world") return true;
  return ban.roomUrl === canonicalRoomUrl(roomUrl);
}

export async function activeBanForPlayer(
  db: Db,
  playerId: string,
  roomUrl: string,
  now = new Date(),
): Promise<BanDecision> {
  const bans = await db.query.playerBans.findMany({
    where: eq(schema.playerBans.playerId, playerId),
    orderBy: (row, { desc }) => [desc(row.issuedAt)],
  });
  const ban = bans.find((candidate) => banApplies(candidate, roomUrl, now));
  return ban ? { banned: true, ban } : { banned: false };
}

function publicPlayerSnapshot(player: PlayerRow) {
  return {
    id: player.id,
    authentikSub: player.authentikSub,
    email: player.email,
    displayName: player.displayName,
    isStaff: player.isStaff,
    isGm: player.isGm,
    ...outsideIdentity()?.forAudit(player),
  };
}

export async function lockModerationPlayerRows(
  db: ModerationDbTransaction,
  playerIds: readonly string[],
): Promise<void> {
  // PostgreSQL UUID input is case-insensitive, so normalize before deriving the
  // process-wide lock order as well.
  for (const playerId of [...new Set(playerIds.map((id) => id.toLowerCase()))].sort()) {
    await db.execute(sql`SELECT id FROM players WHERE id = ${playerId} FOR UPDATE`);
  }
}

async function requireLockedModerator(
  db: ModerationDbTransaction,
  actorPlayerId: string,
  targetPlayerId: string,
): Promise<{ actor: PlayerRow; target: PlayerRow }> {
  // Every moderation path locks actor and target in the same UUID order. This
  // keeps a pair of moderators acting on one another from deadlocking when the
  // terminal audit acquires FK key-share locks on both player rows.
  await lockModerationPlayerRows(db, [actorPlayerId, targetPlayerId]);
  const actor = await db.query.players.findFirst({
    where: eq(schema.players.id, actorPlayerId),
  });
  if (!actor || (!actor.isStaff && !actor.isGm)) {
    throw new Error("moderator_permission_required");
  }
  const target =
    targetPlayerId === actorPlayerId
      ? actor
      : await db.query.players.findFirst({
          where: eq(schema.players.id, targetPlayerId),
        });
  if (!target) throw new Error("player_not_found");
  return { actor, target };
}

export async function createPlayerBanInTransaction(
  tx: ModerationDbTransaction,
  input: CreateBanInput,
  releaseWorldPlotClaims: WorldPlotClaimRelease | undefined,
): Promise<PlayerBan> {
  const reason = normalizeModerationReason(input.reason);
  if (!reason) throw new Error("invalid_ban_reason");
  let now = input.now ?? new Date();
  const roomUrl = input.scope === "room" ? canonicalRoomUrl(input.roomUrl ?? "") : null;
  if (input.scope === "room" && !roomUrl) throw new Error("invalid_ban_room");
  if (input.scope === "room" && input.expiresAt && input.expiresAt <= now) {
    throw new Error("invalid_ban_expiry");
  }
  if (input.playerId === input.actorPlayerId) throw new Error("self_ban_not_allowed");
  const correlationId = input.correlationId ?? randomUUID();

  // Room bans are temporary room-access controls and never evict a home. A
  // world-ban preparer has already audited and cleared the authoritative WAM;
  // its DB-only finalizer closes the claim in this same transaction before the
  // ban and terminal audit are inserted.
  if (input.scope === "world") {
    const releaseClaims = releaseWorldPlotClaims;
    if (!releaseClaims) throw new Error("plot_claim_lifecycle_required");
    await releaseClaims(tx, {
      actorPlayerId: input.actorPlayerId,
      targetPlayerId: input.playerId,
      reason,
      correlationId,
      now,
    });
    // Preparation may wait behind a retained native claim for up to its
    // bounded settlement deadline. Use the database clock that admission also
    // consults so a ban that expired during that wait cannot commit as active.
    now = await worldBanTransactionClock(tx);
    if (input.expiresAt && input.expiresAt <= now) throw new Error("invalid_ban_expiry");
  }

  const { actor, target } = await requireLockedModerator(tx, input.actorPlayerId, input.playerId);

  if (input.scope === "world") {
    const banId = randomUUID();
    // Stage the terminal audit before the ban's conditional insert. Both writes
    // still commit atomically, while the INSERT remains the transaction's final
    // statement and can evaluate expiry only after PostgreSQL has acquired every
    // relation lock needed to execute it.
    await tx.insert(schema.playerAdminAudit).values({
      correlationId,
      actorPlayerId: actor.id,
      targetPlayerId: target.id,
      targetAuthentikSub: target.authentikSub,
      action: "player.ban",
      outcome: "succeeded",
      before: publicPlayerSnapshot(target),
      after: {
        banId,
        scope: "world",
        roomUrl: null,
        expiresAt: input.expiresAt?.toISOString() ?? null,
      },
      reason,
      createdAt: now,
    });
    const inserted = await tx.execute(sql`
      WITH admission AS MATERIALIZED (
        SELECT
          clock_timestamp() AS issued_at,
          ${input.expiresAt ?? null}::timestamptz AS expires_at
      )
      INSERT INTO player_bans (
        id,
        player_id,
        scope,
        room_url,
        reason,
        issued_by_player_id,
        issued_at,
        expires_at
      )
      SELECT
        ${banId}::uuid,
        ${target.id}::uuid,
        'world'::player_ban_scope,
        NULL,
        ${reason}::text,
        ${actor.id}::uuid,
        admission.issued_at,
        admission.expires_at
      FROM admission
      WHERE admission.expires_at IS NULL OR admission.expires_at > admission.issued_at
      RETURNING
        id,
        player_id AS "playerId",
        scope,
        room_url AS "roomUrl",
        reason,
        issued_by_player_id AS "issuedByPlayerId",
        issued_at AS "issuedAt",
        expires_at AS "expiresAt",
        lifted_at AS "liftedAt",
        lifted_by_player_id AS "liftedByPlayerId",
        lifted_reason AS "liftedReason"
    `);
    const ban = inserted.rows[0] as PlayerBan | undefined;
    if (!ban) throw new Error("invalid_ban_expiry");
    return ban;
  }

  const [ban] = await tx
    .insert(schema.playerBans)
    .values({
      playerId: target.id,
      scope: input.scope,
      roomUrl,
      reason,
      issuedByPlayerId: actor.id,
      issuedAt: now,
      expiresAt: input.expiresAt ?? null,
    })
    .returning();
  await tx.insert(schema.playerAdminAudit).values({
    correlationId,
    actorPlayerId: actor.id,
    targetPlayerId: target.id,
    targetAuthentikSub: target.authentikSub,
    action: "player.ban",
    outcome: "succeeded",
    before: publicPlayerSnapshot(target),
    after: {
      banId: ban!.id,
      scope: ban!.scope,
      roomUrl: ban!.roomUrl,
      expiresAt: ban!.expiresAt?.toISOString() ?? null,
    },
    reason,
    createdAt: now,
  });
  return ban!;
}

interface WorldBanIntent {
  actor: PlayerRow;
  target: PlayerRow;
  reason: string;
  now: Date;
}

async function recordWorldBanIntent(
  db: Db,
  input: CreateBanInput,
  correlationId: string,
): Promise<WorldBanIntent> {
  const reason = normalizeModerationReason(input.reason);
  if (!reason) throw new Error("invalid_ban_reason");
  const now = input.now ?? new Date();
  if (input.expiresAt && input.expiresAt <= now) throw new Error("invalid_ban_expiry");
  if (input.playerId === input.actorPlayerId) throw new Error("self_ban_not_allowed");
  const actor = await db.query.players.findFirst({
    where: eq(schema.players.id, input.actorPlayerId),
  });
  if (!actor || (!actor.isStaff && !actor.isGm)) {
    throw new Error("moderator_permission_required");
  }
  const target = await db.query.players.findFirst({
    where: eq(schema.players.id, input.playerId),
  });
  if (!target) throw new Error("player_not_found");
  await db.insert(schema.playerAdminAudit).values({
    correlationId,
    actorPlayerId: actor.id,
    targetPlayerId: target.id,
    targetAuthentikSub: target.authentikSub,
    action: "player.ban",
    outcome: "requested",
    before: publicPlayerSnapshot(target),
    after: {
      scope: "world",
      roomUrl: null,
      expiresAt: input.expiresAt?.toISOString() ?? null,
    },
    reason,
    createdAt: now,
  });
  return { actor, target, reason, now };
}

async function recordFailedWorldBanIntent(
  db: Db,
  intent: WorldBanIntent,
  correlationId: string,
): Promise<void> {
  await db.insert(schema.playerAdminAudit).values({
    correlationId,
    actorPlayerId: intent.actor.id,
    targetPlayerId: intent.target.id,
    targetAuthentikSub: intent.target.authentikSub,
    action: "player.ban",
    outcome: "failed",
    before: publicPlayerSnapshot(intent.target),
    after: {
      scope: "world",
      applied: false,
      errorCode: "ban_transaction_failed",
    },
    reason: intent.reason,
    createdAt: intent.now,
  });
}

export async function createPlayerBan(
  db: Db,
  input: CreateBanInput,
  prepareWorldPlotClaims: PrepareWorldPlotClaimRelease | undefined,
): Promise<PlayerBan> {
  const correlationId = input.correlationId ?? randomUUID();
  const worldBanIntent =
    input.scope === "world" ? await recordWorldBanIntent(db, input, correlationId) : null;
  let transactionBodyCompleted = false;
  try {
    let releaseWorldPlotClaims: WorldPlotClaimRelease | undefined;
    if (input.scope === "world") {
      if (!prepareWorldPlotClaims) throw new Error("plot_claim_lifecycle_required");
      releaseWorldPlotClaims = await prepareWorldPlotClaims({
        actorPlayerId: input.actorPlayerId,
        targetPlayerId: input.playerId,
        reason: worldBanIntent!.reason,
        correlationId,
        now: worldBanIntent!.now,
      });
    }
    return await db.transaction(async (tx) => {
      const ban = await createPlayerBanInTransaction(
        tx,
        {
          ...input,
          correlationId,
        },
        releaseWorldPlotClaims,
      );
      transactionBodyCompleted = true;
      return ban;
    });
  } catch (error) {
    if (worldBanIntent && !transactionBodyCompleted) {
      try {
        await recordFailedWorldBanIntent(db, worldBanIntent, correlationId);
      } catch {
        // The ban transaction definitely rolled back, but its durable claim
        // fence could not be closed. Treat that state as unconfirmed so an
        // operator reconciles the audit before any retry.
        throw new ModerationCommitUnconfirmedError();
      }
    }
    if (
      error instanceof Error &&
      [
        "invalid_ban_reason",
        "invalid_ban_room",
        "invalid_ban_expiry",
        "self_ban_not_allowed",
        "plot_claim_lifecycle_required",
        "moderator_permission_required",
        "player_not_found",
      ].includes(error.message)
    ) {
      throw error;
    }
    try {
      const audit = await db.query.playerAdminAudit.findFirst({
        where: and(
          eq(schema.playerAdminAudit.correlationId, correlationId),
          eq(schema.playerAdminAudit.action, "player.ban"),
          eq(schema.playerAdminAudit.outcome, "succeeded"),
        ),
      });
      const after =
        audit?.after !== null && typeof audit?.after === "object" && !Array.isArray(audit.after)
          ? (audit.after as Record<string, unknown>)
          : null;
      const banId = typeof after?.banId === "string" ? after.banId : null;
      if (!audit) {
        if (transactionBodyCompleted) throw new ModerationCommitUnconfirmedError();
        throw error;
      }
      const committed = banId
        ? await db.query.playerBans.findFirst({
            where: and(
              eq(schema.playerBans.id, banId),
              eq(schema.playerBans.playerId, input.playerId),
            ),
          })
        : undefined;
      if (!committed) throw new ModerationCommitUnconfirmedError();
      return committed;
    } catch (reconciliationError) {
      if (reconciliationError === error) throw error;
      if (reconciliationError instanceof ModerationCommitUnconfirmedError) {
        throw reconciliationError;
      }
      throw new ModerationCommitUnconfirmedError();
    }
  }
}

export async function liftPlayerBan(
  db: Db,
  banId: string,
  actorPlayerId: string,
  reasonValue: unknown,
  now = new Date(),
  correlationId?: string,
): Promise<PlayerBan> {
  const reason = normalizeModerationReason(reasonValue);
  if (!reason) throw new Error("invalid_lift_reason");
  const operationCorrelationId = correlationId ?? randomUUID();
  let transactionBodyCompleted = false;
  try {
    return await db.transaction(async (tx) => {
      const observed = await tx.query.playerBans.findFirst({
        where: eq(schema.playerBans.id, banId),
      });
      if (!observed) throw new Error("ban_not_found");
      const { actor, target } = await requireLockedModerator(tx, actorPlayerId, observed.playerId);
      const prior = await tx.query.playerBans.findFirst({
        where: eq(schema.playerBans.id, banId),
      });
      if (!prior) throw new Error("ban_not_found");
      if (prior.liftedAt) throw new Error("ban_already_lifted");
      if (prior.playerId !== target.id) throw new Error("ban_target_changed");

      const [lifted] = await tx
        .update(schema.playerBans)
        .set({ liftedAt: now, liftedByPlayerId: actor.id, liftedReason: reason })
        .where(and(eq(schema.playerBans.id, prior.id), sql`${schema.playerBans.liftedAt} IS NULL`))
        .returning();
      if (!lifted) throw new Error("ban_already_lifted");
      await tx.insert(schema.playerAdminAudit).values({
        correlationId: operationCorrelationId,
        actorPlayerId: actor.id,
        targetPlayerId: target.id,
        targetAuthentikSub: target.authentikSub,
        action: "player.unban",
        outcome: "succeeded",
        before: { banId: prior.id, liftedAt: null },
        after: { banId: prior.id, liftedAt: now.toISOString() },
        reason,
        createdAt: now,
      });
      transactionBodyCompleted = true;
      return lifted;
    });
  } catch (error) {
    if (
      error instanceof Error &&
      [
        "invalid_lift_reason",
        "ban_not_found",
        "ban_already_lifted",
        "ban_target_changed",
        "moderator_permission_required",
        "player_not_found",
      ].includes(error.message)
    ) {
      throw error;
    }
    try {
      const audit = await db.query.playerAdminAudit.findFirst({
        where: and(
          eq(schema.playerAdminAudit.correlationId, operationCorrelationId),
          eq(schema.playerAdminAudit.action, "player.unban"),
          eq(schema.playerAdminAudit.outcome, "succeeded"),
        ),
      });
      if (!audit) {
        if (transactionBodyCompleted) throw new ModerationCommitUnconfirmedError();
        throw error;
      }
      const committed = await db.query.playerBans.findFirst({
        where: eq(schema.playerBans.id, banId),
      });
      if (
        !committed?.liftedAt ||
        committed.liftedByPlayerId !== actorPlayerId ||
        committed.liftedReason !== reason
      ) {
        throw new ModerationCommitUnconfirmedError();
      }
      return committed;
    } catch (reconciliationError) {
      if (reconciliationError === error) throw error;
      if (reconciliationError instanceof ModerationCommitUnconfirmedError) {
        throw reconciliationError;
      }
      throw new ModerationCommitUnconfirmedError();
    }
  }
}

export async function recordRoomAccess(
  db: Db,
  playerId: string,
  roomUrlValue: string,
  now = new Date(),
): Promise<void> {
  const roomUrl = canonicalRoomUrl(roomUrlValue);
  if (!roomUrl) return;
  await db
    .insert(schema.playerRoomPresence)
    .values({ playerId, roomUrl, lastAccessAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: schema.playerRoomPresence.playerId,
      set: { roomUrl, lastAccessAt: now, updatedAt: now },
    });
}

export async function fallbackPresenceForPlayer(
  db: Db,
  playerId: string,
  now = new Date(),
): Promise<FallbackPresence> {
  const [roomAccess, heartbeat] = await Promise.all([
    db.query.playerRoomPresence.findFirst({
      where: eq(schema.playerRoomPresence.playerId, playerId),
    }),
    db.query.feedbackPlayerPresence.findFirst({
      where: eq(schema.feedbackPlayerPresence.playerId, playerId),
    }),
  ]);
  const roomAt = roomAccess?.lastAccessAt ?? null;
  const heartbeatAt = heartbeat?.lastSeenAt ?? null;
  const source =
    roomAt && (!heartbeatAt || roomAt >= heartbeatAt)
      ? "room-access"
      : heartbeatAt
        ? "feedback-heartbeat"
        : "none";
  const lastSeenAt =
    source === "room-access" ? roomAt : source === "feedback-heartbeat" ? heartbeatAt : null;
  return {
    state:
      lastSeenAt && now.getTime() - lastSeenAt.getTime() <= FALLBACK_PRESENCE_RECENT_MS
        ? "recent"
        : "offline",
    source,
    lastSeenAt,
    roomUrl: roomAccess?.roomUrl ?? null,
  };
}

export async function recordPlayerReport(
  db: Db,
  input: {
    reportedPlayer: PlayerRow;
    reporterPlayer: PlayerRow;
    roomUrl: string;
    comment: unknown;
    now?: Date;
  },
): Promise<void> {
  const reason = normalizeModerationReason(input.comment);
  if (!reason) throw new Error("invalid_report_comment");
  const roomUrl = canonicalRoomUrl(input.roomUrl);
  if (!roomUrl) throw new Error("invalid_report_room");
  const createdAt = input.now ?? new Date();
  await db.transaction(async (tx) => {
    // Serialize this reporter's window so parallel requests cannot race past the
    // limit. The UUID is already nonsecret and is never included in an error.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.reporterPlayer.id}, 0))`,
    );
    const recent = await tx.query.playerAdminAudit.findMany({
      where: and(
        eq(schema.playerAdminAudit.actorPlayerId, input.reporterPlayer.id),
        eq(schema.playerAdminAudit.action, "wa.player_report"),
        sql`${schema.playerAdminAudit.createdAt} >= ${new Date(
          createdAt.getTime() - PLAYER_REPORT_WINDOW_MS,
        )}`,
      ),
      orderBy: (row, { desc }) => [desc(row.createdAt)],
      limit: PLAYER_REPORT_LIMIT,
    });
    if (recent.length >= PLAYER_REPORT_LIMIT) throw new Error("report_rate_limited");
    const duplicateAfter = createdAt.getTime() - PLAYER_REPORT_DUPLICATE_MS;
    if (
      recent.some(
        (entry) =>
          entry.createdAt.getTime() >= duplicateAfter &&
          entry.targetPlayerId === input.reportedPlayer.id &&
          entry.reason === reason &&
          isRoomSnapshot(entry.after, roomUrl),
      )
    ) {
      throw new Error("report_duplicate");
    }
    await tx.insert(schema.playerAdminAudit).values({
      actorPlayerId: input.reporterPlayer.id,
      targetPlayerId: input.reportedPlayer.id,
      targetAuthentikSub: input.reportedPlayer.authentikSub,
      action: "wa.player_report",
      outcome: "succeeded",
      before: null,
      after: { roomUrl },
      reason,
      createdAt,
    });
  });
}

function isRoomSnapshot(value: unknown, roomUrl: string): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as Record<string, unknown>).roomUrl === roomUrl
  );
}

export function banResponseMessage(ban: PlayerBan): string {
  const until = ban.expiresAt ? ` until ${ban.expiresAt.toISOString()}` : "";
  return `Access is suspended${until}. ${ban.reason}`;
}
