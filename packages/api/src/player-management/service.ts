import { randomUUID } from "node:crypto";
import { and, eq, inArray, or, schema, sql, type Db } from "@manytowns/db";
import {
  AuthentikAdminError,
  isProtectedAuthentikUser,
  type AuthentikAdminClient,
  type AuthentikSourceConnection,
  type AuthentikUser,
} from "../authentik/admin-client.ts";
import {
  PlotClaimLifecycleError,
  type PrepareWorldPlotClaimRelease,
} from "../plot-claim-lifecycle.ts";
import {
  deleteAccount,
  EMAIL_USERS,
  isDeleted,
  type Deletion,
} from "../accounts/delete-account.ts";
import { outsideIdentity } from "../outside-identity.ts";
import type { PeopleRules } from "../game/people.ts";
import { lockAuthentikIdentityKeys } from "../identity.ts";
import { normalizeAdminReason } from "./admin-reason.ts";
import { changeStaffCharacterAppearance } from "./appearance.ts";
import {
  createPlayerBan,
  createPlayerBanInTransaction,
  liftPlayerBan,
  lockModerationPlayerRows,
  ModerationCommitUnconfirmedError,
} from "./moderation.ts";
import { buildIdentityLint, loginProvenanceFor, normalizeIdentityEmail } from "./lint.ts";
import type { PlayerLivePresence } from "./live-presence.ts";
import {
  authentikPlayerKey,
  normalizePlayerRosterQuery,
  PLAYER_NPC_CONFIRMATION,
  platformPlayerKey,
  type IdentityAvailability,
  type PlatformPlayerSummary,
  type PlayerAuditSummary,
  type PlayerBanSummary,
  type PlayerDetail,
  type PlayerManagementService,
  type PlayerMutationResult,
  type PlayerPresence,
  type PlayerReportQueueItem,
  type PlayerRosterItem,
} from "./types.ts";
import { activeSilence, liftSilence, OocRefusal, silencePlayer } from "../chat/ooc-chat.ts";
import { silenceFor } from "../chat/rp-ooc-view.ts";

type PlayerRow = typeof schema.players.$inferSelect;
type CharacterRow = typeof schema.characters.$inferSelect;
type SelectionRow = typeof schema.playerCharacterSelections.$inferSelect;
type PlatformSummaryRow = typeof schema.playerManagementPlatformSummary.$inferSelect;
type BanRow = typeof schema.playerBans.$inferSelect;
type AdminAuditRow = typeof schema.playerAdminAudit.$inferSelect;
type DbTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DbLike = Db | DbTransaction;

const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const RECENT_PRESENCE_MS = 2 * 60 * 1_000;
const IDENTITY_INVENTORY_TTL_MS = 15_000;
const FAIL_CLOSED_REAUTH_AFTER = new Date("9999-12-31T23:59:59.999Z");
const AUTHENTIK_MUTATION_OPERATIONS = new Set([
  "create user",
  "update user",
  "delete user",
  "delete source connection",
  "revoke sessions",
]);

export interface CreatePlayerManagementServiceOptions {
  db: Db;
  authentik?: AuthentikAdminClient;
  /** The game's own accounts, when it has them. */
  outsideAccount?: PeopleRules["outsideAccount"];
  lookGuide?: NonNullable<PeopleRules["characters"]>["lookGuide"];
  accountDeleted?: PeopleRules["accountDeleted"];
  platformAdminEmails?: readonly string[];
  /** People sign up with an email address here, so staff can delete an account for good. */
  emailAccounts?: boolean;
  /** Where a deletion that failed is written down. */
  warn?: (error: unknown, message: string) => void;
  livePresence?: PlayerLivePresence;
  now?: () => Date;
  /** World bans release active homes before the ban commits; room bans do not. */
  prepareWorldPlotClaims?: PrepareWorldPlotClaimRelease;
}

interface IdentitySnapshot {
  availability: IdentityAvailability;
  error: string | null;
  users: AuthentikUser[];
  connections: AuthentikSourceConnection[];
}

interface DbSnapshot {
  players: PlayerRow[];
  characters: CharacterRow[];
  selections: SelectionRow[];
  platformSummaries: PlatformSummaryRow[];
  bans: BanRow[];
}

interface AssembledSnapshot {
  items: PlayerRosterItem[];
  lint: ReturnType<typeof buildIdentityLint>;
  identity: IdentitySnapshot;
  db: DbSnapshot;
}

interface AuditTarget {
  playerId: string | null;
  authentikSub: string | null;
}

interface ExternalSuccess {
  after: unknown;
  notice: string;
  redirectKey?: string;
  auditTarget?: AuditTarget;
}

type ConfirmExternalMutation = (step: string) => void;
type RecordLockedExternalSuccess = (
  database: DbLike,
  result: ExternalSuccess,
) => Promise<ExternalSuccess>;

class PartialExternalMutationError extends Error {
  constructor(
    message: string,
    readonly steps: string[],
  ) {
    super(message);
    this.name = "PartialExternalMutationError";
  }
}

class IdentityMutationConflictError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode: 403 | 404 | 409,
    readonly title: string,
    readonly publicMessage: string,
  ) {
    super(code);
    this.name = "IdentityMutationConflictError";
  }
}

interface FreshIdentityTarget {
  actor: PlayerRow;
  user: AuthentikUser;
  platform: PlayerRow | null;
  characterCount: number;
  sourceConnections: AuthentikSourceConnection[];
  sessionCount: number;
  environmentPinnedAdmin: boolean;
}

interface PlatformSessionAuthorityMarker {
  id: string;
  authentikSub: string;
  identityActive: boolean;
  roomTokenVersion: number;
  roomTokenReauthRequired: boolean;
  roomTokenReauthAfter: Date | null;
  updatedAt: Date;
}

function sameInstant(left: Date | null, right: Date | null): boolean {
  return left?.getTime() === right?.getTime();
}

function assertPlatformSessionAuthorityMarker(
  current: PlayerRow | null,
  marker: PlatformSessionAuthorityMarker | null,
): void {
  if (marker === null) return;
  if (
    current?.id !== marker.id ||
    current.authentikSub !== marker.authentikSub ||
    current.identityActive !== marker.identityActive ||
    current.roomTokenVersion !== marker.roomTokenVersion ||
    current.roomTokenReauthRequired !== marker.roomTokenReauthRequired ||
    !sameInstant(current.roomTokenReauthAfter, marker.roomTokenReauthAfter) ||
    !sameInstant(current.updatedAt, marker.updatedAt)
  ) {
    throw new IdentityMutationConflictError(
      "platform_session_authority_changed",
      409,
      "Session authority changed",
      "The platform session authority changed after the safety hold was committed. Reconcile the identity before retrying.",
    );
  }
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function platformSummary(player: PlayerRow): PlatformPlayerSummary {
  return {
    id: player.id,
    authentikSub: player.authentikSub,
    gameUserUuid: player.gameUserUuid,
    email: player.email,
    displayName: player.displayName,
    isStaff: player.isStaff,
    isGm: player.isGm,
    outsideId: outsideIdentity()?.of(player) ?? null,
    createdAt: iso(player.createdAt),
    updatedAt: iso(player.updatedAt),
  };
}

function validEmail(value: string): string | null {
  const email = normalizeIdentityEmail(value);
  return email.length <= 254 && /^[^\s@]+@[^\s@]+$/u.test(email) ? email : null;
}

function validDisplayName(value: string): string | null {
  const name = value.trim();
  return name && name.length <= 150 && !CONTROL_CHARACTERS.test(name) ? name : null;
}

function validUsername(value: string): string | null {
  const username = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{2,79}$/u.test(username) ? username : null;
}

function errorResult(
  statusCode: Exclude<PlayerMutationResult, { ok: true }>["statusCode"],
  title: string,
  message: string,
  partial = false,
): PlayerMutationResult {
  return { ok: false, statusCode, title, message, ...(partial ? { partial: true } : {}) };
}

const NO_ACCOUNT = errorResult(404, "Player not found", "No platform player row exists.");

function safeErrorCode(error: unknown): string {
  if (error instanceof IdentityMutationConflictError) return error.code;
  if (error instanceof AuthentikAdminError) {
    return error.statusCode ? `authentik_http_${error.statusCode}` : `authentik_${error.operation}`;
  }
  if (error instanceof PartialExternalMutationError) return "partial_external_write";
  if (error instanceof Error && /^[a-z0-9_]+$/u.test(error.message)) return error.message;
  return "unexpected_error";
}

function plotClaimBanErrorResult(error: unknown): PlayerMutationResult | null {
  if (error instanceof Error && error.message === "plot_claim_lifecycle_required") {
    return errorResult(
      503,
      "Property release unavailable",
      "The world ban was not applied because the property lifecycle is unavailable. Check service configuration before retrying.",
    );
  }
  if (!(error instanceof PlotClaimLifecycleError)) return null;
  if (error.statusCode === 403 || error.statusCode === 404 || error.statusCode === 409) {
    return errorResult(
      409,
      "Property ownership changed",
      "The world ban was not applied because served property ownership changed. Refresh the player before retrying.",
    );
  }
  return errorResult(
    503,
    "Property release unavailable",
    "The world ban was not applied because properties could not be released safely. Check map-storage health before retrying.",
  );
}

function isUnconfirmedAuthentikMutation(error: unknown): error is AuthentikAdminError {
  return (
    error instanceof AuthentikAdminError &&
    (error.statusCode == null ||
      error.statusCode < 400 ||
      error.statusCode === 408 ||
      error.statusCode >= 500) &&
    AUTHENTIK_MUTATION_OPERATIONS.has(error.operation)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

const AUDIT_FIELD_LABELS = {
  userPk: "Authentik user",
  survivorUserPk: "Survivor Authentik user",
  authentikSub: "Authentik identity",
  username: "Username",
  email: "Email",
  displayName: "Display name",
  active: "Active",
  isStaff: "Staff",
  isGm: "GM",
  isNpc: "System actor",
  sessionCount: "Sessions",
  deleted: "Deleted",
  connectionPk: "Source connection",
  sourceSlug: "Source",
  identifier: "Source identifier",
  banId: "Ban",
  mirroredBanId: "Mirrored ban",
  scope: "Scope",
  roomUrl: "Room",
  expiresAt: "Expires",
  liftedAt: "Lifted",
  membership: "Matrix membership",
  presence: "Presence",
  fallbackBanId: "Fallback ban",
  state: "State",
  mxid: "Matrix identity",
  errorCode: "Error code",
  claimId: "Plot claim",
  roomPath: "Property room",
  areaId: "Plot area",
  areaName: "Plot name",
  plotType: "Plot type",
  claimedAt: "Claimed",
  releasedAt: "Released",
  furniturePolicy: "Furniture policy",
} as const;

function safeAuditText(value: unknown, maxLength = 1_000): string | null {
  if (typeof value !== "string" || CONTROL_CHARACTERS.test(value)) return null;
  const text = value.trim();
  return text && text.length <= maxLength ? text : null;
}

function safeAuditScalar(value: unknown): string | null {
  if (value === null) return "none";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (safeInteger(value)) return String(value);
  return safeAuditText(value);
}

/**
 * Converts only known, non-credential audit fields into display text. Unknown
 * keys and nested JSON are intentionally dropped so adding a secret-bearing
 * field to an internal snapshot cannot make it appear in manager HTML.
 */
function auditSnapshotSummary(action: string, value: unknown): string[] {
  if (!isRecord(value)) return [];
  const result: string[] = [];
  for (const [key, label] of Object.entries({
    ...AUDIT_FIELD_LABELS,
    ...outsideIdentity()?.auditLabels,
  })) {
    const scalar = safeAuditScalar(value[key]);
    if (scalar !== null) result.push(`${label}: ${scalar}`);
  }

  if (Array.isArray(value.sourceConnectionIds)) {
    const ids = value.sourceConnectionIds.filter(safeInteger).slice(0, 100);
    if (ids.length) result.push(`Source connections: ${ids.join(", ")}`);
  }
  if (action === "authentik.user.merge_duplicate") {
    for (const key of ["survivor", "duplicate"] as const) {
      const identity = value[key];
      if (!isRecord(identity)) continue;
      const parts = [
        safeInteger(identity.userPk) ? `user ${identity.userPk}` : null,
        safeAuditText(identity.authentikSub, 255),
        safeAuditText(identity.email, 254),
        safeAuditText(identity.displayName, 150),
      ].filter((entry): entry is string => Boolean(entry));
      if (parts.length) {
        result.push(`${key === "survivor" ? "Survivor" : "Duplicate"}: ${parts.join(" · ")}`);
      }
    }
  }
  if (Array.isArray(value.appliedSteps)) {
    const steps = value.appliedSteps
      .map((entry) => safeAuditText(entry, 120))
      .filter((entry): entry is string => Boolean(entry && /^[a-z0-9][a-z0-9-]*$/u.test(entry)))
      .slice(0, 100);
    if (steps.length) result.push(`Applied steps: ${steps.join(", ")}`);
  }
  return result;
}

function externalFailure(error: unknown): PlayerMutationResult {
  if (error instanceof IdentityMutationConflictError) {
    return errorResult(error.statusCode, error.title, error.publicMessage);
  }
  if (error instanceof PartialExternalMutationError) {
    return errorResult(502, "Change only partly applied", error.message, true);
  }
  if (error instanceof AuthentikAdminError) {
    return errorResult(502, "Authentik change failed", error.message);
  }
  return errorResult(
    502,
    "External change failed",
    "The external service did not confirm the change.",
  );
}

function publicFreshIdentity(target: FreshIdentityTarget): Record<string, unknown> {
  return {
    userPk: target.user.pk,
    authentikSub: target.user.uid,
    email: normalizeIdentityEmail(target.user.email || target.platform?.email || ""),
    displayName: target.user.name || target.platform?.displayName || target.user.username,
    active: target.user.isActive,
    sourceConnectionIds: target.sourceConnections.map((connection) => connection.pk),
  };
}

function presenceFor(
  playerId: string | null,
  summaryByPlayer: Map<string, PlatformSummaryRow>,
  now: Date,
): PlayerPresence {
  if (!playerId) return { state: "unknown", roomUrl: null, observedAt: null, source: null };
  const summary = summaryByPlayer.get(playerId);
  const roomAt = summary?.roomObservedAt?.getTime() ?? 0;
  const feedbackAt = summary?.feedbackObservedAt?.getTime() ?? 0;
  const observedAt = Math.max(roomAt, feedbackAt);
  if (!observedAt) return { state: "unknown", roomUrl: null, observedAt: null, source: null };
  const source = roomAt >= feedbackAt ? "room-access" : "feedback-heartbeat";
  return {
    state: now.getTime() - observedAt <= RECENT_PRESENCE_MS ? "recent" : "offline",
    roomUrl: summary?.roomUrl ?? null,
    observedAt: new Date(observedAt).toISOString(),
    source,
  };
}

/** Why staff could not delete an account. */
const NOT_DELETED: Record<
  Exclude<Deletion, "deleted">,
  { statusCode: 403 | 409 | 503; title: string; message: string }
> = {
  staff: {
    statusCode: 409,
    title: "Not a player's account",
    message: "Accounts of staff, NPCs and people added by hand can't be deleted here.",
  },
  banned: {
    statusCode: 409,
    title: "They are banned",
    message: "Lift the ban first, or keep the account until it ends.",
  },
  home: {
    statusCode: 409,
    title: "They have a home",
    message: "Revoke it under Properties first.",
  },
  "try-again": {
    statusCode: 503,
    title: "Nothing was deleted",
    message: "The sign-in server didn't answer, or the account just changed. Try again.",
  },
  "not-allowed": {
    statusCode: 403,
    title: "GM required",
    message: "Only a GM can delete an account.",
  },
};

export function createPlayerManagementService(
  options: CreatePlayerManagementServiceOptions,
): PlayerManagementService {
  const { db, authentik, lookGuide, outsideAccount } = options;
  const now = options.now ?? (() => new Date());
  const pinnedAdminEmails = new Set(
    (options.platformAdminEmails ?? []).map(normalizeIdentityEmail).filter(Boolean),
  );
  let identityCache: { expiresAt: number; value: IdentitySnapshot } | undefined;
  let identityLoadInFlight: Promise<IdentitySnapshot> | undefined;

  const invalidateIdentity = (): void => {
    identityCache = undefined;
  };

  const loadIdentity = async (): Promise<IdentitySnapshot> => {
    if (!authentik) {
      return { availability: "disabled", error: null, users: [], connections: [] };
    }
    const observedAt = Date.now();
    if (identityCache && identityCache.expiresAt > observedAt) return identityCache.value;
    if (identityLoadInFlight) return identityLoadInFlight;
    identityLoadInFlight = (async () => {
      let value: IdentitySnapshot;
      try {
        const [users, connections] = await Promise.all([
          authentik.listUsers(),
          authentik.listSourceConnections(),
        ]);
        value = { availability: "available", error: null, users, connections };
      } catch (error) {
        const message =
          error instanceof AuthentikAdminError
            ? error.message
            : "Authentik identity inventory is unavailable.";
        value = { availability: "error", error: message, users: [], connections: [] };
      }
      identityCache = { expiresAt: Date.now() + IDENTITY_INVENTORY_TTL_MS, value };
      return value;
    })();
    try {
      return await identityLoadInFlight;
    } finally {
      identityLoadInFlight = undefined;
    }
  };

  const loadDb = async (): Promise<DbSnapshot> => {
    const [players, characters, selections, platformSummaries, bans] = await Promise.all([
      db.query.players.findMany(),
      db.query.characters.findMany(),
      db.query.playerCharacterSelections.findMany(),
      db.select().from(schema.playerManagementPlatformSummary),
      db.query.playerBans.findMany(),
    ]);
    return {
      players,
      characters,
      selections,
      platformSummaries,
      bans,
    };
  };

  const assemble = async (): Promise<AssembledSnapshot> => {
    const [identity, dbState] = await Promise.all([loadIdentity(), loadDb()]);
    const allPlayersBySub = new Map(
      dbState.players.map((player) => [player.authentikSub, player] as const),
    );
    const isManagedNpcServiceAccount = (user: AuthentikUser): boolean => {
      if (
        user.type !== "service_account" ||
        user.isSuperuser ||
        !/^npc-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(user.username)
      ) {
        return false;
      }
      const player = allPlayersBySub.get(user.uid) ?? allPlayersBySub.get(user.uuid);
      return Boolean(player?.isNpc);
    };
    const excludedProtectedUsers = identity.users.filter(
      (user) => isProtectedAuthentikUser(user) && !isManagedNpcServiceAccount(user),
    );
    const protectedSubs = new Set(excludedProtectedUsers.flatMap((user) => [user.uid, user.uuid]));
    const protectedEmails = new Set(
      excludedProtectedUsers.map((user) => normalizeIdentityEmail(user.email)).filter(Boolean),
    );
    const users = identity.users.filter(
      (user) => !isProtectedAuthentikUser(user) || isManagedNpcServiceAccount(user),
    );
    const players = dbState.players.filter(
      (player) =>
        !protectedSubs.has(player.authentikSub) &&
        !protectedEmails.has(normalizeIdentityEmail(player.email)) &&
        !protectedEmails.has(normalizeIdentityEmail(player.authentikSub)),
    );
    const playerSummaries = players.map(platformSummary);
    const userBySub = new Map<string, AuthentikUser>();
    for (const user of users) {
      userBySub.set(user.uid, user);
      userBySub.set(user.uuid, user);
    }
    const playerBySub = new Map(players.map((player) => [player.authentikSub, player]));
    const connectionsByUser = new Map<number, AuthentikSourceConnection[]>();
    for (const connection of identity.connections) {
      const list = connectionsByUser.get(connection.userPk) ?? [];
      list.push(connection);
      connectionsByUser.set(connection.userPk, list);
    }
    const summaryByPlayer = new Map(
      dbState.platformSummaries.map((entry) => [entry.playerId, entry]),
    );
    const observedNow = now();
    const lint = buildIdentityLint(identity.users, identity.connections, playerSummaries, {
      authentikComplete: identity.availability === "available",
    });
    const lintByKey = new Map<string, typeof lint>();
    for (const entry of lint) {
      for (const key of entry.playerKeys) {
        const list = lintByKey.get(key) ?? [];
        list.push(entry);
        lintByKey.set(key, list);
      }
    }

    const items: PlayerRosterItem[] = [];
    const matchedPlayers = new Set<string>();
    for (const user of users) {
      const player = playerBySub.get(user.uid) ?? playerBySub.get(user.uuid) ?? null;
      if (player) matchedPlayers.add(player.id);
      const key = authentikPlayerKey(user.pk);
      const sourceConnections = connectionsByUser.get(user.pk) ?? [];
      items.push({
        key,
        authentik: user,
        platform: player ? platformSummary(player) : null,
        displayName:
          player?.isNpc && isProtectedAuthentikUser(user)
            ? player.displayName
            : user.name || player?.displayName || user.username,
        email: user.email || player?.email || "",
        isNpc: player?.isNpc ?? false,
        loginProvenance: loginProvenanceFor(sourceConnections),
        sourceConnections,
        characterCount: player ? (summaryByPlayer.get(player.id)?.characterCount ?? 0) : 0,
        presence: presenceFor(player?.id ?? null, summaryByPlayer, observedNow),
        createdAt: user.dateJoined,
        lint: lintByKey.get(key) ?? [],
        protectedIdentity: isProtectedAuthentikUser(user),
        activeBanCount: player ? (summaryByPlayer.get(player.id)?.activeBanCount ?? 0) : 0,
      });
    }
    for (const player of players) {
      if (matchedPlayers.has(player.id)) continue;
      const key = platformPlayerKey(player.id);
      items.push({
        key,
        authentik: null,
        platform: platformSummary(player),
        displayName: player.displayName,
        email: player.email,
        isNpc: player.isNpc,
        loginProvenance: "platform-only",
        sourceConnections: [],
        characterCount: summaryByPlayer.get(player.id)?.characterCount ?? 0,
        presence: presenceFor(player.id, summaryByPlayer, observedNow),
        createdAt: iso(player.createdAt),
        lint: lintByKey.get(key) ?? [],
        // Protected Authentik identities are excluded above whenever the
        // inventory is available. An incomplete optional inventory does not
        // turn every platform-only player into a protected identity.
        protectedIdentity: false,
        activeBanCount: summaryByPlayer.get(player.id)?.activeBanCount ?? 0,
      });
    }
    if (options.livePresence) {
      await Promise.all(
        items.map(async (item) => {
          if (!item.platform) return;
          try {
            const live = await options.livePresence!.presenceFor(item.platform.gameUserUuid);
            const room = live.rooms[0];
            if (live.status === "online" && room) {
              item.presence = {
                state: "online",
                roomUrl: room.roomUrl,
                observedAt: live.observedAt?.toISOString() ?? null,
                source: "game-live",
              };
            }
          } catch {
            // Live operator presence is an enhancement. Durable fallback presence
            // remains visible if the operator surface is unavailable.
          }
        }),
      );
    }
    items.sort(
      (left, right) =>
        left.displayName.localeCompare(right.displayName) || left.key.localeCompare(right.key),
    );
    return { items, lint, identity, db: dbState };
  };

  const detailFrom = async (
    snapshot: AssembledSnapshot,
    key: string,
  ): Promise<PlayerDetail | null> => {
    // Platform UUIDs are a durable report/audit target even when an Authentik
    // inventory refresh changes the roster's preferred `ak-*` presentation key.
    const item = snapshot.items.find(
      (candidate) =>
        candidate.key === key ||
        (candidate.platform !== null && platformPlayerKey(candidate.platform.id) === key),
    );
    if (!item) return null;
    const playerId = item.platform?.id ?? null;
    const selection = playerId
      ? snapshot.db.selections.find((entry) => entry.playerId === playerId)
      : undefined;
    const characters = playerId
      ? snapshot.db.characters
          .filter((entry) => entry.playerId === playerId)
          .map((entry) => ({
            id: entry.id,
            name: entry.name,
            status: entry.status,
            outsideId: outsideIdentity()?.ofCharacter(entry) ?? null,
            selected: selection?.characterId === entry.id,
          }))
          .sort((left, right) => left.name.localeCompare(right.name))
      : [];
    const bans: PlayerBanSummary[] = playerId
      ? snapshot.db.bans
          .filter((entry) => entry.playerId === playerId)
          .map((entry) => ({
            id: entry.id,
            scope: entry.scope,
            roomUrl: entry.roomUrl,
            reason: entry.reason,
            issuedAt: iso(entry.issuedAt),
            expiresAt: entry.expiresAt ? iso(entry.expiresAt) : null,
            liftedAt: entry.liftedAt ? iso(entry.liftedAt) : null,
            liftedReason: entry.liftedReason,
            active: !entry.liftedAt && (!entry.expiresAt || entry.expiresAt > now()),
          }))
          .sort((left, right) => right.issuedAt.localeCompare(left.issuedAt))
      : [];

    let sessions = [] as PlayerDetail["sessions"];
    let sessionsAvailability = snapshot.identity.availability;
    let sessionsError = snapshot.identity.error;
    if (item.authentik && authentik && snapshot.identity.availability === "available") {
      try {
        sessions = await authentik.listSessions(item.authentik.pk);
      } catch (error) {
        sessionsAvailability = "error";
        sessionsError =
          error instanceof AuthentikAdminError
            ? error.message
            : "Authentik sessions are unavailable.";
      }
    }
    const identitySubs = [
      item.platform?.authentikSub,
      item.authentik?.uid,
      item.authentik?.uuid,
    ].filter(
      (value, index, values): value is string => Boolean(value) && values.indexOf(value) === index,
    );
    const auditCondition = or(
      ...(playerId ? [eq(schema.playerAdminAudit.targetPlayerId, playerId)] : []),
      ...identitySubs.map((sub) => eq(schema.playerAdminAudit.targetAuthentikSub, sub)),
      ...identitySubs.map((sub) =>
        and(
          eq(schema.playerAdminAudit.action, "authentik.user.merge_duplicate"),
          sql`${schema.playerAdminAudit.before} -> 'survivor' ->> 'authentikSub' = ${sub}`,
        ),
      ),
    );
    const [directAuditRows, conductReportSubjectRows] = await Promise.all([
      auditCondition
        ? db.query.playerAdminAudit.findMany({
            where: auditCondition,
            orderBy: (row, { desc }) => [desc(row.createdAt), desc(row.id)],
            limit: 50,
          })
        : Promise.resolve([]),
      playerId
        ? db
            .select({
              count: sql<number>`count(*)::integer`,
              latestAt: sql<Date | null>`max(${schema.conductReports.createdAt})`,
            })
            .from(schema.conductReports)
            .where(eq(schema.conductReports.subjectPlayerId, playerId))
        : Promise.resolve([{ count: 0, latestAt: null }]),
    ]);
    const createCorrelationIds = [
      ...new Set(
        directAuditRows
          .filter(
            (entry) => entry.action === "authentik.user.create" && entry.outcome === "succeeded",
          )
          .map((entry) => entry.correlationId),
      ),
    ];
    const auditRows =
      auditCondition && createCorrelationIds.length > 0
        ? await db.query.playerAdminAudit.findMany({
            where: or(
              auditCondition,
              inArray(schema.playerAdminAudit.correlationId, createCorrelationIds),
            ),
            orderBy: (row, { desc }) => [desc(row.createdAt), desc(row.id)],
            limit: 50,
          })
        : directAuditRows;
    const playerById = new Map(snapshot.db.players.map((player) => [player.id, player]));
    const audit: PlayerAuditSummary[] = auditRows.map((entry) => ({
      id: entry.id.toString(),
      correlationId: entry.correlationId,
      actorPlayerId: entry.actorPlayerId,
      actorDisplayName:
        playerById.get(entry.actorPlayerId)?.displayName || `Player ${entry.actorPlayerId}`,
      action: entry.action,
      outcome: entry.outcome,
      reason: safeAuditText(entry.reason, 2_000) ?? "Audit reason unavailable",
      beforeSummary: auditSnapshotSummary(entry.action, entry.before),
      afterSummary: auditSnapshotSummary(entry.action, entry.after),
      createdAt: iso(entry.createdAt),
    }));
    const authentikEmail = normalizeIdentityEmail(item.authentik?.email ?? "");
    const platformEmail = normalizeIdentityEmail(item.platform?.email ?? "");
    const silence = playerId ? await activeSilence(db, playerId) : null;
    const conductReportSubjectSummary = conductReportSubjectRows[0];
    return {
      ...item,
      sessions,
      sessionsAvailability,
      sessionsError,
      characters,
      bans,
      audit,
      chatSilence: silence && {
        until: silence.until && iso(silence.until),
        reason: silence.reason,
      },
      conductReportSubjectCount: conductReportSubjectSummary?.count ?? 0,
      latestConductReportSubjectAt: conductReportSubjectSummary?.latestAt
        ? iso(conductReportSubjectSummary.latestAt)
        : null,
      environmentPinnedAdmin:
        pinnedAdminEmails.has(authentikEmail) || pinnedAdminEmails.has(platformEmail),
      canDeleteIdentity: Boolean(item.authentik && !item.platform && characters.length === 0),
      canDeleteAccount: Boolean(
        options.emailAccounts &&
        authentik &&
        item.platform?.email &&
        !isDeleted(item.platform) &&
        !item.platform.isStaff &&
        !item.platform.isGm &&
        !item.isNpc &&
        (!item.authentik || item.authentik.path === EMAIL_USERS),
      ),
    };
  };

  const getDetail = async (key: string): Promise<PlayerDetail | null> =>
    detailFrom(await assemble(), key);

  const requireGm = async (actorPlayerId: string): Promise<PlayerRow | null> => {
    const actor = await db.query.players.findFirst({
      where: eq(schema.players.id, actorPlayerId),
    });
    return actor?.isGm ? actor : null;
  };

  const requireModerator = async (actorPlayerId: string): Promise<PlayerRow | null> => {
    const actor = await db.query.players.findFirst({
      where: eq(schema.players.id, actorPlayerId),
    });
    return actor && (actor.isStaff || actor.isGm) ? actor : null;
  };

  const requireLockedModerator = async (
    database: DbTransaction,
    actorPlayerId: string,
    targetPlayerId: string,
  ): Promise<{ actor: PlayerRow; target: PlayerRow }> => {
    await lockModerationPlayerRows(database, [actorPlayerId, targetPlayerId]);
    const actor = await database.query.players.findFirst({
      where: eq(schema.players.id, actorPlayerId),
    });
    if (!actor || (!actor.isStaff && !actor.isGm)) {
      throw new IdentityMutationConflictError(
        "moderator_permission_required",
        403,
        "Moderator required",
        "Staff or GM authority changed before the moderation action completed.",
      );
    }
    const target = await database.query.players.findFirst({
      where: eq(schema.players.id, targetPlayerId),
    });
    if (!target) {
      throw new IdentityMutationConflictError(
        "player_not_found",
        404,
        "Player not found",
        "The moderation target no longer exists.",
      );
    }
    return { actor, target };
  };

  const appendAudit = async (
    input: {
      correlationId?: string;
      actorPlayerId: string;
      target: AuditTarget;
      action: string;
      outcome: "requested" | "succeeded" | "failed";
      before: unknown;
      after: unknown;
      reason: string;
    },
    database: DbLike = db,
  ): Promise<void> => {
    await database.insert(schema.playerAdminAudit).values({
      correlationId: input.correlationId,
      actorPlayerId: input.actorPlayerId,
      targetPlayerId: input.target.playerId,
      targetAuthentikSub: input.target.authentikSub,
      action: input.action,
      outcome: input.outcome,
      before: input.before,
      after: input.after,
      reason: input.reason,
      createdAt: now(),
    });
  };

  const successfulAuditForCorrelation = async (
    correlationId: string,
    action: string,
  ): Promise<AdminAuditRow | undefined> =>
    db.query.playerAdminAudit.findFirst({
      where: and(
        eq(schema.playerAdminAudit.correlationId, correlationId),
        eq(schema.playerAdminAudit.action, action),
        eq(schema.playerAdminAudit.outcome, "succeeded"),
      ),
      orderBy: (row, { desc }) => [desc(row.id)],
    });

  const authorityLinearizationCommitted = async (
    correlationId: string,
    action: "authentik.user.deactivate" | "authentik.sessions.revoke",
  ): Promise<boolean> =>
    Boolean(
      await db.query.playerAdminAudit.findFirst({
        where: and(
          eq(schema.playerAdminAudit.correlationId, correlationId),
          eq(schema.playerAdminAudit.action, action),
          eq(schema.playerAdminAudit.outcome, "requested"),
          sql`${schema.playerAdminAudit.after} ->> 'authorityLinearized' = 'true'`,
        ),
      }),
    );

  const firstInvalidationFailure = async (
    error: unknown,
    correlationId: string,
    action: "authentik.user.deactivate" | "authentik.sessions.revoke",
  ): Promise<never> => {
    let markerCommitted: boolean;
    try {
      markerCommitted = await authorityLinearizationCommitted(correlationId, action);
    } catch {
      throw new PartialExternalMutationError(
        "The platform session-authority commit could not be confirmed. No Authentik mutation was sent; stop and reconcile before retrying.",
        ["platform-session-authority-outcome-unconfirmed"],
      );
    }
    if (markerCommitted) {
      throw new PartialExternalMutationError(
        "Platform session authority was invalidated before the operation stopped. No Authentik mutation was sent; stop and reconcile before retrying.",
        ["platform-session-authority-invalidated"],
      );
    }
    throw error;
  };

  const runExternal = async (input: {
    actorPlayerId: string;
    target: AuditTarget;
    action: string;
    before: unknown;
    reason: string;
    operation: (
      confirmExternalMutation: ConfirmExternalMutation,
      recordLockedSuccess: RecordLockedExternalSuccess,
      correlationId: string,
    ) => Promise<ExternalSuccess>;
  }): Promise<PlayerMutationResult> => {
    const correlationId = randomUUID();
    const confirmedExternalSteps: string[] = [];
    const confirmExternalMutation: ConfirmExternalMutation = (step) => {
      if (!confirmedExternalSteps.includes(step)) confirmedExternalSteps.push(step);
    };
    let lockedTerminalAuditRecorded = false;
    const lockedSuccessState: { result: ExternalSuccess | null } = { result: null };
    const recordLockedSuccess: RecordLockedExternalSuccess = async (database, result) => {
      if (lockedTerminalAuditRecorded) {
        throw new Error("terminal_audit_already_recorded");
      }
      await appendAudit(
        {
          ...input,
          target: result.auditTarget ?? input.target,
          correlationId,
          outcome: "succeeded",
          after: result.after,
        },
        database,
      );
      lockedSuccessState.result = result;
      lockedTerminalAuditRecorded = true;
      return result;
    };
    try {
      await appendAudit({
        ...input,
        correlationId,
        outcome: "requested",
        after: null,
      });
    } catch {
      return errorResult(
        503,
        "Audit unavailable",
        "The change was not sent because its audit intent could not be recorded.",
      );
    }
    try {
      const result = await input.operation(
        confirmExternalMutation,
        recordLockedSuccess,
        correlationId,
      );
      if (input.action.startsWith("authentik.")) invalidateIdentity();
      if (!lockedTerminalAuditRecorded) {
        try {
          await appendAudit({
            ...input,
            target: result.auditTarget ?? input.target,
            correlationId,
            outcome: "succeeded",
            after: result.after,
          });
        } catch {
          return errorResult(
            503,
            "Change applied; audit incomplete",
            "The external change was confirmed, but its success audit could not be recorded. Stop and reconcile before another change.",
            true,
          );
        }
      }
      return {
        ok: true,
        notice: result.notice,
        ...(result.redirectKey ? { redirectKey: result.redirectKey } : {}),
      };
    } catch (caughtError) {
      const lockedSuccessResult = lockedSuccessState.result;
      if (lockedTerminalAuditRecorded && lockedSuccessResult) {
        try {
          const committed = await successfulAuditForCorrelation(correlationId, input.action);
          if (committed) {
            if (input.action.startsWith("authentik.")) invalidateIdentity();
            return {
              ok: true,
              notice: lockedSuccessResult.notice,
              ...(lockedSuccessResult.redirectKey
                ? { redirectKey: lockedSuccessResult.redirectKey }
                : {}),
            };
          }
          return errorResult(
            503,
            "Change outcome unconfirmed",
            "The terminal success audit was written, but its transaction commit was not yet visible during reconciliation. Stop and reconcile before retrying.",
            true,
          );
        } catch {
          return errorResult(
            503,
            "Change outcome unconfirmed",
            "The terminal success audit was written, but its transaction outcome could not be reconciled. Stop and reconcile before retrying.",
            true,
          );
        }
      }
      let error: unknown = caughtError;
      if (confirmedExternalSteps.length > 0) {
        const appliedSteps = [
          ...(caughtError instanceof PartialExternalMutationError ? caughtError.steps : []),
          ...confirmedExternalSteps,
        ];
        error = new PartialExternalMutationError(
          "The external service confirmed one or more changes, but the complete operation and its audit did not commit cleanly. Stop and reconcile before retrying.",
          [...new Set(appliedSteps)],
        );
      } else if (
        input.action.startsWith("authentik.") &&
        isUnconfirmedAuthentikMutation(caughtError)
      ) {
        error = new PartialExternalMutationError(
          "Authentik did not confirm whether the mutation applied. Stop and reconcile upstream before retrying.",
          ["authentik-mutation-outcome-unconfirmed"],
        );
      }
      if (input.action.startsWith("authentik.")) invalidateIdentity();
      try {
        await appendAudit({
          ...input,
          correlationId,
          outcome: "failed",
          after: {
            errorCode: safeErrorCode(error),
            ...(error instanceof PartialExternalMutationError ? { appliedSteps: error.steps } : {}),
          },
        });
      } catch {
        return errorResult(
          503,
          "External failure; audit incomplete",
          "The external change was not fully confirmed and its failure audit could not be recorded. Stop and reconcile.",
          true,
        );
      }
      return externalFailure(error);
    }
  };

  const authentikUserPkFromKey = (targetKey: string): number | null => {
    const match = /^ak-([1-9]\d*)$/u.exec(targetKey);
    if (!match) return null;
    const pk = Number(match[1]);
    return Number.isSafeInteger(pk) ? pk : null;
  };

  const freshIdentityTarget = async (
    database: DbLike,
    actorPlayerId: string,
    targetKey: string,
  ): Promise<FreshIdentityTarget> => {
    if (!authentik) {
      throw new IdentityMutationConflictError(
        "authentik_unconfigured",
        409,
        "Authentik unavailable",
        "Authentik administration is not configured.",
      );
    }
    const actor = await database.query.players.findFirst({
      where: eq(schema.players.id, actorPlayerId),
    });
    if (!actor?.isGm) {
      throw new IdentityMutationConflictError(
        "gm_required",
        403,
        "GM required",
        "Only a GM can change player identities.",
      );
    }
    const userPk = authentikUserPkFromKey(targetKey);
    if (userPk == null) {
      throw new IdentityMutationConflictError(
        "identity_target_missing",
        404,
        "Player not found",
        "No such Authentik identity.",
      );
    }
    let user: AuthentikUser;
    try {
      user = await authentik.getUser(userPk);
    } catch (error) {
      if (error instanceof AuthentikAdminError && error.statusCode === 404) {
        throw new IdentityMutationConflictError(
          "identity_target_missing",
          404,
          "Identity missing",
          "The Authentik identity no longer exists.",
        );
      }
      throw error;
    }
    if (isProtectedAuthentikUser(user)) {
      throw new IdentityMutationConflictError(
        "protected_identity",
        404,
        "Player not found",
        "No such player identity.",
      );
    }

    const email = normalizeIdentityEmail(user.email);
    const stablePlayers = await database.query.players.findMany({
      where: or(
        eq(schema.players.authentikSub, user.uid),
        eq(schema.players.authentikSub, user.uuid),
      ),
      limit: 2,
    });
    const emailPlayers = email
      ? await database.query.players.findMany({
          where: sql`lower(${schema.players.email}) = ${email} AND btrim(${schema.players.email}) <> ''`,
          limit: 2,
        })
      : [];
    const [sourceConnections, sessions] = await Promise.all([
      authentik.listSourceConnections({ userPk }),
      authentik.listSessions(userPk),
    ]);
    const stableById = new Map(stablePlayers.map((player) => [player.id, player]));
    if (stableById.size > 1 || emailPlayers.length > 1) {
      throw new IdentityMutationConflictError(
        "platform_identity_collision",
        409,
        "Platform identity conflict",
        "The Authentik UID and email resolve to different platform players. Reconcile them before changing the identity.",
      );
    }
    const stablePlayer = stableById.values().next().value;
    const emailPlayer = emailPlayers[0];
    if (stablePlayer && emailPlayer && stablePlayer.id !== emailPlayer.id) {
      throw new IdentityMutationConflictError(
        "platform_identity_collision",
        409,
        "Platform identity conflict",
        "The Authentik UID and email resolve to different platform players. Reconcile them before changing the identity.",
      );
    }
    // The game can create a provisional row keyed by email before the first trusted
    // forward-auth request. Adopt only that exact provisional shape here. An
    // unrelated stable player sharing an orphan Authentik user's email is a
    // duplicate-merge candidate, not this target's platform row.
    const provisionalEmailPlayer =
      !stablePlayer && emailPlayer && normalizeIdentityEmail(emailPlayer.authentikSub) === email
        ? emailPlayer
        : undefined;
    const platform = stablePlayer ?? provisionalEmailPlayer ?? null;
    const characters = platform
      ? await database.query.characters.findMany({
          where: eq(schema.characters.playerId, platform.id),
          limit: 1,
        })
      : [];
    return {
      actor,
      user,
      platform,
      characterCount: characters.length,
      sourceConnections,
      sessionCount: sessions.length,
      environmentPinnedAdmin:
        pinnedAdminEmails.has(normalizeIdentityEmail(user.email)) ||
        pinnedAdminEmails.has(normalizeIdentityEmail(platform?.email ?? "")),
    };
  };

  const gmIdentityTarget = async (
    actorPlayerId: string,
    targetKey: string,
  ): Promise<FreshIdentityTarget | PlayerMutationResult> => {
    if (!authentik) {
      return errorResult(
        503,
        "Authentik unavailable",
        "Authentik administration is not configured.",
      );
    }
    try {
      return await freshIdentityTarget(db, actorPlayerId, targetKey);
    } catch (error) {
      return externalFailure(error);
    }
  };

  const lockInputsFor = (
    target: FreshIdentityTarget,
  ): Array<{ authentikSub?: string; email?: string }> => [
    { authentikSub: target.user.uid, email: target.user.email },
    { authentikSub: target.user.uuid },
  ];

  const assertSameAuthentikUser = (
    before: FreshIdentityTarget,
    current: FreshIdentityTarget,
  ): void => {
    if (
      before.user.pk !== current.user.pk ||
      before.user.uid !== current.user.uid ||
      before.user.uuid !== current.user.uuid
    ) {
      throw new IdentityMutationConflictError(
        "identity_anchor_changed",
        409,
        "Identity changed",
        "The Authentik identity anchor changed. Reload before retrying.",
      );
    }
    const beforeRevision = JSON.stringify({
      username: before.user.username,
      name: before.user.name,
      email: before.user.email,
      isActive: before.user.isActive,
      isSuperuser: before.user.isSuperuser,
      type: before.user.type,
      path: before.user.path,
      lastUpdated: before.user.lastUpdated,
      connections: before.sourceConnections
        .map((connection) => ({
          pk: connection.pk,
          sourcePk: connection.sourcePk,
          identifier: connection.identifier,
          lastUpdated: connection.lastUpdated,
        }))
        .sort((left, right) => left.pk - right.pk),
    });
    const currentRevision = JSON.stringify({
      username: current.user.username,
      name: current.user.name,
      email: current.user.email,
      isActive: current.user.isActive,
      isSuperuser: current.user.isSuperuser,
      type: current.user.type,
      path: current.user.path,
      lastUpdated: current.user.lastUpdated,
      connections: current.sourceConnections
        .map((connection) => ({
          pk: connection.pk,
          sourcePk: connection.sourcePk,
          identifier: connection.identifier,
          lastUpdated: connection.lastUpdated,
        }))
        .sort((left, right) => left.pk - right.pk),
    });
    if (beforeRevision !== currentRevision) {
      throw new IdentityMutationConflictError(
        "identity_revision_changed",
        409,
        "Identity changed",
        "The Authentik identity changed while the form was open. Reload before retrying.",
      );
    }
  };

  const withLockedIdentityTarget = async <T>(
    before: FreshIdentityTarget,
    actorPlayerId: string,
    targetKey: string,
    additionalLocks: readonly { authentikSub?: string; email?: string }[],
    operation: (tx: DbTransaction, current: FreshIdentityTarget) => Promise<T>,
  ): Promise<T> =>
    db.transaction(async (tx) => {
      await lockAuthentikIdentityKeys(tx, [...lockInputsFor(before), ...additionalLocks]);
      // Hold the actor's authority stable until the upstream write and local
      // audit transaction finish. A concurrent GM demotion must wait rather
      // than letting a permission snapshot authorize a later remote mutation.
      await tx.execute(sql`SELECT id FROM players WHERE id = ${actorPlayerId} FOR UPDATE`);
      const current = await freshIdentityTarget(tx, actorPlayerId, targetKey);
      assertSameAuthentikUser(before, current);
      await lockAuthentikIdentityKeys(tx, lockInputsFor(current));
      return operation(tx, current);
    });

  return {
    async listPlayers(query) {
      const normalized = normalizePlayerRosterQuery(query);
      const snapshot = await assemble();
      const search = normalized.q.toLowerCase();
      const filtered = snapshot.items.filter((item) => {
        if (normalized.flagged && item.lint.length === 0) return false;
        if (normalized.isNpc !== null && item.isNpc !== normalized.isNpc) return false;
        if (!search) return true;
        return [
          item.displayName,
          item.email,
          item.authentik?.username ?? "",
          item.authentik?.uid ?? "",
          item.platform?.authentikSub ?? "",
          item.platform?.outsideId ?? "",
          ...item.sourceConnections.map((connection) => connection.identifier),
        ].some((value) => value.toLowerCase().includes(search));
      });
      const start = (normalized.page - 1) * normalized.pageSize;
      return {
        items: filtered.slice(start, start + normalized.pageSize),
        total: filtered.length,
        page: normalized.page,
        pageSize: normalized.pageSize,
        lintCount: snapshot.lint.length,
        identityAvailability: snapshot.identity.availability,
        identityError: snapshot.identity.error,
      };
    },

    async listReports() {
      // Read the append-only audit rows directly. In particular, do not derive
      // this queue from the current Authentik inventory: a source-only identity
      // can disappear while its historical moderation target remains relevant.
      const rows = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.action, "wa.player_report"),
          eq(schema.playerAdminAudit.outcome, "succeeded"),
        ),
        orderBy: (row, { desc }) => [desc(row.createdAt), desc(row.id)],
        limit: 101,
      });
      const players = await db.query.players.findMany();
      const playerById = new Map(players.map((player) => [player.id, player]));
      const items: PlayerReportQueueItem[] = rows.slice(0, 100).map((entry) => {
        const reporter = playerById.get(entry.actorPlayerId);
        const target = entry.targetPlayerId ? playerById.get(entry.targetPlayerId) : undefined;
        const roomUrl = isRecord(entry.after) ? safeAuditText(entry.after.roomUrl, 2_000) : null;
        return {
          id: entry.id.toString(),
          correlationId: entry.correlationId,
          reporterPlayerId: entry.actorPlayerId,
          reporterDisplayName: reporter?.displayName || `Player ${entry.actorPlayerId}`,
          targetPlayerId: entry.targetPlayerId,
          targetAuthentikSub: safeAuditText(entry.targetAuthentikSub, 512),
          targetDisplayName: target?.displayName ?? null,
          targetKey: target ? platformPlayerKey(target.id) : null,
          roomUrl,
          reason: safeAuditText(entry.reason, 2_000) ?? "Report reason unavailable",
          createdAt: iso(entry.createdAt),
        };
      });
      return { items, truncated: rows.length > 100 };
    },

    async listLint() {
      const snapshot = await assemble();
      return {
        findings: snapshot.lint,
        identityAvailability: snapshot.identity.availability,
        identityError: snapshot.identity.error,
      };
    },

    getPlayerDetail: getDetail,

    async createIdentity(input) {
      const username = validUsername(input.username);
      const email = validEmail(input.email);
      const displayName = validDisplayName(input.displayName);
      const reason = normalizeAdminReason(input.reason);
      if (!username || !email || !displayName || !reason || input.confirm !== "CREATE") {
        return errorResult(
          400,
          "Invalid account request",
          "Username, email, display name, reason, and CREATE confirmation are required.",
        );
      }
      const actor = await requireGm(input.playerId);
      if (!actor) return errorResult(403, "GM required", "Only a GM can create identities.");
      if (!authentik) {
        return errorResult(
          503,
          "Authentik unavailable",
          "Authentik administration is not configured.",
        );
      }
      let users: AuthentikUser[];
      try {
        users = await authentik.listUsers();
      } catch (error) {
        return externalFailure(error);
      }
      if (
        users.some(
          (user) =>
            user.username.toLowerCase() === username ||
            normalizeIdentityEmail(user.email) === email,
        ) ||
        (await db.query.players.findMany()).some(
          (player) => normalizeIdentityEmail(player.email) === email,
        )
      ) {
        return errorResult(
          409,
          "Identity already exists",
          "Reconcile the existing username or email instead of creating another identity.",
        );
      }
      return runExternal({
        actorPlayerId: actor.id,
        // The Authentik sub does not exist until the external create succeeds.
        // A non-email pending key keeps both requested/succeeded rows valid and
        // correlation-bound without weakening the audit target constraint.
        target: { playerId: null, authentikSub: `pending-user:${username}` },
        action: "authentik.user.create",
        before: null,
        reason,
        operation: (confirmExternalMutation, recordLockedSuccess) =>
          db.transaction(async (tx) => {
            await lockAuthentikIdentityKeys(tx, [
              { authentikSub: `pending-user:${username}`, email },
            ]);
            await tx.execute(sql`SELECT id FROM players WHERE id = ${input.playerId} FOR UPDATE`);
            const currentActor = await tx.query.players.findFirst({
              where: eq(schema.players.id, input.playerId),
            });
            if (!currentActor?.isGm) {
              throw new IdentityMutationConflictError(
                "gm_required",
                403,
                "GM required",
                "Only a GM can create identities.",
              );
            }
            const [currentUsers, platformCollision] = await Promise.all([
              authentik.listUsers(),
              tx.query.players.findFirst({
                where: sql`lower(${schema.players.email}) = ${email} AND btrim(${schema.players.email}) <> ''`,
              }),
            ]);
            if (
              platformCollision ||
              currentUsers.some(
                (user) =>
                  user.username.toLowerCase() === username ||
                  normalizeIdentityEmail(user.email) === email,
              )
            ) {
              throw new IdentityMutationConflictError(
                "identity_create_collision",
                409,
                "Identity already exists",
                "Reconcile the existing username or email instead of creating another identity.",
              );
            }
            const created = await authentik.createUser({ username, email, name: displayName });
            confirmExternalMutation("authentik-user-created");
            return recordLockedSuccess(tx, {
              after: {
                userPk: created.pk,
                authentikSub: created.uid,
                username: created.username,
                email: created.email,
                displayName: created.name,
                active: created.isActive,
              },
              notice:
                "Identity created without a password. Send the user through the Authentik recovery flow to set credentials.",
              redirectKey: authentikPlayerKey(created.pk),
              auditTarget: { playerId: null, authentikSub: created.uid },
            });
          }),
      });
    },

    async updatePermissions(input) {
      const reason = normalizeAdminReason(input.reason);
      const expectedUpdatedAt = new Date(input.expectedUpdatedAt);
      if (!reason || !Number.isFinite(expectedUpdatedAt.getTime())) {
        return errorResult(
          400,
          "Invalid permission change",
          "A current player revision and valid audit reason are required.",
        );
      }
      const detail = await getDetail(input.targetKey);
      if (!detail?.platform)
        return errorResult(404, "Player not found", "No platform player row exists.");
      try {
        await db.transaction(async (tx) => {
          await lockAuthentikIdentityKeys(tx, [
            {
              authentikSub: detail.platform!.authentikSub,
              email: detail.platform!.email,
            },
            ...(detail.authentik
              ? [
                  {
                    authentikSub: detail.authentik.uid,
                    email: detail.authentik.email,
                  },
                  { authentikSub: detail.authentik.uuid },
                ]
              : []),
          ]);
          await tx.execute(sql`SELECT id FROM players WHERE id = ${input.playerId} FOR UPDATE`);
          await tx.execute(
            sql`SELECT id FROM players WHERE id = ${detail.platform!.id} FOR UPDATE`,
          );
          const actor = await tx.query.players.findFirst({
            where: eq(schema.players.id, input.playerId),
          });
          const target = await tx.query.players.findFirst({
            where: eq(schema.players.id, detail.platform!.id),
          });
          if (!actor?.isGm) throw new Error("gm_required");
          if (!target) throw new Error("player_not_found");
          if (input.isNpc !== target.isNpc && input.confirm !== PLAYER_NPC_CONFIRMATION) {
            throw new Error("npc_confirmation_required");
          }
          if (target.isNpc && !input.isNpc) {
            const [boundRuntime] = await tx
              .select({ key: schema.npcRuntimes.key })
              .from(schema.npcRuntimes)
              .where(eq(schema.npcRuntimes.playerId, target.id))
              .limit(1);
            if (boundRuntime) throw new Error("npc_runtime_binding_exists");
          }
          await lockAuthentikIdentityKeys(tx, [
            { authentikSub: target.authentikSub, email: target.email },
          ]);
          const platformEmail = normalizeIdentityEmail(target.email);
          let matchedUser: AuthentikUser | undefined;
          if (authentik) {
            let users: AuthentikUser[] | null = null;
            try {
              users = await authentik.listUsers();
            } catch {
              // Authentik administration is optional. A failed protection
              // refresh must not disable platform permission authority.
            }
            if (users) {
              const stableMatches = users.filter(
                (user) => user.uid === target.authentikSub || user.uuid === target.authentikSub,
              );
              const provisionalMatches =
                stableMatches.length === 0 &&
                platformEmail &&
                normalizeIdentityEmail(target.authentikSub) === platformEmail
                  ? users.filter((user) => normalizeIdentityEmail(user.email) === platformEmail)
                  : [];
              const matchedUsers = stableMatches.length > 0 ? stableMatches : provisionalMatches;
              if (matchedUsers.length > 1) {
                throw new IdentityMutationConflictError(
                  "platform_identity_collision",
                  409,
                  "Platform identity conflict",
                  "Multiple Authentik identities match this platform player. Reconcile them before changing permissions.",
                );
              }
              matchedUser = matchedUsers[0];
            }
            if (matchedUser) {
              await lockAuthentikIdentityKeys(tx, [
                { authentikSub: matchedUser.uid, email: matchedUser.email },
                { authentikSub: matchedUser.uuid },
              ]);
              if (isProtectedAuthentikUser(matchedUser)) {
                throw new IdentityMutationConflictError(
                  "protected_identity",
                  404,
                  "Player not found",
                  "No such player identity.",
                );
              }
            }
          }
          if (
            actor.id === target.id &&
            ((!input.isStaff && target.isStaff) || (!input.isGm && target.isGm))
          ) {
            throw new Error("self_demotion_blocked");
          }
          if (
            (pinnedAdminEmails.has(platformEmail) ||
              pinnedAdminEmails.has(normalizeIdentityEmail(matchedUser?.email ?? ""))) &&
            (!input.isStaff || !input.isGm)
          ) {
            throw new Error("pinned_admin_demotion_blocked");
          }
          const updated = await tx
            .update(schema.players)
            .set({
              isStaff: input.isStaff,
              isGm: input.isGm,
              isNpc: input.isNpc,
              updatedAt: now(),
            })
            .where(
              and(
                eq(schema.players.id, target.id),
                sql`date_trunc('milliseconds', ${schema.players.updatedAt}) = ${expectedUpdatedAt}`,
              ),
            )
            .returning({ id: schema.players.id });
          if (updated.length !== 1) throw new Error("stale_player_revision");
          await tx.insert(schema.playerAdminAudit).values({
            actorPlayerId: actor.id,
            targetPlayerId: target.id,
            targetAuthentikSub: target.authentikSub,
            action: "player.permissions.update",
            outcome: "succeeded",
            before: { isStaff: target.isStaff, isGm: target.isGm, isNpc: target.isNpc },
            after: { isStaff: input.isStaff, isGm: input.isGm, isNpc: input.isNpc },
            reason,
            createdAt: now(),
          });
        });
        return { ok: true, notice: "Permissions updated." };
      } catch (error) {
        if (
          error instanceof IdentityMutationConflictError ||
          error instanceof AuthentikAdminError
        ) {
          return externalFailure(error);
        }
        if (error instanceof Error && error.message === "gm_required") {
          return errorResult(403, "GM required", "Only a GM can change permissions.");
        }
        if (error instanceof Error && error.message === "npc_confirmation_required") {
          return errorResult(
            400,
            "Confirmation required",
            `Type ${PLAYER_NPC_CONFIRMATION} to change system actor status.`,
          );
        }
        if (error instanceof Error && error.message === "npc_runtime_binding_exists") {
          return errorResult(
            409,
            "NPC runtime still registered",
            "Remove this player's NPC runtime registration before clearing system actor status.",
          );
        }
        if (error instanceof Error && error.message === "self_demotion_blocked") {
          return errorResult(403, "Self-demotion blocked", "Ask another GM to remove your access.");
        }
        if (error instanceof Error && error.message === "pinned_admin_demotion_blocked") {
          return errorResult(
            403,
            "Environment-pinned admin",
            "Remove this email from PLATFORM_ADMIN_EMAILS before demoting it.",
          );
        }
        if (error instanceof Error && error.message === "stale_player_revision") {
          return errorResult(
            409,
            "Player changed",
            "Reload this player before changing permissions; another update won the race.",
          );
        }
        return errorResult(409, "Permissions not changed", "The player changed concurrently.");
      }
    },

    async resetCharacterAppearance(input) {
      const reason = normalizeAdminReason(input.reason);
      if (!reason) return errorResult(400, "Reason required", "Enter a valid audit reason.");
      const detail = await getDetail(input.targetKey);
      if (!detail?.platform) {
        return errorResult(404, "Player not found", "No platform player row exists.");
      }
      return changeStaffCharacterAppearance(db, {
        actorPlayerId: input.playerId,
        characterId: input.characterId,
        expectedTargetPlayerId: detail.platform.id,
        reason,
        change: { kind: "reset" },
        lookGuide,
        now,
      });
    },

    async refreshAccount(input) {
      const reason = normalizeAdminReason(input.reason);
      if (!reason) return errorResult(400, "Reason required", "Enter a valid audit reason.");
      const actor = await requireGm(input.playerId);
      if (!actor) return errorResult(403, "GM required", "Only a GM can read an account again.");
      const { platform } = (await getDetail(input.targetKey)) ?? {};
      if (!platform || !outsideAccount) return NO_ACCOUNT;
      const { action, before, run } = await outsideAccount.refresh(platform);
      return runExternal({
        actorPlayerId: actor.id,
        target: { playerId: platform.id, authentikSub: platform.authentikSub },
        ...{ action, before, reason },
        operation: run,
      });
    },

    async unlinkAccount(input) {
      const { platform } = (await getDetail(input.targetKey)) ?? {};
      if (!platform || !outsideAccount) return NO_ACCOUNT;
      return outsideAccount.unlink({
        actorPlayerId: input.playerId,
        targetPlayerId: platform.id,
        reason: normalizeAdminReason(input.reason),
        confirm: input.confirm,
        now: now(),
      });
    },

    async updateIdentity(input) {
      const reason = normalizeAdminReason(input.reason);
      const email = validEmail(input.email);
      const displayName = validDisplayName(input.displayName);
      if (!reason || !email || !displayName) {
        return errorResult(
          400,
          "Invalid identity change",
          "Email, display name, and reason are required.",
        );
      }
      const target = await gmIdentityTarget(input.playerId, input.targetKey);
      if ("ok" in target) return target;
      if (target.environmentPinnedAdmin && email !== normalizeIdentityEmail(target.user.email)) {
        return errorResult(
          403,
          "Environment-pinned admin",
          "Change PLATFORM_ADMIN_EMAILS before changing this identity's email.",
        );
      }
      return runExternal({
        actorPlayerId: target.actor.id,
        target: { playerId: target.platform?.id ?? null, authentikSub: target.user.uid },
        action: "authentik.user.update",
        before: publicFreshIdentity(target),
        reason,
        operation: (confirmExternalMutation, recordLockedSuccess) =>
          withLockedIdentityTarget(
            target,
            input.playerId,
            input.targetKey,
            [{ email }],
            async (tx, current) => {
              if (
                current.environmentPinnedAdmin &&
                email !== normalizeIdentityEmail(current.user.email)
              ) {
                throw new IdentityMutationConflictError(
                  "pinned_admin_email_change_blocked",
                  403,
                  "Environment-pinned admin",
                  "Change PLATFORM_ADMIN_EMAILS before changing this identity's email.",
                );
              }
              const [users, platformCollision] = await Promise.all([
                authentik!.listUsers(),
                tx.query.players.findFirst({
                  where: and(
                    sql`lower(${schema.players.email}) = ${email}`,
                    sql`btrim(${schema.players.email}) <> ''`,
                    current.platform
                      ? sql`${schema.players.id} <> ${current.platform.id}`
                      : sql`true`,
                  ),
                }),
              ]);
              if (
                users.some(
                  (user) =>
                    user.pk !== current.user.pk && normalizeIdentityEmail(user.email) === email,
                )
              ) {
                throw new IdentityMutationConflictError(
                  "authentik_email_collision",
                  409,
                  "Email already used",
                  "Use the duplicate-merge action for this email.",
                );
              }
              if (platformCollision) {
                throw new IdentityMutationConflictError(
                  "platform_email_collision",
                  409,
                  "Platform email already used",
                  "Reconcile the existing platform row before changing Authentik.",
                );
              }

              const updated = await authentik!.patchUser(current.user.pk, {
                email,
                name: displayName,
              });
              confirmExternalMutation("authentik-user-updated");
              if (current.platform) {
                const persisted = await tx
                  .update(schema.players)
                  .set({ email, displayName, updatedAt: now() })
                  .where(
                    and(
                      eq(schema.players.id, current.platform.id),
                      eq(schema.players.authentikSub, current.platform.authentikSub),
                      eq(schema.players.email, current.platform.email),
                      eq(schema.players.displayName, current.platform.displayName),
                      sql`date_trunc('milliseconds', ${schema.players.updatedAt}) = ${current.platform.updatedAt}`,
                    ),
                  )
                  .returning({ id: schema.players.id });
                if (persisted.length !== 1) {
                  throw new PartialExternalMutationError(
                    "Authentik was updated, but the platform row changed concurrently. Reconcile the stores before retrying.",
                    ["authentik-user-updated"],
                  );
                }
              }
              return recordLockedSuccess(tx, {
                after: { userPk: updated.pk, email: updated.email, displayName: updated.name },
                notice: "Identity updated.",
              });
            },
          ),
      });
    },

    async setIdentityActive(input) {
      const reason = normalizeAdminReason(input.reason);
      if (!reason) return errorResult(400, "Reason required", "Enter a valid audit reason.");
      if (!input.active && input.confirm !== "DEACTIVATE") {
        return errorResult(400, "Confirmation required", "Enter a reason and type DEACTIVATE.");
      }
      const target = await gmIdentityTarget(input.playerId, input.targetKey);
      if ("ok" in target) return target;
      if (!input.active && target.environmentPinnedAdmin) {
        return errorResult(
          403,
          "Environment-pinned admin",
          "Change PLATFORM_ADMIN_EMAILS before deactivating this identity.",
        );
      }
      if (!input.active && target.platform?.id === target.actor.id) {
        return errorResult(
          403,
          "Self-deactivation blocked",
          "Ask another GM to deactivate your identity.",
        );
      }
      return runExternal({
        actorPlayerId: target.actor.id,
        target: { playerId: target.platform?.id ?? null, authentikSub: target.user.uid },
        action: input.active ? "authentik.user.activate" : "authentik.user.deactivate",
        before: publicFreshIdentity(target),
        reason,
        operation: async (confirmExternalMutation, recordLockedSuccess, correlationId) => {
          if (input.active) {
            return withLockedIdentityTarget(
              target,
              input.playerId,
              input.targetKey,
              [],
              async (tx, current) => {
                const updated = await authentik!.patchUser(current.user.pk, { isActive: true });
                confirmExternalMutation("authentik-user-activated");
                if (current.platform) {
                  const restoredAt = now();
                  const restored = await tx
                    .update(schema.players)
                    .set({
                      identityActive: true,
                      roomTokenVersion: sql`${schema.players.roomTokenVersion} + 1`,
                      roomTokenReauthRequired: true,
                      roomTokenReauthAfter: restoredAt,
                      updatedAt: restoredAt,
                    })
                    .where(eq(schema.players.id, current.platform.id))
                    .returning({ id: schema.players.id });
                  if (restored.length !== 1) {
                    throw new PartialExternalMutationError(
                      "Authentik was activated, but platform session authority was not restored. Stop and reconcile before retrying.",
                      ["authentik-user-activated"],
                    );
                  }
                }
                return recordLockedSuccess(tx, {
                  after: { userPk: updated.pk, active: updated.isActive },
                  notice: "Identity activated.",
                });
              },
            );
          }

          let invalidationAttempted = false;
          let invalidation: {
            appliedSteps: string[];
            platformMarker: PlatformSessionAuthorityMarker | null;
          };
          try {
            invalidation = await withLockedIdentityTarget(
              target,
              input.playerId,
              input.targetKey,
              [],
              async (tx, current) => {
                if (current.environmentPinnedAdmin) {
                  throw new IdentityMutationConflictError(
                    "pinned_admin_deactivation_blocked",
                    403,
                    "Environment-pinned admin",
                    "Change PLATFORM_ADMIN_EMAILS before deactivating this identity.",
                  );
                }
                if (current.platform?.id === current.actor.id) {
                  throw new IdentityMutationConflictError(
                    "self_deactivation_blocked",
                    403,
                    "Self-deactivation blocked",
                    "Ask another GM to deactivate your identity.",
                  );
                }
                if (target.platform && current.platform?.id !== target.platform.id) {
                  throw new IdentityMutationConflictError(
                    "platform_identity_changed",
                    409,
                    "Identity changed",
                    "The platform identity changed. Reload before retrying.",
                  );
                }
                const appliedSteps: string[] = [];
                let platformMarker: PlatformSessionAuthorityMarker | null = null;
                if (current.platform) {
                  const invalidatedAt = now();
                  const invalidated = await tx
                    .update(schema.players)
                    .set({
                      identityActive: false,
                      roomTokenVersion: sql`${schema.players.roomTokenVersion} + 1`,
                      roomTokenReauthRequired: true,
                      roomTokenReauthAfter: invalidatedAt,
                      updatedAt: invalidatedAt,
                    })
                    .where(eq(schema.players.id, current.platform.id))
                    .returning({
                      id: schema.players.id,
                      authentikSub: schema.players.authentikSub,
                      identityActive: schema.players.identityActive,
                      roomTokenVersion: schema.players.roomTokenVersion,
                      roomTokenReauthRequired: schema.players.roomTokenReauthRequired,
                      roomTokenReauthAfter: schema.players.roomTokenReauthAfter,
                      updatedAt: schema.players.updatedAt,
                    });
                  if (invalidated.length !== 1) {
                    throw new Error("platform_identity_missing_before_deactivation");
                  }
                  platformMarker = invalidated[0]!;
                  appliedSteps.push("platform-session-authority-invalidated");
                  invalidationAttempted = true;
                  await appendAudit(
                    {
                      correlationId,
                      actorPlayerId: current.actor.id,
                      target: {
                        playerId: current.platform.id,
                        authentikSub: current.user.uid,
                      },
                      action: "authentik.user.deactivate",
                      outcome: "requested",
                      before: null,
                      after: { authorityLinearized: true, appliedSteps },
                      reason,
                    },
                    tx,
                  );
                }
                return { appliedSteps, platformMarker };
              },
            );
          } catch (error) {
            if (invalidationAttempted) {
              return firstInvalidationFailure(error, correlationId, "authentik.user.deactivate");
            }
            throw error;
          }
          try {
            return await withLockedIdentityTarget(
              target,
              input.playerId,
              input.targetKey,
              [],
              async (tx, current) => {
                assertPlatformSessionAuthorityMarker(current.platform, invalidation.platformMarker);
                if (current.environmentPinnedAdmin) {
                  throw new IdentityMutationConflictError(
                    "pinned_admin_deactivation_blocked",
                    403,
                    "Environment-pinned admin",
                    "Change PLATFORM_ADMIN_EMAILS before deactivating this identity.",
                  );
                }
                if (current.platform?.id === current.actor.id) {
                  throw new IdentityMutationConflictError(
                    "self_deactivation_blocked",
                    403,
                    "Self-deactivation blocked",
                    "Ask another GM to deactivate your identity.",
                  );
                }
                if (target.platform && current.platform?.id !== target.platform.id) {
                  throw new IdentityMutationConflictError(
                    "platform_identity_changed",
                    409,
                    "Identity changed",
                    "The platform identity changed. Reload before retrying.",
                  );
                }
                const updated = await authentik!.patchUser(current.user.pk, { isActive: false });
                confirmExternalMutation("authentik-user-deactivated");
                return recordLockedSuccess(tx, {
                  after: { userPk: updated.pk, active: updated.isActive },
                  notice: "Identity deactivated.",
                });
              },
            );
          } catch (error) {
            if (invalidation.appliedSteps.length > 0) {
              throw new PartialExternalMutationError(
                "Local session authority was invalidated, but Authentik did not complete deactivation. Stop and reconcile before retrying.",
                [
                  ...invalidation.appliedSteps,
                  ...(isUnconfirmedAuthentikMutation(error)
                    ? ["authentik-mutation-outcome-unconfirmed"]
                    : []),
                ],
              );
            }
            throw error;
          }
        },
      });
    },

    async revokeSessions(input) {
      const reason = normalizeAdminReason(input.reason);
      if (!reason || input.confirm !== "REVOKE") {
        return errorResult(400, "Confirmation required", "Enter a reason and type REVOKE.");
      }
      const target = await gmIdentityTarget(input.playerId, input.targetKey);
      if ("ok" in target) return target;
      return runExternal({
        actorPlayerId: target.actor.id,
        target: { playerId: target.platform?.id ?? null, authentikSub: target.user.uid },
        action: "authentik.sessions.revoke",
        before: { ...publicFreshIdentity(target), sessionCount: target.sessionCount },
        reason,
        operation: async (confirmExternalMutation, recordLockedSuccess, correlationId) => {
          let invalidationAttempted = false;
          let invalidation: {
            appliedSteps: string[];
            platformMarker: PlatformSessionAuthorityMarker | null;
          };
          try {
            invalidation = await withLockedIdentityTarget(
              target,
              input.playerId,
              input.targetKey,
              [],
              async (tx, current) => {
                if (current.sessionCount !== target.sessionCount) {
                  throw new IdentityMutationConflictError(
                    "session_revision_changed",
                    409,
                    "Sessions changed",
                    "The Authentik session set changed while the form was open. Reload before retrying.",
                  );
                }
                if (target.platform && current.platform?.id !== target.platform.id) {
                  throw new IdentityMutationConflictError(
                    "platform_identity_changed",
                    409,
                    "Identity changed",
                    "The platform identity changed. Reload before retrying.",
                  );
                }
                const appliedSteps: string[] = [];
                let platformMarker: PlatformSessionAuthorityMarker | null = null;
                if (current.platform) {
                  const invalidatedAt = now();
                  const invalidated = await tx
                    .update(schema.players)
                    .set({
                      roomTokenVersion: sql`${schema.players.roomTokenVersion} + 1`,
                      roomTokenReauthRequired: true,
                      roomTokenReauthAfter: FAIL_CLOSED_REAUTH_AFTER,
                      updatedAt: invalidatedAt,
                    })
                    .where(eq(schema.players.id, current.platform.id))
                    .returning({
                      id: schema.players.id,
                      authentikSub: schema.players.authentikSub,
                      identityActive: schema.players.identityActive,
                      roomTokenVersion: schema.players.roomTokenVersion,
                      roomTokenReauthRequired: schema.players.roomTokenReauthRequired,
                      roomTokenReauthAfter: schema.players.roomTokenReauthAfter,
                      updatedAt: schema.players.updatedAt,
                    });
                  if (invalidated.length !== 1) {
                    throw new Error("platform_identity_missing_before_session_revoke");
                  }
                  platformMarker = invalidated[0]!;
                  appliedSteps.push("platform-session-authority-invalidated");
                  invalidationAttempted = true;
                  await appendAudit(
                    {
                      correlationId,
                      actorPlayerId: current.actor.id,
                      target: {
                        playerId: current.platform.id,
                        authentikSub: current.user.uid,
                      },
                      action: "authentik.sessions.revoke",
                      outcome: "requested",
                      before: null,
                      after: { authorityLinearized: true, appliedSteps },
                      reason,
                    },
                    tx,
                  );
                }
                return { appliedSteps, platformMarker };
              },
            );
          } catch (error) {
            if (invalidationAttempted) {
              return firstInvalidationFailure(error, correlationId, "authentik.sessions.revoke");
            }
            throw error;
          }
          try {
            return await withLockedIdentityTarget(
              target,
              input.playerId,
              input.targetKey,
              [],
              async (tx, current) => {
                assertPlatformSessionAuthorityMarker(current.platform, invalidation.platformMarker);
                if (current.sessionCount !== target.sessionCount) {
                  throw new IdentityMutationConflictError(
                    "session_revision_changed",
                    409,
                    "Sessions changed",
                    "The Authentik session set changed while the form was open. Reload before retrying.",
                  );
                }
                if (target.platform && current.platform?.id !== target.platform.id) {
                  throw new IdentityMutationConflictError(
                    "platform_identity_changed",
                    409,
                    "Identity changed",
                    "The platform identity changed. Reload before retrying.",
                  );
                }
                const deleted = await authentik!.revokeUserSessions(current.user.pk);
                confirmExternalMutation("authentik-sessions-revoked");
                const reauthAfter = now();
                if (current.platform) {
                  const [held] = await tx
                    .update(schema.players)
                    .set({
                      roomTokenReauthRequired: true,
                      roomTokenReauthAfter: reauthAfter,
                      updatedAt: reauthAfter,
                    })
                    .where(
                      and(
                        eq(schema.players.id, current.platform.id),
                        eq(schema.players.authentikSub, current.platform.authentikSub),
                      ),
                    )
                    .returning({ id: schema.players.id });
                  if (!held) {
                    throw new PartialExternalMutationError(
                      "Authentik sessions were revoked, but the local reauthentication cutoff was not finalized.",
                      ["authentik-sessions-revoked"],
                    );
                  }
                }
                return recordLockedSuccess(tx, {
                  after: {
                    userPk: current.user.pk,
                    deleted,
                    reauthAfter: reauthAfter.toISOString(),
                  },
                  notice: `${deleted} session(s) revoked.`,
                });
              },
            );
          } catch (error) {
            if (invalidation.appliedSteps.length > 0) {
              throw new PartialExternalMutationError(
                "Local session authority was invalidated, but session revocation did not finish cleanly. Stop and reconcile before retrying.",
                [
                  ...invalidation.appliedSteps,
                  ...(isUnconfirmedAuthentikMutation(error)
                    ? ["authentik-mutation-outcome-unconfirmed"]
                    : []),
                ],
              );
            }
            throw error;
          }
        },
      });
    },

    async unlinkSource(input) {
      const reason = normalizeAdminReason(input.reason);
      if (
        !reason ||
        input.confirm !== "UNLINK" ||
        !Number.isSafeInteger(input.connectionPk) ||
        input.connectionPk <= 0
      ) {
        return errorResult(
          400,
          "Confirmation required",
          "Choose a source connection, enter a reason, and type UNLINK.",
        );
      }
      const target = await gmIdentityTarget(input.playerId, input.targetKey);
      if ("ok" in target) return target;
      if (target.environmentPinnedAdmin) {
        return errorResult(
          403,
          "Environment-pinned admin",
          "Change PLATFORM_ADMIN_EMAILS before unlinking this identity's login method.",
        );
      }
      const connection = target.sourceConnections.find(
        (candidate) => candidate.pk === input.connectionPk,
      );
      if (!connection)
        return errorResult(404, "Connection not found", "That login method is not on this user.");
      return runExternal({
        actorPlayerId: target.actor.id,
        target: { playerId: target.platform?.id ?? null, authentikSub: target.user.uid },
        action: "authentik.source.unlink",
        before: {
          connectionPk: connection.pk,
          sourceSlug: connection.sourceSlug,
          identifier: connection.identifier,
        },
        reason,
        operation: (confirmExternalMutation, recordLockedSuccess) =>
          withLockedIdentityTarget(
            target,
            input.playerId,
            input.targetKey,
            [],
            async (tx, current) => {
              if (current.environmentPinnedAdmin) {
                throw new IdentityMutationConflictError(
                  "pinned_admin_source_unlink_blocked",
                  403,
                  "Environment-pinned admin",
                  "Change PLATFORM_ADMIN_EMAILS before unlinking this identity's login method.",
                );
              }
              const currentConnection = current.sourceConnections.find(
                (candidate) => candidate.pk === input.connectionPk,
              );
              if (!currentConnection) {
                throw new IdentityMutationConflictError(
                  "source_connection_missing",
                  404,
                  "Connection not found",
                  "That login method is no longer on this user.",
                );
              }
              await authentik!.deleteSourceConnection(currentConnection.pk);
              confirmExternalMutation("authentik-source-connection-deleted");
              return recordLockedSuccess(tx, {
                after: { connectionPk: currentConnection.pk, deleted: true },
                notice: "Login method unlinked. The account data on the platform was not changed.",
              });
            },
          ),
      });
    },

    async deleteIdentity(input) {
      const reason = normalizeAdminReason(input.reason);
      if (!reason || input.confirm !== "DELETE") {
        return errorResult(400, "Confirmation required", "Enter a reason and type DELETE.");
      }
      const target = await gmIdentityTarget(input.playerId, input.targetKey);
      if ("ok" in target) return target;
      if (target.platform || target.characterCount > 0) {
        return errorResult(
          409,
          "Identity has platform data",
          "Only an Authentik-only, zero-character identity can be deleted. Deactivate this user instead.",
        );
      }
      if (target.environmentPinnedAdmin) {
        return errorResult(
          403,
          "Environment-pinned admin",
          "Change PLATFORM_ADMIN_EMAILS before deleting this identity.",
        );
      }
      return runExternal({
        actorPlayerId: target.actor.id,
        target: { playerId: null, authentikSub: target.user.uid },
        action: "authentik.user.delete",
        before: publicFreshIdentity(target),
        reason,
        operation: (confirmExternalMutation, recordLockedSuccess) =>
          withLockedIdentityTarget(
            target,
            input.playerId,
            input.targetKey,
            [],
            async (tx, current) => {
              if (current.platform || current.characterCount > 0) {
                throw new IdentityMutationConflictError(
                  "identity_acquired_platform_data",
                  409,
                  "Identity has platform data",
                  "This identity acquired platform data while the form was open. Deactivate it instead.",
                );
              }
              if (current.environmentPinnedAdmin) {
                throw new IdentityMutationConflictError(
                  "pinned_admin_delete_blocked",
                  403,
                  "Environment-pinned admin",
                  "Change PLATFORM_ADMIN_EMAILS before deleting this identity.",
                );
              }
              try {
                await authentik!.deleteUser(current.user.pk);
                confirmExternalMutation("authentik-user-deleted");
              } catch (error) {
                if (isUnconfirmedAuthentikMutation(error)) {
                  throw new PartialExternalMutationError(
                    "Authentik did not confirm whether the identity was deleted. Keep the identity blocked and reconcile upstream before retrying.",
                    ["delete-user-outcome-unconfirmed"],
                  );
                }
                throw error;
              }
              return recordLockedSuccess(tx, {
                after: { userPk: current.user.pk, deleted: true },
                notice: "Identity deleted.",
              });
            },
          ),
      });
    },

    async deleteAccount(input) {
      const reason = normalizeAdminReason(input.reason);
      if (!reason)
        return errorResult(400, "Reason required", "Say why, such as the date they wrote.");
      if (!options.emailAccounts || !authentik) {
        return errorResult(409, "Not possible here", "People don't sign up with an address here.");
      }
      if (!(await requireGm(input.playerId))) {
        const { statusCode, title, message } = NOT_DELETED["not-allowed"];
        return errorResult(statusCode, title, message);
      }
      const player = (await getDetail(input.targetKey))?.platform;
      if (!player || isDeleted(player)) {
        return errorResult(404, "Player not found", "There is no such account any more.");
      }
      const email = normalizeIdentityEmail(player.email);
      if (!email || normalizeIdentityEmail(input.confirm) !== email) {
        return errorResult(400, "Nothing was deleted", "That isn't this player's email address.");
      }
      // The reason is kept for good, and the address isn't.
      if (reason.toLowerCase().includes(email)) {
        return errorResult(
          400,
          "Nothing was deleted",
          "Leave their address out of the reason. The reason is kept.",
        );
      }
      if (pinnedAdminEmails.has(email)) {
        const { statusCode, title, message } = NOT_DELETED.staff;
        return errorResult(statusCode, title, message);
      }
      const outcome = await deleteAccount(db, authentik, player.id, options.warn ?? (() => {}), {
        by: { playerId: input.playerId, reason },
        game: options,
      });
      invalidateIdentity();
      if (outcome === "deleted") return { ok: true, notice: "Account deleted." };
      const { statusCode, title, message } = NOT_DELETED[outcome];
      return errorResult(statusCode, title, message);
    },

    async mergeDuplicate(input) {
      const reason = normalizeAdminReason(input.reason);
      const email = validEmail(input.email);
      if (!reason || !email || input.confirm !== "MERGE") {
        return errorResult(
          400,
          "Confirmation required",
          "Enter the canonical email, a reason, and type MERGE.",
        );
      }
      if (input.survivorKey === input.duplicateKey) {
        return errorResult(400, "Choose two identities", "The survivor and duplicate must differ.");
      }
      if (!authentik)
        return errorResult(
          503,
          "Authentik unavailable",
          "Authentik administration is not configured.",
        );
      const [survivor, duplicate] = await Promise.all([
        gmIdentityTarget(input.playerId, input.survivorKey),
        gmIdentityTarget(input.playerId, input.duplicateKey),
      ]);
      if ("ok" in survivor) return survivor;
      if ("ok" in duplicate) return duplicate;
      if (survivor.user.uid === duplicate.user.uid || survivor.user.uuid === duplicate.user.uuid) {
        return errorResult(409, "Identity conflict", "The two records share an identity anchor.");
      }
      if (survivor.environmentPinnedAdmin || duplicate.environmentPinnedAdmin) {
        return errorResult(
          403,
          "Environment-pinned admin",
          "Change PLATFORM_ADMIN_EMAILS before merging either identity.",
        );
      }
      if (duplicate.platform || duplicate.characterCount > 0) {
        return errorResult(
          409,
          "Duplicate has platform data",
          "Only the zero-data identity can be deleted.",
        );
      }
      const platformCollision = (await db.query.players.findMany()).some(
        (player) =>
          player.id !== survivor.platform?.id && normalizeIdentityEmail(player.email) === email,
      );
      if (platformCollision) {
        return errorResult(
          409,
          "Platform email already used",
          "A different platform row already owns the canonical survivor email.",
        );
      }
      return runExternal({
        actorPlayerId: survivor.actor.id,
        target: { playerId: null, authentikSub: duplicate.user.uid },
        action: "authentik.user.merge_duplicate",
        before: {
          survivor: publicFreshIdentity(survivor),
          duplicate: publicFreshIdentity(duplicate),
          canonicalEmail: email,
        },
        reason,
        operation: (confirmExternalMutation, recordLockedSuccess) =>
          db.transaction(async (tx) => {
            await lockAuthentikIdentityKeys(tx, [
              ...lockInputsFor(survivor),
              ...lockInputsFor(duplicate),
              { email },
            ]);
            await tx.execute(sql`SELECT id FROM players WHERE id = ${input.playerId} FOR UPDATE`);
            const currentSurvivor = await freshIdentityTarget(
              tx,
              input.playerId,
              input.survivorKey,
            );
            const currentDuplicate = await freshIdentityTarget(
              tx,
              input.playerId,
              input.duplicateKey,
            );
            assertSameAuthentikUser(survivor, currentSurvivor);
            assertSameAuthentikUser(duplicate, currentDuplicate);
            await lockAuthentikIdentityKeys(tx, [
              ...lockInputsFor(currentSurvivor),
              ...lockInputsFor(currentDuplicate),
            ]);
            if (currentSurvivor.environmentPinnedAdmin || currentDuplicate.environmentPinnedAdmin) {
              throw new IdentityMutationConflictError(
                "pinned_admin_merge_blocked",
                403,
                "Environment-pinned admin",
                "Change PLATFORM_ADMIN_EMAILS before merging either identity.",
              );
            }
            if (currentDuplicate.platform || currentDuplicate.characterCount > 0) {
              throw new IdentityMutationConflictError(
                "duplicate_acquired_platform_data",
                409,
                "Duplicate has platform data",
                "The duplicate acquired platform data while the form was open. Reconcile instead of deleting it.",
              );
            }
            const [users, platformCollision] = await Promise.all([
              authentik.listUsers(),
              tx.query.players.findFirst({
                where: and(
                  sql`lower(${schema.players.email}) = ${email}`,
                  sql`btrim(${schema.players.email}) <> ''`,
                  currentSurvivor.platform
                    ? sql`${schema.players.id} <> ${currentSurvivor.platform.id}`
                    : sql`true`,
                ),
              }),
            ]);
            const thirdEmailOwner = users.find(
              (user) =>
                user.pk !== currentSurvivor.user.pk &&
                user.pk !== currentDuplicate.user.pk &&
                normalizeIdentityEmail(user.email) === email,
            );
            if (thirdEmailOwner) {
              throw new IdentityMutationConflictError(
                "canonical_email_has_third_owner",
                409,
                "Canonical email has another owner",
                "A third Authentik identity owns the canonical email. Reconcile it before merging.",
              );
            }
            if (platformCollision) {
              throw new IdentityMutationConflictError(
                "platform_email_collision",
                409,
                "Platform email already used",
                "A different platform row already owns the canonical survivor email.",
              );
            }

            const steps: string[] = [];
            try {
              for (const connection of currentDuplicate.sourceConnections) {
                await authentik.deleteSourceConnection(connection.pk);
                const step = `source-connection-${connection.pk}-deleted`;
                steps.push(step);
                confirmExternalMutation(step);
              }
              await authentik.deleteUser(currentDuplicate.user.pk);
              steps.push("duplicate-user-deleted");
              confirmExternalMutation("duplicate-user-deleted");
              await authentik.patchUser(currentSurvivor.user.pk, { email });
              steps.push("survivor-email-updated");
              confirmExternalMutation("survivor-email-updated");
              if (currentSurvivor.platform) {
                const persisted = await tx
                  .update(schema.players)
                  .set({ email, updatedAt: now() })
                  .where(
                    and(
                      eq(schema.players.id, currentSurvivor.platform.id),
                      eq(schema.players.authentikSub, currentSurvivor.platform.authentikSub),
                      eq(schema.players.email, currentSurvivor.platform.email),
                      sql`date_trunc('milliseconds', ${schema.players.updatedAt}) = ${currentSurvivor.platform.updatedAt}`,
                    ),
                  )
                  .returning({ id: schema.players.id });
                if (persisted.length !== 1) {
                  throw new Error("platform_identity_changed");
                }
                steps.push("platform-email-updated");
              }
            } catch (error) {
              if (error instanceof PartialExternalMutationError) throw error;
              const appliedSteps = [...steps];
              if (isUnconfirmedAuthentikMutation(error)) {
                appliedSteps.push("authentik-mutation-outcome-unconfirmed");
              }
              throw new PartialExternalMutationError(
                "The merge stopped after one or more external steps. Reconcile Authentik before retrying.",
                appliedSteps,
              );
            }
            return recordLockedSuccess(tx, {
              after: { survivorUserPk: currentSurvivor.user.pk, email, appliedSteps: steps },
              notice:
                "Duplicate removed and survivor email normalized. Ask the player to sign in again.",
              redirectKey: input.survivorKey,
            });
          }),
      });
    },

    async banPlayer(input) {
      const reason = normalizeAdminReason(input.reason);
      if (!reason || input.confirm !== "BAN") {
        return errorResult(400, "Confirmation required", "Enter a reason and type BAN.");
      }
      const detail = await getDetail(input.targetKey);
      if (!detail?.platform)
        return errorResult(404, "Player not found", "A platform player is required.");
      let ban: BanRow;
      try {
        ban = await createPlayerBan(
          db,
          {
            playerId: detail.platform.id,
            actorPlayerId: input.playerId,
            scope: input.scope,
            roomUrl: input.roomUrl,
            reason,
            expiresAt: input.expiresAt,
            now: now(),
          },
          options.prepareWorldPlotClaims,
        );
      } catch (error) {
        const code = safeErrorCode(error);
        if (code === "moderator_permission_required") {
          return errorResult(403, "Moderator required", "Only staff or GMs can ban players.");
        }
        if (code === "self_ban_not_allowed") {
          return errorResult(403, "Self-ban blocked", "A moderator cannot ban their own account.");
        }
        const housingFailure = plotClaimBanErrorResult(error);
        if (housingFailure) return housingFailure;
        if (
          code === "invalid_ban_reason" ||
          code === "invalid_ban_room" ||
          code === "invalid_ban_expiry" ||
          code === "player_not_found"
        ) {
          return errorResult(
            400,
            "Ban not applied",
            "Check the scope, room URL, expiry, and reason.",
          );
        }
        if (error instanceof ModerationCommitUnconfirmedError) {
          return errorResult(
            503,
            "Ban outcome unconfirmed",
            "The database did not confirm whether the ban and its audit committed. Stop and reconcile before retrying.",
            true,
          );
        }
        return errorResult(
          400,
          "Ban not applied",
          "Check the scope, room URL, expiry, and reason.",
        );
      }
      return { ok: true, notice: "Ban recorded. Platform access checks enforce it immediately." };
    },

    async unbanPlayer(input) {
      const reason = normalizeAdminReason(input.reason);
      if (!reason || input.confirm !== "UNBAN") {
        return errorResult(400, "Confirmation required", "Enter a reason and type UNBAN.");
      }
      const detail = await getDetail(input.targetKey);
      if (!detail?.platform)
        return errorResult(404, "Player not found", "A platform player is required.");
      const activeBan = detail.bans.find((ban) => ban.id === input.banId && ban.active);
      if (!activeBan) {
        return errorResult(
          404,
          "Active ban not found",
          "That active ban does not belong to this player.",
        );
      }
      try {
        await liftPlayerBan(db, input.banId, input.playerId, reason, now());
      } catch (error) {
        const code = safeErrorCode(error);
        if (code === "moderator_permission_required") {
          return errorResult(403, "Moderator required", "Only staff or GMs can lift bans.");
        }
        if (
          code === "ban_not_found" ||
          code === "ban_already_lifted" ||
          code === "ban_target_changed" ||
          code === "player_not_found" ||
          code === "invalid_lift_reason"
        ) {
          return errorResult(409, "Ban not lifted", "The ban changed concurrently.");
        }
        if (error instanceof ModerationCommitUnconfirmedError) {
          return errorResult(
            503,
            "Ban lift outcome unconfirmed",
            "The database did not confirm whether the lift and its audit committed. Stop and reconcile before retrying.",
            true,
          );
        }
        return errorResult(409, "Ban not lifted", "The ban changed concurrently.");
      }
      return {
        ok: true,
        notice: "Ban lifted. Platform access checks reflect the change immediately.",
      };
    },

    async kickPlayer(input) {
      const reason = normalizeAdminReason(input.reason);
      if (!reason || input.confirm !== "KICK") {
        return errorResult(400, "Confirmation required", "Enter a reason and type KICK.");
      }
      const actor = await requireModerator(input.playerId);
      if (!actor) {
        return errorResult(403, "Moderator required", "Only staff or GMs can kick players.");
      }
      const detail = await getDetail(input.targetKey);
      if (!detail?.platform) {
        return errorResult(404, "Player not found", "A platform player is required.");
      }
      if (detail.platform.id === actor.id) {
        return errorResult(403, "Self-kick blocked", "A moderator cannot kick their own account.");
      }
      if (!options.livePresence) {
        return errorResult(
          503,
          "Live moderation unavailable",
          "Live presence and kicking are not configured for the game server.",
        );
      }
      let live;
      try {
        live = await options.livePresence.presenceFor(detail.platform.gameUserUuid);
      } catch {
        return errorResult(
          503,
          "Live presence unavailable",
          "The game did not confirm the player's current room.",
        );
      }
      if (live.status !== "online" || !live.rooms.some((room) => room.roomUrl === input.roomUrl)) {
        return errorResult(
          409,
          "Player is not confirmed online",
          "Refresh the player detail before trying another live kick.",
        );
      }
      return runExternal({
        actorPlayerId: actor.id,
        target: {
          playerId: detail.platform.id,
          authentikSub: detail.platform.authentikSub,
        },
        action: "game.player.kick",
        before: { roomUrl: input.roomUrl, presence: "online" },
        reason,
        operation: (confirmExternalMutation, recordLockedSuccess, correlationId) =>
          db.transaction(async (tx) => {
            const { target: lockedTarget } = await requireLockedModerator(
              tx,
              actor.id,
              detail.platform!.id,
            );
            // Authentik may legitimately replace a provisional subject while
            // this request is in flight. The game ownership key is the live target
            // whose stability matters for presence and kick revalidation.
            if (lockedTarget.gameUserUuid !== detail.platform!.gameUserUuid) {
              throw new IdentityMutationConflictError(
                "player_identity_changed",
                409,
                "Player identity changed",
                "The player's live identity changed while the kick was starting. Refresh before retrying.",
              );
            }
            let lockedPresence: Awaited<ReturnType<PlayerLivePresence["presenceFor"]>>;
            try {
              lockedPresence = await options.livePresence!.presenceFor(lockedTarget.gameUserUuid);
            } catch {
              throw new IdentityMutationConflictError(
                "live_presence_recheck_failed",
                409,
                "Live presence changed",
                "The player's live presence could not be reverified under the moderation lock. Refresh before retrying.",
              );
            }
            if (
              lockedPresence.status !== "online" ||
              !lockedPresence.rooms.some((room) => room.roomUrl === input.roomUrl)
            ) {
              throw new IdentityMutationConflictError(
                "live_presence_changed",
                409,
                "Live presence changed",
                "The player is no longer confirmed in that room. Refresh before retrying.",
              );
            }
            const result = await options.livePresence!.kick(
              lockedTarget.gameUserUuid,
              input.roomUrl,
              reason,
            );
            if (result.status === "confirmed") {
              confirmExternalMutation("game-player-kicked");
              return recordLockedSuccess(tx, {
                after: { ...result, fallbackBanId: null },
                notice: "The game confirmed the player's live removal.",
                auditTarget: {
                  playerId: lockedTarget.id,
                  authentikSub: lockedTarget.authentikSub,
                },
              });
            }
            try {
              const fallbackBan = await createPlayerBanInTransaction(
                tx,
                {
                  playerId: detail.platform!.id,
                  actorPlayerId: actor.id,
                  scope: "room",
                  roomUrl: input.roomUrl,
                  reason,
                  expiresAt: null,
                  now: now(),
                  correlationId,
                },
                undefined,
              );
              return recordLockedSuccess(tx, {
                after: { ...result, fallbackBanId: fallbackBan.id },
                notice:
                  "Live removal was not confirmed. A room ban is active; the player will be removed on their next room transition.",
                auditTarget: {
                  playerId: lockedTarget.id,
                  authentikSub: lockedTarget.authentikSub,
                },
              });
            } catch (error) {
              if (error instanceof IdentityMutationConflictError) throw error;
              throw new PartialExternalMutationError(
                "Live removal was not confirmed and the fallback room ban could not be recorded. Stop and reconcile before retrying.",
                [],
              );
            }
          }),
      });
    },

    async silenceChat(input) {
      const reason = normalizeAdminReason(input.reason);
      const length = silenceFor(input.length);
      if (!reason || !length) {
        return errorResult(400, "Not stopped", "Say for how long, and why.");
      }
      const detail = await getDetail(input.targetKey);
      if (!detail?.platform) return errorResult(404, "Player not found", "They never played here.");
      try {
        await silencePlayer(db, input.playerId, detail.platform.id, length, reason);
      } catch (error) {
        if (error instanceof OocRefusal) {
          return errorResult(error.status, "Not stopped", error.message);
        }
        throw error;
      }
      return { ok: true, notice: "They can't write out of character now." };
    },

    async liftChatSilence(input) {
      const reason = normalizeAdminReason(input.reason);
      if (!reason) return errorResult(400, "Not lifted", "Say why.");
      const detail = await getDetail(input.targetKey);
      if (!detail?.platform) return errorResult(404, "Player not found", "They never played here.");
      return (await liftSilence(db, input.playerId, detail.platform.id, reason))
        ? { ok: true, notice: "They can write out of character again." }
        : errorResult(409, "Not lifted", "Nothing was stopping them.");
    },
  };
}
