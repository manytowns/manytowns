/**
 * UI-facing contract for the avatar asset manager.
 *
 * The DB/policy implementation is deliberately injected by the integration
 * layer. This module owns only the manager form boundary and the presentation
 * shapes needed by the server-rendered pages.
 */

import type { AvatarHealthStatus } from "../../asset-registry/types.ts";
import type { RegistryAuditFeedService } from "../../asset-registry/audit-feed.ts";

export const AVATAR_ASSET_ADMIN_BASE_PATH = "/assets/avatars";
/** Aligned with PROP_ASSET_ADMIN_PAGE_SIZE so both asset surfaces page alike. */
export const AVATAR_ASSET_ADMIN_PAGE_SIZE = 60;

export type AvatarAssetAvailabilityState = "draft" | "live" | "disabled" | "retired";
export type AvatarAssetModerationState = "draft" | "live";
export type AvatarAssetTier = "public" | "staff" | "gm";
export type AvatarAssetSource = "compiler" | "staff";
export type AvatarAssetStatusFilter = AvatarAssetAvailabilityState;
export type AvatarAssetLicenseKind = "license" | "author" | "url" | "note";
export type AvatarAssetTransition =
  "publish" | "enable" | "disable" | "revoke" | "retire" | "restore";
export type AvatarAssetReasonedTransition = "revoke" | "retire";
export const AVATAR_PRESENTATION_CATEGORIES = [
  "accessories",
  "body",
  "face",
  "feet",
  "gear",
  "hair",
  "headwear",
  "legs",
  "outerwear",
  "torso",
] as const;
export type AvatarPresentationCategory = (typeof AVATAR_PRESENTATION_CATEGORIES)[number];

export interface AvatarAssetListQuery {
  q?: string;
  category?: string;
  status?: string;
  tier?: string;
  source?: string;
  health?: string;
  page?: string;
  /** Presentation-only paging of the drift disclosure; never part of the filter. */
  driftPage?: string;
  deleted?: string;
  refreshPending?: string;
}

export interface AvatarAssetListFilter {
  q: string;
  presentationCategory?: AvatarPresentationCategory;
  status?: AvatarAssetStatusFilter;
  tier?: AvatarAssetTier;
  source?: AvatarAssetSource;
  health?: AvatarHealthStatus;
  page: number;
  pageSize: number;
}

export interface AvatarAssetSummary {
  id: string;
  manifestKey: string;
  displayName: string;
  presentationCategory: AvatarPresentationCategory;
  /** Staff-editable discovery tags. */
  tags: string[];
  availabilityState: AvatarAssetAvailabilityState;
  moderationState: AvatarAssetModerationState;
  tier: AvatarAssetTier;
  source: AvatarAssetSource;
  /** Immutable LPC type_name; displayed to staff as the engine slot. */
  typeName: string;
  /** Distinct players with a saved character appearance that references this stem. */
  wearerCount: number;
  healthStatus: AvatarHealthStatus;
  /** Opaque optimistic-concurrency token supplied back on every mutation. */
  version: string;
  updatedAt: Date | string;
}

export interface AvatarAssetLicenseAddition {
  kind: AvatarAssetLicenseKind;
  value: string;
}

export interface AvatarAssetAuditEntry {
  id: string;
  action: string;
  actor?: string | null;
  field?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  fromState?: unknown;
  toState?: unknown;
  reason?: string | null;
  at: Date | string;
}

export interface AvatarAssetDetail extends AvatarAssetSummary {
  /** Ordered previous display names retained for search compatibility. */
  aliases: string[];
  region?: string | null;
  /** Null only when the identity has never completed its first publication. */
  publishedAt: Date | string | null;
  /** Catalog-owned functional tags; always read-only in the manager. */
  sourceTags: string[];
  requiredTags: string[];
  supportedBodyTypes: string[];
  zPositions: number[];
  variants: string[];
  /** Seeded from the catalog's only source-license fact: forcesShareAlike. */
  licenseShareAlike: boolean;
  licenseAddl: AvatarAssetLicenseAddition[];
  auditHistory: AvatarAssetAuditEntry[];
  canDeleteDraft: boolean;
}

export interface AvatarAssetListResult {
  items: AvatarAssetSummary[];
  total: number;
  page: number;
  pageSize: number;
  drift: AvatarAssetDriftSummary;
}

export interface AvatarAssetDriftEntry {
  manifestKey: string;
  /** Present when the drift row already has a registry identity to inspect. */
  assetId?: string;
  detail?: string;
}

export interface AvatarAssetDriftSummary {
  /** Catalog identities with no registry policy row. */
  missingRegistry: AvatarAssetDriftEntry[];
  /** Registry identities no longer present in the catalog. */
  orphaned: AvatarAssetDriftEntry[];
  /** Write-once catalog fields no longer match the registry snapshot. */
  immutableSpine: AvatarAssetDriftEntry[];
}

export interface AvatarAssetMetadataMutation {
  id: string;
  actorPlayerId: string;
  expectedVersion: string;
  displayName: string;
  presentationCategory: AvatarPresentationCategory;
  tags: string[];
  tier: AvatarAssetTier;
}

export interface AvatarAssetLicenseMutation {
  id: string;
  actorPlayerId: string;
  expectedVersion: string;
  addition: {
    kind: AvatarAssetLicenseKind;
    value: string;
  };
}

export interface AvatarAssetTransitionMutation {
  id: string;
  actorPlayerId: string;
  expectedVersion: string;
  action: AvatarAssetTransition;
  reason?: string;
}

export interface AvatarAssetDeleteDraftMutation {
  id: string;
  actorPlayerId: string;
  expectedVersion: string;
  reason: string;
}

export type AvatarAssetMutationResult =
  | { ok: true }
  | {
      ok: false;
      statusCode: 400 | 403 | 404 | 409 | 422;
      title: string;
      message: string;
    };

/**
 * Integration seam expected by `registerAvatarAssetAdminRoutes`.
 *
 * Implementations must re-check every transition, draft-delete eligibility,
 * additive-license rule, actor authority, and optimistic version inside the
 * same transaction that appends the audit row. Button visibility is UX only.
 */
export interface AvatarAssetAdminService {
  /**
   * Cross-asset ledger reader mounted alongside this feature so it inherits the
   * manager scope without adding another shared-route integration seam.
   */
  registryAuditFeed?: RegistryAuditFeedService;
  listAvatars(filter: AvatarAssetListFilter): Promise<AvatarAssetListResult>;
  /** Lean, batched current-state lookup for capped bulk actions and confirmation. */
  getAvatarsForBulk(ids: readonly string[]): Promise<AvatarAssetSummary[]>;
  getAvatarDetail(id: string): Promise<AvatarAssetDetail | null>;
  updateAvatarMetadata(input: AvatarAssetMetadataMutation): Promise<AvatarAssetMutationResult>;
  addAvatarLicense(input: AvatarAssetLicenseMutation): Promise<AvatarAssetMutationResult>;
  transitionAvatar(input: AvatarAssetTransitionMutation): Promise<AvatarAssetMutationResult>;
  deleteAvatarDraft(input: AvatarAssetDeleteDraftMutation): Promise<AvatarAssetMutationResult>;
}

export interface AvatarAssetMetadataForm {
  expectedVersion?: unknown;
  displayName?: unknown;
  presentationCategory?: unknown;
  tags?: unknown;
  tier?: unknown;
}

export interface AvatarAssetLicenseForm {
  expectedVersion?: unknown;
  kind?: unknown;
  value?: unknown;
}

export interface AvatarAssetTransitionForm {
  expectedVersion?: unknown;
  reason?: unknown;
}

export interface AvatarAssetDeleteDraftForm extends AvatarAssetTransitionForm {
  confirm?: unknown;
}

export type AvatarAssetFormResult<T> = { ok: true; value: T } | { ok: false; error: string };

const STATUS_FILTERS = new Set<AvatarAssetStatusFilter>(["draft", "live", "disabled", "retired"]);
const HEALTH_FILTERS = new Set<AvatarHealthStatus>(["pending", "healthy", "invalid", "orphaned"]);
const TIERS = new Set<AvatarAssetTier>(["public", "staff", "gm"]);
const SOURCES = new Set<AvatarAssetSource>(["compiler", "staff"]);
const LICENSE_KINDS = new Set<AvatarAssetLicenseKind>(["license", "author", "url", "note"]);
const PRESENTATION_CATEGORIES = new Set<AvatarPresentationCategory>(AVATAR_PRESENTATION_CATEGORIES);
const SINGLE_LINE_CONTROLS = /[\u0000-\u001f\u007f]/u;
const MULTILINE_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

const MAX_DISPLAY_NAME = 200;
const MAX_TAGS = 32;
const MAX_TAG = 64;
const MAX_REASON = 1_000;
const MAX_LICENSE_VALUE: Record<AvatarAssetLicenseKind, number> = {
  license: 120,
  author: 200,
  url: 2_048,
  note: 1_000,
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function clippedFilter(value: unknown, max: number): string {
  const normalized = text(value).replace(/[\u0000-\u001f\u007f]/gu, "");
  return normalized.slice(0, max);
}

function enumValue<T extends string>(value: unknown, allowed: Set<T>): T | undefined {
  const normalized = text(value).toLowerCase();
  return allowed.has(normalized as T) ? (normalized as T) : undefined;
}

export function normalizeAvatarAssetListQuery(query: AvatarAssetListQuery): AvatarAssetListFilter {
  const parsedPage = Number.parseInt(text(query.page), 10);
  return {
    q: clippedFilter(query.q, MAX_DISPLAY_NAME),
    presentationCategory: enumValue(query.category, PRESENTATION_CATEGORIES),
    status: enumValue(query.status, STATUS_FILTERS),
    tier: enumValue(query.tier, TIERS),
    source: enumValue(query.source, SOURCES),
    health: enumValue(query.health, HEALTH_FILTERS),
    page: Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1,
    pageSize: AVATAR_ASSET_ADMIN_PAGE_SIZE,
  };
}

function requiredVersion(value: unknown): AvatarAssetFormResult<string> {
  const version = text(value);
  if (!version || version.length > 200 || SINGLE_LINE_CONTROLS.test(version)) {
    return { ok: false, error: "This asset changed or the form expired. Reload it and try again." };
  }
  return { ok: true, value: version };
}

function normalizedTags(value: unknown): AvatarAssetFormResult<string[]> {
  const raw = typeof value === "string" ? value : "";
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[,\r\n]+/u)) {
    const tag = part.trim();
    if (!tag) continue;
    if (SINGLE_LINE_CONTROLS.test(tag)) {
      return { ok: false, error: "Tags cannot contain control characters." };
    }
    if (tag.length > MAX_TAG) {
      return { ok: false, error: `Each tag must be ${MAX_TAG} characters or fewer.` };
    }
    if (/^sys\s*:/iu.test(tag)) {
      return { ok: false, error: "The sys: tag namespace is reserved for engine-owned metadata." };
    }
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(tag);
    }
  }
  if (tags.length > MAX_TAGS) {
    return { ok: false, error: `Use no more than ${MAX_TAGS} discovery tags.` };
  }
  return { ok: true, value: tags };
}

export function parseAvatarAssetMetadataForm(
  form: AvatarAssetMetadataForm,
): AvatarAssetFormResult<
  Pick<
    AvatarAssetMetadataMutation,
    "expectedVersion" | "displayName" | "presentationCategory" | "tags" | "tier"
  >
> {
  const version = requiredVersion(form.expectedVersion);
  if (!version.ok) return version;
  const displayName = text(form.displayName);
  if (
    !displayName ||
    displayName.length > MAX_DISPLAY_NAME ||
    SINGLE_LINE_CONTROLS.test(displayName)
  ) {
    return {
      ok: false,
      error: `Display name must be between 1 and ${MAX_DISPLAY_NAME} characters.`,
    };
  }
  const presentationCategory = enumValue(form.presentationCategory, PRESENTATION_CATEGORIES);
  if (!presentationCategory) {
    return {
      ok: false,
      error: "Choose a supported presentation category.",
    };
  }
  const tier = enumValue(form.tier, TIERS);
  if (!tier) return { ok: false, error: "Choose a supported audience tier." };
  const tags = normalizedTags(form.tags);
  if (!tags.ok) return tags;
  return {
    ok: true,
    value: {
      expectedVersion: version.value,
      displayName,
      presentationCategory,
      tags: tags.value,
      tier,
    },
  };
}

function validateHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

export function parseAvatarAssetLicenseForm(
  form: AvatarAssetLicenseForm,
): AvatarAssetFormResult<Pick<AvatarAssetLicenseMutation, "expectedVersion" | "addition">> {
  const version = requiredVersion(form.expectedVersion);
  if (!version.ok) return version;
  const kind = enumValue(form.kind, LICENSE_KINDS);
  if (!kind) return { ok: false, error: "Choose a supported license metadata kind." };
  const value = text(form.value);
  const controls = kind === "note" ? MULTILINE_CONTROLS : SINGLE_LINE_CONTROLS;
  if (!value || value.length > MAX_LICENSE_VALUE[kind] || controls.test(value)) {
    return {
      ok: false,
      error: `${kind} metadata must be between 1 and ${MAX_LICENSE_VALUE[kind]} characters.`,
    };
  }
  if (kind === "url" && !validateHttpUrl(value)) {
    return { ok: false, error: "License URLs must be absolute HTTP(S) URLs without credentials." };
  }
  return {
    ok: true,
    value: { expectedVersion: version.value, addition: { kind, value } },
  };
}

/** Hard cap on how many avatars a single bulk submission may address. */
export const AVATAR_ASSET_BULK_MAX_IDS = 200;

export type AvatarAssetBulkAction =
  "publish" | "enable" | "disable" | "set-category" | "add-search-tag" | "set-audience-tier";

export interface AvatarAssetBulkForm {
  ids?: unknown;
  action?: unknown;
  category?: unknown;
  tag?: unknown;
  tier?: unknown;
  confirm?: unknown;
}

export type AvatarAssetBulkRequest =
  | { action: "publish" }
  | { action: "enable" }
  | { action: "disable" }
  | { action: "set-category"; category: AvatarPresentationCategory }
  | { action: "add-search-tag"; tag: string }
  | { action: "set-audience-tier"; tier: AvatarAssetTier };

export interface AvatarAssetBulkSubmission {
  ids: string[];
  request: AvatarAssetBulkRequest;
}

const BULK_ACTIONS = new Set<AvatarAssetBulkAction>([
  "publish",
  "enable",
  "disable",
  "set-category",
  "add-search-tag",
  "set-audience-tier",
]);
const MAX_BULK_ID = 200;

function bulkIds(value: unknown): AvatarAssetFormResult<string[]> {
  const raw = Array.isArray(value) ? value : value === undefined ? [] : [value];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const id = text(entry);
    if (!id) continue;
    if (id.length > MAX_BULK_ID || SINGLE_LINE_CONTROLS.test(id)) {
      return { ok: false, error: "The bulk selection contained an unusable avatar id." };
    }
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  if (!ids.length) return { ok: false, error: "Select at least one avatar for a bulk action." };
  if (ids.length > AVATAR_ASSET_BULK_MAX_IDS) {
    return {
      ok: false,
      error: `Select ${AVATAR_ASSET_BULK_MAX_IDS} or fewer avatars per bulk action.`,
    };
  }
  return { ok: true, value: ids };
}

function bulkSearchTag(value: unknown): AvatarAssetFormResult<string> {
  const tag = text(value);
  if (!tag) return { ok: false, error: "Provide a search tag to add." };
  if (SINGLE_LINE_CONTROLS.test(tag)) {
    return { ok: false, error: "Tags cannot contain control characters." };
  }
  if (tag.length > MAX_TAG) {
    return { ok: false, error: `Each tag must be ${MAX_TAG} characters or fewer.` };
  }
  if (/^sys\s*:/iu.test(tag)) {
    return { ok: false, error: "The sys: tag namespace is reserved for engine-owned metadata." };
  }
  return { ok: true, value: tag };
}

/** Bulk submissions act on CURRENT service state, so no expectedVersion is collected here. */
export function parseAvatarAssetBulkForm(
  form: AvatarAssetBulkForm,
): AvatarAssetFormResult<AvatarAssetBulkSubmission> {
  const ids = bulkIds(form.ids);
  if (!ids.ok) return ids;
  const action = enumValue(form.action, BULK_ACTIONS);
  if (!action) return { ok: false, error: "Choose a supported bulk action." };
  if (action === "set-category") {
    const category = enumValue(form.category, PRESENTATION_CATEGORIES);
    if (!category) return { ok: false, error: "Choose a supported presentation category." };
    return { ok: true, value: { ids: ids.value, request: { action, category } } };
  }
  if (action === "add-search-tag") {
    const tag = bulkSearchTag(form.tag);
    if (!tag.ok) return tag;
    return { ok: true, value: { ids: ids.value, request: { action, tag: tag.value } } };
  }
  if (action === "set-audience-tier") {
    const tier = enumValue(form.tier, TIERS);
    if (!tier) return { ok: false, error: "Choose a supported audience tier." };
    return { ok: true, value: { ids: ids.value, request: { action, tier } } };
  }
  return { ok: true, value: { ids: ids.value, request: { action } } };
}

export function parseAvatarAssetTransitionForm(
  form: AvatarAssetTransitionForm,
  reasonFor?: AvatarAssetReasonedTransition,
): AvatarAssetFormResult<{ expectedVersion: string; reason?: string }> {
  const version = requiredVersion(form.expectedVersion);
  if (!version.ok) return version;
  const reason = text(form.reason);
  if (reasonFor && !reason) {
    return {
      ok: false,
      error:
        reasonFor === "revoke"
          ? "A reason is required to revoke approval."
          : "A reason is required to retire an asset.",
    };
  }
  if (reason.length > MAX_REASON || MULTILINE_CONTROLS.test(reason)) {
    return { ok: false, error: `Reason must be ${MAX_REASON} characters or fewer.` };
  }
  return {
    ok: true,
    value: { expectedVersion: version.value, ...(reason ? { reason } : {}) },
  };
}

export function parseAvatarAssetDeleteDraftForm(
  form: AvatarAssetDeleteDraftForm,
): AvatarAssetFormResult<{ expectedVersion: string; reason: string }> {
  const parsed = parseAvatarAssetTransitionForm(form);
  if (!parsed.ok) return parsed;
  if (!parsed.value.reason) {
    return { ok: false, error: "A reason is required to delete a staff draft." };
  }
  if (text(form.confirm) !== "DELETE") {
    return { ok: false, error: "Type DELETE to confirm permanent draft deletion." };
  }
  return {
    ok: true,
    value: { expectedVersion: parsed.value.expectedVersion, reason: parsed.value.reason! },
  };
}
