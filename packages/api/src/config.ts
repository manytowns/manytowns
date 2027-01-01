import { createPrivateKey } from "node:crypto";
import { loadEmailAccounts, type EmailAccounts } from "./accounts/email-accounts.ts";
import { parseEmailList } from "./platform-permissions.ts";
import type { CloudflareTurnOptions } from "./cloudflare-turn.ts";
import { assertUsableKeyring, type WhisperKeyring } from "./chat/whisper-escrow.ts";
import { loadInteractionPromptLayout, type InteractionPromptLayout } from "./interaction-prompt.ts";

export interface ApiConfig {
  port: number;
  host: string;
  /** Shared secret the game sends on every Admin API call. */
  adminApiToken: string;
  /** Base URL of the map-storage service, for building map URLs. */
  publicMapStorageUrl: string;
  /** Internal URL the api calls map-storage on (service-name, not Traefik) — used
   * by the map manager's reconciliation view to list servable maps (GET /maps). */
  internalMapStorageUrl: string;
  /** Bearer authority used only for authenticated map-storage WAM mutations. */
  mapStorageAuthenticationToken: string;
  /** Public URL of the play service (for WOKA texture URLs etc.). */
  playUrl: string;
  /** Public URL of the player-facing character hub. */
  appExternalUrl: string;
  /** Public Authentik origin used only to render player-facing recovery/relink URLs. */
  authentikPublicUrl?: string;
  /** People sign up here with an email address. Never beside a sign-in of the game's own. */
  emailAccounts?: EmailAccounts;
  /**
   * One person runs it and is the only one with a login; everybody else comes in with a pass from
   * another world. There is no sign-in server (rpgjs/src/server/host-login.ts).
   */
  hasOnlyHost?: boolean;
  /** Room path the bare domain redirects into (same var the play service uses). */
  startRoomUrl: string;
  /** The name the public sees. */
  brandName: string;
  /** Which setting it is played in, for /world.json. Default: none. */
  setting?: string;
  /** How it is found by other worlds, and finds them (crossing/finder.ts). */
  worldLists?: WorldLists;
  /** The page about Manytowns and the first steps in it (routes/about.ts). */
  hasAboutPage?: boolean;
  /** That page says that playing is free. */
  isFree?: boolean;
  /** Small header tagline shown in the player-facing character UI. */
  brandTagline: string;
  /** A small "Powered by Manytowns" under the game's own logo, where people log in. */
  showPoweredBy?: boolean;
  /** Player-facing name for the game world/hub, used in CTA copy. */
  worldName: string;
  /** The touch action layout for this world. Default: the game's choice, then a bottom prompt. */
  interactionPromptLayout?: InteractionPromptLayout;
  /** Public base URL of the avatar derive service (same-origin woka urls). */
  avatarPublicUrl: string;
  /** Internal URL the api posts appearance derives to (service-name, not Traefik). */
  avatarDeriveUrl: string;
  /** Dedicated shared secret for API<->avatar internal calls. */
  avatarInternalToken: string;
  /** Dedicated bearer secret for map-storage to activate uploaded room manifests. */
  registryActivationToken: string;
  /** Dedicated bearer secret for map-storage world-prop placement decisions. */
  assetPolicyInternalToken: string;
  /** Assertion injected by Traefik after successful Authentik forward-auth. */
  proxyAssertionToken: string;
  /** Secret used only to sign short-lived game room tokens. */
  roomTokenSecret: string;
  /** Versioned secrets for whisper escrow, so rotation never orphans history. */
  whisperKeyring: WhisperKeyring;
  /** Dedicated bearer secret for the isolated browser-NPC supervisor. */
  npcSupervisorToken: string;
  /** host:port on the servers' own network where the game lets our figures in. */
  gameAddress: string;
  /** Release status plus linearized staff-mutation admission authority. */
  releaseFreeze: ReleaseFreezeConfig;
  /** Deploy-written flag files: live-version projection and deploy freeze. */
  releaseFlags: ReleaseFlagsConfig;
  /** Emails that bootstrap to local platform Staff + GM permissions. */
  platformAdminEmails: string[];
  /** STUN servers returned if managed TURN credential issuance is unavailable. */
  stunServerUrls: string[];
  /** Managed TURN credentials. Undefined keeps the game's local ICE configuration active. */
  cloudflareTurn?: CloudflareTurnOptions;
  databaseUrl?: string;
  /** Optional internal operator connection to the game server. */
  gameAdmin?: GameAdminConfig;
  /** Optional dedicated Authentik service-account authority for player management. */
  authentikAdmin?: AuthentikAdminConfig;
  /** Staff-only player-report bridge. Undefined keeps DB triage fully usable. */
  githubApp?: GitHubAppConfig;
  /** Optional encrypted screenshot boundary; intake remains live when disabled. */
  feedbackMedia?: FeedbackMediaConfig;
}

export interface WorldLists {
  /** Who runs this world, as its players and other worlds read it. */
  runBy?: string;
  /** This world keeps the list for its setting. */
  keepsList?: boolean;
  /** Who keeps the setting's list, when the directory of settings doesn't know the setting. */
  settingHome?: string;
  /** Whose directory of settings to ask. Default: the one at manytowns.com. */
  directory?: string;
}

export interface ReleaseFreezeConfig {
  statusUrl: string;
  statusToken: string;
  mutationToken: string;
  holderEpoch: string;
}

export interface ReleaseFlagsConfig {
  /** Deploy-written public projection served at /version.json. */
  versionFilePath: string;
  /** Present only while a deploy is replacing shared world state. */
  freezeFlagPath: string;
}

/**
 * The flags directory is bind-mounted read-only from the deploy directory;
 * the deploy pipeline is the only writer. Missing files are the normal state
 * for a fresh or CI container: version degrades to "unknown", freeze to
 * "not frozen".
 */
export function loadReleaseFlagsConfig(env: NodeJS.ProcessEnv = process.env): ReleaseFlagsConfig {
  const dir = (env.RELEASE_FLAGS_DIR ?? "/run/manytowns-flags").replace(/\/+$/u, "");
  return {
    versionFilePath: `${dir}/version.json`,
    freezeFlagPath: `${dir}/deploy-freeze`,
  };
}

export function loadReleaseFreezeConfig(env: NodeJS.ProcessEnv = process.env): ReleaseFreezeConfig {
  const statusToken = requiredSecret(env, "RELEASE_APPROVAL_STATUS_TOKEN");
  const mutationToken = requiredSecret(env, "RELEASE_APPROVAL_MUTATION_TOKEN");
  const holderEpoch = canonicalUuid(
    env.RELEASE_APPROVAL_API_HOLDER_EPOCH,
    "RELEASE_APPROVAL_API_HOLDER_EPOCH",
  );
  assertDistinctAuthorities([
    ["RELEASE_APPROVAL_STATUS_TOKEN", statusToken],
    ["RELEASE_APPROVAL_MUTATION_TOKEN", mutationToken],
  ]);
  return {
    statusUrl: serviceEndpoint(
      // The api itself is the authority now; its own freeze client loops back
      // over localhost so the client code and its receipts stay unchanged.
      env.RELEASE_APPROVAL_FREEZE_STATUS_URL ?? "http://127.0.0.1:3000/internal/freezes/preview",
      "RELEASE_APPROVAL_FREEZE_STATUS_URL",
      ["http:", "https:"],
      "/internal/freezes/preview",
    ),
    statusToken,
    mutationToken,
    holderEpoch,
  };
}

export interface GameAdminConfig {
  /** Internal Play HTTP origin; endpoints such as /rooms are rooted here. */
  httpUrl: string;
  /** Exact internal admin room WebSocket URL. */
  webSocketUrl: string;
  /** Existing raw-token HTTP admin authority. */
  adminApiToken: string;
  /** Dedicated HS256 authority for short-lived one-room WebSocket JWTs. */
  adminSocketsToken: string;
}

export interface AuthentikAdminConfig {
  /** Internal Authentik origin; clients append the versioned API path. */
  apiUrl: string;
  /** Dedicated service-account token; never the first-boot bootstrap token. */
  token: string;
}

export interface FeedbackMediaConfig {
  secret: string;
  directory: string;
}

export interface GitHubAppConfig {
  /** GitHub App client/application id used as the JWT issuer. */
  appId: string;
  installationId: string;
  /** PEM private key; credential-equivalent and never exposed to a client. */
  privateKey: string;
  /** The one private repository the installation token is scoped to. */
  owner: string;
  repo: string;
  webhook?: {
    secret: string;
    repositoryId: string;
  };
}

const GITHUB_APP_ENV = [
  "GITHUB_APP_ID",
  "GITHUB_APP_INSTALLATION_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_REPOSITORY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_APP_REPOSITORY_ID",
] as const;

/** Load the optional bridge only as one complete, validated authority bundle. */
export function loadGitHubAppConfig(env: NodeJS.ProcessEnv): GitHubAppConfig | undefined {
  if (!GITHUB_APP_ENV.some((name) => Boolean(env[name]?.trim()))) return undefined;

  const appId = env.GITHUB_APP_ID?.trim();
  const installationId = env.GITHUB_APP_INSTALLATION_ID?.trim();
  const repository = env.GITHUB_APP_REPOSITORY?.trim();
  if (!appId)
    throw new Error("GITHUB_APP_ID is required when the GitHub App bridge is configured.");
  if (!/^[A-Za-z0-9_-]+$/.test(appId)) throw new Error("GITHUB_APP_ID is invalid.");
  if (!installationId || !/^[1-9][0-9]*$/.test(installationId)) {
    throw new Error("GITHUB_APP_INSTALLATION_ID must be a positive integer.");
  }
  const repositoryMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(repository ?? "");
  if (!repositoryMatch) {
    throw new Error("GITHUB_APP_REPOSITORY must be an owner/repository pair.");
  }
  const privateKeySecret = requiredSecret(env, "GITHUB_APP_PRIVATE_KEY");
  const privateKey = privateKeySecret.replaceAll("\\n", "\n");
  try {
    createPrivateKey(privateKey);
  } catch {
    throw new Error("GITHUB_APP_PRIVATE_KEY must be a valid PEM private key.");
  }
  const webhookSecretRaw = env.GITHUB_APP_WEBHOOK_SECRET?.trim();
  const repositoryId = env.GITHUB_APP_REPOSITORY_ID?.trim();
  if (Boolean(webhookSecretRaw) !== Boolean(repositoryId)) {
    throw new Error(
      "GITHUB_APP_WEBHOOK_SECRET and GITHUB_APP_REPOSITORY_ID must either both be set or both be empty.",
    );
  }
  if (repositoryId && !/^[1-9][0-9]*$/.test(repositoryId)) {
    throw new Error("GITHUB_APP_REPOSITORY_ID must be a positive integer.");
  }
  const webhookSecret = webhookSecretRaw
    ? requiredSecret(env, "GITHUB_APP_WEBHOOK_SECRET")
    : undefined;
  return {
    appId,
    installationId,
    privateKey,
    owner: repositoryMatch[1]!,
    repo: repositoryMatch[2]!,
    ...(webhookSecret && repositoryId ? { webhook: { secret: webhookSecret, repositoryId } } : {}),
  };
}

const GAME_ADMIN_ENV = ["PLAY_ADMIN_HTTP_URL", "PLAY_ADMIN_WS_URL", "ADMIN_SOCKETS_TOKEN"] as const;

/** Enable the operator socket only as one complete, independently-authenticated bundle. */
export function loadGameAdminConfig(
  env: NodeJS.ProcessEnv,
  adminApiToken: string,
): GameAdminConfig | undefined {
  if (!GAME_ADMIN_ENV.some((name) => Boolean(env[name]?.trim()))) return undefined;
  const missing = GAME_ADMIN_ENV.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Game server admin socket configuration requires ${GAME_ADMIN_ENV.join(", ")} together.`,
    );
  }
  const httpUrl = serviceOrigin(env.PLAY_ADMIN_HTTP_URL!, "PLAY_ADMIN_HTTP_URL", [
    "http:",
    "https:",
  ]);
  const webSocketUrl = adminWebSocketUrl(env.PLAY_ADMIN_WS_URL!);
  const adminSocketsToken = requiredSecret(env, "ADMIN_SOCKETS_TOKEN");
  return { httpUrl, webSocketUrl, adminApiToken, adminSocketsToken };
}

const AUTHENTIK_ADMIN_ENV = ["AUTHENTIK_ADMIN_API_URL", "AUTHENTIK_ADMIN_API_TOKEN"] as const;

/** A partial Authentik authority is more dangerous than an explicitly disabled integration. */
export function loadAuthentikAdminConfig(env: NodeJS.ProcessEnv): AuthentikAdminConfig | undefined {
  if (!AUTHENTIK_ADMIN_ENV.some((name) => Boolean(env[name]?.trim()))) return undefined;
  if (AUTHENTIK_ADMIN_ENV.some((name) => !env[name]?.trim())) {
    throw new Error(
      "AUTHENTIK_ADMIN_API_URL and AUTHENTIK_ADMIN_API_TOKEN must either both be set or both be empty.",
    );
  }
  return {
    apiUrl: serviceOrigin(env.AUTHENTIK_ADMIN_API_URL!, "AUTHENTIK_ADMIN_API_URL", [
      "http:",
      "https:",
    ]),
    token: requiredSecret(env, "AUTHENTIK_ADMIN_API_TOKEN"),
  };
}

/**
 * Whisper escrow secrets, by version.
 *
 * Default (nothing set): version 1 sealed by ROOM_TOKEN_SECRET — what every
 * row written before this existed already carries.
 *
 * To rotate ROOM_TOKEN_SECRET without destroying escrowed whispers:
 *   1. WHISPER_ESCROW_PREVIOUS_KEYS="1:<the OLD room token secret>"
 *   2. WHISPER_ESCROW_KEY_VERSION=2
 *   3. rotate ROOM_TOKEN_SECRET as usual
 * New whispers seal under version 2; existing rows stay readable under 1. Drop
 * a previous key only once no row still references that version — after the
 * 30-day retention window has fully turned over, at the earliest.
 *
 * Fails closed on a malformed keyring: an unreadable-whisper bug discovered
 * weeks later, at the moment someone files a harassment report, is the worst
 * possible time to learn the config was wrong.
 */
export function loadWhisperKeyring(
  env: NodeJS.ProcessEnv,
  roomTokenSecret: string,
): WhisperKeyring {
  const rawVersion = env.WHISPER_ESCROW_KEY_VERSION?.trim();
  const current = rawVersion ? Number(rawVersion) : 1;
  if (!Number.isInteger(current) || current < 1) {
    throw new Error("WHISPER_ESCROW_KEY_VERSION must be a positive integer.");
  }
  const secrets = new Map<number, string>([[current, roomTokenSecret]]);
  const raw = env.WHISPER_ESCROW_PREVIOUS_KEYS?.trim();
  if (raw) {
    for (const entry of raw.split(",")) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      // Split on the FIRST colon only: a secret may itself contain colons.
      const at = trimmed.indexOf(":");
      if (at < 1) {
        throw new Error("WHISPER_ESCROW_PREVIOUS_KEYS entries must be '<version>:<secret>'.");
      }
      const version = Number(trimmed.slice(0, at));
      const secret = trimmed.slice(at + 1);
      if (!Number.isInteger(version) || version < 1) {
        throw new Error("WHISPER_ESCROW_PREVIOUS_KEYS versions must be positive integers.");
      }
      if (!secret) {
        throw new Error(`WHISPER_ESCROW_PREVIOUS_KEYS version ${version} has an empty secret.`);
      }
      if (version === current) {
        // Otherwise the operator believes they rotated while every new row is
        // still sealed by the old secret under a new version number.
        throw new Error(
          `WHISPER_ESCROW_PREVIOUS_KEYS must not contain the current version ${current}; ` +
            "the current version's secret is ROOM_TOKEN_SECRET.",
        );
      }
      if (secrets.has(version)) {
        throw new Error(`WHISPER_ESCROW_PREVIOUS_KEYS repeats version ${version}.`);
      }
      secrets.set(version, secret);
    }
  }
  const keyring = { current, secrets };
  assertUsableKeyring(keyring);
  return keyring;
}

export function loadFeedbackMediaConfig(env: NodeJS.ProcessEnv): FeedbackMediaConfig | undefined {
  const hasSecret = Boolean(env.FEEDBACK_MEDIA_SECRET?.trim());
  const hasDirectory = Boolean(env.FEEDBACK_MEDIA_DIR?.trim());
  if (!hasSecret && !hasDirectory) return undefined;
  if (!hasSecret) {
    throw new Error("FEEDBACK_MEDIA_SECRET is required when FEEDBACK_MEDIA_DIR is configured.");
  }
  const secret = requiredSecret(env, "FEEDBACK_MEDIA_SECRET");
  const canonicalHex = /^[0-9a-fA-F]{64}$/.test(secret);
  const canonicalBase64 =
    /^[A-Za-z0-9+/]{43}=$/.test(secret) &&
    Buffer.from(secret, "base64").byteLength === 32 &&
    Buffer.from(secret, "base64").toString("base64") === secret;
  if (!canonicalHex && !canonicalBase64) {
    throw new Error("FEEDBACK_MEDIA_SECRET must encode exactly 32 bytes as hex or base64.");
  }
  const directory = env.FEEDBACK_MEDIA_DIR?.trim() || "/data/feedback-media";
  if (!directory.startsWith("/") || directory.includes("\u0000")) {
    throw new Error("FEEDBACK_MEDIA_DIR must be an absolute path.");
  }
  return { secret, directory };
}

/** `gameSecrets`: a game's own, by name, which must differ from the engine's too. */
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  gameSecrets: ReadonlyArray<readonly [string, string]> = [],
): ApiConfig {
  const adminApiToken = requiredSecret(env, "ADMIN_API_TOKEN");
  const avatarInternalToken = requiredSecret(env, "AVATAR_INTERNAL_TOKEN");
  const registryActivationToken = requiredSecret(env, "REGISTRY_ACTIVATION_TOKEN");
  const assetPolicyInternalToken = requiredSecret(env, "ASSET_POLICY_INTERNAL_TOKEN");
  const mapStorageAuthenticationToken = requiredSecret(env, "MAP_STORAGE_AUTHENTICATION_TOKEN");
  const proxyAssertionToken = requiredSecret(env, "PROXY_ASSERTION_TOKEN");
  const roomTokenSecret = requiredSecret(env, "ROOM_TOKEN_SECRET");
  const npcSupervisorToken = requiredSecret(env, "NPC_SUPERVISOR_TOKEN");
  const releaseFreeze = loadReleaseFreezeConfig(env);
  const releaseFlags = loadReleaseFlagsConfig(env);
  const gameAdmin = loadGameAdminConfig(env, adminApiToken);
  const authentikAdmin = loadAuthentikAdminConfig(env);
  const githubApp = loadGitHubAppConfig(env);
  const emailAccounts = loadEmailAccounts(env);
  const hasOnlyHost = env.HOST_LOGIN?.trim() === "true";
  if (hasOnlyHost && (emailAccounts || authentikAdmin)) {
    throw new Error("HOST_LOGIN can't be on beside EMAIL_ACCOUNTS or a sign-in server");
  }
  const feedbackMedia = loadFeedbackMediaConfig(env);
  const whisperKeyring = loadWhisperKeyring(env, roomTokenSecret);
  assertDistinctAuthorities([
    ["ADMIN_API_TOKEN", adminApiToken],
    ["AVATAR_INTERNAL_TOKEN", avatarInternalToken],
    ["REGISTRY_ACTIVATION_TOKEN", registryActivationToken],
    ["ASSET_POLICY_INTERNAL_TOKEN", assetPolicyInternalToken],
    ["MAP_STORAGE_AUTHENTICATION_TOKEN", mapStorageAuthenticationToken],
    ["PROXY_ASSERTION_TOKEN", proxyAssertionToken],
    ["ROOM_TOKEN_SECRET", roomTokenSecret],
    ["NPC_SUPERVISOR_TOKEN", npcSupervisorToken],
    ["RELEASE_APPROVAL_STATUS_TOKEN", releaseFreeze.statusToken],
    ["RELEASE_APPROVAL_MUTATION_TOKEN", releaseFreeze.mutationToken],
    ...(gameAdmin ? ([["ADMIN_SOCKETS_TOKEN", gameAdmin.adminSocketsToken]] as const) : []),
    ...(authentikAdmin ? ([["AUTHENTIK_ADMIN_API_TOKEN", authentikAdmin.token]] as const) : []),
    ...(githubApp ? ([["GITHUB_APP_PRIVATE_KEY", githubApp.privateKey]] as const) : []),
    ...(githubApp?.webhook
      ? ([["GITHUB_APP_WEBHOOK_SECRET", githubApp.webhook.secret]] as const)
      : []),
    ...(feedbackMedia ? ([["FEEDBACK_MEDIA_SECRET", feedbackMedia.secret]] as const) : []),
    ...gameSecrets,
  ]);
  const playUrl = env.PLAY_URL ?? "http://play.manytowns.localhost";
  const avatarPublicUrl = env.AVATAR_PUBLIC_URL ?? `${playUrl.replace(/\/$/, "")}/avatars`;
  const cloudflareTurnKeyId = env.CLOUDFLARE_TURN_KEY_ID?.trim();
  const cloudflareTurnApiToken = env.CLOUDFLARE_TURN_API_TOKEN?.trim();
  if (Boolean(cloudflareTurnKeyId) !== Boolean(cloudflareTurnApiToken)) {
    throw new Error(
      "CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_API_TOKEN must either both be set or both be empty.",
    );
  }
  const cloudflareTurnTtlSeconds = Number(env.CLOUDFLARE_TURN_TTL_SECONDS ?? 86_400);
  if (
    !Number.isInteger(cloudflareTurnTtlSeconds) ||
    cloudflareTurnTtlSeconds <= 0 ||
    cloudflareTurnTtlSeconds > 172_800
  ) {
    throw new Error("CLOUDFLARE_TURN_TTL_SECONDS must be an integer from 1 through 172800.");
  }
  return {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? "0.0.0.0",
    adminApiToken,
    publicMapStorageUrl:
      env.PUBLIC_MAP_STORAGE_URL ?? "http://play.manytowns.localhost/map-storage",
    internalMapStorageUrl: env.INTERNAL_MAP_STORAGE_URL ?? "http://map-storage:3000",
    mapStorageAuthenticationToken,
    playUrl,
    appExternalUrl:
      env.APP_EXTERNAL_URL ?? env.MANYTOWNS_PLAYER_URL ?? "http://app.manytowns.localhost",
    authentikPublicUrl: env.AUTHENTIK_PUBLIC_URL
      ? publicAuthentikOrigin(env.AUTHENTIK_PUBLIC_URL)
      : undefined,
    startRoomUrl: env.START_ROOM_URL ?? "/~/built/starter-town/starter-town.wam",
    brandName: "Manytowns",
    brandTagline: env.BRAND_TAGLINE ?? "Character Hub",
    showPoweredBy: loadShowPoweredBy(env),
    worldName: "Manytowns",
    interactionPromptLayout: loadInteractionPromptLayout(env.MOBILE_INTERACTION_LAYOUT),
    avatarPublicUrl,
    avatarDeriveUrl: env.AVATAR_DERIVE_URL ?? "http://avatar:8080",
    avatarInternalToken,
    registryActivationToken,
    assetPolicyInternalToken,
    proxyAssertionToken,
    roomTokenSecret,
    whisperKeyring,
    npcSupervisorToken,
    releaseFreeze,
    releaseFlags,
    platformAdminEmails: parseEmailList(env.PLATFORM_ADMIN_EMAILS),
    stunServerUrls: (env.STUN_SERVER ?? "")
      .split(",")
      .map((url) => url.trim())
      .filter(Boolean),
    cloudflareTurn:
      cloudflareTurnKeyId && cloudflareTurnApiToken
        ? {
            keyId: cloudflareTurnKeyId,
            apiToken: cloudflareTurnApiToken,
            ttlSeconds: cloudflareTurnTtlSeconds,
          }
        : undefined,
    gameAddress: env.NPC_SUPERVISOR_GAME_ADDRESS || "game:50051",
    databaseUrl: env.DATABASE_URL,
    gameAdmin,
    authentikAdmin,
    emailAccounts,
    hasOnlyHost,
    githubApp,
    feedbackMedia,
  };
}

/** "true" or nothing. The sign-in (infra/authentik) can't tell "false" from "true", so nobody may say it. */
export function loadShowPoweredBy(env: NodeJS.ProcessEnv): boolean {
  const asked = env.SHOW_POWERED_BY?.trim() ?? "";
  if (asked !== "" && asked !== "true") throw new Error('SHOW_POWERED_BY must be "true" or empty');
  return asked === "true";
}

export function requiredSecret(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  const trimmed = value?.trim();
  if (!trimmed) throw new Error(`${name} is required and must not be empty.`);
  if (value !== trimmed || trimmed === "CHANGEME" || value.length < 32) {
    throw new Error(`${name} must be a non-placeholder secret of at least 32 characters.`);
  }
  return value;
}

function canonicalUuid(value: string | undefined, name: string): string {
  if (
    !value ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value)
  ) {
    throw new Error(`${name} must be one canonical lowercase UUID.`);
  }
  return value;
}

function serviceOrigin(value: string, name: string, protocols: readonly string[]): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute service origin.`);
  }
  if (
    !protocols.includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(`${name} must be a pathless ${protocols.join(" or ")} service origin.`);
  }
  return url.origin;
}

function publicAuthentikOrigin(value: string): string {
  const origin = serviceOrigin(value, "AUTHENTIK_PUBLIC_URL", ["http:", "https:"]);
  const url = new URL(origin);
  const localDevelopmentHost =
    url.hostname === "localhost" ||
    url.hostname.endsWith(".localhost") ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]";
  if (url.protocol !== "https:" && !localDevelopmentHost) {
    throw new Error(
      "AUTHENTIK_PUBLIC_URL must use https outside an explicit localhost development origin.",
    );
  }
  return origin;
}

function serviceEndpoint(
  value: string,
  name: string,
  protocols: readonly string[],
  pathname: string,
): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute service URL.`);
  }
  if (
    !protocols.includes(parsed.protocol) ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== pathname ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.toString() !== value
  ) {
    throw new Error(`${name} must be one canonical ${pathname} service endpoint.`);
  }
  return value;
}

function adminWebSocketUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("PLAY_ADMIN_WS_URL must be an absolute WebSocket URL.");
  }
  if (
    !["ws:", "wss:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/ws/admin/rooms" ||
    url.search ||
    url.hash
  ) {
    throw new Error("PLAY_ADMIN_WS_URL must use ws/wss and the exact /ws/admin/rooms path.");
  }
  return url.toString();
}

/** Keep each internal credential scoped to exactly one authority. */
function assertDistinctAuthorities(authorities: ReadonlyArray<readonly [string, string]>): void {
  for (let left = 0; left < authorities.length; left += 1) {
    for (let right = left + 1; right < authorities.length; right += 1) {
      const [leftName, leftValue] = authorities[left]!;
      const [rightName, rightValue] = authorities[right]!;
      if (leftValue === rightValue) {
        throw new Error(`${leftName} and ${rightName} must use distinct secrets.`);
      }
    }
  }
}
