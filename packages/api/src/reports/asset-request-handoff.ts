import { createHash } from "node:crypto";

export const ASSET_REQUEST_HANDOFF_SCHEMA_VERSION = "asset-request-handoff@1" as const;

export const ASSET_REQUEST_ROUTES = ["avatar_layer", "world_prop"] as const;
export type AssetRequestRoute = (typeof ASSET_REQUEST_ROUTES)[number];

export const ASSET_REQUEST_SOURCE_LANES = ["direct_source", "reference_only"] as const;
export type AssetRequestSourceLane = (typeof ASSET_REQUEST_SOURCE_LANES)[number];

/**
 * Licenses accepted by the asset pipelines for distributable work. The
 * catalog's `custom-no-redistribution` value is deliberately absent.
 */
export const ASSET_REQUEST_LICENSE_IDS = [
  "CC0-1.0",
  "CC-BY-3.0",
  "CC-BY-4.0",
  "OGA-BY-3.0",
  "OGA-BY-4.0",
  "CC-BY-SA-3.0",
  "CC-BY-SA-4.0",
  "GPL-2.0",
  "GPL-3.0",
  "LGPL-3.0",
  "project-owned",
] as const;
export type AssetRequestLicenseId = (typeof ASSET_REQUEST_LICENSE_IDS)[number];

/** Staff-vetted facts only; reporter-submitted URLs do not satisfy this shape. */
export interface VettedAssetProvenance {
  sourceLane: AssetRequestSourceLane;
  /** Public origin URLs independently selected and reviewed by staff. */
  sourceUrls: readonly string[];
  offeredLicenseIds: readonly AssetRequestLicenseId[];
  electedLicenseId: AssetRequestLicenseId;
  /** Public license pages independently checked by staff. */
  licenseEvidenceUrls: readonly string[];
  authors: readonly string[];
  /** Public credit links selected by staff, never player identity links. */
  attributionUrls: readonly string[];
  sourceSha256?: string;
}

export interface ApprovedAssetReview {
  approval: "approved";
  route: AssetRequestRoute;
  curatorBrief: string;
  provenance: VettedAssetProvenance;
}

export interface AssetRequestHandoff {
  schemaVersion: typeof ASSET_REQUEST_HANDOFF_SCHEMA_VERSION;
  route: AssetRequestRoute;
  curatorBrief: string;
  provenance: VettedAssetProvenance;
}

export type ApprovedAssetReviewValidation =
  { ok: true; value: ApprovedAssetReview } | { ok: false; issues: readonly string[] };

export interface AssetRequestHandoffArtifact {
  handoff: AssetRequestHandoff;
  canonicalJson: string;
  sha256: string;
  idempotencyKey: string;
}

export class AssetRequestHandoffValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Asset request handoff validation failed: ${issues.join(" ")}`);
    this.name = "AssetRequestHandoffValidationError";
    this.issues = [...issues];
  }
}

const REVIEW_KEYS = ["approval", "route", "curatorBrief", "provenance"] as const;
const PROVENANCE_KEYS = [
  "sourceLane",
  "sourceUrls",
  "offeredLicenseIds",
  "electedLicenseId",
  "licenseEvidenceUrls",
  "authors",
  "attributionUrls",
  "sourceSha256",
] as const;
const LICENSE_IDS = new Set<string>(ASSET_REQUEST_LICENSE_IDS);
const ROUTES = new Set<string>(ASSET_REQUEST_ROUTES);
const SOURCE_LANES = new Set<string>(ASSET_REQUEST_SOURCE_LANES);
const MAX_BRIEF_LENGTH = 4_000;
const MAX_AUTHOR_LENGTH = 200;
const MAX_URL_LENGTH = 2_048;
const MAX_ARRAY_LENGTH = 32;

type UnknownRecord = Record<string, unknown>;

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function asRecord(value: unknown, path: string, issues: string[]): UnknownRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    issues.push(`${path} must be an object.`);
    return undefined;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    issues.push(`${path} must be a plain object.`);
    return undefined;
  }
  return value as UnknownRecord;
}

function rejectUnknownKeys(
  value: UnknownRecord,
  allowedKeys: readonly string[],
  path: string,
  issues: string[],
): void {
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(value).sort(compareCodePoints)) {
    if (!allowed.has(key)) {
      issues.push(`${path}.${key} is not allowed.`);
    }
  }
}

function normalizeText(
  value: unknown,
  path: string,
  issues: string[],
  maxLength: number,
  multiline = false,
): string | undefined {
  if (typeof value !== "string") {
    issues.push(`${path} must be a string.`);
    return undefined;
  }
  const normalized = (
    multiline ? value.replace(/\r\n?/g, "\n").trim() : value.trim().replace(/\s+/g, " ")
  ).normalize("NFC");
  if (!normalized) {
    issues.push(`${path} must not be empty.`);
    return undefined;
  }
  const forbiddenControls = multiline
    ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
    : /[\u0000-\u001f\u007f]/;
  if (forbiddenControls.test(normalized)) {
    issues.push(`${path} contains unsupported control characters.`);
    return undefined;
  }
  if (normalized.length > maxLength) {
    issues.push(`${path} must be at most ${maxLength} characters.`);
    return undefined;
  }
  return normalized;
}

function normalizeEnum<T extends string>(
  value: unknown,
  allowed: ReadonlySet<string>,
  path: string,
  issues: string[],
): T | undefined {
  if (typeof value !== "string" || !allowed.has(value)) {
    issues.push(`${path} has an unsupported value.`);
    return undefined;
  }
  return value as T;
}

function normalizeUrl(value: unknown, path: string, issues: string[]): string | undefined {
  const text = normalizeText(value, path, issues, MAX_URL_LENGTH);
  if (text === undefined) return undefined;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      issues.push(`${path} must use http or https.`);
      return undefined;
    }
    if (url.username || url.password) {
      issues.push(`${path} must not contain credentials.`);
      return undefined;
    }
    return url.toString();
  } catch {
    issues.push(`${path} must be a valid URL.`);
    return undefined;
  }
}

function normalizeStringArray(
  value: unknown,
  path: string,
  issues: string[],
  normalizeItem: (item: unknown, path: string, issues: string[]) => string | undefined,
): string[] | undefined {
  if (!Array.isArray(value)) {
    issues.push(`${path} must be an array.`);
    return undefined;
  }
  if (value.length === 0) {
    issues.push(`${path} must contain at least one entry.`);
    return undefined;
  }
  if (value.length > MAX_ARRAY_LENGTH) {
    issues.push(`${path} must contain at most ${MAX_ARRAY_LENGTH} entries.`);
    return undefined;
  }
  const normalized: string[] = [];
  for (const [index, item] of value.entries()) {
    const result = normalizeItem(item, `${path}[${index}]`, issues);
    if (result !== undefined) normalized.push(result);
  }
  if (normalized.length !== value.length) return undefined;
  return [...new Set(normalized)].sort(compareCodePoints);
}

function normalizeLicenseArray(
  value: unknown,
  path: string,
  issues: string[],
): AssetRequestLicenseId[] | undefined {
  const normalized = normalizeStringArray(value, path, issues, (item, itemPath, itemIssues) =>
    normalizeEnum<AssetRequestLicenseId>(item, LICENSE_IDS, itemPath, itemIssues),
  );
  return normalized as AssetRequestLicenseId[] | undefined;
}

function normalizeSourceSha256(value: unknown, path: string, issues: string[]): string | undefined {
  if (typeof value !== "string") {
    issues.push(`${path} must be a 64-character hexadecimal SHA-256.`);
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    issues.push(`${path} must be a 64-character hexadecimal SHA-256.`);
    return undefined;
  }
  return normalized;
}

/**
 * Validate and normalize the staff-owned review boundary. Unknown keys are
 * rejected so reporter intake, identity, location, browser, and GitHub fields
 * cannot be accidentally carried into a downstream asset request.
 */
export function validateApprovedAssetReview(value: unknown): ApprovedAssetReviewValidation {
  const issues: string[] = [];
  const review = asRecord(value, "review", issues);
  if (review === undefined) return { ok: false, issues };
  rejectUnknownKeys(review, REVIEW_KEYS, "review", issues);

  const approval = normalizeEnum<"approved">(
    review.approval,
    new Set(["approved"]),
    "review.approval",
    issues,
  );
  const route = normalizeEnum<AssetRequestRoute>(review.route, ROUTES, "review.route", issues);
  const curatorBrief = normalizeText(
    review.curatorBrief,
    "review.curatorBrief",
    issues,
    MAX_BRIEF_LENGTH,
    true,
  );
  const provenance = asRecord(review.provenance, "review.provenance", issues);
  if (provenance === undefined) return { ok: false, issues };
  rejectUnknownKeys(provenance, PROVENANCE_KEYS, "review.provenance", issues);

  const sourceLane = normalizeEnum<AssetRequestSourceLane>(
    provenance.sourceLane,
    SOURCE_LANES,
    "review.provenance.sourceLane",
    issues,
  );
  const sourceUrls = normalizeStringArray(
    provenance.sourceUrls,
    "review.provenance.sourceUrls",
    issues,
    normalizeUrl,
  );
  const offeredLicenseIds = normalizeLicenseArray(
    provenance.offeredLicenseIds,
    "review.provenance.offeredLicenseIds",
    issues,
  );
  const electedLicenseId = normalizeEnum<AssetRequestLicenseId>(
    provenance.electedLicenseId,
    LICENSE_IDS,
    "review.provenance.electedLicenseId",
    issues,
  );
  if (
    electedLicenseId !== undefined &&
    offeredLicenseIds !== undefined &&
    !offeredLicenseIds.includes(electedLicenseId)
  ) {
    issues.push("review.provenance.electedLicenseId must be one of the offered licenses.");
  }
  const licenseEvidenceUrls = normalizeStringArray(
    provenance.licenseEvidenceUrls,
    "review.provenance.licenseEvidenceUrls",
    issues,
    normalizeUrl,
  );
  const authors = normalizeStringArray(
    provenance.authors,
    "review.provenance.authors",
    issues,
    (item, path, itemIssues) => normalizeText(item, path, itemIssues, MAX_AUTHOR_LENGTH),
  );
  const attributionUrls = normalizeStringArray(
    provenance.attributionUrls,
    "review.provenance.attributionUrls",
    issues,
    normalizeUrl,
  );

  let sourceSha256: string | undefined;
  if (provenance.sourceSha256 !== undefined) {
    sourceSha256 = normalizeSourceSha256(
      provenance.sourceSha256,
      "review.provenance.sourceSha256",
      issues,
    );
  } else if (sourceLane === "direct_source") {
    issues.push("review.provenance.sourceSha256 is required for direct_source entries.");
  }

  if (
    issues.length > 0 ||
    approval === undefined ||
    route === undefined ||
    curatorBrief === undefined ||
    sourceLane === undefined ||
    sourceUrls === undefined ||
    offeredLicenseIds === undefined ||
    electedLicenseId === undefined ||
    licenseEvidenceUrls === undefined ||
    authors === undefined ||
    attributionUrls === undefined
  ) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    value: {
      approval,
      route,
      curatorBrief,
      provenance: {
        sourceLane,
        sourceUrls,
        offeredLicenseIds,
        electedLicenseId,
        licenseEvidenceUrls,
        authors,
        attributionUrls,
        ...(sourceSha256 === undefined ? {} : { sourceSha256 }),
      },
    },
  };
}

function handoffFromReview(review: ApprovedAssetReview): AssetRequestHandoff {
  return {
    schemaVersion: ASSET_REQUEST_HANDOFF_SCHEMA_VERSION,
    route: review.route,
    curatorBrief: review.curatorBrief,
    provenance: {
      sourceLane: review.provenance.sourceLane,
      sourceUrls: review.provenance.sourceUrls,
      offeredLicenseIds: review.provenance.offeredLicenseIds,
      electedLicenseId: review.provenance.electedLicenseId,
      licenseEvidenceUrls: review.provenance.licenseEvidenceUrls,
      authors: review.provenance.authors,
      attributionUrls: review.provenance.attributionUrls,
      ...(review.provenance.sourceSha256 === undefined
        ? {}
        : { sourceSha256: review.provenance.sourceSha256 }),
    },
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as UnknownRecord)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => compareCodePoints(left, right));
    return `{${entries
      .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
      .join(",")}}`;
  }
  throw new TypeError("Asset request handoff contains a non-JSON value.");
}

function requireApprovedReview(value: unknown): ApprovedAssetReview {
  const result = validateApprovedAssetReview(value);
  if (!result.ok) throw new AssetRequestHandoffValidationError(result.issues);
  return result.value;
}

/** Create the canonical, allowlisted handoff object from a staff-approved review. */
export function createAssetRequestHandoff(value: unknown): AssetRequestHandoff {
  return handoffFromReview(requireApprovedReview(value));
}

/** Serialize a staff-approved review as canonical JSON with recursively sorted keys. */
export function serializeAssetRequestHandoff(value: unknown): string {
  return canonicalJson(createAssetRequestHandoff(value));
}

/** Return the lowercase SHA-256 of the complete canonical JSON payload. */
export function digestAssetRequestHandoff(value: unknown): string {
  return createHash("sha256").update(serializeAssetRequestHandoff(value), "utf8").digest("hex");
}

/** Build the payload and its content-addressed delivery metadata in one validation pass. */
export function createAssetRequestHandoffArtifact(value: unknown): AssetRequestHandoffArtifact {
  const handoff = handoffFromReview(requireApprovedReview(value));
  const canonicalJsonValue = canonicalJson(handoff);
  const sha256 = createHash("sha256").update(canonicalJsonValue, "utf8").digest("hex");
  return {
    handoff,
    canonicalJson: canonicalJsonValue,
    sha256,
    idempotencyKey: `${ASSET_REQUEST_HANDOFF_SCHEMA_VERSION}:${sha256}`,
  };
}
