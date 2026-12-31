import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { readRootEnv } from "./env.ts";
import { patientPost } from "./patient-post.ts";
import {
  assertReleaseArchiveTarget,
  releaseArchiveWamSnapshot,
  readPreparedWorldRelease,
  type PreparedWorldRelease,
} from "./world-release-bundle.ts";
import { renderPlotClassificationManifest } from "./plot-classification-contract.ts";
import {
  predecessorWamDigestManifest,
  verifyLiveWorldReleaseOverlay,
  type WorldReleaseOverlayPolicy,
} from "./world-release-overlay.ts";
import type { WorldReleaseTargetV1 } from "./world-release.ts";
import {
  loadReleasePolicySnapshotFromDb,
  type ReleasePolicySnapshot,
} from "../tools/merge-staff-overlays.ts";
import {
  preparePlotClaimReconciliation,
  type PreparedPlotClaimReconciliation,
  type WamByteSnapshot,
} from "../tools/reconcile-plot-claims.ts";

/**
 * Publication is deliberately narrower than preparation. This module accepts
 * one already-validated world-release bundle and POSTs its exact in-memory ZIP;
 * it never reads dist/, injects chat ids, preserves overlays, or rebuilds bytes.
 */
export interface UploadTarget {
  mapStorageUrl: string;
  directory: string;
  playBase: string;
  appBase: string;
}

export interface ReleaseRegistryLocator {
  databaseHost: string;
  databasePort: string;
  databaseName: string;
}

export interface ExplicitWorldReleaseTarget {
  environment: "preview";
  target: UploadTarget;
  databaseUrl: string;
  registry: ReleaseRegistryLocator;
}

export interface PublishWorldReleaseOptions {
  fetchImpl?: typeof fetch;
  /** Test seam only; production requires an explicit process selection. */
  selection?: ExplicitWorldReleaseTarget;
  authenticationToken?: string;
  /** Test seam; production rereads the explicitly selected release database twice. */
  loadPolicySnapshot?: (databaseUrl: string) => Promise<ReleasePolicySnapshot>;
  /** Test seam; production performs a read-only durable-identity preflight. */
  preflightPlotClaims?: (options: {
    archiveSnapshot: WamByteSnapshot;
    classificationManifest: PreparedWorldRelease["plotClassificationManifest"];
    databaseUrl: string;
  }) => Promise<PreparedPlotClaimReconciliation>;
}

export interface PublishedPlotClaimSummary {
  observed: number;
  inserted: number;
  released: number;
  violationCount: number;
}

export interface PublishedWorldRelease extends PreparedWorldRelease {
  target: UploadTarget;
  plotClaims: PublishedPlotClaimSummary;
}

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export class WorldReleasePublishedButClaimsUnreconciledError extends Error {
  readonly buildId: string;
  readonly bundleDir: string;

  constructor(buildId: string, bundleDir: string, cause: unknown) {
    super(
      `world release ${buildId} was published, but plot-claim reconciliation was not acknowledged; ` +
        "it may already be reconciled, so do not republish it. Safely retry only reconciliation with " +
        "pnpm --filter @manytowns/wa-maps release:reconcile-claims -- " +
        shellSingleQuote(bundleDir),
      { cause },
    );
    this.name = "WorldReleasePublishedButClaimsUnreconciledError";
    this.buildId = buildId;
    this.bundleDir = bundleDir;
  }
}

export class WorldReleasePublicationOutcomeUnknownError extends Error {
  readonly buildId: string;
  readonly bundleDir: string;

  constructor(buildId: string, bundleDir: string, cause: unknown) {
    super(
        `world release ${buildId} upload outcome is unknown and it may already be published; ` +
        "do not republish it. Probe the exact live archive and reconcile claims only by running " +
        "pnpm --filter @manytowns/wa-maps release:reconcile-claims -- " +
        shellSingleQuote(bundleDir),
      { cause },
    );
    this.name = "WorldReleasePublicationOutcomeUnknownError";
    this.buildId = buildId;
    this.bundleDir = bundleDir;
  }
}

function isDefinitivePrecommitUploadRejection(status: number): boolean {
  // The pinned map-storage upload contract emits 4xx validation,
  // authentication, namespace, or admission failures before persistence. A
  // timeout (408), redirect/transport failure, or any 5xx can arrive after the
  // storage write and therefore has an indeterminate publication outcome.
  return status >= 400 && status < 500 && status !== 408;
}

const PUBLISHED_PLOT_CLAIM_RECONCILIATION_SCHEMA =
  "published-plot-claim-reconciliation@1" as const;
const WORLD_PUBLICATION_RECONCILIATION_SCHEMA =
  "world-publication-reconciliation@1" as const;
const WORLD_PUBLICATION_RESULT_SCHEMA = "world-publication-result@1" as const;
const UPLOAD_MINUTES = "WORLD_RELEASE_UPLOAD_MINUTES";
const USUAL_UPLOAD_MINUTES = 15;
const MOST_UPLOAD_MINUTES = 120;
const MAX_WORLD_PUBLICATION_RESPONSE_BYTES = 32_768;
const MAX_PUBLISHED_WAM_COUNT = 512;
const MAX_PUBLISHED_WAM_BYTES = 16 * 1024 * 1024;
const MAX_PUBLISHED_SNAPSHOT_BYTES = 256 * 1024 * 1024;
const MAX_PUBLISHED_MANIFEST_BYTES = 1_000_000;
const MAX_WORLD_PUBLICATION_RECONCILIATION_BYTES = 2_000_256;

interface PublishedWamDigestManifest {
  schemaVersion: typeof PUBLISHED_PLOT_CLAIM_RECONCILIATION_SCHEMA;
  wams: Array<{ path: string; sha256: string }>;
}

interface WorldPublicationReconciliationRequest {
  schemaVersion: typeof WORLD_PUBLICATION_RECONCILIATION_SCHEMA;
  publishedWams: PublishedWamDigestManifest;
  predecessorWams: ReturnType<typeof predecessorWamDigestManifest>;
  plotClassificationSha256: string;
}

function plotClassificationSha256(
  manifest: PreparedWorldRelease["plotClassificationManifest"],
): string {
  return createHash("sha256").update(renderPlotClassificationManifest(manifest)).digest("hex");
}

function publishedWamDigestManifest(snapshot: WamByteSnapshot): PublishedWamDigestManifest {
  const paths = bytewiseSorted(snapshot.inventoryPaths);
  if (
    paths.length === 0 ||
    paths.length > MAX_PUBLISHED_WAM_COUNT ||
    paths.length !== new Set(paths).size ||
    snapshot.snapshotBytes.size !== paths.length ||
    [...snapshot.snapshotBytes.keys()].some((path) => !paths.includes(path))
  ) {
    throw new Error("published WAM digest manifest requires one exact non-empty byte set");
  }
  let totalBytes = 0;
  const manifest: PublishedWamDigestManifest = {
    schemaVersion: PUBLISHED_PLOT_CLAIM_RECONCILIATION_SCHEMA,
    wams: paths.map((path) => {
      const bytes = snapshot.snapshotBytes.get(path);
      if (!bytes || bytes.byteLength === 0) {
        throw new Error(`published WAM digest manifest is missing bytes for ${path}`);
      }
      if (bytes.byteLength > MAX_PUBLISHED_WAM_BYTES) {
        throw new Error(`published WAM exceeds the reconciliation byte limit: ${path}`);
      }
      totalBytes += bytes.byteLength;
      return {
        path,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    }),
  };
  if (
    totalBytes > MAX_PUBLISHED_SNAPSHOT_BYTES ||
    Buffer.byteLength(JSON.stringify(manifest), "utf8") > MAX_PUBLISHED_MANIFEST_BYTES
  ) {
    throw new Error("published WAM snapshot exceeds the reconciliation boundary");
  }
  return manifest;
}

function assertRecoverableReconciliationRequest(
  request: WorldPublicationReconciliationRequest,
): void {
  if (
    !/^[0-9a-f]{64}$/.test(request.plotClassificationSha256) ||
    request.predecessorWams.wams.length > MAX_PUBLISHED_WAM_COUNT ||
    Buffer.byteLength(JSON.stringify(request.predecessorWams), "utf8") >
      MAX_PUBLISHED_MANIFEST_BYTES ||
    Buffer.byteLength(JSON.stringify(request), "utf8") >
      MAX_WORLD_PUBLICATION_RECONCILIATION_BYTES
  ) {
    throw new Error("world publication exceeds the reconcile-only recovery boundary");
  }
}

function exactObjectKeys(value: object, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  const expectedKeys = [...expected].sort();
  return (
    keys.length === expectedKeys.length &&
    keys.every((key, index) => key === expectedKeys[index])
  );
}

async function boundedResponseText(response: Response): Promise<string> {
  if (!response.body) throw new Error("map-storage returned no response body");
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_WORLD_PUBLICATION_RESPONSE_BYTES) {
        await reader.cancel("map-storage response exceeded its byte limit");
        throw new Error("map-storage response exceeded its byte limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

async function publishedPlotClaimSummary(response: Response): Promise<PublishedPlotClaimSummary> {
  let value: unknown;
  try {
    value = JSON.parse(await boundedResponseText(response)) as unknown;
  } catch (error) {
    throw new Error("map-storage returned a malformed world-publication result", { cause: error });
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("map-storage returned a malformed world-publication result");
  }
  if (!exactObjectKeys(value, ["schemaVersion", "plotClaims"])) {
    throw new Error("map-storage returned a malformed world-publication result");
  }
  const result = value as { schemaVersion?: unknown; plotClaims?: unknown };
  const claims = result.plotClaims;
  if (
    result.schemaVersion !== WORLD_PUBLICATION_RESULT_SCHEMA ||
    !claims ||
    typeof claims !== "object" ||
    Array.isArray(claims) ||
    !exactObjectKeys(claims, ["observed", "inserted", "released", "violationCount"])
  ) {
    throw new Error("map-storage returned a malformed world-publication result");
  }
  const candidate = claims as Record<string, unknown>;
  for (const key of ["observed", "inserted", "released", "violationCount"] as const) {
    if (
      typeof candidate[key] !== "number" ||
      !Number.isSafeInteger(candidate[key]) ||
      (candidate[key] as number) < 0
    ) {
      throw new Error("map-storage returned a malformed world-publication result");
    }
  }
  return {
    observed: candidate.observed as number,
    inserted: candidate.inserted as number,
    released: candidate.released as number,
    violationCount: candidate.violationCount as number,
  };
}

export function uploadTarget(): UploadTarget {
  const env = readRootEnv();
  const protocol = process.env.PROTOCOL ?? env.PROTOCOL ?? "http";
  const playDomain = process.env.PLAY_DOMAIN ?? env.PLAY_DOMAIN ?? "play.manytowns.localhost";
  const appDomain = process.env.APP_DOMAIN ?? env.APP_DOMAIN ?? "app.manytowns.localhost";
  const mapsDomain = process.env.MAPS_DOMAIN ?? env.MAPS_DOMAIN ?? "maps.manytowns.localhost";
  return {
    mapStorageUrl: (
      process.env.MAP_STORAGE_URL ??
      env.MAP_STORAGE_URL ??
      `${protocol}://${mapsDomain}`
    ).replace(/\/+$/, ""),
    directory: process.env.UPLOAD_DIRECTORY ?? env.UPLOAD_DIRECTORY ?? "maps",
    playBase: `${protocol}://${playDomain}`,
    appBase: `${protocol}://${appDomain}`,
  };
}

function registryLocator(database: URL): ReleaseRegistryLocator {
  const encodedName = database.pathname.replace(/^\//, "");
  if (!database.hostname || !encodedName || encodedName.includes("/")) {
    throw new Error("DATABASE_URL must select an explicit host and one database");
  }
  let databaseName: string;
  try {
    databaseName = decodeURIComponent(encodedName);
  } catch {
    throw new Error("DATABASE_URL database name is not valid URL encoding");
  }
  if (
    !databaseName.trim() ||
    databaseName !== databaseName.trim() ||
    /[\u0000-\u001f\u007f]/.test(databaseName)
  ) {
    throw new Error("DATABASE_URL database name is not safe release metadata");
  }
  return {
    databaseHost: database.hostname,
    databasePort: database.port || "5432",
    databaseName,
  };
}

function rootHttpsOrigin(protocol: string, domain: string, name: string): string {
  let value: URL;
  try {
    value = new URL(`${protocol}://${domain}`);
  } catch {
    throw new Error(`${name} must select one valid public host`);
  }
  if (
    value.protocol !== "https:" ||
    value.username !== "" ||
    value.password !== "" ||
    value.pathname !== "/" ||
    value.search !== "" ||
    value.hash !== ""
  ) {
    throw new Error(`${name} must select one HTTPS root origin`);
  }
  return value.origin;
}

/** How long map storage may take to put a release in place, before its outcome counts as unknown. */
export function worldPublicationTimeoutMs(value = process.env[UPLOAD_MINUTES]): number {
  if (!value?.trim()) return USUAL_UPLOAD_MINUTES * 60_000;
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MOST_UPLOAD_MINUTES) {
    throw new Error(`${UPLOAD_MINUTES} must be a whole number from 1 to ${MOST_UPLOAD_MINUTES}`);
  }
  return minutes * 60_000;
}

/** Canonical preparation/publication may never inherit a developer-local target. */
export function explicitWorldReleaseTarget(
  requireAuthentication: boolean,
): ExplicitWorldReleaseTarget {
  if (process.env.PGOPTIONS?.trim()) {
    throw new Error("world release forbids ambient PGOPTIONS registry overrides");
  }
  const required = [
    "MAP_STORAGE_URL",
    "DATABASE_URL",
    "UPLOAD_DIRECTORY",
    "PROTOCOL",
    "PLAY_DOMAIN",
    "APP_DOMAIN",
    "MAPS_DOMAIN",
  ];
  if (requireAuthentication) required.push("MAP_STORAGE_AUTHENTICATION_TOKEN");
  const missing = required.filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`world release requires explicit process environment: ${missing.join(", ")}`);
  }
  if (requireAuthentication && (process.env.MAP_STORAGE_AUTHENTICATION_TOKEN?.length ?? 0) < 32) {
    throw new Error("MAP_STORAGE_AUTHENTICATION_TOKEN must be at least 32 characters");
  }
  if (process.env.WORLD_RELEASE_TARGET !== "preview") {
    throw new Error(
      'world release requires explicit WORLD_RELEASE_TARGET="preview" acknowledgement',
    );
  }
  if (process.env.UPLOAD_DIRECTORY !== "maps") {
    throw new Error('world release publication supports only the canonical "maps" namespace');
  }
  const target = uploadTarget();
  let storage: URL;
  let expected: URL;
  let database: URL;
  try {
    storage = new URL(process.env.MAP_STORAGE_URL!);
    expected = new URL(`${process.env.PROTOCOL}://${process.env.MAPS_DOMAIN}`);
    database = new URL(process.env.DATABASE_URL!);
  } catch {
    throw new Error("world release target contains an invalid URL");
  }
  if (
    storage.protocol !== "https:" ||
    storage.username !== "" ||
    storage.password !== "" ||
    storage.pathname !== "/" ||
    storage.search !== "" ||
    storage.hash !== "" ||
    expected.username !== "" ||
    expected.password !== "" ||
    expected.pathname !== "/" ||
    expected.search !== "" ||
    expected.hash !== "" ||
    storage.origin !== expected.origin ||
    target.mapStorageUrl !== storage.origin
  ) {
    throw new Error("MAP_STORAGE_URL must be the explicit HTTPS root origin for MAPS_DOMAIN");
  }
  if (database.protocol !== "postgres:" && database.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL must select a PostgreSQL release database");
  }
  if (database.search !== "" || database.hash !== "") {
    throw new Error("DATABASE_URL must not contain query parameters or a fragment");
  }
  const playOrigin = rootHttpsOrigin(process.env.PROTOCOL!, process.env.PLAY_DOMAIN!, "PLAY_DOMAIN");
  const appOrigin = rootHttpsOrigin(process.env.PROTOCOL!, process.env.APP_DOMAIN!, "APP_DOMAIN");
  if (target.playBase !== playOrigin || target.appBase !== appOrigin) {
    throw new Error("world release public origins did not normalize exactly");
  }
  return {
    environment: "preview",
    target,
    databaseUrl: process.env.DATABASE_URL!,
    registry: registryLocator(database),
  };
}

export function recordTargetForSelection(
  selection: ExplicitWorldReleaseTarget,
  world: Pick<ReleasePolicySnapshot, "worldId" | "worldSlug">,
): WorldReleaseTargetV1 {
  return {
    environment: selection.environment,
    playOrigin: selection.target.playBase,
    appOrigin: selection.target.appBase,
    mapStorageOrigin: selection.target.mapStorageUrl,
    registry: {
      ...selection.registry,
      worldId: world.worldId,
      worldSlug: world.worldSlug,
    },
  };
}

function assertPreparedTargetSelection(
  prepared: WorldReleaseTargetV1,
  selection: ExplicitWorldReleaseTarget,
): void {
  let selectedDatabase: URL;
  try {
    selectedDatabase = new URL(selection.databaseUrl);
  } catch {
    throw new Error("selected publication database URL is invalid");
  }
  if (
    (selectedDatabase.protocol !== "postgres:" && selectedDatabase.protocol !== "postgresql:") ||
    selectedDatabase.search !== "" ||
    selectedDatabase.hash !== "" ||
    JSON.stringify(registryLocator(selectedDatabase)) !== JSON.stringify(selection.registry)
  ) {
    throw new Error("selected publication database does not match its registry locator");
  }
  const selected = {
    environment: selection.environment,
    playOrigin: selection.target.playBase,
    appOrigin: selection.target.appBase,
    mapStorageOrigin: selection.target.mapStorageUrl,
    registry: selection.registry,
  };
  const recorded = {
    environment: prepared.environment,
    playOrigin: prepared.playOrigin,
    appOrigin: prepared.appOrigin,
    mapStorageOrigin: prepared.mapStorageOrigin,
    registry: {
      databaseHost: prepared.registry.databaseHost,
      databasePort: prepared.registry.databasePort,
      databaseName: prepared.registry.databaseName,
    },
  };
  if (JSON.stringify(recorded) !== JSON.stringify(selected)) {
    throw new Error("prepared world release target does not match the selected publication target");
  }
}

function bytewiseSorted(values: readonly string[]): string[] {
  return [...values].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
}

function reportPlotClaims(result: PublishedPlotClaimSummary): void {
  console.log(
    `plot claims: observed ${result.observed}, inserted ${result.inserted}, ` +
      `released ${result.released}, violations ${result.violationCount}.`,
  );
  if (result.violationCount > 0) {
    console.warn(
      `PLOT CLAIM VIOLATIONS: ${result.violationCount}; inspect retained plot_claims history.`,
    );
  }
}

/** Upload the exact archive bound by world-release@2; never touch dist/. */
export async function publishPreparedWorldRelease(
  bundleDir: string,
  options: PublishWorldReleaseOptions = {},
): Promise<PublishedWorldRelease> {
  if (process.env.PGOPTIONS?.trim()) {
    throw new Error("world release forbids ambient PGOPTIONS registry overrides");
  }
  const timeoutMs = worldPublicationTimeoutMs();
  const selection = options.selection ?? explicitWorldReleaseTarget(true);
  const prepared = readPreparedWorldRelease(bundleDir);
  const target = selection.target;
  if (prepared.record.targetNamespace !== "maps" || target.directory !== "maps") {
    throw new Error('world release publication supports only the canonical "maps" namespace');
  }
  if (target.directory !== prepared.record.targetNamespace) {
    throw new Error(
      `prepared target namespace ${prepared.record.targetNamespace} does not match configured ${target.directory}`,
    );
  }
  assertPreparedTargetSelection(prepared.record.target, selection);
  const token =
    options.authenticationToken ??
    process.env.MAP_STORAGE_AUTHENTICATION_TOKEN ??
    readRootEnv().MAP_STORAGE_AUTHENTICATION_TOKEN;
  if (!token) {
    throw new Error("MAP_STORAGE_AUTHENTICATION_TOKEN is required for world release publication");
  }

  assertReleaseArchiveTarget(
    prepared.archiveBytes,
    prepared.archiveEntries,
    target.playBase,
    target.mapStorageUrl,
  );
  const archiveSnapshot = releaseArchiveWamSnapshot(
    prepared.archiveBytes,
    prepared.archiveEntries,
    prepared.record.targetNamespace,
  );
  await (options.preflightPlotClaims ?? preparePlotClaimReconciliation)({
    archiveSnapshot,
    classificationManifest: prepared.plotClassificationManifest,
    databaseUrl: selection.databaseUrl,
  });

  const publicationBoundary: WorldPublicationReconciliationRequest = {
    schemaVersion: WORLD_PUBLICATION_RECONCILIATION_SCHEMA,
    publishedWams: publishedWamDigestManifest(archiveSnapshot),
    predecessorWams: predecessorWamDigestManifest(prepared.overlaySnapshot),
    plotClassificationSha256: plotClassificationSha256(prepared.plotClassificationManifest),
  };
  assertRecoverableReconciliationRequest(publicationBoundary);

  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(prepared.archiveBytes)], { type: "application/zip" }),
    "dist.zip",
  );
  form.append("directory", prepared.record.targetNamespace);
  form.append(
    "predecessorWamDigests",
    JSON.stringify(publicationBoundary.predecessorWams),
  );
  const loadPolicySnapshot = options.loadPolicySnapshot ?? loadReleasePolicySnapshotFromDb;
  const loadBoundPolicies = async (): Promise<Map<string, WorldReleaseOverlayPolicy>> => {
    const live = await loadPolicySnapshot(selection.databaseUrl);
    if (
      live.worldId !== prepared.record.target.registry.worldId ||
      live.worldSlug !== prepared.record.target.registry.worldSlug
    ) {
      throw new Error("selected release registry default world does not match the prepared record");
    }
    return live.policies;
  };
  const overlayVerification = {
    snapshot: prepared.overlaySnapshot,
    rollbackBytes: prepared.overlayRollbackBytes,
    mapStorageUrl: target.mapStorageUrl,
    loadPolicies: loadBoundPolicies,
    fetchImpl: options.fetchImpl,
  };
  await verifyLiveWorldReleaseOverlay(overlayVerification);
  // Keep the POST as the first awaited operation after the final live-state bracket.
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  let response: Response;
  try {
    response = await (options.fetchImpl ?? patientPost)(`${target.mapStorageUrl}/upload`, {
      method: "POST",
      headers,
      body: form,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new WorldReleasePublicationOutcomeUnknownError(
      prepared.record.buildId,
      prepared.bundleDir,
      error,
    );
  }
  if (
    response.redirected ||
    (response.url !== "" && response.url !== `${target.mapStorageUrl}/upload`)
  ) {
    throw new WorldReleasePublicationOutcomeUnknownError(
      prepared.record.buildId,
      prepared.bundleDir,
      new Error("map-storage redirected the authenticated release POST"),
    );
  }
  if (!response.ok) {
    let body: string;
    let bodyReadFailure: unknown;
    try {
      body = await boundedResponseText(response);
    } catch (error) {
      body = "(response body unavailable)";
      bodyReadFailure = error;
    }
    const failure = new Error(`upload failed: HTTP ${response.status}\n${body}`, {
      ...(bodyReadFailure === undefined ? {} : { cause: bodyReadFailure }),
    });
    if (isDefinitivePrecommitUploadRejection(response.status)) throw failure;
    throw new WorldReleasePublicationOutcomeUnknownError(
      prepared.record.buildId,
      prepared.bundleDir,
      failure,
    );
  }
  let plotClaims: PublishedPlotClaimSummary;
  try {
    plotClaims = await publishedPlotClaimSummary(response);
  } catch (error) {
    throw new WorldReleasePublicationOutcomeUnknownError(
      prepared.record.buildId,
      prepared.bundleDir,
      error,
    );
  }
  reportPlotClaims(plotClaims);
  console.log(
    `uploaded frozen world release ${prepared.record.buildId} -> ` +
      `${target.mapStorageUrl} directory "${target.directory}"`,
  );
  return { ...prepared, target, plotClaims };
}

export interface ReconcilePublishedWorldReleaseOptions {
  fetchImpl?: typeof fetch;
  /** Test seam; production requires an explicit process selection. */
  selection?: ExplicitWorldReleaseTarget;
  authenticationToken?: string;
}

export interface ReconciledPublishedWorldRelease {
  buildId: string;
  target: UploadTarget;
  plotClaims: PublishedPlotClaimSummary;
}

/**
 * Reconcile-only recovery for a release whose upload succeeded but DB
 * finalization was not acknowledged. It never uploads archive bytes: one
 * authenticated reconcile-only request enters map-storage's process-global
 * write mutex, verifies the exact live digest set, replays fail-closed cache
 * propagation for published and removed predecessor rooms, and then commits
 * claim history idempotently.
 */
export async function reconcilePublishedWorldReleasePlotClaims(
  bundleDir: string,
  options: ReconcilePublishedWorldReleaseOptions = {},
): Promise<ReconciledPublishedWorldRelease> {
  if (process.env.PGOPTIONS?.trim()) {
    throw new Error("world release forbids ambient PGOPTIONS registry overrides");
  }
  const timeoutMs = worldPublicationTimeoutMs();
  const selection = options.selection ?? explicitWorldReleaseTarget(true);
  const prepared = readPreparedWorldRelease(bundleDir);
  const target = selection.target;
  if (prepared.record.targetNamespace !== "maps" || target.directory !== "maps") {
    throw new Error('world release reconciliation supports only the canonical "maps" namespace');
  }
  assertPreparedTargetSelection(prepared.record.target, selection);
  assertReleaseArchiveTarget(
    prepared.archiveBytes,
    prepared.archiveEntries,
    target.playBase,
    target.mapStorageUrl,
  );
  const archiveSnapshot = releaseArchiveWamSnapshot(
    prepared.archiveBytes,
    prepared.archiveEntries,
    prepared.record.targetNamespace,
  );
  const token =
    options.authenticationToken ??
    process.env.MAP_STORAGE_AUTHENTICATION_TOKEN ??
    readRootEnv().MAP_STORAGE_AUTHENTICATION_TOKEN;
  if (!token || token.length < 32) {
    throw new Error(
      "MAP_STORAGE_AUTHENTICATION_TOKEN is required for world release reconciliation",
    );
  }
  const url = `${target.mapStorageUrl}/internal/reconcile-published-plot-claims`;
  const request: WorldPublicationReconciliationRequest = {
    schemaVersion: WORLD_PUBLICATION_RECONCILIATION_SCHEMA,
    publishedWams: publishedWamDigestManifest(archiveSnapshot),
    predecessorWams: predecessorWamDigestManifest(prepared.overlaySnapshot),
    plotClassificationSha256: plotClassificationSha256(prepared.plotClassificationManifest),
  };
  assertRecoverableReconciliationRequest(request);
  let response: Response;
  try {
    response = await (options.fetchImpl ?? patientPost)(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new WorldReleasePublishedButClaimsUnreconciledError(
      prepared.record.buildId,
      prepared.bundleDir,
      error,
    );
  }
  if (response.redirected || (response.url !== "" && response.url !== url)) {
    throw new WorldReleasePublishedButClaimsUnreconciledError(
      prepared.record.buildId,
      prepared.bundleDir,
      new Error("map-storage redirected the authenticated reconcile-only request"),
    );
  }
  if (!response.ok) {
    let body = "(response body unavailable)";
    try {
      body = await boundedResponseText(response);
    } catch {
      // The status still determines the safe operator path.
    }
    if (response.status === 409) {
      throw new Error(
        `reconcile-only candidate is not the exact live world release (HTTP 409)\n${body}`,
      );
    }
    throw new WorldReleasePublishedButClaimsUnreconciledError(
      prepared.record.buildId,
      prepared.bundleDir,
      new Error(`reconcile-only request failed: HTTP ${response.status}\n${body}`),
    );
  }
  let plotClaims: PublishedPlotClaimSummary;
  try {
    plotClaims = await publishedPlotClaimSummary(response);
  } catch (error) {
    throw new WorldReleasePublishedButClaimsUnreconciledError(
      prepared.record.buildId,
      prepared.bundleDir,
      error,
    );
  }
  reportPlotClaims(plotClaims);
  return { buildId: prepared.record.buildId, target, plotClaims };
}

async function main(): Promise<void> {
  const bundleDir = process.argv[2];
  if (!bundleDir || process.argv.length !== 3) {
    throw new Error(
      "usage: pnpm --filter @manytowns/wa-maps release:publish -- <bundle-directory>",
    );
  }
  const published = await publishPreparedWorldRelease(bundleDir);
  console.log(`rooms live under ${published.target.playBase}/~/${published.target.directory}/`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
