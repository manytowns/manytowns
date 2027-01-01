/**
 * UI-facing contract for the world-prop asset manager.
 *
 * The compiler manifest and registry implementation are injected by the route
 * integration layer. This module owns only the trusted form boundary and the
 * presentation shapes used by the server-rendered manager.
 */

import type { Facing } from "@manytowns/wa-maps/src/prop-groups.ts";
import type { WorldPropPolicyDecision } from "../../asset-registry/prop-policy.ts";

export const PROP_ASSET_ADMIN_BASE_PATH = "/assets/props";
export const PROP_ASSET_ADMIN_PAGE_SIZE = 60;

export type PropAssetAvailabilityState = "draft" | "live" | "disabled" | "retired";
export type PropAssetModerationState = "draft" | "live";
export type PropAssetHealthStatus = "pending" | "healthy" | "invalid" | "orphaned";
export type PropAssetTier = "public" | "staff" | "gm";
export type PropAssetSource = "compiler" | "staff";
export type PropAssetLicenseKind = "license" | "author" | "url" | "note";
export type PropAssetTransition =
  "publish" | "enable" | "disable" | "revoke" | "retire" | "restore";
export type PropAssetReasonedTransition = "revoke" | "retire";
export type PropAssetOriginKind = "core" | "theme" | "setting" | "custom" | "unknown";
export type PropAssetInclusionState = "included" | "available" | "awaiting-review" | "blocked";
export type PropAssetListView = "groups" | "records";

export interface PropAssetIdentityLabel {
  id: string;
  label: string;
}

/** Authorized public labels only; never a source-library filesystem path. */
export interface PropAssetOrigin extends PropAssetIdentityLabel {
  kind: PropAssetOriginKind;
  collection: PropAssetIdentityLabel;
  /** Current compiled source pack; separate from an originally purchased pack. */
  pack: PropAssetIdentityLabel;
  /** Whole-asset associations only. Partial component ancestry cannot populate this list. */
  confirmedOriginalPacks?: readonly PropAssetIdentityLabel[];
  lineage?: {
    state:
      | "verified-original"
      | "derived-verified"
      | "recorded-source-definition"
      | "candidate"
      | "unknown";
    sourceRevision: string;
  };
}

/** Deployment inclusion is separate from publication, availability and audience. */
export interface PropAssetInclusion {
  state: PropAssetInclusionState;
  included: boolean;
  preparation: "none" | "configure-build" | "import" | "review";
  explanation: string;
}

export interface PropAssetGroupMetadata {
  key: string;
  name: string;
  kind?: string;
  look?: string;
  facing?: Facing;
  /** Stable manifest key of the equivalent drawing, not a registry row id. */
  aliasOf?: string;
}

export interface PropAssetEffectiveUse {
  /** Runtime placement, evaluated by the existing authoritative policy. */
  player: PropAssetUseDecision;
  staff: PropAssetUseDecision;
  gm: PropAssetUseDecision;
  /** Staff map authoring intentionally permits included unpublished art. */
  authoring: PropAssetUseDecision;
}

export type PropAssetUseDecision = WorldPropPolicyDecision & { explanation?: string };

export interface PropAssetListQuery {
  q?: string;
  category?: string;
  status?: string;
  tier?: string;
  health?: string;
  source?: string;
  origin?: string;
  collection?: string;
  pack?: string;
  inclusion?: string;
  view?: string;
  selected?: string;
  page?: string;
}

export interface PropAssetListFilter {
  q: string;
  presentationCategory?: string;
  status?: PropAssetAvailabilityState;
  tier?: PropAssetTier;
  health?: PropAssetHealthStatus;
  source?: PropAssetSource;
  origin?: string;
  collection?: string;
  pack?: string;
  inclusion?: PropAssetInclusionState;
  view?: PropAssetListView;
  /** An existing registry id. It never names a group or authorizes a mutation. */
  selectedId?: string;
  page: number;
  pageSize: number;
}

export interface PropAssetSummary {
  id: string;
  manifestKey: string;
  sourceName: string;
  displayName: string;
  presentationCategory: string;
  /** Staff-editable search metadata; it never becomes an editor category rail. */
  tags: string[];
  availabilityState: PropAssetAvailabilityState;
  moderationState: PropAssetModerationState;
  tier: PropAssetTier;
  source: PropAssetSource;
  healthStatus: PropAssetHealthStatus;
  healthReasons: string[];
  imagePath: string;
  /** Absolute, server-constructed map-storage URL; never accepted from a form. */
  imageUrl: string;
  className: string;
  widthTiles: number;
  heightTiles: number;
  currentSourceSpineSha256: string | null;
  reviewedSourceSpineSha256: string | null;
  /** Opaque optimistic-concurrency token supplied back on every mutation. */
  version: string;
  updatedAt: Date | string;
  origin?: PropAssetOrigin;
  inclusion?: PropAssetInclusion;
  group?: PropAssetGroupMetadata | null;
  effectiveUse?: PropAssetEffectiveUse;
}

/** The enriched records used by visual cards; row identity and curation stay intact. */
export interface PropAssetBrowserAsset extends PropAssetSummary {
  origin: PropAssetOrigin;
  inclusion: PropAssetInclusion;
  group: PropAssetGroupMetadata | null;
  effectiveUse: PropAssetEffectiveUse;
}

export interface PropAssetBrowserCard {
  /** Presentation identity only. Forms submit variants[].id, never this key. */
  key: string;
  kind: "group" | "standalone";
  name: string;
  groupKind?: string;
  selectedId: string;
  variants: PropAssetBrowserAsset[];
  /** Visible stable prop choices, after explicit equivalent aliases are suppressed. */
  variantCount: number;
  /** Matching registry rows, including aliases retained by the administration table. */
  recordCount: number;
}

export interface PropAssetFacet extends PropAssetIdentityLabel {
  /** Matching registry records, not the number of cards. */
  count: number;
}

export interface PropAssetCollectionSummary extends PropAssetIdentityLabel {
  origin: PropAssetIdentityLabel;
  inclusion: PropAssetInclusion;
  recordCount: number;
  /** Prepared source definitions, distinct from included registry records. */
  preparedCount?: number;
  /** Authorized preparation metadata only; these are not registry row ids. */
  preparedPacks?: Array<PropAssetIdentityLabel & { preparedCount: number }>;
  /** Overlapping physical-inclusion and source-review facts for matching registry records. */
  inclusionCounts?: { included: number; awaitingReview: number; blocked: number };
  packCount: number;
  /** A preparation entry point, never an activation or publication action. */
  preparationHref?: string;
}

export interface PropAssetBrowserResult {
  cards: PropAssetBrowserCard[];
  facets: {
    origins: PropAssetFacet[];
    collections: PropAssetFacet[];
    packs: PropAssetFacet[];
    inclusion: PropAssetFacet[];
  };
  /** Group pages are computed from all matching records, never a record-page slice. */
  pagination: { unit: "groups"; page: number; pageSize: number; total: number; totalPages: number };
  recordCount: number;
  groupCount: number;
  selectedId?: string;
  collections: PropAssetCollectionSummary[];
  scope: {
    kind: "deployment-database";
    label: string;
    explanation: string;
  };
}

export interface PropAssetLicenseAddition {
  kind: PropAssetLicenseKind;
  value: string;
}

export interface PropAssetAuditEntry {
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

export interface PropAssetDetail extends PropAssetSummary {
  /** Ordered previous display names retained for search compatibility. */
  aliases: string[];
  packName: string;
  footprintRows: number;
  footprint: { x: number; width: number } | null;
  collisionGrid: number[][] | null;
  sourceTags: string[];
  licenseShareAlike: boolean;
  electedLicense: string;
  licenseAddl: PropAssetLicenseAddition[];
  publishedAt: Date | string | null;
  auditHistory: PropAssetAuditEntry[];
}

export interface PropAssetDriftEntry {
  manifestKey: string;
  assetId?: string;
  detail?: string;
}

export type PropAssetServedCatalogState =
  "current" | "stale" | "missing" | "malformed" | "unreachable";

export interface PropAssetServedCatalogStatus {
  state: PropAssetServedCatalogState;
  expectedItemCount: number;
  itemCount: number | null;
  differenceCount: number;
  detail?: string;
  drift: PropAssetDriftEntry[];
}

export interface PropAssetDriftSummary {
  missingRegistry: PropAssetDriftEntry[];
  orphaned: PropAssetDriftEntry[];
  sourceSpine: PropAssetDriftEntry[];
  servedCatalog: PropAssetServedCatalogStatus;
}

export interface PropAssetListResult {
  items: PropAssetSummary[];
  categories: string[];
  total: number;
  page: number;
  pageSize: number;
  /** Props in the whole catalog still waiting to be published (drafts). */
  unpublishedCount?: number;
  /** Those of them that never were, and that nothing stands in the way of. */
  newCount?: number;
  drift: PropAssetDriftSummary;
  /** Optional for older service implementations; items/page remain record pagination. */
  browser?: PropAssetBrowserResult;
}

export interface PropAssetMetadataMutation {
  id: string;
  actorPlayerId: string;
  expectedVersion: string;
  displayName: string;
  presentationCategory: string;
  tags: string[];
  tier: PropAssetTier;
}

export interface PropAssetLicenseMutation {
  id: string;
  actorPlayerId: string;
  expectedVersion: string;
  addition: { kind: PropAssetLicenseKind; value: string };
}

export interface PropAssetTransitionMutation {
  id: string;
  actorPlayerId: string;
  expectedVersion: string;
  action: PropAssetTransition;
  reason?: string;
}

export interface PropAssetSpineReviewMutation {
  id: string;
  actorPlayerId: string;
  expectedVersion: string;
  reason: string;
}

export type PropAssetMutationResult =
  | { ok: true }
  | {
      ok: false;
      statusCode: 400 | 403 | 404 | 409 | 422;
      title: string;
      message: string;
    };

export type PropAssetPublishNewResult =
  { ok: true; published: number } | Extract<PropAssetMutationResult, { ok: false }>;

/** Every implementation re-checks actor authority, version, and lifecycle in-transaction. */
export interface PropAssetAdminService {
  listProps(filter: PropAssetListFilter): Promise<PropAssetListResult>;
  getPropDetail(id: string): Promise<PropAssetDetail | null>;
  updatePropMetadata(input: PropAssetMetadataMutation): Promise<PropAssetMutationResult>;
  addPropLicense(input: PropAssetLicenseMutation): Promise<PropAssetMutationResult>;
  transitionProp(input: PropAssetTransitionMutation): Promise<PropAssetMutationResult>;
  reviewPropSpine(input: PropAssetSpineReviewMutation): Promise<PropAssetMutationResult>;
  /** Publishes every prop an update brought. One that staff took back stays as they left it. */
  publishNewProps(input: { actorPlayerId: string }): Promise<PropAssetPublishNewResult>;
}

export interface PropAssetMetadataForm {
  expectedVersion?: unknown;
  displayName?: unknown;
  presentationCategory?: unknown;
  tags?: unknown;
  tier?: unknown;
}

export interface PropAssetLicenseForm {
  expectedVersion?: unknown;
  kind?: unknown;
  value?: unknown;
}

export interface PropAssetTransitionForm {
  expectedVersion?: unknown;
  reason?: unknown;
}

export type PropAssetFormResult<T> = { ok: true; value: T } | { ok: false; error: string };

const STATUS_FILTERS = new Set<PropAssetAvailabilityState>([
  "draft",
  "live",
  "disabled",
  "retired",
]);
const HEALTH_FILTERS = new Set<PropAssetHealthStatus>([
  "pending",
  "healthy",
  "invalid",
  "orphaned",
]);
const SOURCE_FILTERS = new Set<PropAssetSource>(["compiler", "staff"]);
const INCLUSION_FILTERS = new Set<PropAssetInclusionState>([
  "included",
  "available",
  "awaiting-review",
  "blocked",
]);
const LIST_VIEWS = new Set<PropAssetListView>(["groups", "records"]);
const TIERS = new Set<PropAssetTier>(["public", "staff", "gm"]);
const LICENSE_KINDS = new Set<PropAssetLicenseKind>(["license", "author", "url", "note"]);
const PRESENTATION_CATEGORY = /^mt-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const SINGLE_LINE_CONTROLS = /[\u0000-\u001f\u007f]/u;
const MULTILINE_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const MAX_DISPLAY_NAME = 200;
const MAX_TAGS = 32;
const MAX_TAG = 64;
const MAX_REASON = 1_000;
const MAX_LICENSE_VALUE: Record<PropAssetLicenseKind, number> = {
  license: 120,
  author: 200,
  url: 2_048,
  note: 1_000,
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function clippedFilter(value: unknown, max: number): string {
  return text(value)
    .replace(/[\u0000-\u001f\u007f]/gu, "")
    .slice(0, max);
}

function enumValue<T extends string>(value: unknown, allowed: Set<T>): T | undefined {
  const normalized = text(value).toLowerCase();
  return allowed.has(normalized as T) ? (normalized as T) : undefined;
}

function presentationCategory(value: unknown): string | undefined {
  const normalized = text(value).toLowerCase();
  return PRESENTATION_CATEGORY.test(normalized) ? normalized : undefined;
}

export function normalizePropAssetListQuery(query: PropAssetListQuery): PropAssetListFilter {
  const parsedPage = Number.parseInt(text(query.page), 10);
  const origin = clippedFilter(query.origin, 128);
  const collection = clippedFilter(query.collection, 128);
  const pack = clippedFilter(query.pack, 128);
  const inclusion = enumValue(query.inclusion, INCLUSION_FILTERS);
  const view = enumValue(query.view, LIST_VIEWS);
  const selectedId = clippedFilter(query.selected, 200);
  return {
    q: clippedFilter(query.q, MAX_DISPLAY_NAME),
    presentationCategory: presentationCategory(query.category),
    status: enumValue(query.status, STATUS_FILTERS),
    tier: enumValue(query.tier, TIERS),
    health: enumValue(query.health, HEALTH_FILTERS),
    source: enumValue(query.source, SOURCE_FILTERS),
    ...(origin ? { origin } : {}),
    ...(collection ? { collection } : {}),
    ...(pack ? { pack } : {}),
    ...(inclusion ? { inclusion } : {}),
    ...(view ? { view } : {}),
    ...(selectedId ? { selectedId } : {}),
    page: Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1,
    pageSize: PROP_ASSET_ADMIN_PAGE_SIZE,
  };
}

/** Clips the PRG bulk-notice reasons echoed through the redirect query string. */
export function clipPropAssetBulkReason(value: unknown): string {
  return clippedFilter(value, 300);
}

function requiredVersion(value: unknown): PropAssetFormResult<string> {
  const version = text(value);
  if (!version || version.length > 200 || SINGLE_LINE_CONTROLS.test(version)) {
    return { ok: false, error: "This prop changed or the form expired. Reload it and try again." };
  }
  return { ok: true, value: version };
}

function normalizedTags(value: unknown): PropAssetFormResult<string[]> {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const part of (typeof value === "string" ? value : "").split(/[,\r\n]+/u)) {
    const tag = part.trim();
    if (!tag) continue;
    if (SINGLE_LINE_CONTROLS.test(tag)) {
      return { ok: false, error: "Tags cannot contain control characters." };
    }
    if (tag.length > MAX_TAG) {
      return { ok: false, error: `Each tag must be ${MAX_TAG} characters or fewer.` };
    }
    if (/^sys\s*:/iu.test(tag)) {
      return { ok: false, error: "The sys: tag namespace is reserved for engine metadata." };
    }
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(tag);
    }
  }
  return tags.length <= MAX_TAGS
    ? { ok: true, value: tags }
    : { ok: false, error: `Use no more than ${MAX_TAGS} discovery tags.` };
}

export function parsePropAssetMetadataForm(
  form: PropAssetMetadataForm,
): PropAssetFormResult<
  Pick<
    PropAssetMetadataMutation,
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
  const category = presentationCategory(form.presentationCategory);
  if (!category) {
    return { ok: false, error: "Choose a category from the list." };
  }
  const tier = enumValue(form.tier, TIERS);
  if (!tier) return { ok: false, error: "Choose who can use it: public, staff only or GM only." };
  const tags = normalizedTags(form.tags);
  if (!tags.ok) return tags;
  return {
    ok: true,
    value: {
      expectedVersion: version.value,
      displayName,
      presentationCategory: category,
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

export function parsePropAssetLicenseForm(
  form: PropAssetLicenseForm,
): PropAssetFormResult<Pick<PropAssetLicenseMutation, "expectedVersion" | "addition">> {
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
  return { ok: true, value: { expectedVersion: version.value, addition: { kind, value } } };
}

/** Hard cap on how many props a single bulk submission may address. */
export const PROP_ASSET_BULK_MAX_IDS = 200;

export type PropAssetBulkAction =
  | "publish"
  | "enable"
  | "disable"
  | "set-category"
  | "add-search-tag"
  | "set-audience-tier"
  | "review-spine";

export interface PropAssetBulkForm {
  ids?: unknown;
  action?: unknown;
  category?: unknown;
  tag?: unknown;
  tier?: unknown;
  reason?: unknown;
}

export type PropAssetBulkRequest =
  | { action: "publish" }
  | { action: "enable" }
  | { action: "disable" }
  | { action: "set-category"; category: string }
  | { action: "add-search-tag"; tag: string }
  | { action: "set-audience-tier"; tier: PropAssetTier }
  | { action: "review-spine"; reason: string };

export interface PropAssetBulkSubmission {
  ids: string[];
  request: PropAssetBulkRequest;
}

/** What a refused bulk submission was missing, in words for the person who sent
 * it. The list page shows the sentence; the redirect carries only the code. */
export const PROP_ASSET_BULK_ERRORS = {
  "none-selected": "Tick at least one prop first.",
  "too-many": `Tick ${PROP_ASSET_BULK_MAX_IDS} or fewer props at a time.`,
  "bad-selection": "The selection held a prop this page does not know. Reload and tick again.",
  "no-action": "Choose what to do with the ticked props.",
  "no-category": "Choose the category to move them to.",
  "no-tag": "Type the search tag to add.",
  "bad-tag": `A search tag is one line of ${MAX_TAG} characters or fewer, and cannot start with sys: (reserved).`,
  "no-audience": "Choose who can use them.",
  "no-note": "Write a short note on what you checked before approving changed pictures.",
  "long-note": `Keep the review note to one line of ${MAX_REASON.toLocaleString("en-US")} characters or fewer.`,
} as const;

export type PropAssetBulkErrorCode = keyof typeof PROP_ASSET_BULK_ERRORS;

export type PropAssetBulkFormResult =
  | { ok: true; value: PropAssetBulkSubmission }
  | { ok: false; error: string; code: PropAssetBulkErrorCode };

function bulkError(code: PropAssetBulkErrorCode): {
  ok: false;
  error: string;
  code: PropAssetBulkErrorCode;
} {
  return { ok: false, error: PROP_ASSET_BULK_ERRORS[code], code };
}

export function propAssetBulkErrorCode(value: unknown): PropAssetBulkErrorCode | undefined {
  return typeof value === "string" && Object.hasOwn(PROP_ASSET_BULK_ERRORS, value)
    ? (value as PropAssetBulkErrorCode)
    : undefined;
}

const BULK_ACTIONS = new Set<PropAssetBulkAction>([
  "publish",
  "enable",
  "disable",
  "set-category",
  "add-search-tag",
  "set-audience-tier",
  "review-spine",
]);
const MAX_BULK_ID = 200;

function bulkIds(
  value: unknown,
): { ok: true; value: string[] } | { ok: false; code: PropAssetBulkErrorCode } {
  const raw = Array.isArray(value) ? value : value === undefined ? [] : [value];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const id = text(entry);
    if (!id) continue;
    if (id.length > MAX_BULK_ID || SINGLE_LINE_CONTROLS.test(id)) {
      return { ok: false, code: "bad-selection" };
    }
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  if (!ids.length) return { ok: false, code: "none-selected" };
  if (ids.length > PROP_ASSET_BULK_MAX_IDS) return { ok: false, code: "too-many" };
  return { ok: true, value: ids };
}

function bulkSearchTag(
  value: unknown,
): { ok: true; value: string } | { ok: false; code: PropAssetBulkErrorCode } {
  const tag = text(value);
  if (!tag) return { ok: false, code: "no-tag" };
  if (SINGLE_LINE_CONTROLS.test(tag) || tag.length > MAX_TAG || /^sys\s*:/iu.test(tag)) {
    return { ok: false, code: "bad-tag" };
  }
  return { ok: true, value: tag };
}

/** Bulk submissions act on CURRENT service state, so no expectedVersion is collected here. */
export function parsePropAssetBulkForm(form: PropAssetBulkForm): PropAssetBulkFormResult {
  const ids = bulkIds(form.ids);
  if (!ids.ok) return bulkError(ids.code);
  const action = enumValue(form.action, BULK_ACTIONS);
  if (!action) return bulkError("no-action");
  if (action === "set-category") {
    const category = presentationCategory(form.category);
    if (!category) return bulkError("no-category");
    return { ok: true, value: { ids: ids.value, request: { action, category } } };
  }
  if (action === "add-search-tag") {
    const tag = bulkSearchTag(form.tag);
    if (!tag.ok) return bulkError(tag.code);
    return { ok: true, value: { ids: ids.value, request: { action, tag: tag.value } } };
  }
  if (action === "set-audience-tier") {
    const tier = enumValue(form.tier, TIERS);
    if (!tier) return bulkError("no-audience");
    return { ok: true, value: { ids: ids.value, request: { action, tier } } };
  }
  if (action === "review-spine") {
    // One note covers every selected prop; each still gets its own audit row.
    const reason = text(form.reason);
    if (!reason) return bulkError("no-note");
    if (reason.length > MAX_REASON || MULTILINE_CONTROLS.test(reason)) {
      return bulkError("long-note");
    }
    return { ok: true, value: { ids: ids.value, request: { action, reason } } };
  }
  return { ok: true, value: { ids: ids.value, request: { action } } };
}

export function parsePropAssetTransitionForm(
  form: PropAssetTransitionForm,
  reasonFor?: PropAssetReasonedTransition | "spine-review",
): PropAssetFormResult<{ expectedVersion: string; reason?: string }> {
  const version = requiredVersion(form.expectedVersion);
  if (!version.ok) return version;
  const reason = text(form.reason);
  if (reasonFor && !reason) {
    const action =
      reasonFor === "revoke"
        ? "revoke approval"
        : reasonFor === "retire"
          ? "retire a prop"
          : "accept a changed compiler spine";
    return { ok: false, error: `A reason is required to ${action}.` };
  }
  if (reason.length > MAX_REASON || MULTILINE_CONTROLS.test(reason)) {
    return { ok: false, error: `Reason must be ${MAX_REASON} characters or fewer.` };
  }
  return {
    ok: true,
    value: { expectedVersion: version.value, ...(reason ? { reason } : {}) },
  };
}
