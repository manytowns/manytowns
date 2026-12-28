import { randomUUID } from "node:crypto";

export interface ReleaseFreezeClientConfig {
  statusUrl: string;
  statusToken: string;
  mutationToken: string;
  holderEpoch: string;
}

export class ReleaseFreezeActiveError extends Error {
  constructor() {
    super("Release activation is in progress; overlay policy changes are temporarily frozen.");
    this.name = "ReleaseFreezeActiveError";
  }
}

export class ReleaseMutationAuthorityError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ReleaseMutationAuthorityError";
  }
}

export class ReleaseMutationCompletionUncertainError extends ReleaseMutationAuthorityError {
  constructor(options?: ErrorOptions) {
    super(
      "The write committed, but its release mutation lease could not be closed. Do not retry; operator reconciliation is required.",
      options,
    );
    this.name = "ReleaseMutationCompletionUncertainError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const MUTATION_RESULT_KEYS = [
  "schemaVersion",
  "environment",
  "scope",
  "holder",
  "holderEpoch",
  "requestId",
  "leaseId",
  "disposition",
  "acquiredAt",
  "releasedAt",
] as const;

interface StaffMutationLease {
  requestId: string;
  leaseId: string;
  acquiredAt: string;
}

function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
    ? record
    : null;
}

function mutationEndpoint(config: ReleaseFreezeClientConfig, action: "begin" | "end"): string {
  const url = new URL(config.statusUrl);
  url.pathname = `/internal/mutations/${action}`;
  url.search = "";
  url.hash = "";
  return url.href;
}

async function responseJson(response: Response): Promise<unknown> {
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > 32_768) {
    throw new ReleaseMutationAuthorityError(
      "release mutation authority returned an invalid response",
    );
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
}

async function mutationCommand(
  config: ReleaseFreezeClientConfig,
  action: "begin" | "end",
  requestId: string,
  fetchImpl: typeof fetch,
): Promise<StaffMutationLease> {
  let response: Response;
  try {
    response = await fetchImpl(mutationEndpoint(config, action), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.mutationToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        schemaVersion: "release-staff-mutation-command@2",
        environment: "preview",
        scope: "world-state",
        holder: "api",
        holderEpoch: config.holderEpoch,
        requestId,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new ReleaseMutationAuthorityError(
      "Release mutation authority is unavailable; write denied.",
    );
  }

  let raw: unknown;
  try {
    raw = await responseJson(response);
  } catch {
    throw new ReleaseMutationAuthorityError(
      "Release mutation authority returned an invalid response; write denied.",
    );
  }
  if (response.redirected || response.url !== mutationEndpoint(config, action)) {
    throw new ReleaseMutationAuthorityError(
      "Release mutation authority redirected unexpectedly; write denied.",
    );
  }
  if (!response.ok) {
    const error = exactObject(raw, ["error"]);
    if (action === "begin" && response.status === 409 && error?.error === "freeze_active") {
      throw new ReleaseFreezeActiveError();
    }
    throw new ReleaseMutationAuthorityError("Release mutation authority rejected the write.");
  }

  const result = exactObject(raw, MUTATION_RESULT_KEYS);
  const dispositions = action === "begin" ? ["created", "existing"] : ["released", "existing"];
  if (
    result?.schemaVersion !== "release-staff-mutation-result@2" ||
    result.environment !== "preview" ||
    result.scope !== "world-state" ||
    result.holder !== "api" ||
    result.holderEpoch !== config.holderEpoch ||
    result.requestId !== requestId ||
    typeof result.leaseId !== "string" ||
    !UUID.test(result.leaseId) ||
    !dispositions.includes(String(result.disposition)) ||
    typeof result.acquiredAt !== "string" ||
    new Date(result.acquiredAt).toISOString() !== result.acquiredAt ||
    (action === "begin"
      ? result.releasedAt !== null
      : typeof result.releasedAt !== "string" ||
        new Date(result.releasedAt).toISOString() !== result.releasedAt)
  ) {
    throw new ReleaseMutationAuthorityError(
      "Release mutation authority returned an invalid receipt; write denied.",
    );
  }
  return {
    requestId,
    leaseId: result.leaseId,
    acquiredAt: result.acquiredAt,
  };
}

/**
 * Admit one staff mutation through the central Postgres barrier. Successful
 * freeze acquisition serializes after all earlier leases have ended and before
 * any later begin, so this callback cannot straddle the release boundary.
 */
export async function withReleaseStaffMutation<T>(
  config: ReleaseFreezeClientConfig,
  work: () => Promise<T>,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const requestId = randomUUID();
  await mutationCommand(config, "begin", requestId, fetchImpl);
  let completed = false;
  try {
    const result = await work();
    completed = true;
    return result;
  } finally {
    try {
      await mutationCommand(config, "end", requestId, fetchImpl);
    } catch (error) {
      if (completed) {
        throw new ReleaseMutationCompletionUncertainError({ cause: error });
      }
      throw error;
    }
  }
}

export interface ActiveReleaseFreeze {
  approvalId: string;
  recordSha256: string;
  envelopeSha256: string;
  archiveSha256: string;
  targetSha256: string;
  targetNamespace: "maps";
  playOrigin: string;
  appOrigin: string;
  mapStorageOrigin: string;
  /** Only while a release made with the old Matrix chat server is going out (R253). */
  matrixDomain?: string;
  databaseHost: string;
  databasePort: string;
  databaseName: string;
  worldId: string;
  worldSlug: string;
  acquiredAt: string;
  latestExecutionPhase:
    | "freeze-acquired"
    | "source-intent"
    | "source-verified"
    | "publication-intent"
    | "publication-verified"
    | "runtime-intent"
    | "runtime-verified"
    | "completed";
  activePublicationOperation: {
    operationId: string;
    requestId: string;
    approvalId: string;
    recordSha256: string;
    acquiredAt: string;
  } | null;
}

const RELEASE_EXECUTION_PHASES = new Set<ActiveReleaseFreeze["latestExecutionPhase"]>([
  "freeze-acquired",
  "source-intent",
  "source-verified",
  "publication-intent",
  "publication-verified",
  "runtime-intent",
  "runtime-verified",
  "completed",
]);

function canonicalHttpsOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === "" &&
      url.origin === value
    );
  } catch {
    return false;
  }
}

function isCanonicalIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString() === value;
}

function isBoundedPlainString(value: unknown, maximum: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximum &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function isCanonicalTcpPort(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,4}$/u.test(value) && Number(value) <= 65_535;
}

function parseActiveFreeze(raw: unknown): ActiveReleaseFreeze | null {
  const base =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (!base || base.schemaVersion !== "release-freeze-status@1" || base.environment !== "preview") {
    throw new Error("Release freeze status is invalid; write denied.");
  }
  if (base.active === false) {
    if (!exactObject(base, ["schemaVersion", "environment", "active"])) {
      throw new Error("Release freeze status is invalid; write denied.");
    }
    return null;
  }
  const oldChat = "matrixDomain" in base;
  const active = exactObject(base, [
    "schemaVersion",
    "environment",
    "active",
    "approvalId",
    "recordSha256",
    "envelopeSha256",
    "archiveSha256",
    "targetSha256",
    "targetNamespace",
    "playOrigin",
    "appOrigin",
    "mapStorageOrigin",
    ...(oldChat ? ["matrixDomain"] : []),
    "databaseHost",
    "databasePort",
    "databaseName",
    "worldId",
    "worldSlug",
    "acquiredAt",
    "latestExecutionPhase",
    "activePublicationOperation",
  ]);
  let canonicalMatrixDomain = !oldChat;
  if (typeof active?.matrixDomain === "string") {
    try {
      const matrix = new URL(`https://${active.matrixDomain}`);
      canonicalMatrixDomain = matrix.host === active.matrixDomain && matrix.pathname === "/";
    } catch {
      canonicalMatrixDomain = false;
    }
  }
  const publicationOperation =
    active?.activePublicationOperation === null
      ? null
      : exactObject(active?.activePublicationOperation, [
          "operationId",
          "requestId",
          "approvalId",
          "recordSha256",
          "acquiredAt",
        ]);
  if (
    active?.active !== true ||
    typeof active.approvalId !== "string" ||
    !UUID.test(active.approvalId) ||
    typeof active.recordSha256 !== "string" ||
    !SHA256.test(active.recordSha256) ||
    typeof active.envelopeSha256 !== "string" ||
    !SHA256.test(active.envelopeSha256) ||
    typeof active.archiveSha256 !== "string" ||
    !SHA256.test(active.archiveSha256) ||
    typeof active.targetSha256 !== "string" ||
    !SHA256.test(active.targetSha256) ||
    active.targetNamespace !== "maps" ||
    !canonicalHttpsOrigin(active.playOrigin) ||
    !canonicalHttpsOrigin(active.appOrigin) ||
    !canonicalHttpsOrigin(active.mapStorageOrigin) ||
    !canonicalMatrixDomain ||
    !isBoundedPlainString(active.databaseHost, 255) ||
    !isCanonicalTcpPort(active.databasePort) ||
    !isBoundedPlainString(active.databaseName, 255) ||
    typeof active.worldId !== "string" ||
    !UUID.test(active.worldId) ||
    typeof active.worldSlug !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u.test(active.worldSlug) ||
    !isCanonicalIsoTimestamp(active.acquiredAt) ||
    typeof active.latestExecutionPhase !== "string" ||
    !RELEASE_EXECUTION_PHASES.has(
      active.latestExecutionPhase as ActiveReleaseFreeze["latestExecutionPhase"],
    ) ||
    (active.activePublicationOperation !== null &&
      (!publicationOperation ||
        typeof publicationOperation.operationId !== "string" ||
        !UUID.test(publicationOperation.operationId) ||
        typeof publicationOperation.requestId !== "string" ||
        !UUID.test(publicationOperation.requestId) ||
        publicationOperation.approvalId !== active.approvalId ||
        publicationOperation.recordSha256 !== active.recordSha256 ||
        !isCanonicalIsoTimestamp(publicationOperation.acquiredAt)))
  ) {
    throw new Error("Release freeze status is invalid; write denied.");
  }
  return {
    approvalId: active.approvalId,
    recordSha256: active.recordSha256,
    envelopeSha256: active.envelopeSha256,
    archiveSha256: active.archiveSha256,
    targetSha256: active.targetSha256,
    targetNamespace: "maps",
    playOrigin: active.playOrigin,
    appOrigin: active.appOrigin,
    mapStorageOrigin: active.mapStorageOrigin,
    ...(oldChat ? { matrixDomain: active.matrixDomain as string } : {}),
    databaseHost: active.databaseHost,
    databasePort: active.databasePort,
    databaseName: active.databaseName,
    worldId: active.worldId,
    worldSlug: active.worldSlug,
    acquiredAt: active.acquiredAt,
    latestExecutionPhase:
      active.latestExecutionPhase as ActiveReleaseFreeze["latestExecutionPhase"],
    activePublicationOperation: publicationOperation
      ? {
          operationId: publicationOperation.operationId as string,
          requestId: publicationOperation.requestId as string,
          approvalId: publicationOperation.approvalId as string,
          recordSha256: publicationOperation.recordSha256 as string,
          acquiredAt: publicationOperation.acquiredAt as string,
        }
      : null,
  };
}

export async function getActiveReleaseFreeze(
  config: ReleaseFreezeClientConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<ActiveReleaseFreeze | null> {
  let response: Response;
  try {
    response = await fetchImpl(config.statusUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${config.statusToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    throw new Error("Release freeze status is unavailable; write denied.");
  }
  if (!response.ok || response.redirected || response.url !== config.statusUrl) {
    throw new Error("Release freeze status was rejected; write denied.");
  }
  let raw: unknown;
  try {
    raw = await responseJson(response);
  } catch {
    throw new Error("Release freeze status is invalid; write denied.");
  }
  return parseActiveFreeze(raw);
}

export async function assertOverlayPolicyMutable(
  config: ReleaseFreezeClientConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  if (await getActiveReleaseFreeze(config, fetchImpl)) throw new ReleaseFreezeActiveError();
}
