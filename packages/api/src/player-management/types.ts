import type {
  AuthentikSession,
  AuthentikSourceConnection,
  AuthentikUser,
} from "../authentik/admin-client.ts";

export const PLAYER_MANAGEMENT_BASE_PATH = "/players";
export const PLAYER_ROSTER_PAGE_SIZE = 50;
export const PLAYER_NPC_CONFIRMATION = "SYSTEM ACTOR";

export type IdentityAvailability = "available" | "disabled" | "error";
export type LoginProvenance = "game" | "source" | "local" | "platform-only";
export type PlayerPresenceState = "online" | "recent" | "offline" | "unknown";

export interface PlatformPlayerSummary {
  id: string;
  authentikSub: string;
  gameUserUuid: string;
  email: string;
  displayName: string;
  isStaff: boolean;
  isGm: boolean;
  /** Their id in the game's own database. */
  outsideId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlayerPresence {
  state: PlayerPresenceState;
  roomUrl: string | null;
  observedAt: string | null;
  source: "game-live" | "room-access" | "feedback-heartbeat" | null;
}

export type IdentityLintCode =
  | "email-collision"
  | "email-not-normalized"
  | "authentik-without-platform"
  | "platform-without-authentik"
  | "connected-email-mismatch"
  | "outside-connection-mismatch"
  | "orphan-source-connection";

export interface IdentityLintFinding {
  id: string;
  code: IdentityLintCode;
  severity: "warning" | "danger";
  title: string;
  detail: string;
  playerKeys: string[];
  repairKey: string | null;
}

export interface PlayerRosterItem {
  key: string;
  authentik: AuthentikUser | null;
  platform: PlatformPlayerSummary | null;
  displayName: string;
  email: string;
  isNpc: boolean;
  loginProvenance: LoginProvenance;
  sourceConnections: AuthentikSourceConnection[];
  characterCount: number;
  presence: PlayerPresence;
  createdAt: string;
  lint: IdentityLintFinding[];
  protectedIdentity: boolean;
  activeBanCount: number;
}

export interface PlayerCharacterSummary {
  id: string;
  name: string;
  status: string;
  /** Its id in the game's own database. */
  outsideId: string | null;
  selected: boolean;
}

export interface PlayerBanSummary {
  id: string;
  scope: "world" | "room";
  roomUrl: string | null;
  reason: string;
  issuedAt: string;
  expiresAt: string | null;
  liftedAt: string | null;
  liftedReason: string | null;
  active: boolean;
}

export interface PlayerAuditSummary {
  id: string;
  correlationId: string;
  actorPlayerId: string;
  actorDisplayName: string;
  action: string;
  outcome: string;
  reason: string;
  beforeSummary: string[];
  afterSummary: string[];
  createdAt: string;
}

/**
 * Staff-facing projection of the game's in-game moderation report. It is
 * deliberately narrower than the underlying audit JSON: the queue exposes the
 * reporter, target, canonical room, reason, and timestamp only.
 */
export interface PlayerReportQueueItem {
  id: string;
  correlationId: string;
  reporterPlayerId: string;
  reporterDisplayName: string;
  targetPlayerId: string | null;
  targetAuthentikSub: string | null;
  targetDisplayName: string | null;
  targetKey: string | null;
  roomUrl: string | null;
  reason: string;
  createdAt: string;
}

export interface PlayerReportQueueResult {
  items: PlayerReportQueueItem[];
  truncated: boolean;
}

export interface PlayerDetail extends PlayerRosterItem {
  sessions: AuthentikSession[];
  sessionsAvailability: IdentityAvailability;
  sessionsError: string | null;
  characters: PlayerCharacterSummary[];
  bans: PlayerBanSummary[];
  audit: PlayerAuditSummary[];
  /** Staff stopped them writing out of character in the game. */
  chatSilence: { until: string | null; reason: string } | null;
  conductReportSubjectCount: number;
  latestConductReportSubjectAt: string | null;
  environmentPinnedAdmin: boolean;
  canDeleteIdentity: boolean;
  /** They signed up with an email address, so all of it can go. */
  canDeleteAccount: boolean;
}

export interface PlayerRosterQuery {
  q?: string;
  flagged?: string;
  isNpc?: string;
  page?: string;
  notice?: string;
}

export interface NormalizedPlayerRosterQuery {
  q: string;
  flagged: boolean;
  isNpc: boolean | null;
  page: number;
  pageSize: number;
}

export interface PlayerRosterResult {
  items: PlayerRosterItem[];
  total: number;
  page: number;
  pageSize: number;
  lintCount: number;
  identityAvailability: IdentityAvailability;
  identityError: string | null;
}

export interface PlayerLintResult {
  findings: IdentityLintFinding[];
  identityAvailability: IdentityAvailability;
  identityError: string | null;
}

export type PlayerMutationResult =
  | { ok: true; notice: string; redirectKey?: string }
  | {
      ok: false;
      statusCode: 400 | 403 | 404 | 409 | 422 | 502 | 503;
      title: string;
      message: string;
      partial?: boolean;
    };

export type PlayerMutationError = Exclude<PlayerMutationResult, { ok: true }>;

export interface PlayerManagementActor {
  playerId: string;
}

export interface ReasonedPlayerMutation extends PlayerManagementActor {
  targetKey: string;
  reason: string;
}

export interface PlayerManagementService {
  listPlayers(query: PlayerRosterQuery): Promise<PlayerRosterResult>;
  listReports(): Promise<PlayerReportQueueResult>;
  listLint(): Promise<PlayerLintResult>;
  getPlayerDetail(key: string): Promise<PlayerDetail | null>;
  createIdentity(
    input: PlayerManagementActor & {
      username: string;
      email: string;
      displayName: string;
      reason: string;
      confirm: string;
    },
  ): Promise<PlayerMutationResult>;
  updatePermissions(
    input: ReasonedPlayerMutation & {
      isStaff: boolean;
      isGm: boolean;
      isNpc: boolean;
      expectedUpdatedAt: string;
      confirm: string;
    },
  ): Promise<PlayerMutationResult>;
  resetCharacterAppearance(
    input: ReasonedPlayerMutation & { characterId: string },
  ): Promise<PlayerMutationResult>;
  refreshAccount(input: ReasonedPlayerMutation): Promise<PlayerMutationResult>;
  unlinkAccount(input: ReasonedPlayerMutation & { confirm: string }): Promise<PlayerMutationResult>;
  updateIdentity(
    input: ReasonedPlayerMutation & { email: string; displayName: string },
  ): Promise<PlayerMutationResult>;
  setIdentityActive(
    input: ReasonedPlayerMutation & { active: boolean; confirm: string },
  ): Promise<PlayerMutationResult>;
  revokeSessions(
    input: ReasonedPlayerMutation & { confirm: string },
  ): Promise<PlayerMutationResult>;
  unlinkSource(
    input: ReasonedPlayerMutation & { connectionPk: number; confirm: string },
  ): Promise<PlayerMutationResult>;
  deleteIdentity(
    input: ReasonedPlayerMutation & { confirm: string },
  ): Promise<PlayerMutationResult>;
  /** For good, for a player who asked. `confirm` is their email address. */
  deleteAccount(input: ReasonedPlayerMutation & { confirm: string }): Promise<PlayerMutationResult>;
  mergeDuplicate(
    input: PlayerManagementActor & {
      survivorKey: string;
      duplicateKey: string;
      email: string;
      reason: string;
      confirm: string;
    },
  ): Promise<PlayerMutationResult>;
  banPlayer(
    input: ReasonedPlayerMutation & {
      scope: "world" | "room";
      roomUrl: string | null;
      expiresAt: Date | null;
      confirm: string;
    },
  ): Promise<PlayerMutationResult>;
  unbanPlayer(
    input: ReasonedPlayerMutation & { banId: string; confirm: string },
  ): Promise<PlayerMutationResult>;
  kickPlayer(
    input: ReasonedPlayerMutation & { roomUrl: string; confirm: string },
  ): Promise<PlayerMutationResult>;
  silenceChat(input: ReasonedPlayerMutation & { length: string }): Promise<PlayerMutationResult>;
  liftChatSilence(input: ReasonedPlayerMutation): Promise<PlayerMutationResult>;
}

export function normalizePlayerRosterQuery(query: PlayerRosterQuery): NormalizedPlayerRosterQuery {
  const rawPage = Number(query.page ?? "1");
  const isNpc =
    query.isNpc === "1" || query.isNpc === "true"
      ? true
      : query.isNpc === "0" || query.isNpc === "false"
        ? false
        : null;
  return {
    q: typeof query.q === "string" ? query.q.trim().slice(0, 200) : "",
    flagged: query.flagged === "1" || query.flagged === "true",
    isNpc,
    page: Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1,
    pageSize: PLAYER_ROSTER_PAGE_SIZE,
  };
}

export function authentikPlayerKey(userPk: number): string {
  return `ak-${userPk}`;
}

export function platformPlayerKey(playerId: string): string {
  return `db-${playerId}`;
}
