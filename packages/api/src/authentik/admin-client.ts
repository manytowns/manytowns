/**
 * Narrow Authentik 2026.5 admin boundary used by the player console.
 *
 * Keep Authentik paths and response validation in this module. Callers receive
 * presentation-safe identity data; the bearer credential never leaves the
 * request closure and is never included in thrown errors.
 */
import { outsideIdentity } from "../outside-identity.ts";

export const AUTHENTIK_API_VERSION = "2026.5";
export const PLAYER_MANAGEMENT_SERVICE_ACCOUNT = "manytowns-player-management";
/**
 * Marks an account as a managed NPC. This attribute is the containment boundary
 * for possession: the Authentik flow's policy logs in a pending user only when it
 * is present, so a real player must never acquire it.
 */
export const AUTHENTIK_NPC_MARKER_ATTRIBUTE = "manytowns_npc";
const CANONICAL_SESSION_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const NPC_SERVICE_ACCOUNT_PATH = "goauthentik.io/service-accounts";
const NPC_TOKEN_EXPIRING_ATTRIBUTE = "goauthentik.io/user/token-expires";
const NPC_RUNTIME_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export type AuthentikUserType =
  "internal" | "external" | "service_account" | "internal_service_account";

export interface AuthentikUser {
  pk: number;
  username: string;
  name: string;
  isActive: boolean;
  lastLogin: string | null;
  dateJoined: string;
  isSuperuser: boolean;
  email: string;
  uid: string;
  path: string;
  type: AuthentikUserType;
  uuid: string;
  lastUpdated: string | null;
  /** The address the game's own sign-in gave last. */
  sourceEmail?: string | null;
  /** "invalid" separates a malformed marker from an absent one; neither grants possession. */
  managedNpcMarker?: "present" | "absent" | "invalid";
}

export interface AuthentikSourceConnection {
  pk: number;
  userPk: number;
  sourcePk: string;
  sourceSlug: string;
  sourceName: string;
  sourceComponent: string;
  sourceModel: string;
  identifier: string;
  created: string;
  lastUpdated: string;
}

export interface AuthentikSession {
  uuid: string;
  current: boolean;
  userPk: number;
  lastIp: string;
  lastUserAgent: string;
  lastUsed: string;
  expires: string;
}

export interface AuthentikUserPatch {
  email?: string;
  name?: string;
  isActive?: boolean;
}

export interface AuthentikUserCreate {
  username: string;
  email: string;
  name: string;
}

export interface AuthentikNpcIdentityCreate {
  username: string;
}

export interface AuthentikAdminClient {
  listUsers(signal?: AbortSignal): Promise<AuthentikUser[]>;
  createUser(input: AuthentikUserCreate, signal?: AbortSignal): Promise<AuthentikUser>;
  createNpcIdentity(
    input: AuthentikNpcIdentityCreate,
    signal?: AbortSignal,
  ): Promise<AuthentikUser>;
  getUser(userPk: number, signal?: AbortSignal): Promise<AuthentikUser>;
  listSourceConnections(options?: {
    userPk?: number;
    sourceSlug?: string;
    signal?: AbortSignal;
  }): Promise<AuthentikSourceConnection[]>;
  listAllSessions(signal?: AbortSignal): Promise<AuthentikSession[]>;
  listSessions(userPk: number, signal?: AbortSignal): Promise<AuthentikSession[]>;
  getSession(sessionUuid: string, signal?: AbortSignal): Promise<AuthentikSession>;
  patchUser(
    userPk: number,
    patch: AuthentikUserPatch,
    signal?: AbortSignal,
  ): Promise<AuthentikUser>;
  deleteUser(userPk: number, signal?: AbortSignal): Promise<void>;
  deleteSourceConnection(connectionPk: number, signal?: AbortSignal): Promise<void>;
  revokeUserSessions(userPk: number, signal?: AbortSignal): Promise<number>;
  markNewManagedNpc(userPk: number, signal?: AbortSignal): Promise<AuthentikUser>;
}

export interface AuthentikAdminClientOptions {
  apiUrl: string;
  apiToken: string;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
}

export class AuthentikAdminError extends Error {
  readonly statusCode: number | null;
  readonly operation: string;

  constructor(operation: string, message: string, statusCode: number | null = null) {
    super(message);
    this.name = "AuthentikAdminError";
    this.operation = operation;
    this.statusCode = statusCode;
  }
}

interface Pagination {
  current: number;
  totalPages: number;
}

interface Page<T> {
  pagination: Pagination;
  results: T[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(record: Record<string, unknown>, key: string): unknown {
  if (!Object.hasOwn(record, key)) {
    throw new AuthentikAdminError("decode", `Authentik response is missing ${key}.`);
  }
  return record[key];
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = field(record, key);
  if (typeof value !== "string") {
    throw new AuthentikAdminError("decode", `Authentik response has invalid ${key}.`);
  }
  return value;
}

function optionalString(record: Record<string, unknown>, key: string, fallback = ""): string {
  const value = record[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") {
    throw new AuthentikAdminError("decode", `Authentik response has invalid ${key}.`);
  }
  return value;
}

function nullableString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new AuthentikAdminError("decode", `Authentik response has invalid ${key}.`);
  }
  return value;
}

function numberField(record: Record<string, unknown>, key: string): number {
  const value = field(record, key);
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new AuthentikAdminError("decode", `Authentik response has invalid ${key}.`);
  }
  return value;
}

function booleanField(record: Record<string, unknown>, key: string, fallback?: boolean): boolean {
  const value = record[key];
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "boolean") {
    throw new AuthentikAdminError("decode", `Authentik response has invalid ${key}.`);
  }
  return value;
}

function dateString(value: string | null, key: string): string | null {
  if (value !== null && !Number.isFinite(Date.parse(value))) {
    throw new AuthentikAdminError("decode", `Authentik response has invalid ${key}.`);
  }
  return value;
}

function userAttributes(record: Record<string, unknown>): Record<string, unknown> {
  const attributes = record.attributes;
  if (attributes === undefined || attributes === null) return {};
  if (!isRecord(attributes)) {
    throw new AuthentikAdminError("decode", "Authentik response has invalid attributes.");
  }
  return attributes;
}

function sourceEmail(record: Record<string, unknown>): string | null {
  const attributes = userAttributes(record);
  const attribute = outsideIdentity()?.source.emailAttribute;
  const value = attribute && attributes[attribute];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new AuthentikAdminError(
      "decode",
      `Authentik response has invalid attributes.${attribute}.`,
    );
  }
  return value;
}

function managedNpcMarker(
  record: Record<string, unknown>,
): NonNullable<AuthentikUser["managedNpcMarker"]> {
  const attributes = userAttributes(record);
  if (!Object.hasOwn(attributes, AUTHENTIK_NPC_MARKER_ATTRIBUTE)) return "absent";
  return attributes[AUTHENTIK_NPC_MARKER_ATTRIBUTE] === true ? "present" : "invalid";
}

function parseUser(value: unknown): AuthentikUser {
  if (!isRecord(value)) {
    throw new AuthentikAdminError("decode", "Authentik returned an invalid user.");
  }
  const type = stringField(value, "type");
  if (
    type !== "internal" &&
    type !== "external" &&
    type !== "service_account" &&
    type !== "internal_service_account"
  ) {
    throw new AuthentikAdminError("decode", "Authentik returned an unknown user type.");
  }
  return {
    pk: numberField(value, "pk"),
    username: stringField(value, "username"),
    name: stringField(value, "name"),
    isActive: booleanField(value, "is_active"),
    lastLogin: dateString(nullableString(value, "last_login"), "last_login"),
    dateJoined: dateString(stringField(value, "date_joined"), "date_joined")!,
    isSuperuser: booleanField(value, "is_superuser"),
    email: optionalString(value, "email"),
    uid: stringField(value, "uid"),
    path: optionalString(value, "path"),
    type,
    uuid: stringField(value, "uuid"),
    lastUpdated: dateString(nullableString(value, "last_updated"), "last_updated"),
    sourceEmail: sourceEmail(value),
    managedNpcMarker: managedNpcMarker(value),
  };
}

function parseMutationUser(
  operation: "create user" | "update user",
  value: unknown,
): AuthentikUser {
  try {
    return parseUser(value);
  } catch (error) {
    if (error instanceof AuthentikAdminError) {
      throw new AuthentikAdminError(
        operation,
        `Authentik ${operation} accepted the mutation but returned invalid user data.`,
      );
    }
    throw error;
  }
}

function assertCreatedUserMatches(user: AuthentikUser, input: AuthentikUserCreate): AuthentikUser {
  if (
    user.username !== input.username ||
    user.email !== input.email ||
    user.name !== input.name ||
    !user.isActive ||
    user.type !== "internal" ||
    user.path !== "users/staff"
  ) {
    throw new AuthentikAdminError(
      "create user",
      "Authentik accepted the create user mutation but returned a different user.",
    );
  }
  return user;
}

function assertUpdatedUserMatches(
  user: AuthentikUser,
  userPk: number,
  patch: AuthentikUserPatch,
): AuthentikUser {
  if (
    user.pk !== userPk ||
    (patch.email !== undefined && user.email !== patch.email) ||
    (patch.name !== undefined && user.name !== patch.name) ||
    (patch.isActive !== undefined && user.isActive !== patch.isActive)
  ) {
    throw new AuthentikAdminError(
      "update user",
      "Authentik accepted the update user mutation but returned a different user.",
    );
  }
  return user;
}

function parseSourceConnection(value: unknown): AuthentikSourceConnection {
  if (!isRecord(value) || !isRecord(value.source_obj)) {
    throw new AuthentikAdminError("decode", "Authentik returned an invalid source connection.");
  }
  const source = value.source_obj;
  return {
    pk: numberField(value, "pk"),
    userPk: numberField(value, "user"),
    sourcePk: stringField(value, "source"),
    sourceSlug: stringField(source, "slug"),
    sourceName: stringField(source, "name"),
    sourceComponent: stringField(source, "component"),
    sourceModel: stringField(source, "meta_model_name"),
    identifier: stringField(value, "identifier"),
    created: dateString(stringField(value, "created"), "created")!,
    lastUpdated: dateString(stringField(value, "last_updated"), "last_updated")!,
  };
}

function parseSession(value: unknown): AuthentikSession {
  if (!isRecord(value)) {
    throw new AuthentikAdminError("decode", "Authentik returned an invalid session.");
  }
  const uuid = optionalString(value, "uuid");
  // A possession lease binds one exact session id, so a non-canonical uuid must
  // not round-trip into that binding.
  if (!uuid || !CANONICAL_SESSION_UUID.test(uuid)) {
    throw new AuthentikAdminError(
      "decode",
      "Authentik returned a session without a canonical UUIDv4.",
    );
  }
  return {
    uuid,
    current: booleanField(value, "current"),
    userPk: numberField(value, "user"),
    lastIp: stringField(value, "last_ip"),
    lastUserAgent: stringField(value, "last_user_agent"),
    lastUsed: dateString(stringField(value, "last_used"), "last_used")!,
    expires: dateString(stringField(value, "expires"), "expires")!,
  };
}

function requireServiceAccountIdentity(value: unknown): void {
  if (!isRecord(value) || !isRecord(value.user)) {
    throw new AuthentikAdminError(
      "verify service account",
      "Authentik returned invalid token identity data.",
    );
  }
  if (value.original !== undefined && value.original !== null) {
    throw new AuthentikAdminError(
      "verify service account",
      "Authentik impersonation tokens cannot administer player identities.",
    );
  }
  const user = value.user;
  if (
    stringField(user, "username") !== PLAYER_MANAGEMENT_SERVICE_ACCOUNT ||
    optionalString(user, "type", "") !== "service_account" ||
    booleanField(user, "is_superuser")
  ) {
    throw new AuthentikAdminError(
      "verify service account",
      `Authentik token must belong to the non-superuser ${PLAYER_MANAGEMENT_SERVICE_ACCOUNT} service account.`,
    );
  }
}

function parsePage<T>(value: unknown, parseResult: (result: unknown) => T): Page<T> {
  if (!isRecord(value) || !isRecord(value.pagination) || !Array.isArray(value.results)) {
    throw new AuthentikAdminError("decode", "Authentik returned an invalid paginated response.");
  }
  const current = numberField(value.pagination, "current");
  const totalPages = numberField(value.pagination, "total_pages");
  if (current < 1 || totalPages < 0 || current > Math.max(totalPages, 1)) {
    throw new AuthentikAdminError("decode", "Authentik returned invalid pagination metadata.");
  }
  return {
    pagination: { current, totalPages },
    results: value.results.map(parseResult),
  };
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new AuthentikAdminError("input", `${label} must be a positive integer.`);
  }
  return value;
}

function validatedNpcRuntimeKey(runtimeKey: string): string {
  if (!NPC_RUNTIME_KEY_PATTERN.test(runtimeKey)) {
    throw new AuthentikAdminError(
      "input",
      "NPC runtime key must contain lowercase letters or digits separated by single hyphens.",
    );
  }
  return runtimeKey;
}

function runtimeKeyFromNpcUsername(username: string): string {
  if (!username.startsWith("npc-")) {
    throw new AuthentikAdminError("input", "NPC username must start with npc-.");
  }
  return validatedNpcRuntimeKey(username.slice(4));
}

function npcUsername(runtimeKey: string): string {
  return `npc-${validatedNpcRuntimeKey(runtimeKey)}`;
}

function apiRoot(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/u, "");
  if (!trimmed) throw new AuthentikAdminError("config", "Authentik API URL is empty.");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AuthentikAdminError("config", "Authentik API URL is invalid.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AuthentikAdminError("config", "Authentik API URL must use HTTP or HTTPS.");
  }
  return trimmed.endsWith("/api/v3") ? trimmed : `${trimmed}/api/v3`;
}

function safeUpstreamDetail(value: unknown): string {
  if (!isRecord(value)) return "";
  const detail = value.detail;
  if (typeof detail === "string") return detail.slice(0, 500);
  const errors = Object.entries(value)
    .filter(([, item]) => typeof item === "string" || Array.isArray(item))
    .slice(0, 4)
    .map(([key, item]) => `${key}: ${String(item).slice(0, 200)}`)
    .join("; ");
  return errors.slice(0, 500);
}

export function createAuthentikAdminClient(
  options: AuthentikAdminClientOptions,
): AuthentikAdminClient {
  const root = apiRoot(options.apiUrl);
  const token = options.apiToken.trim();
  if (!token) throw new AuthentikAdminError("config", "Authentik API token is empty.");
  const fetchImpl = options.fetchImpl ?? fetch;
  const requestTimeoutMs =
    Number.isSafeInteger(options.requestTimeoutMs) &&
    options.requestTimeoutMs! >= 250 &&
    options.requestTimeoutMs! <= 60_000
      ? options.requestTimeoutMs!
      : 10_000;

  const request = async (
    operation: string,
    path: string,
    init: RequestInit,
    expectedStatus: number,
    includeErrorDetail = true,
  ): Promise<unknown> => {
    let response: Response;
    const controller = new AbortController();
    const upstreamSignal = init.signal;
    const abortFromCaller = () => controller.abort(upstreamSignal?.reason);
    if (upstreamSignal?.aborted) abortFromCaller();
    else upstreamSignal?.addEventListener("abort", abortFromCaller, { once: true });
    const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      response = await fetchImpl(`${root}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
          ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
          ...init.headers,
        },
      });
      if (response.status !== expectedStatus) {
        let detail = "";
        if (includeErrorDetail) {
          try {
            detail = safeUpstreamDetail(await response.json());
          } catch {
            // An HTML proxy error is deliberately not copied into staff-facing output.
          }
        }
        throw new AuthentikAdminError(
          operation,
          `Authentik ${operation} failed with HTTP ${response.status}${includeErrorDetail && detail ? `: ${detail}` : "."}`,
          // Only an ordinary rejecting 4xx response proves that Authentik did
          // not apply a mutation. Unexpected success, timeout, redirect, and
          // server/gateway responses remain commit-ambiguous to callers.
          response.status >= 400 && response.status < 500 && response.status !== 408
            ? response.status
            : null,
        );
      }
      if (expectedStatus === 204) return undefined;
      try {
        return await response.json();
      } catch {
        throw new AuthentikAdminError(operation, `Authentik ${operation} returned invalid JSON.`);
      }
    } catch (error) {
      if (error instanceof AuthentikAdminError) throw error;
      throw new AuthentikAdminError(operation, `Authentik ${operation} network request failed.`);
    } finally {
      clearTimeout(timeout);
      upstreamSignal?.removeEventListener("abort", abortFromCaller);
    }
  };

  const listAll = async <T>(
    operation: string,
    path: string,
    parseResult: (value: unknown) => T,
    signal?: AbortSignal,
  ): Promise<T[]> => {
    const results: T[] = [];
    for (let page = 1; page <= 10_000; page += 1) {
      const join = path.includes("?") ? "&" : "?";
      const value = await request(
        operation,
        `${path}${join}page=${page}&page_size=100`,
        { method: "GET", signal },
        200,
      );
      const parsed = parsePage(value, parseResult);
      if (parsed.pagination.current !== page) {
        throw new AuthentikAdminError(operation, "Authentik pagination did not advance.");
      }
      results.push(...parsed.results);
      if (page >= parsed.pagination.totalPages) return results;
    }
    throw new AuthentikAdminError(operation, "Authentik pagination exceeded the safety limit.");
  };

  let verifiedAuthority: Promise<void> | undefined;
  const verifyAuthority = (signal?: AbortSignal): Promise<void> => {
    if (!verifiedAuthority) {
      const attempt = request(
        "verify service account",
        "/core/users/me/",
        { method: "GET", signal },
        200,
      ).then(requireServiceAccountIdentity);
      verifiedAuthority = attempt;
      void attempt.catch(() => {
        if (verifiedAuthority === attempt) verifiedAuthority = undefined;
      });
    }
    return verifiedAuthority;
  };

  const authorized = async <T>(signal: AbortSignal | undefined, operation: () => Promise<T>) => {
    await verifyAuthority(signal);
    return operation();
  };

  // Only a verified service-account creation receipt grants marking authority,
  // and only while that creation is in progress. Never recover it by username.
  const freshNpcIdentities = new Map<
    number,
    {
      user: AuthentikUser;
      attributes: Record<string, unknown>;
    }
  >();
  const sameAttributes = (
    actual: Record<string, unknown>,
    expected: Record<string, unknown>,
  ): boolean =>
    Object.keys(actual).length === Object.keys(expected).length &&
    Object.keys(expected).every(
      (key) => Object.hasOwn(actual, key) && actual[key] === expected[key],
    );
  const sameNpcIdentity = (user: AuthentikUser, created: AuthentikUser): boolean =>
    user.pk === created.pk &&
    user.uid === created.uid &&
    user.uuid === created.uuid &&
    user.username === created.username &&
    user.name === created.name &&
    user.email === created.email &&
    user.type === created.type &&
    user.path === created.path &&
    user.isActive &&
    !user.isSuperuser;

  const client: AuthentikAdminClient = {
    listUsers: (signal) =>
      authorized(signal, () => listAll("list users", "/core/users/", parseUser, signal)),

    createUser(input, signal) {
      return authorized(signal, async () =>
        assertCreatedUserMatches(
          parseMutationUser(
            "create user",
            await request(
              "create user",
              "/core/users/",
              {
                method: "POST",
                body: JSON.stringify({
                  username: input.username,
                  email: input.email,
                  name: input.name,
                  is_active: true,
                  type: "internal",
                  path: "users/staff",
                }),
                signal,
              },
              201,
            ),
          ),
          input,
        ),
      );
    },

    createNpcIdentity(input, signal) {
      const runtimeKey = runtimeKeyFromNpcUsername(input.username);
      const username = npcUsername(runtimeKey);
      return authorized(signal, async () => {
        const value = await request(
          "create NPC identity",
          "/core/users/service_account/",
          {
            method: "POST",
            body: JSON.stringify({
              name: username,
              create_group: false,
              expiring: false,
            }),
            signal,
          },
          200,
          // A malformed upstream response could contain the one-time key.
          // Keep all errors from this credential-producing endpoint generic.
          false,
        );

        let userPk: number;
        let userUid: string;
        try {
          if (!isRecord(value) || Object.hasOwn(value, "group_pk")) {
            throw new Error("invalid creation receipt");
          }
          if (stringField(value, "username") !== username) {
            throw new Error("mismatched username");
          }
          userPk = positiveInteger(numberField(value, "user_pk"), "Created user id");
          userUid = stringField(value, "user_uid");
          if (!userUid || !stringField(value, "token")) {
            throw new Error("invalid creation receipt");
          }
        } catch {
          throw new AuthentikAdminError(
            "create NPC identity",
            "Authentik accepted the NPC identity mutation but returned invalid creation data.",
          );
        }

        let user: AuthentikUser;
        let attributes: Record<string, unknown>;
        try {
          const userValue = await request(
            "verify created NPC identity",
            `/core/users/${userPk}/`,
            { method: "GET", signal },
            200,
          );
          user = parseUser(userValue);
          if (!isRecord(userValue)) throw new Error("invalid created user");
          attributes = userAttributes(userValue);
          // Authentik's service-account serializer stores the requested
          // expiring:false as this Boolean attribute. Legacy empty maps are
          // also valid; no other attributes grant fresh marking authority.
          if (
            !Object.entries(attributes).every(
              ([key, value]) => key === NPC_TOKEN_EXPIRING_ATTRIBUTE && value === false,
            )
          )
            throw new Error("unexpected created NPC attributes");
        } catch {
          throw new AuthentikAdminError(
            "create NPC identity",
            "Authentik accepted the NPC identity mutation but the created user could not be verified.",
          );
        }
        if (
          user.pk !== userPk ||
          user.uid !== userUid ||
          user.username !== username ||
          user.name !== username ||
          !user.isActive ||
          user.isSuperuser ||
          user.type !== "service_account" ||
          user.path !== NPC_SERVICE_ACCOUNT_PATH
        ) {
          throw new AuthentikAdminError(
            "create NPC identity",
            "Authentik accepted the NPC identity mutation but returned a different user.",
          );
        }
        freshNpcIdentities.set(userPk, { user, attributes: { ...attributes } });
        try {
          return await client.markNewManagedNpc(userPk, signal);
        } catch {
          // The account was already created. Even a marker 4xx cannot prove
          // the whole creation was rejected or authorize a name-based retry.
          throw new AuthentikAdminError(
            "create NPC identity",
            "Authentik accepted the NPC identity mutation but its managed marker could not be confirmed.",
          );
        } finally {
          freshNpcIdentities.delete(userPk);
        }
      });
    },

    async getUser(userPk, signal) {
      const pk = positiveInteger(userPk, "User id");
      return authorized(signal, async () =>
        parseUser(await request("read user", `/core/users/${pk}/`, { method: "GET", signal }, 200)),
      );
    },

    listSourceConnections(options = {}) {
      const query = new URLSearchParams();
      if (options.userPk !== undefined) {
        query.set("user", String(positiveInteger(options.userPk, "User id")));
      }
      if (options.sourceSlug) query.set("source__slug", options.sourceSlug);
      const suffix = query.size ? `?${query}` : "";
      return authorized(options.signal, () =>
        listAll(
          "list source connections",
          `/sources/user_connections/all/${suffix}`,
          parseSourceConnection,
          options.signal,
        ),
      );
    },

    listAllSessions(signal) {
      return authorized(signal, () =>
        listAll("list sessions", "/core/authenticated_sessions/", parseSession, signal),
      );
    },

    getSession(sessionUuid, signal) {
      if (!CANONICAL_SESSION_UUID.test(sessionUuid)) {
        throw new AuthentikAdminError("input", "Session id must be a canonical UUIDv4.");
      }
      return authorized(signal, async () =>
        parseSession(
          await request(
            "read session",
            `/core/authenticated_sessions/${sessionUuid}/`,
            { method: "GET", signal },
            200,
          ),
        ),
      );
    },

    listSessions(userPk, signal) {
      const pk = positiveInteger(userPk, "User id");
      return authorized(signal, () =>
        listAll("list sessions", "/core/authenticated_sessions/", parseSession, signal).then(
          (sessions) => sessions.filter((session) => session.userPk === pk),
        ),
      );
    },

    async patchUser(userPk, patch, signal) {
      const pk = positiveInteger(userPk, "User id");
      const body: Record<string, string | boolean> = {};
      if (patch.email !== undefined) body.email = patch.email;
      if (patch.name !== undefined) body.name = patch.name;
      if (patch.isActive !== undefined) body.is_active = patch.isActive;
      if (Object.keys(body).length === 0) {
        throw new AuthentikAdminError("input", "At least one user field is required.");
      }
      return authorized(signal, async () =>
        assertUpdatedUserMatches(
          parseMutationUser(
            "update user",
            await request(
              "update user",
              `/core/users/${pk}/`,
              { method: "PATCH", body: JSON.stringify(body), signal },
              200,
            ),
          ),
          pk,
          patch,
        ),
      );
    },

    async deleteUser(userPk, signal) {
      const pk = positiveInteger(userPk, "User id");
      await authorized(signal, () =>
        request("delete user", `/core/users/${pk}/`, { method: "DELETE", signal }, 204),
      );
    },

    async deleteSourceConnection(connectionPk, signal) {
      const pk = positiveInteger(connectionPk, "Source connection id");
      await authorized(signal, () =>
        request(
          "delete source connection",
          `/sources/user_connections/all/${pk}/`,
          { method: "DELETE", signal },
          204,
        ),
      );
    },

    /**
     * Marks only the exact account this client has just created and verified.
     * Recheck its identity and attribute snapshot before writing, then verify
     * that the same identity retained its defaults and received the marker.
     */
    async markNewManagedNpc(userPk, signal) {
      const pk = positiveInteger(userPk, "User id");
      const created = freshNpcIdentities.get(pk);
      if (!created) {
        throw new AuthentikAdminError("mark managed NPC", "No verified fresh NPC creation.");
      }
      return authorized(signal, async () => {
        const currentValue = await request(
          "mark managed NPC",
          `/core/users/${pk}/`,
          { method: "GET", signal },
          200,
        );
        if (!isRecord(currentValue)) {
          throw new AuthentikAdminError("decode", "Authentik returned an invalid user.");
        }
        const current = parseUser(currentValue);
        if (
          !sameNpcIdentity(current, created.user) ||
          !sameAttributes(userAttributes(currentValue), created.attributes)
        ) {
          throw new AuthentikAdminError(
            "mark managed NPC",
            "The new managed NPC changed before its marker could be set.",
          );
        }
        const markedAttributes = { ...created.attributes, [AUTHENTIK_NPC_MARKER_ATTRIBUTE]: true };
        const updatedValue = await request(
          "mark managed NPC",
          `/core/users/${pk}/`,
          {
            method: "PATCH",
            body: JSON.stringify({
              attributes: markedAttributes,
            }),
            signal,
          },
          200,
        );
        const updated = parseMutationUser("update user", updatedValue);
        if (
          !sameNpcIdentity(updated, created.user) ||
          updated.managedNpcMarker !== "present" ||
          !isRecord(updatedValue) ||
          !sameAttributes(userAttributes(updatedValue), markedAttributes)
        ) {
          throw new AuthentikAdminError(
            "mark managed NPC",
            "Authentik accepted the NPC marker mutation but did not return the marked user.",
          );
        }
        return updated;
      });
    },

    async revokeUserSessions(userPk, signal) {
      const pk = positiveInteger(userPk, "User id");
      const value = await authorized(signal, () =>
        request(
          "revoke sessions",
          `/core/authenticated_sessions/bulk_delete/?user_pks=${pk}`,
          { method: "DELETE", signal },
          200,
        ),
      );
      try {
        if (!isRecord(value)) {
          throw new AuthentikAdminError("decode", "Authentik returned an invalid revoke result.");
        }
        const deleted = numberField(value, "deleted");
        if (deleted < 0) {
          throw new AuthentikAdminError("decode", "Authentik returned an invalid deleted count.");
        }
        return deleted;
      } catch (error) {
        if (error instanceof AuthentikAdminError) {
          throw new AuthentikAdminError(
            "revoke sessions",
            "Authentik revoke sessions accepted the mutation but returned invalid result data.",
          );
        }
        throw error;
      }
    },
  };
  return client;
}

export function isProtectedAuthentikUser(user: AuthentikUser): boolean {
  return (
    user.isSuperuser ||
    user.username.toLowerCase() === "akadmin" ||
    user.type === "service_account" ||
    user.type === "internal_service_account"
  );
}
