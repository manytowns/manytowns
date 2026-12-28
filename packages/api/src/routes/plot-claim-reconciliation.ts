import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { sql, type Db } from "@manytowns/db";
import {
  PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH,
  assertPlotClassificationParity,
  parsePlotClassificationManifestBytes,
  type PlotClassificationManifestV1,
} from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import {
  createDatabasePlotClaimStore,
  finalizePlotClaimReconciliation,
  preparePlotClaimReconciliation,
  type PlotClaimReconciliationResult,
  type WamByteSnapshot,
} from "@manytowns/wa-maps/tools/reconcile-plot-claims.ts";
import type { ApiConfig } from "../config.ts";
import { isCanonicalRoomStoragePath } from "../registry/room-path.ts";
import { matchesSecret } from "../secret-equality.ts";

const REQUEST_SCHEMA = "published-plot-claim-reconciliation@1" as const;
const RESPONSE_SCHEMA = "published-plot-claim-reconciliation-result@1" as const;
const MAX_REQUEST_BYTES = 1_000_000;
const MAX_WAM_COUNT = 512;
const MAX_WAM_BYTES = 16 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 256 * 1024 * 1024;
const MAX_CLASSIFICATION_BYTES = 1_000_000;
const MAX_INVENTORY_BYTES = 1_000_000;
const LIVE_SNAPSHOT_DEADLINE_MS = 30_000;
const LIVE_WAM_FETCH_CONCURRENCY = 8;
const SHA256 = /^[0-9a-f]{64}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
const CLAIM_DECISION_SCHEMA = "plot-claim-decision@1" as const;

interface PublishedWamDigest {
  path: string;
  sha256: string;
}

export interface PublishedWamDigestManifest {
  schemaVersion: typeof REQUEST_SCHEMA;
  wams: PublishedWamDigest[];
}

export interface PublishedPlotClaimReconciliationResponse {
  schemaVersion: typeof RESPONSE_SCHEMA;
  observed: number;
  inserted: number;
  released: number;
  violationCount: number;
}

export interface PublishedPlotClaimReconciliationInput {
  snapshot: WamByteSnapshot;
  classificationManifest: PlotClassificationManifestV1;
}

export interface PlotClaimReconciliationRouteOptions {
  fetchImpl?: typeof fetch;
  reconcile?: (
    input: PublishedPlotClaimReconciliationInput,
    assertStillAuthoritative: () => Promise<void>,
  ) => Promise<PlotClaimReconciliationResult>;
  claimDecision?: (input: PlotClaimDecisionInput) => Promise<boolean>;
}

export interface PlotClaimDecisionInput {
  roomPath: string;
  areaId: string;
  ownerId: string;
}

class CandidateNotLiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CandidateNotLiveError";
  }
}

function bytewiseCompare(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

function exactKeys(value: object, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort(bytewiseCompare);
  const sortedExpected = [...expected].sort(bytewiseCompare);
  return (
    actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index])
  );
}

export function parsePublishedWamDigestManifest(value: unknown): PublishedWamDigestManifest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (!exactKeys(value, ["schemaVersion", "wams"])) return null;
  const candidate = value as { schemaVersion?: unknown; wams?: unknown };
  if (candidate.schemaVersion !== REQUEST_SCHEMA || !Array.isArray(candidate.wams)) return null;
  if (candidate.wams.length === 0 || candidate.wams.length > MAX_WAM_COUNT) return null;

  const wams: PublishedWamDigest[] = [];
  for (const entry of candidate.wams) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    if (!exactKeys(entry, ["path", "sha256"])) return null;
    const { path, sha256 } = entry as { path?: unknown; sha256?: unknown };
    if (
      typeof path !== "string" ||
      !isCanonicalRoomStoragePath(path) ||
      typeof sha256 !== "string" ||
      !SHA256.test(sha256)
    ) {
      return null;
    }
    wams.push({ path, sha256 });
  }
  const sorted = [...wams].sort((left, right) => bytewiseCompare(left.path, right.path));
  if (
    wams.some(
      (entry, index) =>
        entry.path !== sorted[index]?.path || entry.sha256 !== sorted[index]?.sha256,
    ) ||
    new Set(wams.map((entry) => entry.path)).size !== wams.length
  ) {
    return null;
  }
  return { schemaVersion: REQUEST_SCHEMA, wams };
}

function mapStorageRoot(config: Pick<ApiConfig, "internalMapStorageUrl">): URL {
  let root: URL;
  try {
    root = new URL(config.internalMapStorageUrl);
  } catch {
    throw new Error("internal map-storage URL is invalid");
  }
  if (
    !["http:", "https:"].includes(root.protocol) ||
    root.username ||
    root.password ||
    (root.pathname !== "" && root.pathname !== "/") ||
    root.search ||
    root.hash
  ) {
    throw new Error("internal map-storage URL must be one root HTTP(S) origin");
  }
  root.pathname = "/";
  return root;
}

async function exactResponseBytes(
  fetchImpl: typeof fetch,
  url: URL,
  maxBytes: number,
  label: string,
  signal: AbortSignal,
  authorization?: string,
): Promise<Buffer> {
  const response = await fetchImpl(url, {
    credentials: "omit",
    headers: {
      "Cache-Control": "no-cache",
      ...(authorization ? { Authorization: authorization } : {}),
    },
    redirect: "error",
    signal,
  });
  if (response.redirected || (response.url !== "" && response.url !== url.href)) {
    throw new Error(`${label} redirected`);
  }
  if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}`);
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (!Number.isSafeInteger(length) || length < 0 || length > maxBytes) {
      throw new Error(`${label} exceeded its byte limit`);
    }
  }
  if (!response.body) throw new Error(`${label} returned no body`);
  const chunks: Buffer[] = [];
  let byteLength = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > maxBytes) {
        await reader.cancel(`${label} exceeded its byte limit`);
        throw new Error(`${label} exceeded its byte limit`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, byteLength);
  if (bytes.byteLength === 0) {
    throw new Error(`${label} was empty or exceeded its byte limit`);
  }
  return bytes;
}

async function exactLiveSnapshot(
  config: Pick<ApiConfig, "internalMapStorageUrl" | "registryActivationToken">,
  manifest: PublishedWamDigestManifest,
  fetchImpl: typeof fetch,
): Promise<PublishedPlotClaimReconciliationInput> {
  const root = mapStorageRoot(config);
  // One deadline bounds the complete inventory/WAM/classification read rather
  // than granting a fresh timeout to each accepted WAM. This keeps both exact
  // passes comfortably inside map-storage's retained-mutex API attempt.
  const signal = AbortSignal.timeout(LIVE_SNAPSHOT_DEADLINE_MS);
  const liveManifest = await currentLiveManifest(config, fetchImpl, signal);
  if (JSON.stringify(liveManifest) !== JSON.stringify(manifest)) {
    throw new CandidateNotLiveError("live WAM inventory does not match the publication candidate");
  }

  const expectedPaths = manifest.wams.map((wam) => wam.path);
  const snapshotBytes = new Map<string, Buffer>();
  let totalBytes = 0;
  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.min(LIVE_WAM_FETCH_CONCURRENCY, manifest.wams.length) },
    async () => {
      while (true) {
        const index = nextIndex++;
        const expected = manifest.wams[index];
        if (!expected) return;
        const bytes = await exactResponseBytes(
          fetchImpl,
          new URL(expected.path, root),
          MAX_WAM_BYTES,
          `served WAM ${expected.path}`,
          signal,
          `Bearer ${config.registryActivationToken}`,
        );
        totalBytes += bytes.byteLength;
        if (totalBytes > MAX_SNAPSHOT_BYTES) {
          throw new Error("served WAM snapshot exceeded its total byte limit");
        }
        const digest = createHash("sha256").update(bytes).digest("hex");
        if (digest !== expected.sha256) {
          throw new CandidateNotLiveError(`served WAM digest does not match ${expected.path}`);
        }
        snapshotBytes.set(expected.path, bytes);
      }
    },
  );
  await Promise.all(workers);

  const classificationBytes = await exactResponseBytes(
    fetchImpl,
    new URL(`maps/${PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH}`, root),
    MAX_CLASSIFICATION_BYTES,
    "served plot-classification manifest",
    signal,
  );
  const classificationManifest = parsePlotClassificationManifestBytes(classificationBytes);
  const snapshot = { inventoryPaths: expectedPaths, snapshotBytes };
  assertPlotClassificationParity(classificationManifest, snapshot);
  return { snapshot, classificationManifest };
}

async function currentLiveManifest(
  config: Pick<ApiConfig, "internalMapStorageUrl" | "registryActivationToken">,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<PublishedWamDigestManifest> {
  const inventoryUrl = new URL("internal/published-wam-digests", mapStorageRoot(config));
  const inventoryBytes = await exactResponseBytes(
    fetchImpl,
    inventoryUrl,
    MAX_INVENTORY_BYTES,
    "map-storage inventory",
    signal,
    `Bearer ${config.registryActivationToken}`,
  );
  let inventory: unknown;
  try {
    inventory = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(inventoryBytes));
  } catch {
    throw new Error("map-storage inventory is not valid UTF-8 JSON");
  }
  const liveManifest = parsePublishedWamDigestManifest(inventory);
  if (!liveManifest) throw new Error("map-storage inventory has an unexpected shape");
  return liveManifest;
}

function parsePlotClaimDecision(value: unknown): PlotClaimDecisionInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (!exactKeys(value, ["schemaVersion", "roomPath", "areaId", "ownerId"])) return null;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.schemaVersion !== CLAIM_DECISION_SCHEMA ||
    typeof candidate.roomPath !== "string" ||
    !isCanonicalRoomStoragePath(candidate.roomPath) ||
    typeof candidate.areaId !== "string" ||
    !UUID.test(candidate.areaId) ||
    typeof candidate.ownerId !== "string" ||
    candidate.ownerId.length === 0 ||
    candidate.ownerId.length > 512 ||
    candidate.ownerId !== candidate.ownerId.trim() ||
    CONTROL_CHARACTERS.test(candidate.ownerId)
  ) {
    return null;
  }
  return {
    roomPath: candidate.roomPath,
    areaId: candidate.areaId,
    ownerId: candidate.ownerId,
  };
}

export async function databasePlotClaimDecision(
  db: Db,
  input: PlotClaimDecisionInput,
): Promise<boolean> {
  // One statement gives every deny proof the same READ COMMITTED snapshot. In
  // particular, a world-ban commit cannot land between an active-ban read and
  // the matching requested-intent read and briefly make both appear absent.
  const decision = await db.execute(sql`
    WITH candidate AS (
      SELECT id
      FROM players
      WHERE game_user_uuid = ${input.ownerId}
        AND identity_active = TRUE
        AND room_token_reauth_required = FALSE
      LIMIT 1
    )
    SELECT EXISTS (
      SELECT 1
      FROM candidate
      WHERE NOT EXISTS (
        SELECT 1
        FROM player_bans AS active_ban
        WHERE active_ban.player_id = candidate.id
          AND active_ban.scope = 'world'
          AND active_ban.lifted_at IS NULL
          AND (active_ban.expires_at IS NULL OR active_ban.expires_at > clock_timestamp())
      )
      AND NOT EXISTS (
        SELECT 1
        FROM player_admin_audit AS requested_ban
        WHERE requested_ban.target_player_id = candidate.id
          AND requested_ban.action = 'player.ban'
          AND requested_ban.outcome = 'requested'
          AND requested_ban.after ->> 'scope' = 'world'
          AND NOT EXISTS (
            SELECT 1
            FROM player_admin_audit AS terminal_ban
            WHERE terminal_ban.correlation_id = requested_ban.correlation_id
              AND terminal_ban.action = requested_ban.action
              AND terminal_ban.outcome IN ('succeeded', 'failed')
          )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM player_admin_audit AS requested_release
        WHERE requested_release.target_player_id = candidate.id
          AND requested_release.action IN (
            'plot.release.self',
            'plot.release.staff',
            'plot.release.world_ban'
          )
          AND requested_release.outcome = 'requested'
          AND requested_release.before ->> 'roomPath' = ${input.roomPath}
          AND requested_release.before ->> 'areaId' = ${input.areaId}
          AND requested_release.before ->> 'ownerId' = ${input.ownerId}
          AND NOT EXISTS (
            SELECT 1
            FROM player_admin_audit AS terminal_release
            WHERE terminal_release.correlation_id = requested_release.correlation_id
              AND terminal_release.actor_player_id = requested_release.actor_player_id
              AND terminal_release.target_player_id = requested_release.target_player_id
              AND terminal_release.action = requested_release.action
              AND terminal_release.outcome IN ('succeeded', 'failed')
              AND terminal_release.before ->> 'claimId' = requested_release.before ->> 'claimId'
              AND terminal_release.before ->> 'roomPath' = requested_release.before ->> 'roomPath'
              AND terminal_release.before ->> 'areaId' = requested_release.before ->> 'areaId'
              AND terminal_release.before ->> 'ownerId' = requested_release.before ->> 'ownerId'
          )
      )
    ) AS allowed
  `);
  return (decision.rows[0] as { allowed?: unknown } | undefined)?.allowed === true;
}

function responseFromResult(
  result: PlotClaimReconciliationResult,
): PublishedPlotClaimReconciliationResponse {
  return {
    schemaVersion: RESPONSE_SCHEMA,
    observed: result.observed,
    inserted: result.inserted,
    released: result.released,
    violationCount: result.violations.length,
  };
}

/** Map-storage calls this while holding its process-global world mutation mutex. */
export function registerPlotClaimReconciliationRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  options: PlotClaimReconciliationRouteOptions = {},
): void {
  app.addHook("preHandler", async (request, reply) => {
    if (!matchesSecret(request.headers.authorization, `Bearer ${config.registryActivationToken}`)) {
      return reply.code(403).send({ error: "forbidden" });
    }
  });

  const store = createDatabasePlotClaimStore(db);
  const reconcile =
    options.reconcile ??
    (async (
      { snapshot, classificationManifest }: PublishedPlotClaimReconciliationInput,
      assertStillAuthoritative: () => Promise<void>,
    ) => {
      const prepared = await preparePlotClaimReconciliation({
        archiveSnapshot: snapshot,
        classificationManifest,
        store,
      });
      return finalizePlotClaimReconciliation({ prepared, store, assertStillAuthoritative });
    });
  const claimDecision =
    options.claimDecision ??
    ((input: PlotClaimDecisionInput) => databasePlotClaimDecision(db, input));

  app.post<{ Body: unknown }>(
    "/internal/plot-claims/claim-decision",
    { bodyLimit: 8 * 1024 },
    async (request, reply) => {
      const input = parsePlotClaimDecision(request.body);
      if (!input) {
        return reply.code(400).send({ error: "invalid_plot_claim_decision_request" });
      }
      try {
        return reply.code(200).send({
          schemaVersion: CLAIM_DECISION_SCHEMA,
          allowed: await claimDecision(input),
        });
      } catch (error) {
        request.log.error({ err: error }, "plot claim decision failed");
        return reply.code(503).send({ error: "plot_claim_decision_unavailable" });
      }
    },
  );

  app.post<{ Body: unknown }>(
    "/internal/plot-claims/reconcile",
    { bodyLimit: MAX_REQUEST_BYTES },
    async (request, reply) => {
      const manifest = parsePublishedWamDigestManifest(request.body);
      if (!manifest) {
        return reply.code(400).send({ error: "invalid_published_wam_digest_manifest" });
      }
      try {
        const fetchImpl = options.fetchImpl ?? fetch;
        const input = await exactLiveSnapshot(config, manifest, fetchImpl);
        const assertStillAuthoritative = async () => {
          await exactLiveSnapshot(config, manifest, fetchImpl);
        };
        const result = await reconcile(input, assertStillAuthoritative);
        return reply.code(200).send(responseFromResult(result));
      } catch (error) {
        if (error instanceof CandidateNotLiveError) {
          return reply.code(409).send({ error: "publication_candidate_not_live" });
        }
        request.log.error({ err: error }, "published plot-claim reconciliation failed");
        return reply.code(503).send({ error: "plot_claim_reconciliation_unavailable" });
      }
    },
  );

  app.post<{ Body: unknown }>("/internal/plot-claims/reconcile-live", async (request, reply) => {
    if (request.body !== undefined) {
      return reply.code(400).send({ error: "invalid_live_reconciliation_request" });
    }
    try {
      const fetchImpl = options.fetchImpl ?? fetch;
      const manifest = await currentLiveManifest(
        config,
        fetchImpl,
        AbortSignal.timeout(LIVE_SNAPSHOT_DEADLINE_MS),
      );
      const input = await exactLiveSnapshot(config, manifest, fetchImpl);
      const assertStillAuthoritative = async () => {
        await exactLiveSnapshot(config, manifest, fetchImpl);
      };
      const result = await reconcile(input, assertStillAuthoritative);
      return reply.code(200).send(responseFromResult(result));
    } catch (error) {
      if (error instanceof CandidateNotLiveError) {
        return reply.code(409).send({ error: "publication_candidate_not_live" });
      }
      request.log.error({ err: error }, "live plot-claim reconciliation failed");
      return reply.code(503).send({ error: "plot_claim_reconciliation_unavailable" });
    }
  });
}
