import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, ne, schema, sql, type Db } from "@manytowns/db";
import {
  AuthentikAdminError,
  type AuthentikAdminClient,
  type AuthentikSession,
  type AuthentikUser,
} from "../../authentik/admin-client.ts";
import { coerceDbTimestamp } from "../../db-timestamp.ts";
import type { PlayerLivePresence } from "../../player-management/live-presence.ts";
import { findOrCreatePlayerByIdentifier, lockAuthentikIdentityKeys } from "../../identity.ts";
import {
  npcScheduleWindowsEqual,
  type NpcScheduleFormValues,
  type NpcScheduleWindow,
} from "./npc-schedule-form.ts";
import type { NpcReadinessResult } from "./npc-readiness.ts";
import { createNpcReadinessReader, loadNpcReadinessDb } from "./npc-readiness-service.ts";
import { npcSupervisorLiveness } from "../../npc-supervisor-liveness.ts";
import { loadAvatarRegistryRecords } from "../../asset-registry/repository.ts";
import type { GeneratedAppearanceSlot } from "../../appearance-generator.ts";
import { materializeGeneratedAppearance } from "../viewer/creator-input.ts";

export const NPC_RUNTIME_ADMIN_BASE_PATH = "/npc-runtimes";

const NPC_RUNTIME_KEY_MAX_LENGTH = 100;
const NPC_RUNTIME_DISPLAY_NAME_MAX_LENGTH = 80;
const NPC_CREATION_LOCK_NAMESPACE = 20_260_815;
const NPC_CREATION_LOCK_ID = 1;
const NPC_CREATE_AUDIT_ACTION = "authentik.user.create";
const NPC_CREATE_AUDIT_REASON = "Create a managed NPC runtime";
const NPC_ROLLBACK_DELETE_REASON = "Roll back an incomplete managed NPC creation";
const NPC_COLLISION_DELETE_ACTION = "authentik.user.delete_collision";
const NPC_COLLISION_DELETE_REASON = "Remove an Authentik UID-collision NPC identity";
const NPC_POSSESSION_START_ACTION = "npc.runtime.possession.start";
const NPC_POSSESSION_RELEASE_ACTION = "npc.runtime.possession.release";
const NPC_POSSESSION_RELEASE_REASON = "Release NPC possession";
const NPC_POSSESSION_KICK_MESSAGE = "This NPC is changing hands.";

export const NPC_POSSESSION_DEFAULT_DURATION_MINUTES = 60;
export const NPC_POSSESSION_MAX_DURATION_MINUTES = 1_440;
export const NPC_POSSESSION_REASON_MAX_LENGTH = 500;

type DbTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DbLike = Db | DbTransaction;

export type NpcRuntimeIdentityAdmin = Pick<
  AuthentikAdminClient,
  | "createNpcIdentity"
  | "deleteUser"
  | "listUsers"
  | "listSourceConnections"
  | "getUser"
  | "listAllSessions"
  | "listSessions"
  | "revokeUserSessions"
>;

/** Only the room-occupancy questions possession asks; never the moderation surface. */
export type NpcRuntimePresence = Pick<
  PlayerLivePresence,
  "presenceFor" | "kick" | "observationAvailable"
>;

export type NpcRuntimeSummary = Pick<
  typeof schema.npcRuntimes.$inferSelect,
  | "key"
  | "displayName"
  | "characterId"
  | "roomPath"
  | "scenarioKey"
  | "scheduleWindow"
  | "summonStartsAt"
  | "summonEndsAt"
  | "summonRestoresEnabled"
  | "stationX"
  | "stationY"
  | "stationFacing"
  | "summonedByPlayerId"
  | "possessedByPlayerId"
  | "possessionStartedAt"
  | "possessionExpiresAt"
  | "possessionReason"
  | "requireAudience"
  | "speechGapSeconds"
  | "startOffsetSeconds"
  | "enabled"
  | "state"
  | "lastHeartbeatAt"
  | "lastError"
  | "restartCount"
  | "updatedAt"
> & {
  summonedByDisplayName: string | null;
  possessedByDisplayName: string | null;
  /**
   * Room access refuses a character with no appearance at the door, so an
   * undressed NPC put on duty is a session launched into a guaranteed refusal.
   * Carried on the summary so duty controls can warn BEFORE that click.
   */
  hasAppearance: boolean;
  /**
   * Compares Authentik's live NPC sessions against the leases we hold, so the
   * duty board can refuse to call a seat free when it cannot see one.
   */
  identitySessionState: "none" | "supervised" | "leased" | "unleased" | "unavailable";
};

export type NpcStationFacing = "north" | "south" | "east" | "west";

export interface NpcSummonCandidate {
  key: string;
  displayName: string;
  roomPath: string;
  /** A held stage refuses summons; the picker says so before the submit. */
  possessed: boolean;
  enabled: boolean;
  state: "stopped" | "starting" | "running" | "failed";
  room: { id: string; path: string; name?: string } | null;
}

export interface NpcSummonTarget {
  key: string;
  displayName: string;
  runtimeRoomPath: string;
  room: { id: string; path: string };
}

export interface NpcRuntimeSummonInput {
  key: string;
  expectedRuntimeRoomPath: string;
  expectedRoomId: string;
  stationX: number;
  stationY: number;
  stationFacing: NpcStationFacing;
  durationMinutes: number;
  actorPlayerId: string;
}

export type NpcRuntimeSummonResult =
  | "summoned"
  | "not-found"
  | "invalid"
  | "forbidden"
  | "actor-unavailable"
  | "clock-unavailable"
  | "room-unavailable"
  | "room-changed"
  | "possessed";

export type NpcRuntimeDismissResult =
  "dismissed" | "forbidden" | "not-found" | "inactive" | "possessed";

export interface NpcRuntimeTakeInput {
  key: string;
  actorPlayerId: string;
  actorIsNpcDirector: boolean;
  durationMinutes: number;
  reason: string;
}

export interface NpcRuntimeStageLease {
  key: string;
  displayName: string;
  username: string;
  reason: string;
  expiresAt: Date;
}

/**
 * Why "pending" is a success and not a failure.
 *
 * The old handoff tried to *prove* the bot had stopped before handing over, and
 * a runtime that would not stop failed the take outright — while leaving the
 * lease written. With the launch fence, claiming *causes* the stop, so the claim
 * is the authoritative act and it has already succeeded by the time we look. The
 * only open question is whether the chair is empty yet.
 *
 * So a take that cannot see an empty chair reports a held lease the director
 * must not walk onto yet, rather than a failure that would strand the seat
 * between owners. Re-taking a lease you already hold re-runs the check and can
 * promote it to ready.
 */
export type NpcRuntimeTakeResult =
  | ({ kind: "ready" } & NpcRuntimeStageLease)
  | ({
      kind: "pending-vacate";
      /** Never "no one is there"; always the specific thing we could not confirm. */
      blocker: "seat-occupied" | "presence-unprovable" | "session-revocation-unconfirmed";
    } & NpcRuntimeStageLease)
  | { kind: "not-found" }
  | { kind: "already-possessed" }
  | { kind: "not-npc" }
  | { kind: "forbidden" }
  | { kind: "invalid" }
  | { kind: "identity-unavailable" }
  | { kind: "npc-marker-missing" };

export interface NpcRuntimeRetireInput {
  key: string;
  actorPlayerId: string;
  /** Must be the runtime key exactly. Retirement is not undoable. */
  confirm: string;
}

/** One table still pointing at the NPC's player row, and how many rows do. */
export interface NpcRetentionReference {
  table: string;
  column: string;
  count: number;
}

/**
 * Two successful shapes, because the schema makes them genuinely different.
 *
 * Nearly every foreign key into `players` is ON DELETE restrict, and
 * player_admin_audit.target_player_id explains why in its own comment:
 * "deleting an audited platform identity is an explicit tombstoning problem".
 * So an NPC nobody reported and nobody possessed can leave completely, and one
 * that carries retained history cannot — its account and runtime go, and the
 * player row stays as a tombstone so the history keeps something to point at.
 *
 * Reporting both as "retired" would hide which one happened, and staff asking
 * "is it gone?" deserve the real answer.
 */
export type NpcRuntimeMoveResult =
  | { kind: "moved" }
  | { kind: "not-found" }
  | { kind: "forbidden" }
  | { kind: "possessed" }
  | { kind: "summoned" }
  | { kind: "not-stopped" }
  | { kind: "duplicate-display-name" };

export interface NpcRuntimeMoveInput {
  key: string;
  displayName: string;
  roomPath: string;
  scenarioKey: string;
  /** Recorded in the audit: a move is an accountable staff action. */
  reason: string;
  actorPlayerId: string;
}

export type NpcRuntimeRetireResult =
  | { kind: "deleted"; displayName: string }
  | { kind: "retired"; displayName: string; retainedBy: readonly NpcRetentionReference[] }
  | { kind: "not-found" }
  | { kind: "forbidden" }
  | { kind: "confirm-required" }
  | { kind: "possessed" }
  | { kind: "vacate-unconfirmed" }
  | { kind: "presence-unavailable" }
  | { kind: "identity-unavailable" }
  | { kind: "identity-deletion-unconfirmed" };

export interface NpcRuntimeReleaseInput {
  key: string;
  actorPlayerId: string;
  /**
   * Operator clearance for a release that cannot be proven. Without it a
   * game outage would freeze every possessed NPC permanently: the bot
   * will not resume and the director cannot hand the stage back. GM only, and
   * the audit records that nothing was proven.
   */
  force?: boolean;
}

export type NpcRuntimeReleaseResult =
  | "released"
  | "released-unproven"
  | "forbidden"
  | "not-found"
  | "inactive"
  | "vacate-unconfirmed"
  | "presence-unavailable"
  | "session-revocation-unconfirmed";

export interface NpcRuntimeCadenceInput {
  requireAudience: boolean;
  speechGapSeconds: number | null;
  startOffsetSeconds: number | null;
}

export interface NpcRuntimeCadenceFormValues {
  requireAudience: string;
  speechGapSeconds: string;
  startOffsetSeconds: string;
}

export interface NpcRuntimeCreateInput extends NpcRuntimeCadenceInput {
  displayName: string;
  roomPath: string;
  scenarioKey: string;
  /** Null means "stands whenever on duty"; there is no separate flag for that. */
  scheduleWindow: NpcScheduleWindow | null;
  /** Missing: somebody from the wardrobe (appearance-wardrobe.ts). */
  look?: NpcOwnLook;
}

/** How somebody looks who was planned rather than picked by chance. */
export interface NpcOwnLook {
  bodyType: string;
  skinTint: string;
  /** By the kind of part, such as `clothes`, as the look editor saves them. */
  layers: Readonly<Record<string, { stem: string; color: string }>>;
}

export interface NpcRuntimeFormValues extends NpcScheduleFormValues, NpcRuntimeCadenceFormValues {
  displayName: string;
  roomPath: string;
  scenarioKey: string;
}

export type NpcRuntimeCreateResult =
  | { kind: "created"; key: string; characterId: string }
  | { kind: "gm-required" }
  | { kind: "invalid-display-name" }
  | { kind: "duplicate-key" }
  | { kind: "duplicate-display-name" }
  | { kind: "identity-conflict" }
  | { kind: "identity-unavailable" }
  | { kind: "create-failed" }
  | { kind: "rollback-unconfirmed" };

export interface NpcRuntimeAdminService {
  readonly identityCreationAvailable: boolean;
  listRuntimes(): Promise<NpcRuntimeSummary[]>;
  readReadiness(observedAt: Date): Promise<NpcReadinessResult>;
  createNpc(input: NpcRuntimeCreateInput, actorPlayerId: string): Promise<NpcRuntimeCreateResult>;
  listSummonCandidates(): Promise<NpcSummonCandidate[]>;
  resolveSummonTarget(key: string): Promise<NpcSummonTarget | null>;
  summonNpc(input: NpcRuntimeSummonInput): Promise<NpcRuntimeSummonResult>;
  dismissSummon(key: string, actorPlayerId: string, now: Date): Promise<NpcRuntimeDismissResult>;
  /** Claim the stage for a director, superseding whatever launch holds it. */
  takeStage(input: NpcRuntimeTakeInput): Promise<NpcRuntimeTakeResult>;
  /** Hand the stage back, but never on unproven evidence that it is empty. */
  releaseStage(input: NpcRuntimeReleaseInput): Promise<NpcRuntimeReleaseResult>;
  /** Remove an NPC: its launch, its account, its runtime row, and if it can, its identity. */
  retireNpc(input: NpcRuntimeRetireInput): Promise<NpcRuntimeRetireResult>;
  /** Set a desired state explicitly; repeated requests never invert the row. */
  setEnabled(key: string, enabled: boolean): Promise<boolean>;
  /** Adjust the schedule without touching a summon or the identity binding. */
  setScheduleWindow(key: string, scheduleWindow: NpcScheduleWindow | null): Promise<boolean>;
  /** Atomically adjust speech gating and timing without changing runtime or supervisor state. */
  setCadence(key: string, cadence: NpcRuntimeCadenceInput): Promise<boolean>;
  /**
   * Recover a terminally failed runtime by touching its configuration
   * revision — the one transition the supervisor already honors by clearing
   * terminal state and resetting the restart budget. Guarded on state=failed
   * so a double submit cannot restart a runtime that already recovered.
   */
  clearFailure(key: string): Promise<"cleared" | "not-failed" | "not-found">;
  /**
   * Change where an NPC stands, which scenario it runs, and what it is called
   * — without the retire-and-recreate that used to be the only path. Refuses
   * while a director holds the stage, while a summon is actively applying, and
   * while the session is not stopped, mirroring retirement's ordering
   * guarantees: nothing moves under a live session.
   */
  moveNpc(input: NpcRuntimeMoveInput): Promise<NpcRuntimeMoveResult>;
  /** Game join paths for every active registry room, for the create form's select. */
  /** Paths in the join form a runtime stores, with the name players know the room by. */
  listActiveRooms(): Promise<{ path: string; name: string }[]>;
}

export interface NpcRuntimeAdminServiceDependencies {
  now?: () => Date;
  livePresence?: NpcRuntimePresence;
  wait?: (milliseconds: number) => Promise<void>;
  vacatePollIntervalMs?: number;
  vacatePollAttempts?: number;
  onAppearanceGenerationOmission?: (event: {
    characterId: string;
    policy: "npc";
    slot: GeneratedAppearanceSlot;
  }) => void;
}

class NpcRuntimeIdentityCollisionError extends Error {}

/** Rolls the retirement savepoint back so a tombstone keeps its character. */
class NpcRetentionError extends Error {}

function exactAuthentikUserForSubject(
  users: readonly AuthentikUser[],
  authentikSub: string,
): AuthentikUser | null {
  const matches = users.filter((user) => user.uid === authentikSub || user.uuid === authentikSub);
  return matches.length === 1 ? matches[0]! : null;
}

function activeIdentitySessions(
  sessions: readonly AuthentikSession[],
  currentTime: Date,
): AuthentikSession[] {
  const currentMs = currentTime.valueOf();
  if (!Number.isFinite(currentMs)) throw new Error("Current time is invalid.");
  return sessions.filter((session) => {
    const expiresMs = Date.parse(session.expires);
    if (!Number.isFinite(expiresMs)) throw new Error("Authentik session expiry is invalid.");
    return expiresMs > currentMs;
  });
}

async function revokeAndConfirmNoSessions(
  authentik: Pick<NpcRuntimeIdentityAdmin, "listSessions" | "revokeUserSessions">,
  userPk: number,
): Promise<boolean> {
  try {
    await authentik.revokeUserSessions(userPk);
    return (await authentik.listSessions(userPk)).length === 0;
  } catch {
    return false;
  }
}

function sameInstant(left: Date | null, right: Date): boolean {
  return left instanceof Date && left.valueOf() === right.valueOf();
}

/**
 * The identity Authentik knows must be exactly this runtime's managed NPC.
 * Every possession boundary re-asks, because a take is only ever safe against an
 * account this system provisioned and still marks as an NPC.
 *
 * Deliberately not isProtectedAuthentikUser. That guard treats *every*
 * service account as untouchable, and managed NPCs are created through
 * /core/users/service_account/ — so using it here refuses every real NPC.
 * The check that belongs here is the opposite shape: the account must look
 * exactly like one we provisioned. That is stricter than "not protected",
 * because it also rules out a human account whose username happens to collide.
 */
function isExactManagedNpcIdentity(identity: AuthentikUser, key: string): boolean {
  return (
    identity.isActive &&
    !identity.isSuperuser &&
    identity.type === "service_account" &&
    identity.username === npcIdentityUsername(key) &&
    identity.managedNpcMarker === "present"
  );
}

/** Derive the immutable runtime/account key; staff never type plumbing identifiers. */
export function npcRuntimeKeyForDisplayName(displayName: string): string | null {
  const normalized = displayName
    .trim()
    .normalize("NFKD")
    .replace(/\p{Mark}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, NPC_RUNTIME_KEY_MAX_LENGTH)
    .replace(/-+$/u, "");
  return normalized || null;
}

function npcIdentityUsername(key: string): string {
  return `npc-${key}`;
}

function postgresFailure(error: unknown): { code?: string; constraint?: string } {
  const seen = new Set<unknown>();
  let current = error;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    const failure = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof failure.code === "string") {
      return {
        code: failure.code,
        ...(typeof failure.constraint === "string" ? { constraint: failure.constraint } : {}),
      };
    }
    current = failure.cause;
  }
  return {};
}

function resultForFailure(error: unknown): NpcRuntimeCreateResult {
  const failure = postgresFailure(error);
  if (failure.code === "23505" && failure.constraint === "npc_runtimes_key_unique") {
    return { kind: "duplicate-key" };
  }
  if (
    error instanceof NpcRuntimeIdentityCollisionError ||
    (error instanceof AuthentikAdminError && (error.statusCode === 400 || error.statusCode === 409))
  ) {
    return { kind: "identity-conflict" };
  }
  if (error instanceof AuthentikAdminError) return { kind: "identity-unavailable" };
  return { kind: "create-failed" };
}

async function confirmIdentityDeleted(
  authentik: NpcRuntimeIdentityAdmin,
  identity: Pick<AuthentikUser, "pk" | "uid">,
): Promise<boolean> {
  try {
    await authentik.deleteUser(identity.pk);
    return true;
  } catch {
    try {
      const users = await authentik.listUsers();
      return !users.some((user) => user.pk === identity.pk);
    } catch {
      return false;
    }
  }
}

interface CommittedNpc {
  characterId: string;
}

type CommitReconciliation =
  { kind: "committed"; npc: CommittedNpc } | { kind: "rolled-back" } | { kind: "uncertain" };

async function reconcileNpcCommit(
  db: DbLike,
  key: string,
  identity: AuthentikUser,
  input: NpcRuntimeCreateInput,
): Promise<CommitReconciliation> {
  try {
    const [player] = await db
      .select({ id: schema.players.id })
      .from(schema.players)
      .where(eq(schema.players.authentikSub, identity.uid))
      .limit(1);
    const [runtime] = await db
      .select({
        key: schema.npcRuntimes.key,
        displayName: schema.npcRuntimes.displayName,
        playerId: schema.npcRuntimes.playerId,
        characterId: schema.npcRuntimes.characterId,
        roomPath: schema.npcRuntimes.roomPath,
        scenarioKey: schema.npcRuntimes.scenarioKey,
        scheduleWindow: schema.npcRuntimes.scheduleWindow,
        requireAudience: schema.npcRuntimes.requireAudience,
        speechGapSeconds: schema.npcRuntimes.speechGapSeconds,
        startOffsetSeconds: schema.npcRuntimes.startOffsetSeconds,
        enabled: schema.npcRuntimes.enabled,
        playerSub: schema.players.authentikSub,
        playerDisplayName: schema.players.displayName,
        playerIsNpc: schema.players.isNpc,
        characterName: schema.characters.name,
      })
      .from(schema.npcRuntimes)
      .innerJoin(schema.players, eq(schema.players.id, schema.npcRuntimes.playerId))
      .innerJoin(
        schema.characters,
        and(
          eq(schema.characters.id, schema.npcRuntimes.characterId),
          eq(schema.characters.playerId, schema.npcRuntimes.playerId),
        ),
      )
      .where(eq(schema.npcRuntimes.key, key))
      .limit(1);
    if (
      runtime?.key === key &&
      runtime.displayName === input.displayName &&
      runtime.roomPath === `/~/${normalizeNpcRuntimeRoomPath(input.roomPath) ?? ""}` &&
      runtime.scenarioKey === input.scenarioKey &&
      npcScheduleWindowsEqual(runtime.scheduleWindow, input.scheduleWindow) &&
      runtime.requireAudience === input.requireAudience &&
      runtime.speechGapSeconds === input.speechGapSeconds &&
      runtime.startOffsetSeconds === input.startOffsetSeconds &&
      runtime.enabled === false &&
      runtime.playerSub === identity.uid &&
      runtime.playerDisplayName === input.displayName &&
      runtime.playerIsNpc === true &&
      runtime.characterName === input.displayName
    ) {
      const [[selection], [appearance]] = await Promise.all([
        db
          .select({ characterId: schema.playerCharacterSelections.characterId })
          .from(schema.playerCharacterSelections)
          .where(eq(schema.playerCharacterSelections.playerId, runtime.playerId))
          .limit(1),
        db
          .select({ characterId: schema.characterAppearance.characterId })
          .from(schema.characterAppearance)
          .where(eq(schema.characterAppearance.characterId, runtime.characterId))
          .limit(1),
      ]);
      if (
        selection?.characterId === runtime.characterId &&
        appearance?.characterId === runtime.characterId
      ) {
        return { kind: "committed", npc: { characterId: runtime.characterId } };
      }
    }
    // A player with this new Authentik UID means some local state may have
    // committed. Never delete its upstream identity based on an uncertain ACK.
    return player ? { kind: "uncertain" } : { kind: "rolled-back" };
  } catch {
    return { kind: "uncertain" };
  }
}

interface IdentityDeletionReservation {
  correlationId: string;
}

type DeletionReservationResult =
  | { kind: "committed"; npc: CommittedNpc }
  | { kind: "reserved"; reservation: IdentityDeletionReservation }
  | { kind: "uncertain" };

async function reserveRolledBackIdentityDeletion(
  db: Db,
  actorPlayerId: string,
  key: string,
  identity: AuthentikUser,
  input: NpcRuntimeCreateInput,
): Promise<DeletionReservationResult> {
  const correlationId = randomUUID();
  try {
    return await db.transaction(async (tx) => {
      // JIT uses this same lock. If it wins, the locked reconciliation sees
      // its player and refuses deletion. If compensation wins, the committed
      // requested audit below is a durable tombstone before JIT can continue.
      await lockAuthentikIdentityKeys(tx, [{ authentikSub: identity.uid }]);
      const reconciliation = await reconcileNpcCommit(tx, key, identity, input);
      if (reconciliation.kind === "committed") return reconciliation;
      if (reconciliation.kind === "uncertain") return reconciliation;

      await tx.insert(schema.playerAdminAudit).values({
        correlationId,
        actorPlayerId,
        targetPlayerId: null,
        targetAuthentikSub: identity.uid,
        action: "authentik.user.delete",
        outcome: "requested",
        before: {
          userPk: identity.pk,
          authentikSub: identity.uid,
          username: identity.username,
          email: identity.email,
          runtimeKey: key,
        },
        after: null,
        reason: NPC_ROLLBACK_DELETE_REASON,
      });
      return { kind: "reserved", reservation: { correlationId } };
    });
  } catch {
    // A missing or commit-ambiguous tombstone is never authority to delete.
    return { kind: "uncertain" };
  }
}

async function recordIdentityDeletionOutcome(
  db: Db,
  actorPlayerId: string,
  identity: AuthentikUser,
  reservation: IdentityDeletionReservation,
  createIntent: NpcIdentityCreateIntent,
  outcome: "succeeded" | "failed",
): Promise<boolean> {
  try {
    await db.transaction(async (tx) => {
      await tx.insert(schema.playerAdminAudit).values({
        correlationId: reservation.correlationId,
        actorPlayerId,
        targetPlayerId: null,
        targetAuthentikSub: identity.uid,
        action: "authentik.user.delete",
        outcome,
        before: {
          userPk: identity.pk,
          authentikSub: identity.uid,
          username: identity.username,
          email: identity.email,
        },
        after:
          outcome === "succeeded"
            ? { userPk: identity.pk, deleted: true }
            : { appliedSteps: ["delete-user-outcome-unconfirmed"] },
        reason: NPC_ROLLBACK_DELETE_REASON,
      });
      await appendNpcIdentityCreateAudit(tx, createIntent, "failed", identity.uid, {
        appliedSteps:
          outcome === "succeeded"
            ? ["authentik-user-created", "authentik-user-deleted"]
            : ["authentik-user-created", "npc-rollback-unconfirmed"],
      });
    });
    return true;
  } catch {
    return false;
  }
}

function isConfirmedCreateRejection(error: unknown): boolean {
  return (
    error instanceof AuthentikAdminError &&
    error.statusCode !== null &&
    error.statusCode >= 400 &&
    error.statusCode < 500 &&
    error.statusCode !== 408
  );
}

function auditAppliedSteps(value: unknown): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const steps = (value as { appliedSteps?: unknown }).appliedSteps;
  return Array.isArray(steps)
    ? steps.filter((step): step is string => typeof step === "string")
    : [];
}

interface NpcIdentityCreateIntent {
  correlationId: string;
  actorPlayerId: string;
  username: string;
  pendingTarget: string;
}

async function appendNpcIdentityCreateAudit(
  db: DbLike,
  intent: NpcIdentityCreateIntent,
  outcome: "requested" | "succeeded" | "failed",
  targetAuthentikSub: string,
  after: unknown,
): Promise<void> {
  await db.insert(schema.playerAdminAudit).values({
    correlationId: intent.correlationId,
    actorPlayerId: intent.actorPlayerId,
    targetPlayerId: null,
    targetAuthentikSub,
    action: NPC_CREATE_AUDIT_ACTION,
    outcome,
    before: null,
    after,
    reason: NPC_CREATE_AUDIT_REASON,
  });
}

async function hasUnresolvedNpcIdentityCreate(db: DbLike, pendingTarget: string): Promise<boolean> {
  const requests = await db.query.playerAdminAudit.findMany({
    where: and(
      eq(schema.playerAdminAudit.action, NPC_CREATE_AUDIT_ACTION),
      eq(schema.playerAdminAudit.outcome, "requested"),
      eq(schema.playerAdminAudit.targetAuthentikSub, pendingTarget),
    ),
    orderBy: (row, { desc }) => [desc(row.id)],
  });
  for (const request of requests) {
    const correlated = await db.query.playerAdminAudit.findMany({
      where: and(
        eq(schema.playerAdminAudit.action, NPC_CREATE_AUDIT_ACTION),
        eq(schema.playerAdminAudit.correlationId, request.correlationId),
      ),
      orderBy: (row, { desc }) => [desc(row.id)],
    });
    const terminal = correlated.find((row) => row.outcome !== "requested");
    if (!terminal) return true;
    const steps = auditAppliedSteps(terminal.after);
    if (
      terminal.outcome === "failed" &&
      (steps.includes("authentik-mutation-outcome-unconfirmed") ||
        steps.includes("npc-rollback-unconfirmed"))
    ) {
      return true;
    }
  }
  return false;
}

async function cleanUpCollidingNpcIdentity(
  db: Db,
  authentik: NpcRuntimeIdentityAdmin,
  intent: NpcIdentityCreateIntent,
  identity: AuthentikUser,
): Promise<boolean> {
  const correlationId = randomUUID();
  try {
    await db.insert(schema.playerAdminAudit).values({
      correlationId,
      actorPlayerId: intent.actorPlayerId,
      targetPlayerId: null,
      targetAuthentikSub: identity.uid,
      action: NPC_COLLISION_DELETE_ACTION,
      outcome: "requested",
      before: {
        userPk: identity.pk,
        authentikSub: identity.uid,
        username: identity.username,
        email: identity.email,
      },
      after: null,
      reason: NPC_COLLISION_DELETE_REASON,
    });
  } catch {
    return false;
  }

  const deleted = await confirmIdentityDeleted(authentik, identity);
  try {
    await db.transaction(async (tx) => {
      await tx.insert(schema.playerAdminAudit).values({
        correlationId,
        actorPlayerId: intent.actorPlayerId,
        targetPlayerId: null,
        targetAuthentikSub: identity.uid,
        action: NPC_COLLISION_DELETE_ACTION,
        outcome: deleted ? "succeeded" : "failed",
        before: {
          userPk: identity.pk,
          authentikSub: identity.uid,
          username: identity.username,
          email: identity.email,
        },
        after: deleted
          ? { userPk: identity.pk, deleted: true }
          : { appliedSteps: ["delete-user-outcome-unconfirmed"] },
        reason: NPC_COLLISION_DELETE_REASON,
      });
      await appendNpcIdentityCreateAudit(tx, intent, "failed", identity.uid, {
        appliedSteps: deleted
          ? ["authentik-user-created", "authentik-user-deleted"]
          : ["authentik-user-created", "npc-rollback-unconfirmed"],
      });
    });
  } catch {
    return false;
  }
  return deleted;
}

async function lockNpcCreation(db: DbLike): Promise<void> {
  // The existing schema intentionally has no display-name uniqueness index.
  // Serialize this rare manager operation so the case-insensitive lookup is an
  // invariant of the only provisioning path without adding a migration.
  await db.execute(
    sql`SELECT pg_advisory_xact_lock(${NPC_CREATION_LOCK_NAMESPACE}, ${NPC_CREATION_LOCK_ID})`,
  );
}

async function duplicateKind(
  db: DbLike,
  key: string,
  displayName: string,
): Promise<NpcRuntimeCreateResult | null> {
  const [sameKey] = await db
    .select({ key: schema.npcRuntimes.key })
    .from(schema.npcRuntimes)
    .where(eq(schema.npcRuntimes.key, key))
    .limit(1);
  if (sameKey) return { kind: "duplicate-key" };
  const [sameDisplayName] = await db
    .select({ key: schema.npcRuntimes.key })
    .from(schema.npcRuntimes)
    .where(sql`lower(btrim(${schema.npcRuntimes.displayName})) = lower(${displayName})`)
    .limit(1);
  return sameDisplayName ? { kind: "duplicate-display-name" } : null;
}

type NpcIdentityCreateStart =
  | { kind: "ready"; intent: NpcIdentityCreateIntent }
  | { kind: "result"; result: NpcRuntimeCreateResult };

async function beginNpcIdentityCreate(
  db: Db,
  authentik: NpcRuntimeIdentityAdmin,
  actorPlayerId: string,
  key: string,
  displayName: string,
): Promise<NpcIdentityCreateStart> {
  const username = npcIdentityUsername(key);
  const pendingTarget = `pending-user:${username}`;
  let noWriteResult: NpcRuntimeCreateResult | undefined;
  let intentInserted = false;
  try {
    return await db.transaction(async (tx) => {
      await lockNpcCreation(tx);
      await tx.execute(sql`SELECT id FROM players WHERE id = ${actorPlayerId} FOR UPDATE`);
      const actor = await tx.query.players.findFirst({
        columns: { isGm: true },
        where: eq(schema.players.id, actorPlayerId),
      });
      if (!actor?.isGm) {
        noWriteResult = { kind: "gm-required" };
        return { kind: "result", result: noWriteResult };
      }
      const duplicate = await duplicateKind(tx, key, displayName);
      if (duplicate) {
        noWriteResult = duplicate;
        return { kind: "result", result: duplicate };
      }
      if (await hasUnresolvedNpcIdentityCreate(tx, pendingTarget)) {
        noWriteResult = { kind: "rollback-unconfirmed" };
        return { kind: "result", result: noWriteResult };
      }

      const users = await authentik.listUsers();
      if (users.some((user) => user.username.toLowerCase() === username.toLowerCase())) {
        noWriteResult = { kind: "identity-conflict" };
        return { kind: "result", result: noWriteResult };
      }

      const intent: NpcIdentityCreateIntent = {
        correlationId: randomUUID(),
        actorPlayerId,
        username,
        pendingTarget,
      };
      await appendNpcIdentityCreateAudit(tx, intent, "requested", pendingTarget, null);
      intentInserted = true;
      return { kind: "ready", intent };
    });
  } catch (error) {
    if (noWriteResult) return { kind: "result", result: noWriteResult };
    return {
      kind: "result",
      result: intentInserted ? { kind: "rollback-unconfirmed" } : resultForFailure(error),
    };
  }
}

const CANONICAL_ROOM_PATH = /^(?:maps|built)\/[A-Za-z0-9_\-./]+\.wam$/u;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

/** Map a runtime navigation path to the room registry's map-storage key. */
export function normalizeNpcRuntimeRoomPath(roomPath: string): string | null {
  const canonical = roomPath.startsWith("/~/") ? roomPath.slice(3) : roomPath;
  return CANONICAL_ROOM_PATH.test(canonical) && !canonical.includes("..") ? canonical : null;
}

async function resolveNpcSummonTarget(db: DbLike, key: string): Promise<NpcSummonTarget | null> {
  const [runtime] = await db
    .select({
      key: schema.npcRuntimes.key,
      displayName: schema.npcRuntimes.displayName,
      roomPath: schema.npcRuntimes.roomPath,
    })
    .from(schema.npcRuntimes)
    .where(eq(schema.npcRuntimes.key, key))
    .limit(1);
  if (!runtime) return null;
  const canonicalPath = normalizeNpcRuntimeRoomPath(runtime.roomPath);
  if (!canonicalPath) return null;
  const rooms = await db
    .select({ id: schema.rooms.id, path: schema.rooms.path })
    .from(schema.rooms)
    .where(and(eq(schema.rooms.path, canonicalPath), isNull(schema.rooms.retiredAt)))
    .limit(2);
  if (rooms.length !== 1) return null;
  return {
    key: runtime.key,
    displayName: runtime.displayName,
    runtimeRoomPath: runtime.roomPath,
    room: rooms[0]!,
  };
}

async function listNpcSummonCandidates(db: DbLike): Promise<NpcSummonCandidate[]> {
  const [runtimes, activeRooms] = await Promise.all([
    db
      .select({
        key: schema.npcRuntimes.key,
        displayName: schema.npcRuntimes.displayName,
        roomPath: schema.npcRuntimes.roomPath,
        // Conflicts the picker can name BEFORE submit instead of after: a held
        // stage refuses the summon outright, and a failed runtime's record is
        // silently reset by one (summoning clears terminal state by design).
        possessed: sql<boolean>`${schema.npcRuntimes.possessedByPlayerId} IS NOT NULL`,
        enabled: schema.npcRuntimes.enabled,
        state: schema.npcRuntimes.state,
      })
      .from(schema.npcRuntimes)
      .orderBy(asc(schema.npcRuntimes.displayName), asc(schema.npcRuntimes.key)),
    db
      .select({ id: schema.rooms.id, path: schema.rooms.path, name: schema.rooms.name })
      .from(schema.rooms)
      .where(isNull(schema.rooms.retiredAt)),
  ]);
  const roomsByPath = new Map<string, { id: string; path: string; name: string }[]>();
  for (const room of activeRooms) {
    const matches = roomsByPath.get(room.path) ?? [];
    matches.push(room);
    roomsByPath.set(room.path, matches);
  }
  return runtimes.map((runtime) => {
    const canonicalPath = normalizeNpcRuntimeRoomPath(runtime.roomPath);
    const rooms = canonicalPath ? roomsByPath.get(canonicalPath) : undefined;
    return {
      ...runtime,
      room: rooms?.length === 1 ? rooms[0]! : null,
    };
  });
}

/**
 * "clear" means observed empty. "unprovable" is never downgraded to "clear":
 * an unanswered question about who is in the chair is not an empty chair.
 */
type SeatVacateOutcome = "clear" | "occupied" | "unprovable";

interface SeatVacateOptions {
  livePresence: NpcRuntimePresence | undefined;
  gameUserUuid: string;
  wait: (milliseconds: number) => Promise<void>;
  pollIntervalMs: number;
  pollAttempts: number;
}

/**
 * Ask the room, not the supervisor, whether the NPC's chair is empty.
 *
 * The supervisor's `state` column cannot answer this. Once a take claims the
 * fence, that supervisor's terminal report is refused and it deliberately writes
 * nothing — see safePersistStatus — so a session can close correctly and leave
 * `running` behind forever. Presence is observed truth about the same identity,
 * and it is the same question a release has to ask, so both go through here.
 */
async function confirmSeatVacated(options: SeatVacateOptions): Promise<SeatVacateOutcome> {
  const { livePresence, gameUserUuid, wait, pollIntervalMs, pollAttempts } = options;
  // No operator socket means no observation. Reporting "clear" here would be
  // inventing evidence for the one claim that must never be invented.
  if (!livePresence) return "unprovable";
  let sawOccupied = false;
  for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
    let presence;
    try {
      presence = await livePresence.presenceFor(gameUserUuid);
    } catch {
      return "unprovable";
    }
    if (presence.status === "not-observed") return "clear";
    if (presence.status === "warming" || presence.status === "unavailable") {
      return sawOccupied ? "occupied" : "unprovable";
    }
    sawOccupied = true;
    for (const room of presence.rooms) {
      try {
        await livePresence.kick(gameUserUuid, room.roomUrl, NPC_POSSESSION_KICK_MESSAGE);
      } catch {
        // One unreachable room must not abandon the others; the next poll is
        // what decides the outcome either way.
      }
    }
    if (attempt + 1 < pollAttempts) await wait(pollIntervalMs);
  }
  return "occupied";
}

const NPC_RETIRE_ACTION = "npc.runtime.retire";
const NPC_RETIRE_REASON = "Retire a managed NPC";

/**
 * Which tables still point at this player, discovered from the catalogue rather
 * than a hand-written list. Enumerating the referencing tables in code would go
 * stale the first time someone adds a foreign key, and a retirement that says
 * "nothing references this" while something does is exactly the wrong error to
 * make. Postgres already knows the answer.
 */
async function retainedReferences(db: DbLike, playerId: string): Promise<NpcRetentionReference[]> {
  // conkey and confkey are positional, so they must be unnested together: the
  // npc_runtimes -> players key is composite, and taking every local column
  // would count against player_is_npc as though it held a player id.
  const { rows } = (await db.execute(sql`
    SELECT c.conrelid::regclass::text AS table_name, a.attname::text AS column_name
      FROM pg_constraint c
      JOIN LATERAL unnest(c.conkey, c.confkey) AS k(attnum, fattnum) ON true
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
      JOIN pg_attribute fa ON fa.attrelid = c.confrelid AND fa.attnum = k.fattnum
     WHERE c.contype = 'f'
       AND c.confrelid = 'players'::regclass
       AND c.confdeltype = 'r'
       AND fa.attname = 'id'
     ORDER BY table_name, column_name
  `)) as unknown as { rows: { table_name: string; column_name: string }[] };
  const found: NpcRetentionReference[] = [];
  for (const { table_name: table, column_name: column } of rows) {
    // Identifiers come from pg_catalog, not from user input, and are quoted on
    // the way back out regardless.
    const counted = (await db.execute(
      sql.raw(
        `SELECT count(*)::int AS count FROM ${table} WHERE "${column.replaceAll('"', '""')}" = '${playerId.replaceAll("'", "''")}'`,
      ),
    )) as unknown as { rows: { count: number }[] };
    const count = counted.rows[0]?.count ?? 0;
    if (count > 0) found.push({ table, column, count });
  }
  return found;
}

function absoluteScheduleWindow(
  value: unknown,
): { startsAt: string; endsAt: string; startsMs: number; endsMs: number } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const window = value as Record<string, unknown>;
  if (Object.hasOwn(window, "kind")) return null;
  if (typeof window.startsAt !== "string" || typeof window.endsAt !== "string") return null;
  if (!ISO_TIMESTAMP.test(window.startsAt) || !ISO_TIMESTAMP.test(window.endsAt)) return null;
  const startsMs = Date.parse(window.startsAt);
  const endsMs = Date.parse(window.endsAt);
  if (!Number.isFinite(startsMs) || !Number.isFinite(endsMs) || startsMs >= endsMs) return null;
  return { startsAt: window.startsAt, endsAt: window.endsAt, startsMs, endsMs };
}

export function createNpcRuntimeAdminService(
  db: Db,
  authentik?: NpcRuntimeIdentityAdmin,
  dependencies: NpcRuntimeAdminServiceDependencies = {},
): NpcRuntimeAdminService {
  const now = dependencies.now ?? (() => new Date());
  const livePresence = dependencies.livePresence;
  const wait =
    dependencies.wait ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, milliseconds).unref?.();
      }));
  const vacatePollIntervalMs = dependencies.vacatePollIntervalMs ?? 250;
  const vacatePollAttempts = dependencies.vacatePollAttempts ?? 4;
  const vacateSeat = (gameUserUuid: string): Promise<SeatVacateOutcome> =>
    confirmSeatVacated({
      ...(livePresence ? { livePresence } : { livePresence: undefined }),
      gameUserUuid,
      wait,
      pollIntervalMs: vacatePollIntervalMs,
      pollAttempts: vacatePollAttempts,
    });
  const readReadiness = createNpcReadinessReader({
    loadDb: () => loadNpcReadinessDb(db),
    ...(authentik ? { authentik } : {}),
    ...(livePresence ? { presence: livePresence } : {}),
    supervisorLiveness: () => npcSupervisorLiveness.status(),
  });
  return {
    identityCreationAvailable: Boolean(authentik),
    readReadiness,
    listRuntimes: async () => {
      const rows = await db
        .select({
          authentikSub: schema.players.authentikSub,
          key: schema.npcRuntimes.key,
          displayName: schema.npcRuntimes.displayName,
          characterId: schema.npcRuntimes.characterId,
          roomPath: schema.npcRuntimes.roomPath,
          scenarioKey: schema.npcRuntimes.scenarioKey,
          scheduleWindow: schema.npcRuntimes.scheduleWindow,
          summonStartsAt: schema.npcRuntimes.summonStartsAt,
          summonEndsAt: schema.npcRuntimes.summonEndsAt,
          summonRestoresEnabled: schema.npcRuntimes.summonRestoresEnabled,
          hasAppearance: sql<boolean>`EXISTS (SELECT 1 FROM character_appearance
            WHERE character_appearance.character_id = ${schema.npcRuntimes.characterId})`,
          stationX: schema.npcRuntimes.stationX,
          stationY: schema.npcRuntimes.stationY,
          stationFacing: schema.npcRuntimes.stationFacing,
          summonedByPlayerId: schema.npcRuntimes.summonedByPlayerId,
          // The one join belongs to the NPC's own player, because the identity
          // columns are mandatory and the session check cannot proceed without
          // them. Both actor names are optional lookups, and a runtime can be
          // summoned by one person and possessed by another.
          summonedByDisplayName: sql<string | null>`(
            SELECT summon_actor.display_name
            FROM players summon_actor
            WHERE summon_actor.id = ${schema.npcRuntimes.summonedByPlayerId}
          )`,
          possessedByPlayerId: schema.npcRuntimes.possessedByPlayerId,
          possessedByDisplayName: sql<string | null>`(
            SELECT possession_actor.display_name
            FROM players possession_actor
            WHERE possession_actor.id = ${schema.npcRuntimes.possessedByPlayerId}
          )`,
          possessionStartedAt: schema.npcRuntimes.possessionStartedAt,
          possessionExpiresAt: schema.npcRuntimes.possessionExpiresAt,
          possessionReason: schema.npcRuntimes.possessionReason,
          supervisorSessionUuid: schema.npcRuntimes.supervisorSessionUuid,
          requireAudience: schema.npcRuntimes.requireAudience,
          speechGapSeconds: schema.npcRuntimes.speechGapSeconds,
          startOffsetSeconds: schema.npcRuntimes.startOffsetSeconds,
          enabled: schema.npcRuntimes.enabled,
          state: schema.npcRuntimes.state,
          lastHeartbeatAt: schema.npcRuntimes.lastHeartbeatAt,
          lastError: schema.npcRuntimes.lastError,
          restartCount: schema.npcRuntimes.restartCount,
          updatedAt: schema.npcRuntimes.updatedAt,
        })
        .from(schema.npcRuntimes)
        .innerJoin(schema.players, eq(schema.players.id, schema.npcRuntimes.playerId))
        .orderBy(asc(schema.npcRuntimes.displayName), asc(schema.npcRuntimes.key));

      const unavailable = (): NpcRuntimeSummary[] =>
        rows.map(({ authentikSub: _sub, supervisorSessionUuid: _session, ...runtime }) => ({
          ...runtime,
          identitySessionState: "unavailable" as const,
        }));
      if (!authentik) return unavailable();

      let users: AuthentikUser[];
      let allSessions: AuthentikSession[];
      try {
        [users, allSessions] = await Promise.all([
          authentik.listUsers(),
          authentik.listAllSessions(),
        ]);
      } catch {
        return unavailable();
      }
      const sessionsByUserPk = new Map<number, AuthentikSession[]>();
      for (const session of allSessions) {
        const existing = sessionsByUserPk.get(session.userPk) ?? [];
        existing.push(session);
        sessionsByUserPk.set(session.userPk, existing);
      }
      const observedAt = now();
      return rows.map(({ authentikSub, supervisorSessionUuid, ...runtime }) => {
        const identity = exactAuthentikUserForSubject(users, authentikSub);
        if (!identity || !isExactManagedNpcIdentity(identity, runtime.key)) {
          return { ...runtime, identitySessionState: "unavailable" as const };
        }
        let sessions: AuthentikSession[];
        try {
          sessions = activeIdentitySessions(sessionsByUserPk.get(identity.pk) ?? [], observedAt);
        } catch {
          return { ...runtime, identitySessionState: "unavailable" as const };
        }
        if (sessions.length === 0) return { ...runtime, identitySessionState: "none" as const };
        if (runtime.possessedByPlayerId) {
          return { ...runtime, identitySessionState: "leased" as const };
        }
        // Exactly one session that the supervisor either named outright or that
        // its own live state accounts for. More than one, or one nobody claims,
        // is real drift and must not be dressed up as the bot.
        const single = sessions.length === 1 ? sessions[0]! : null;
        const supervised =
          single !== null &&
          (single.uuid === supervisorSessionUuid ||
            runtime.state === "starting" ||
            runtime.state === "running");
        return {
          ...runtime,
          identitySessionState: supervised ? ("supervised" as const) : ("unleased" as const),
        };
      });
    },
    createNpc: async (input, actorPlayerId) => {
      const displayName = input.displayName.trim();
      const key = npcRuntimeKeyForDisplayName(displayName);
      if (
        !key ||
        !displayName ||
        displayName.length > NPC_RUNTIME_DISPLAY_NAME_MAX_LENGTH ||
        displayName !== input.displayName
      ) {
        return { kind: "invalid-display-name" };
      }
      if (!authentik) return { kind: "identity-unavailable" };

      // The seed must exist before Authentik can mutate: generation failure is
      // then a local refusal, not a new identity-compensation path.
      const characterId = randomUUID();
      let generatedAppearance: ReturnType<typeof materializeGeneratedAppearance>;
      try {
        generatedAppearance = materializeGeneratedAppearance({
          seed: characterId,
          policy: "npc",
          ...input.look,
          registryRows: await loadAvatarRegistryRecords(db),
          // The managed account is deliberately nonstaff even though a GM creates it.
          authority: "public",
          onOmittedSlot: (slot) => {
            const event = { characterId, policy: "npc" as const, slot };
            if (dependencies.onAppearanceGenerationOmission) {
              dependencies.onAppearanceGenerationOmission(event);
            } else {
              console.warn("Generated NPC appearance omitted an empty slot.", event);
            }
          },
        });
      } catch {
        return { kind: "create-failed" };
      }

      const start = await beginNpcIdentityCreate(db, authentik, actorPlayerId, key, displayName);
      if (start.kind === "result") return start.result;
      const { intent } = start;
      let createdIdentity: AuthentikUser | undefined;
      let terminalResult: NpcRuntimeCreateResult | undefined;
      try {
        const result: NpcRuntimeCreateResult = await db.transaction(async (tx) => {
          await lockNpcCreation(tx);
          await tx.execute(sql`SELECT id FROM players WHERE id = ${actorPlayerId} FOR UPDATE`);
          const actor = await tx.query.players.findFirst({
            columns: { isGm: true },
            where: eq(schema.players.id, actorPlayerId),
          });
          if (!actor?.isGm) {
            await appendNpcIdentityCreateAudit(tx, intent, "failed", intent.pendingTarget, {
              errorCode: "gm-required",
            });
            terminalResult = { kind: "gm-required" };
            return terminalResult;
          }
          const duplicate = await duplicateKind(tx, key, displayName);
          if (duplicate) {
            await appendNpcIdentityCreateAudit(tx, intent, "failed", intent.pendingTarget, {
              errorCode: duplicate.kind,
            });
            terminalResult = duplicate;
            return duplicate;
          }

          let currentUsers: AuthentikUser[];
          try {
            currentUsers = await authentik.listUsers();
          } catch (error) {
            const result = resultForFailure(error);
            await appendNpcIdentityCreateAudit(tx, intent, "failed", intent.pendingTarget, {
              errorCode: result.kind,
            });
            terminalResult = result;
            return result;
          }
          if (
            currentUsers.some(
              (user) => user.username.toLowerCase() === intent.username.toLowerCase(),
            )
          ) {
            await appendNpcIdentityCreateAudit(tx, intent, "failed", intent.pendingTarget, {
              errorCode: "identity-conflict",
            });
            terminalResult = { kind: "identity-conflict" };
            return terminalResult;
          }
          try {
            createdIdentity = await authentik.createNpcIdentity({
              username: intent.username,
            });
          } catch (error) {
            // Only a rejecting, non-timeout 4xx proves Authentik did not
            // mutate. A timeout, 408, 5xx, or malformed success response is
            // commit-ambiguous and never grants authority to delete a user
            // discovered later merely because its username matches.
            const result: NpcRuntimeCreateResult = isConfirmedCreateRejection(error)
              ? resultForFailure(error)
              : { kind: "rollback-unconfirmed" };
            await appendNpcIdentityCreateAudit(tx, intent, "failed", intent.pendingTarget, {
              ...(result.kind === "rollback-unconfirmed"
                ? { appliedSteps: ["authentik-mutation-outcome-unconfirmed"] }
                : { errorCode: result.kind }),
            });
            terminalResult = result;
            return result;
          }

          await lockAuthentikIdentityKeys(tx, [{ authentikSub: createdIdentity.uid }]);
          const existingPlayer = await tx.query.players.findFirst({
            columns: { id: true },
            where: eq(schema.players.authentikSub, createdIdentity.uid),
          });
          if (existingPlayer) {
            throw new NpcRuntimeIdentityCollisionError(
              "The new Authentik UID is already bound to a platform player.",
            );
          }
          const player = await findOrCreatePlayerByIdentifier(tx, createdIdentity.uid);
          const [npcPlayer] = await tx
            .update(schema.players)
            .set({ displayName, isNpc: true, updatedAt: new Date() })
            .where(eq(schema.players.id, player.id))
            .returning({ id: schema.players.id });
          if (!npcPlayer) throw new Error("NPC player update returned no row.");

          const [character] = await tx
            .insert(schema.characters)
            .values({ id: characterId, playerId: npcPlayer.id, name: displayName })
            .returning({ id: schema.characters.id });
          if (!character || character.id !== characterId) {
            throw new Error("NPC character insert returned the wrong row.");
          }

          // Room access resolves the entering character through the player's
          // SELECTION, and refuses entry without one. A human makes that choice
          // by signing in and picking; nobody ever signs in as an NPC, so
          // without this the runtime could never enter the world at all. An NPC
          // has exactly one character, created here, so there is nothing to
          // choose between.
          await tx
            .insert(schema.playerCharacterSelections)
            .values({ playerId: npcPlayer.id, characterId: character.id });

          // Appearance is the second room-access door requirement. The values
          // were generated before Authentik mutation, then creator-validated;
          // commit them with the character and selection or not at all.
          await tx
            .insert(schema.characterAppearance)
            .values({ characterId: character.id, ...generatedAppearance });

          const [runtime] = await tx
            .insert(schema.npcRuntimes)
            .values({
              key,
              displayName,
              playerId: npcPlayer.id,
              characterId: character.id,
              // Canonical game join form; bare maps/*.wam passes validation but
              // the launcher cannot join it.
              roomPath: `/~/${normalizeNpcRuntimeRoomPath(input.roomPath)!}`,
              scenarioKey: input.scenarioKey,
              scheduleWindow: input.scheduleWindow,
              requireAudience: input.requireAudience,
              speechGapSeconds: input.speechGapSeconds,
              startOffsetSeconds: input.startOffsetSeconds,
              enabled: false,
            })
            .returning({ key: schema.npcRuntimes.key });
          if (!runtime) throw new Error("NPC runtime insert returned no row.");
          await appendNpcIdentityCreateAudit(tx, intent, "succeeded", createdIdentity.uid, {
            userPk: createdIdentity.pk,
            authentikSub: createdIdentity.uid,
            username: createdIdentity.username,
            displayName,
            playerId: npcPlayer.id,
            characterId: character.id,
            runtimeKey: runtime.key,
            scheduleWindow: input.scheduleWindow,
            requireAudience: input.requireAudience,
            speechGapSeconds: input.speechGapSeconds,
            startOffsetSeconds: input.startOffsetSeconds,
            enabled: false,
          });
          return { kind: "created", key: runtime.key, characterId: character.id };
        });
        if (result.kind === "created") readReadiness.invalidateIdentity();
        return result;
      } catch (error) {
        if (!createdIdentity) return terminalResult ?? { kind: "rollback-unconfirmed" };
        if (error instanceof NpcRuntimeIdentityCollisionError) {
          return (await cleanUpCollidingNpcIdentity(db, authentik, intent, createdIdentity))
            ? { kind: "identity-conflict" }
            : { kind: "rollback-unconfirmed" };
        }
        const reconciliation = await reconcileNpcCommit(db, key, createdIdentity, {
          ...input,
          displayName,
        });
        if (reconciliation.kind === "committed") {
          readReadiness.invalidateIdentity();
          return {
            kind: "created",
            key,
            characterId: reconciliation.npc.characterId,
          };
        }
        if (reconciliation.kind === "uncertain") return { kind: "rollback-unconfirmed" };

        const reservation = await reserveRolledBackIdentityDeletion(
          db,
          actorPlayerId,
          key,
          createdIdentity,
          { ...input, displayName },
        );
        if (reservation.kind === "committed") {
          readReadiness.invalidateIdentity();
          return {
            kind: "created",
            key,
            characterId: reservation.npc.characterId,
          };
        }
        if (reservation.kind === "uncertain") return { kind: "rollback-unconfirmed" };

        if (!(await confirmIdentityDeleted(authentik, createdIdentity))) {
          await recordIdentityDeletionOutcome(
            db,
            actorPlayerId,
            createdIdentity,
            reservation.reservation,
            intent,
            "failed",
          );
          return { kind: "rollback-unconfirmed" };
        }
        if (
          !(await recordIdentityDeletionOutcome(
            db,
            actorPlayerId,
            createdIdentity,
            reservation.reservation,
            intent,
            "succeeded",
          ))
        ) {
          return { kind: "rollback-unconfirmed" };
        }
        return resultForFailure(error);
      }
    },
    listSummonCandidates: () => listNpcSummonCandidates(db),
    resolveSummonTarget: (key) => resolveNpcSummonTarget(db, key),
    summonNpc: async (input) => {
      if (
        !Number.isSafeInteger(input.durationMinutes) ||
        input.durationMinutes < 1 ||
        input.durationMinutes > 1_440 ||
        !Number.isInteger(input.stationX) ||
        !Number.isInteger(input.stationY) ||
        input.stationX < 0 ||
        input.stationY < 0 ||
        !(["north", "south", "east", "west"] as const).includes(input.stationFacing)
      ) {
        return "invalid";
      }
      return db.transaction(async (tx) => {
        // Lock and re-authorize the actor in the same transaction as the
        // consequential runtime mutation. A manager-session role check alone
        // must not survive a concurrent staff demotion.
        await tx.execute(sql`SELECT id FROM players WHERE id = ${input.actorPlayerId} FOR UPDATE`);
        await tx.execute(sql`SELECT key FROM npc_runtimes WHERE key = ${input.key} FOR UPDATE`);
        const [runtime] = await tx
          .select({
            roomPath: schema.npcRuntimes.roomPath,
            summonStartsAt: schema.npcRuntimes.summonStartsAt,
            summonEndsAt: schema.npcRuntimes.summonEndsAt,
            summonedByPlayerId: schema.npcRuntimes.summonedByPlayerId,
            summonRestoresEnabled: schema.npcRuntimes.summonRestoresEnabled,
            enabled: schema.npcRuntimes.enabled,
            possessedByPlayerId: schema.npcRuntimes.possessedByPlayerId,
          })
          .from(schema.npcRuntimes)
          .where(eq(schema.npcRuntimes.key, input.key))
          .limit(1);
        if (!runtime) return "not-found";
        // A summon is an instruction to a bot. While a director holds the stage
        // there is no bot to instruct, and moving the station under them would
        // change where they are standing.
        if (runtime.possessedByPlayerId) return "possessed";
        if (runtime.roomPath !== input.expectedRuntimeRoomPath) return "room-changed";

        const canonicalPath = normalizeNpcRuntimeRoomPath(runtime.roomPath);
        if (!canonicalPath) return "room-unavailable";
        await tx.execute(
          sql`SELECT id FROM rooms WHERE path = ${canonicalPath} AND retired_at IS NULL FOR UPDATE`,
        );
        const rooms = await tx
          .select({ id: schema.rooms.id })
          .from(schema.rooms)
          .where(and(eq(schema.rooms.path, canonicalPath), isNull(schema.rooms.retiredAt)))
          .limit(2);
        if (rooms.length !== 1) return "room-unavailable";
        if (rooms[0]!.id !== input.expectedRoomId) return "room-changed";

        const [actor] = await tx
          .select({
            id: schema.players.id,
            isGm: schema.players.isGm,
            isStaff: schema.players.isStaff,
            currentTime: sql<Date>`clock_timestamp()`,
          })
          .from(schema.players)
          .where(eq(schema.players.id, input.actorPlayerId))
          .limit(1);
        if (!actor || (!actor.isStaff && !actor.isGm)) return "actor-unavailable";
        // Raw SQL fragments bypass drizzle's column mapping, so the driver
        // hands clock_timestamp() back as a string here — an instanceof-only
        // guard refused every prod summon as "clock-unavailable".
        const currentTime = coerceDbTimestamp(actor.currentTime);
        if (currentTime === null) return "clock-unavailable";
        const startsMs = currentTime.valueOf();
        const startsAt = currentTime.toISOString();
        const endsAt = new Date(startsMs + input.durationMinutes * 60_000).toISOString();
        // Replacing someone else's live posting needs their authority or a GM's.
        const currentStartsMs = runtime.summonStartsAt?.valueOf() ?? Number.NaN;
        const currentEndsMs = runtime.summonEndsAt?.valueOf() ?? Number.NaN;
        if (
          Number.isFinite(currentStartsMs) &&
          Number.isFinite(currentEndsMs) &&
          currentStartsMs <= startsMs &&
          startsMs < currentEndsMs &&
          runtime.summonedByPlayerId !== input.actorPlayerId &&
          !actor.isGm
        ) {
          return "forbidden";
        }

        const updated = await tx
          .update(schema.npcRuntimes)
          .set({
            // The summon's OWN window. It used to be written into
            // scheduleWindow, which destroyed whatever schedule the runtime had
            // and could never be undone. Nothing here touches the schedule.
            summonStartsAt: new Date(startsMs),
            summonEndsAt: new Date(startsMs + input.durationMinutes * 60_000),
            // "When this posting ends, go back off duty" — recorded exactly
            // when the summon is what put the NPC on duty. A still-pending
            // restore intent survives replacement and re-summoning: the NPC's
            // current enabled=true is the SUMMON's doing, not a fact about
            // what the NPC was before it. Only an applied restore (false) or
            // an explicit staff duty toggle resets the baseline.
            summonRestoresEnabled: runtime.summonRestoresEnabled === true || !runtime.enabled,
            stationX: input.stationX,
            stationY: input.stationY,
            stationFacing: input.stationFacing,
            summonedByPlayerId: input.actorPlayerId,
            enabled: true,
            // This is a deliberate new desired invocation. Clear only the
            // supervisor's prior terminal result so a failed earlier runtime
            // cannot poison the summon across a supervisor restart; the
            // session still launches exclusively through the roster poll.
            state: "stopped",
            lastError: null,
            restartCount: 0,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(schema.npcRuntimes.key, input.key),
              eq(schema.npcRuntimes.roomPath, input.expectedRuntimeRoomPath),
            ),
          )
          .returning({ key: schema.npcRuntimes.key });
        return updated.length === 1 ? "summoned" : "room-changed";
      });
    },
    dismissSummon: async (key, actorPlayerId, now) => {
      const nowMs = now.valueOf();
      if (!Number.isFinite(nowMs)) return "inactive";
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM players WHERE id = ${actorPlayerId} FOR UPDATE`);
        await tx.execute(sql`SELECT key FROM npc_runtimes WHERE key = ${key} FOR UPDATE`);
        const [runtime] = await tx
          .select({
            summonStartsAt: schema.npcRuntimes.summonStartsAt,
            summonEndsAt: schema.npcRuntimes.summonEndsAt,
            summonedByPlayerId: schema.npcRuntimes.summonedByPlayerId,
            possessedByPlayerId: schema.npcRuntimes.possessedByPlayerId,
          })
          .from(schema.npcRuntimes)
          .where(eq(schema.npcRuntimes.key, key))
          .limit(1);
        if (!runtime) return "not-found";
        if (runtime.possessedByPlayerId) return "possessed";
        if (!runtime.summonStartsAt || !runtime.summonEndsAt || !runtime.summonedByPlayerId) {
          return "inactive";
        }

        const [actor] = await tx
          .select({ isGm: schema.players.isGm, isStaff: schema.players.isStaff })
          .from(schema.players)
          .where(eq(schema.players.id, actorPlayerId))
          .limit(1);
        if (
          !actor ||
          (!actor.isStaff && !actor.isGm) ||
          (!actor.isGm && runtime.summonedByPlayerId !== actorPlayerId)
        ) {
          return "forbidden";
        }
        const startsMs = runtime.summonStartsAt.valueOf();
        const endsMs = runtime.summonEndsAt.valueOf();
        if (nowMs < startsMs || nowMs >= endsMs) return "inactive";
        // The window must stay ordered, so at the inclusive start boundary one
        // millisecond is the smallest representable dismissal — already over
        // long before the next roster poll. Shortening rather than clearing
        // keeps the record of who posted this NPC and when.
        const dismissedAt = new Date(Math.max(nowMs, startsMs + 1));
        const updated = await tx
          .update(schema.npcRuntimes)
          .set({ summonEndsAt: dismissedAt, updatedAt: sql`now()` })
          .where(
            and(
              eq(schema.npcRuntimes.key, key),
              eq(schema.npcRuntimes.summonStartsAt, runtime.summonStartsAt),
            ),
          )
          .returning({ key: schema.npcRuntimes.key });
        return updated.length === 1 ? "dismissed" : "inactive";
      });
    },
    takeStage: async (input) => {
      if (!input.actorIsNpcDirector) return { kind: "forbidden" };
      if (!authentik) return { kind: "identity-unavailable" };
      const startedAt = now();
      const startedMs = startedAt.valueOf();
      const reason = input.reason.trim();
      if (
        !Number.isFinite(startedMs) ||
        !Number.isSafeInteger(input.durationMinutes) ||
        input.durationMinutes < 1 ||
        input.durationMinutes > NPC_POSSESSION_MAX_DURATION_MINUTES ||
        !reason ||
        reason.length > NPC_POSSESSION_REASON_MAX_LENGTH
      ) {
        return { kind: "invalid" };
      }
      const expiresAt = new Date(startedMs + input.durationMinutes * 60_000);

      const [candidate] = await db
        .select({
          key: schema.npcRuntimes.key,
          playerIsNpc: schema.players.isNpc,
          authentikSub: schema.players.authentikSub,
        })
        .from(schema.npcRuntimes)
        .innerJoin(schema.players, eq(schema.players.id, schema.npcRuntimes.playerId))
        .where(eq(schema.npcRuntimes.key, input.key))
        .limit(1);
      if (!candidate) return { kind: "not-found" };
      if (!candidate.playerIsNpc) return { kind: "not-npc" };

      let identity: AuthentikUser | null;
      try {
        identity = exactAuthentikUserForSubject(
          await authentik.listUsers(),
          candidate.authentikSub,
        );
      } catch {
        return { kind: "identity-unavailable" };
      }
      if (!identity) return { kind: "identity-unavailable" };
      if (identity.managedNpcMarker !== "present") return { kind: "npc-marker-missing" };
      if (!isExactManagedNpcIdentity(identity, candidate.key)) return { kind: "not-npc" };
      const targetIdentity = identity;

      const claim = await db.transaction(async (tx) => {
        // Re-authorize the actor and re-check the NPC classification while the
        // row is locked. A manager-session role check must not survive a
        // concurrent demotion, and Authentik's own refusal is only ever the
        // second line of defence.
        await tx.execute(sql`SELECT id FROM players WHERE id = ${input.actorPlayerId} FOR UPDATE`);
        await tx.execute(sql`SELECT key FROM npc_runtimes WHERE key = ${input.key} FOR UPDATE`);
        const [runtime] = await tx
          .select({
            key: schema.npcRuntimes.key,
            displayName: schema.npcRuntimes.displayName,
            playerId: schema.npcRuntimes.playerId,
            playerIsNpc: schema.players.isNpc,
            authentikSub: schema.players.authentikSub,
            gameUserUuid: schema.players.gameUserUuid,
            possessedByPlayerId: schema.npcRuntimes.possessedByPlayerId,
            possessionExpiresAt: schema.npcRuntimes.possessionExpiresAt,
            leaseCurrent: sql<boolean>`${schema.npcRuntimes.possessionExpiresAt} > clock_timestamp()`,
            state: schema.npcRuntimes.state,
          })
          .from(schema.npcRuntimes)
          .innerJoin(schema.players, eq(schema.players.id, schema.npcRuntimes.playerId))
          .where(eq(schema.npcRuntimes.key, input.key))
          .limit(1);
        if (!runtime) return { kind: "not-found" } as const;
        if (!runtime.playerIsNpc) return { kind: "not-npc" } as const;
        if (runtime.authentikSub !== targetIdentity.uid) {
          return { kind: "identity-unavailable" } as const;
        }

        const [actor] = await tx
          .select({ isGm: schema.players.isGm, isStaff: schema.players.isStaff })
          .from(schema.players)
          .where(eq(schema.players.id, input.actorPlayerId))
          .limit(1);
        // The demotion re-check must match the gate it defends: taking a stage is
        // a GM act (the route passes actorIsNpcDirector = isGm), so staff-without-
        // GM surviving here would let a mid-request demotion through.
        if (!actor?.isGm) return { kind: "forbidden" } as const;

        // Someone else's live lease is the only refusal. Re-taking your own is
        // the retry path that promotes a pending vacate to ready, and an expired
        // lease is the recovery path for a director who never released — both
        // still have to prove the chair is empty below.
        const displacedHolder = runtime.possessedByPlayerId;
        if (
          displacedHolder &&
          displacedHolder !== input.actorPlayerId &&
          runtime.leaseCurrent === true
        ) {
          return { kind: "already-possessed" } as const;
        }

        const updated = await tx
          .update(schema.npcRuntimes)
          .set({
            possessedByPlayerId: input.actorPlayerId,
            possessionStartedAt: startedAt,
            possessionExpiresAt: expiresAt,
            possessionReason: reason,
            // Mutually exclusive with a lease by check constraint, and true:
            // whatever session the supervisor held is about to be revoked.
            supervisorSessionUuid: null,
            // Claim the fence. This is what supersedes the running launch: its
            // next report is refused and it closes its own session. The roster's
            // `possessed` flag is what then keeps it from relaunching.
            supervisorLaunchId: randomUUID(),
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(schema.npcRuntimes.key, input.key),
              displacedHolder
                ? eq(schema.npcRuntimes.possessedByPlayerId, displacedHolder)
                : isNull(schema.npcRuntimes.possessedByPlayerId),
            ),
          )
          .returning({ key: schema.npcRuntimes.key });
        if (updated.length !== 1) return { kind: "already-possessed" } as const;

        await tx.insert(schema.playerAdminAudit).values({
          correlationId: randomUUID(),
          actorPlayerId: input.actorPlayerId,
          targetPlayerId: runtime.playerId,
          targetAuthentikSub: runtime.authentikSub,
          action: NPC_POSSESSION_START_ACTION,
          outcome: "succeeded",
          before: {
            runtimeKey: runtime.key,
            state: runtime.state,
            possessedByPlayerId: displacedHolder,
            possessionExpiresAt: runtime.possessionExpiresAt?.toISOString() ?? null,
          },
          after: {
            runtimeKey: runtime.key,
            possessedByPlayerId: input.actorPlayerId,
            possessionStartedAt: startedAt.toISOString(),
            possessionExpiresAt: expiresAt.toISOString(),
            possessionReason: reason,
            ...(displacedHolder && displacedHolder !== input.actorPlayerId
              ? { displacedExpiredHolder: displacedHolder }
              : {}),
          },
          reason,
        });
        return {
          kind: "claimed",
          key: runtime.key,
          displayName: runtime.displayName,
          gameUserUuid: runtime.gameUserUuid,
        } as const;
      });
      if (claim.kind !== "claimed") return claim;

      const lease: NpcRuntimeStageLease = {
        key: claim.key,
        displayName: claim.displayName,
        username: targetIdentity.username,
        reason,
        expiresAt,
      };
      // Revoking first stops the bot re-authenticating and evicts stale identity
      // sessions; it does not by itself empty the chair, which is why presence
      // decides the outcome.
      if (!(await revokeAndConfirmNoSessions(authentik, targetIdentity.pk))) {
        return { kind: "pending-vacate", blocker: "session-revocation-unconfirmed", ...lease };
      }
      const vacated = await vacateSeat(claim.gameUserUuid);
      if (vacated === "occupied") {
        return { kind: "pending-vacate", blocker: "seat-occupied", ...lease };
      }
      if (vacated === "unprovable") {
        return { kind: "pending-vacate", blocker: "presence-unprovable", ...lease };
      }
      return { kind: "ready", ...lease };
    },
    releaseStage: async (input) => {
      const snapshot = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM players WHERE id = ${input.actorPlayerId} FOR UPDATE`);
        await tx.execute(sql`SELECT key FROM npc_runtimes WHERE key = ${input.key} FOR UPDATE`);
        const [runtime] = await tx
          .select({
            key: schema.npcRuntimes.key,
            playerId: schema.npcRuntimes.playerId,
            playerIsNpc: schema.players.isNpc,
            authentikSub: schema.players.authentikSub,
            gameUserUuid: schema.players.gameUserUuid,
            possessedByPlayerId: schema.npcRuntimes.possessedByPlayerId,
            possessionStartedAt: schema.npcRuntimes.possessionStartedAt,
            possessionExpiresAt: schema.npcRuntimes.possessionExpiresAt,
            possessionReason: schema.npcRuntimes.possessionReason,
          })
          .from(schema.npcRuntimes)
          .innerJoin(schema.players, eq(schema.players.id, schema.npcRuntimes.playerId))
          .where(eq(schema.npcRuntimes.key, input.key))
          .limit(1);
        if (!runtime) return "not-found" as const;
        if (!runtime.playerIsNpc) return "forbidden" as const;
        const holder = runtime.possessedByPlayerId;
        const startedAt = runtime.possessionStartedAt;
        // An expired lease still releases; expiry is what makes a release
        // necessary, not what makes it impossible.
        if (!holder || !startedAt || !runtime.possessionExpiresAt || !runtime.possessionReason) {
          return "inactive" as const;
        }

        const [actor] = await tx
          .select({ isGm: schema.players.isGm, isStaff: schema.players.isStaff })
          .from(schema.players)
          .where(eq(schema.players.id, input.actorPlayerId))
          .limit(1);
        if (!actor || (!actor.isStaff && !actor.isGm)) return "forbidden" as const;
        if (!actor.isGm && holder !== input.actorPlayerId) return "forbidden" as const;
        // Operator clearance is a GM act. A holder cannot wave away the proof
        // that they themselves have left the chair.
        if (input.force && !actor.isGm) return "forbidden" as const;
        return {
          kind: "held" as const,
          key: runtime.key,
          playerId: runtime.playerId,
          authentikSub: runtime.authentikSub,
          gameUserUuid: runtime.gameUserUuid,
          holder,
          startedAt,
          expiresAt: runtime.possessionExpiresAt,
          possessionReason: runtime.possessionReason,
        };
      });
      if (typeof snapshot === "string") return snapshot;

      const forced = input.force === true;
      let identity: AuthentikUser | null = null;
      if (authentik) {
        try {
          identity = exactAuthentikUserForSubject(
            await authentik.listUsers(),
            snapshot.authentikSub,
          );
        } catch {
          identity = null;
        }
      }
      const revoked =
        identity !== null &&
        isExactManagedNpcIdentity(identity, snapshot.key) &&
        authentik !== undefined &&
        (await revokeAndConfirmNoSessions(authentik, identity.pk));
      if (!revoked && !forced) return "session-revocation-unconfirmed";

      const vacated = forced ? "clear" : await vacateSeat(snapshot.gameUserUuid);
      // Both refusals hold the lease. Handing the seat back to the bot while a
      // director may still be in it is the one outcome possession exists to
      // prevent, so an unanswered question keeps the stage where it is.
      if (vacated === "occupied") return "vacate-unconfirmed";
      if (vacated === "unprovable") return "presence-unavailable";

      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM players WHERE id = ${input.actorPlayerId} FOR UPDATE`);
        await tx.execute(sql`SELECT key FROM npc_runtimes WHERE key = ${input.key} FOR UPDATE`);
        const [actor] = await tx
          .select({ isGm: schema.players.isGm, isStaff: schema.players.isStaff })
          .from(schema.players)
          .where(eq(schema.players.id, input.actorPlayerId))
          .limit(1);
        if (!actor || (!actor.isStaff && !actor.isGm)) return "forbidden";
        if (!actor.isGm && snapshot.holder !== input.actorPlayerId) return "forbidden";
        if (forced && !actor.isGm) return "forbidden";

        const updated = await tx
          .update(schema.npcRuntimes)
          .set({
            possessedByPlayerId: null,
            possessionStartedAt: null,
            possessionExpiresAt: null,
            possessionReason: null,
            // The bot relaunches through the roster poll under a fresh
            // reservation of its own, so leave no stale fence behind.
            supervisorLaunchId: null,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(schema.npcRuntimes.key, input.key),
              eq(schema.npcRuntimes.possessedByPlayerId, snapshot.holder),
              eq(schema.npcRuntimes.possessionStartedAt, snapshot.startedAt),
            ),
          )
          .returning({ key: schema.npcRuntimes.key });
        // A different lease is on the row now, so this release described a
        // handover that already happened. Say nothing about the new one.
        if (updated.length !== 1) return "inactive";

        await tx.insert(schema.playerAdminAudit).values({
          correlationId: randomUUID(),
          actorPlayerId: input.actorPlayerId,
          targetPlayerId: snapshot.playerId,
          targetAuthentikSub: snapshot.authentikSub,
          action: NPC_POSSESSION_RELEASE_ACTION,
          outcome: "succeeded",
          before: {
            runtimeKey: snapshot.key,
            possessedByPlayerId: snapshot.holder,
            possessionStartedAt: snapshot.startedAt.toISOString(),
            possessionExpiresAt: snapshot.expiresAt.toISOString(),
            possessionReason: snapshot.possessionReason,
          },
          after: {
            runtimeKey: snapshot.key,
            possessedByPlayerId: null,
            releaseKind: forced ? "forced" : "manual",
            ...(forced
              ? {
                  appliedSteps: [
                    "seat-vacation-unproven",
                    ...(revoked ? [] : ["identity-sessions-unconfirmed"]),
                  ],
                }
              : {}),
          },
          reason: NPC_POSSESSION_RELEASE_REASON,
        });
        return forced ? "released-unproven" : "released";
      });
    },
    moveNpc: async (input) => {
      return db.transaction(async (tx) => {
        // Same lock, same ordering as creation: the display-name lookup below
        // is only an invariant if every path that writes one serializes on it,
        // and taking it before the row locks matches createNpc so the two
        // paths cannot deadlock against each other.
        await lockNpcCreation(tx);
        await tx.execute(sql`SELECT id FROM players WHERE id = ${input.actorPlayerId} FOR UPDATE`);
        await tx.execute(sql`SELECT key FROM npc_runtimes WHERE key = ${input.key} FOR UPDATE`);
        const [runtime] = await tx
          .select({
            key: schema.npcRuntimes.key,
            displayName: schema.npcRuntimes.displayName,
            playerId: schema.npcRuntimes.playerId,
            roomPath: schema.npcRuntimes.roomPath,
            scenarioKey: schema.npcRuntimes.scenarioKey,
            characterId: schema.npcRuntimes.characterId,
            state: schema.npcRuntimes.state,
            possessedByPlayerId: schema.npcRuntimes.possessedByPlayerId,
            summonEndsAt: schema.npcRuntimes.summonEndsAt,
            authentikSub: schema.players.authentikSub,
          })
          .from(schema.npcRuntimes)
          .innerJoin(schema.players, eq(schema.players.id, schema.npcRuntimes.playerId))
          .where(eq(schema.npcRuntimes.key, input.key))
          .limit(1);
        if (!runtime) return { kind: "not-found" } as const;
        const [actor] = await tx
          .select({ isGm: schema.players.isGm })
          .from(schema.players)
          .where(eq(schema.players.id, input.actorPlayerId))
          .limit(1);
        if (!actor?.isGm) return { kind: "forbidden" } as const;
        // Mirrors retirement's ordering guarantees: never move the ground out
        // from under a director, an active posting, or a live session.
        if (runtime.possessedByPlayerId) return { kind: "possessed" } as const;
        if (runtime.summonEndsAt && runtime.summonEndsAt.valueOf() > Date.now()) {
          return { kind: "summoned" } as const;
        }
        if (runtime.state !== "stopped") return { kind: "not-stopped" } as const;
        if (runtime.displayName.trim().toLowerCase() !== input.displayName.trim().toLowerCase()) {
          // The same case-insensitive uniqueness creation enforces; excluding
          // the runtime's own key so a case-only rename of itself is allowed.
          const [taken] = await tx
            .select({ key: schema.npcRuntimes.key })
            .from(schema.npcRuntimes)
            .where(
              and(
                ne(schema.npcRuntimes.key, input.key),
                sql`lower(btrim(${schema.npcRuntimes.displayName})) = lower(btrim(${input.displayName}))`,
              ),
            )
            .limit(1);
          if (taken) return { kind: "duplicate-display-name" } as const;
        }
        // Store the game join form regardless of which accepted spelling was
        // submitted: a bare "maps/x.wam" passes shape validation but is not a
        // path the NPC service can join.
        const canonicalRoomPath = `/~/${normalizeNpcRuntimeRoomPath(input.roomPath)!}`;

        // The character's name is what players meet in the world; the runtime
        // displayName is what staff read on the board. Renaming one without
        // the other would make the two surfaces disagree about who this is.
        // The key — and with it the npc-<key> identity — deliberately never
        // changes: it is the anchor every audit row and lease points at.
        await tx
          .update(schema.characters)
          .set({ name: input.displayName })
          .where(eq(schema.characters.id, runtime.characterId));
        // The THIRD naming surface: the Players console reads
        // players.display_name for NPC accounts, and creation writes all
        // three — a rename that skipped one would make the surfaces disagree
        // about who this is.
        await tx
          .update(schema.players)
          .set({ displayName: input.displayName, updatedAt: sql`now()` })
          .where(eq(schema.players.id, runtime.playerId));
        await tx
          .update(schema.npcRuntimes)
          .set({
            displayName: input.displayName,
            roomPath: canonicalRoomPath,
            scenarioKey: input.scenarioKey,
            updatedAt: sql`now()`,
          })
          .where(eq(schema.npcRuntimes.key, input.key));
        await tx.insert(schema.playerAdminAudit).values({
          actorPlayerId: input.actorPlayerId,
          targetPlayerId: null,
          targetAuthentikSub: runtime.authentikSub,
          action: "npc.runtime.move",
          outcome: "applied",
          reason: input.reason,
          before: {
            runtimeKey: runtime.key,
            displayName: runtime.displayName,
            roomPath: runtime.roomPath,
            scenarioKey: runtime.scenarioKey,
          },
          after: {
            runtimeKey: runtime.key,
            displayName: input.displayName,
            roomPath: canonicalRoomPath,
            scenarioKey: input.scenarioKey,
          },
        });
        return { kind: "moved" } as const;
      });
    },
    retireNpc: async (input) => {
      if (!authentik) return { kind: "identity-unavailable" };
      // The key, not a generic word. Typing "RETIRE" proves you meant to
      // retire something; typing the key proves you meant to retire this one.
      if (input.confirm.trim() !== input.key) return { kind: "confirm-required" };

      const start = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM players WHERE id = ${input.actorPlayerId} FOR UPDATE`);
        await tx.execute(sql`SELECT key FROM npc_runtimes WHERE key = ${input.key} FOR UPDATE`);
        const [runtime] = await tx
          .select({
            key: schema.npcRuntimes.key,
            displayName: schema.npcRuntimes.displayName,
            playerId: schema.npcRuntimes.playerId,
            characterId: schema.npcRuntimes.characterId,
            playerIsNpc: schema.players.isNpc,
            authentikSub: schema.players.authentikSub,
            gameUserUuid: schema.players.gameUserUuid,
            possessedByPlayerId: schema.npcRuntimes.possessedByPlayerId,
          })
          .from(schema.npcRuntimes)
          .innerJoin(schema.players, eq(schema.players.id, schema.npcRuntimes.playerId))
          .where(eq(schema.npcRuntimes.key, input.key))
          .limit(1);
        if (!runtime) return { kind: "not-found" } as const;
        if (!runtime.playerIsNpc) return { kind: "forbidden" } as const;

        const [actor] = await tx
          .select({ isGm: schema.players.isGm })
          .from(schema.players)
          .where(eq(schema.players.id, input.actorPlayerId))
          .limit(1);
        // GM only. Retirement is the one NPC action with no undo.
        if (!actor?.isGm) return { kind: "forbidden" } as const;
        // Never take a stage out from under a director mid-scene; make them
        // hand it back first, so nobody is speaking as an NPC being deleted.
        if (runtime.possessedByPlayerId) return { kind: "possessed" } as const;

        // Claim the fence in the same transaction as the decision. This is the
        // launch abort: the running supervisor's next report is refused and it
        // closes its own session, exactly as taking a stage does.
        await tx
          .update(schema.npcRuntimes)
          .set({ supervisorLaunchId: randomUUID(), updatedAt: sql`now()` })
          .where(eq(schema.npcRuntimes.key, input.key));
        return { kind: "claimed", ...runtime } as const;
      });
      if (start.kind !== "claimed") return start;

      let identity: AuthentikUser | null;
      try {
        identity = exactAuthentikUserForSubject(await authentik.listUsers(), start.authentikSub);
      } catch {
        return { kind: "identity-unavailable" };
      }
      if (!identity || !isExactManagedNpcIdentity(identity, start.key)) {
        return { kind: "identity-unavailable" };
      }
      if (!(await revokeAndConfirmNoSessions(authentik, identity.pk))) {
        return { kind: "identity-deletion-unconfirmed" };
      }
      // Same evidence possession uses, for the same reason: the row is about to
      // stop existing, and an avatar still standing in a room with no record
      // behind it is worse than a retirement that waits.
      const vacated = await vacateSeat(start.gameUserUuid);
      if (vacated === "occupied") return { kind: "vacate-unconfirmed" };
      if (vacated === "unprovable") return { kind: "presence-unavailable" };

      // The account goes before the rows do. Deleting local state first would
      // strand an Authentik identity that can still sign in with nothing left
      // to describe what it is.
      if (!(await confirmIdentityDeleted(authentik, identity))) {
        return { kind: "identity-deletion-unconfirmed" };
      }

      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM players WHERE id = ${input.actorPlayerId} FOR UPDATE`);
        const [actor] = await tx
          .select({ isGm: schema.players.isGm })
          .from(schema.players)
          .where(eq(schema.players.id, input.actorPlayerId))
          .limit(1);
        if (!actor?.isGm) return { kind: "forbidden" } as const;

        await tx.delete(schema.npcRuntimes).where(eq(schema.npcRuntimes.key, input.key));

        let retainedBy: NpcRetentionReference[] = [];
        let removed = false;
        try {
          // A savepoint. The character has to go before the references are
          // counted — characters.player_id is itself one of the restricting
          // keys, so counting first would always find its own character and
          // never delete anything. Rolling back restores the character, which
          // is what a tombstoned player should keep.
          await tx.transaction(async (inner) => {
            await inner
              .delete(schema.characters)
              .where(eq(schema.characters.id, start.characterId));
            const blocking = await retainedReferences(inner, start.playerId);
            if (blocking.length > 0) {
              retainedBy = blocking;
              throw new NpcRetentionError();
            }
            await inner.delete(schema.players).where(eq(schema.players.id, start.playerId));
          });
          removed = true;
        } catch (error) {
          removed = false;
          // A foreign key we did not see coming: count again with the character
          // back in place so the message names whatever actually blocked it.
          if (!(error instanceof NpcRetentionError)) {
            retainedBy = await retainedReferences(tx, start.playerId);
          }
        }
        if (!removed) {
          await tx
            .update(schema.players)
            .set({ retiredAt: sql`now()`, updatedAt: sql`now()` })
            .where(eq(schema.players.id, start.playerId));
        }

        await tx.insert(schema.playerAdminAudit).values({
          correlationId: randomUUID(),
          actorPlayerId: input.actorPlayerId,
          // Null, deliberately: this row must not become the reference that
          // keeps the player alive. Same reason NPC creation records only the
          // subject, and the reason the deleted branch can ever be reached.
          targetPlayerId: null,
          targetAuthentikSub: start.authentikSub,
          action: NPC_RETIRE_ACTION,
          outcome: "succeeded",
          before: { runtimeKey: start.key, displayName: start.displayName },
          after: {
            runtimeKey: start.key,
            authentikUserDeleted: true,
            playerRemoved: removed,
            ...(removed ? {} : { retainedBy }),
          },
          reason: NPC_RETIRE_REASON,
        });
        return removed
          ? ({ kind: "deleted", displayName: start.displayName } as const)
          : ({ kind: "retired", displayName: start.displayName, retainedBy } as const);
      });
    },
    setEnabled: async (key, enabled) => {
      const updated = await db
        .update(schema.npcRuntimes)
        .set({
          enabled,
          // A human choosing a duty state outranks the summon's bookkeeping:
          // any explicit toggle cancels a pending "go back off duty when the
          // posting ends". The CASE keeps the all-or-none group intact — the
          // flag stays non-null exactly while a summon record exists.
          summonRestoresEnabled: sql`CASE WHEN ${schema.npcRuntimes.summonStartsAt} IS NULL THEN NULL ELSE false END`,
          updatedAt: sql`now()`,
        })
        // No summon guard. Whether an NPC is posted somewhere this afternoon
        // has nothing to do with whether staff may take it off duty.
        .where(eq(schema.npcRuntimes.key, key))
        .returning({ key: schema.npcRuntimes.key });
      return updated.length > 0;
    },
    setScheduleWindow: async (key, scheduleWindow) => {
      const updated = await db
        .update(schema.npcRuntimes)
        .set({ scheduleWindow, updatedAt: sql`now()` })
        // Any runtime may be given a schedule; a summon does not overwrite it.
        .where(eq(schema.npcRuntimes.key, key))
        .returning({ key: schema.npcRuntimes.key });
      return updated.length > 0;
    },
    listActiveRooms: async () => {
      const rows = await db
        .select({ path: schema.rooms.path, name: schema.rooms.name })
        .from(schema.rooms)
        .where(isNull(schema.rooms.retiredAt))
        .orderBy(asc(schema.rooms.path));
      // Registry paths are canonical ("maps/x.wam"); runtimes store the game
      // join form. Offering the join form keeps the stored value identical to
      // what every existing runtime row and the summon resolver expect.
      return rows.map(({ path, name }) => ({ path: `/~/${path}`, name }));
    },
    clearFailure: async (key) => {
      // Durable, not revision-borne: the supervisor's revision map is
      // in-memory, so a clear that only bumped updatedAt was silently lost if
      // the supervisor restarted before observing the transition — after
      // telling the staffer it succeeded. Writing the reset here means a
      // fresh supervisor finds no persisted failure to re-adopt; the
      // updatedAt bump still triggers the immediate relaunch when it is up.
      const cleared = await db
        .update(schema.npcRuntimes)
        .set({ state: "stopped", lastError: null, restartCount: 0, updatedAt: sql`now()` })
        .where(and(eq(schema.npcRuntimes.key, key), eq(schema.npcRuntimes.state, "failed")))
        .returning({ key: schema.npcRuntimes.key });
      if (cleared.length > 0) return "cleared";
      const [existing] = await db
        .select({ key: schema.npcRuntimes.key })
        .from(schema.npcRuntimes)
        .where(eq(schema.npcRuntimes.key, key))
        .limit(1);
      return existing ? "not-failed" : "not-found";
    },
    setCadence: async (key, cadence) => {
      const updated = await db
        .update(schema.npcRuntimes)
        .set({ ...cadence, updatedAt: sql`now()` })
        // Cadence is a property of the NPC. Where it is standing this
        // afternoon has never been a reason to stop editing how it speaks;
        // that guard only existed because "summoned" occupied the lifecycle.
        .where(eq(schema.npcRuntimes.key, key))
        .returning({ key: schema.npcRuntimes.key });
      return updated.length > 0;
    },
  };
}
