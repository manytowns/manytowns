import { esc } from "../_layout.ts";
import type { PropPresentationCategory } from "../../asset-registry/prop-taxonomy.ts";
import { renderLicenseSurfacing } from "./license-block.ts";
import { PROP_BROWSER_STYLE } from "./prop-assets-browser-style.ts";
import {
  PROP_BROWSER_SCRIPT,
  renderPropBrowserCards,
  renderPropBrowserCollections,
  renderPropUseSummary,
} from "./prop-assets-browser.ts";
import {
  PROP_ASSET_ADMIN_BASE_PATH,
  PROP_ASSET_BULK_MAX_IDS,
  normalizePropAssetListQuery,
  type PropAssetAuditEntry,
  type PropAssetBulkAction,
  type PropAssetBrowserResult,
  type PropAssetDetail,
  type PropAssetDriftEntry,
  type PropAssetDriftSummary,
  type PropAssetListFilter,
  type PropAssetListResult,
  type PropAssetFacet,
  type PropAssetSummary,
  type PropAssetTransition,
} from "./prop-assets.ts";

export interface PropAssetDetailNoticeQuery {
  saved?: string;
  licenseAdded?: string;
  transition?: string;
  spineReviewed?: string;
  back?: string;
}

export type PropAssetSubmittedForm =
  | {
      form: "metadata";
      displayName: string;
      presentationCategory: string;
      tags: string;
      tier: string;
    }
  | { form: "license"; licenseKind: string; value: string }
  | { form: "transition"; action: PropAssetTransition; reason: string }
  | { form: "spine-review"; reason: string };

export interface PropAssetDetailRenderOptions {
  categories?: readonly PropPresentationCategory[];
  error?: { title: string; message: string };
  submitted?: PropAssetSubmittedForm;
  /** Sanitized list-context query string restored by the back link and form actions. */
  back?: string;
}

export interface PropAssetBulkNotice {
  updated: number;
  skipped: number;
  /** Which bulk action ran, so the notice can say "12 published", not "12 updated". */
  action?: PropAssetBulkAction;
  /** Every skip reason with its count ("2 already live; 1 retired"). */
  reason?: string;
}

export interface PropAssetListRenderOptions {
  categories?: readonly PropPresentationCategory[];
  error?: { title: string; message: string };
  driftPage?: number;
  bulk?: PropAssetBulkNotice;
}

type DisplayStatus = "live" | "draft" | "disabled" | "retired";

function displayStatus(asset: PropAssetSummary): DisplayStatus {
  if (asset.availabilityState === "retired") return "retired";
  if (asset.moderationState === "draft" || asset.availabilityState === "draft") return "draft";
  if (asset.availabilityState === "disabled") return "disabled";
  return "live";
}

/** Chip-noise rule: the normal live+healthy state renders NO chip — only
 * exceptional states earn one, and draft is slate (triaged), never rust. */
function statusChips(asset: PropAssetSummary): string {
  const status = displayStatus(asset);
  const meta: Record<
    Exclude<DisplayStatus, "live">,
    { cls: string; label: string; hint: string }
  > = {
    draft: {
      cls: "status-triaged",
      label: "not published",
      hint: asset.effectiveUse
        ? "not published for placement during play; map authoring is a separate choice"
        : "new; builders cannot use it until someone publishes it",
    },
    disabled: {
      cls: "status-inactive",
      label: "disabled",
      hint: "copies on maps stay; builders cannot add new ones",
    },
    retired: {
      cls: "status-retired",
      label: "retired",
      hint: "kept only for the copies already on maps",
    },
  };
  const stateChip =
    status === "live"
      ? ""
      : `<span class="status ${meta[status].cls}" title="${esc(meta[status].hint)}">${meta[status].label}</span>`;
  // A blocked prop that is also disabled, retired or unpublished says both: the
  // health chip alone hid that it would stay out of use after the review.
  if (asset.healthStatus === "pending") {
    // A changed picture is the one blocked state staff can clear themselves, so
    // the chip names the next step instead of the bare consequence.
    const hint = asset.effectiveUse
      ? "its picture changed; runtime placement is blocked until staff approve the change"
      : "its picture changed; builders cannot place it until staff approve the change";
    return `<span class="status status-warn" title="${hint}">awaiting review</span>${stateChip ? ` ${stateChip}` : ""}`;
  }
  if (asset.healthStatus !== "healthy") {
    return `<span class="status status-warn" title="${esc(`builders cannot place it while its art is ${asset.healthStatus}`)}">placement blocked</span>${stateChip ? ` ${stateChip}` : ""}`;
  }
  return stateChip || `<span class="dim">live</span>`;
}

function hiddenVersion(asset: Pick<PropAssetSummary, "version">): string {
  return `<input type="hidden" name="expectedVersion" value="${esc(asset.version)}">`;
}

function assetPath(asset: Pick<PropAssetSummary, "id">, suffix = ""): string {
  return `/manager${PROP_ASSET_ADMIN_BASE_PATH}/${encodeURIComponent(asset.id)}${suffix}`;
}

/**
 * Re-serializes an untrusted `back` query string through the list-filter
 * normalizer, so only this surface's own list params survive. Consumers always
 * prefix the result with the props base path, so it can never redirect away.
 */
export function sanitizePropAssetListContext(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 500) return "";
  const params = new URLSearchParams(value);
  const filter = normalizePropAssetListQuery({
    q: params.get("q") ?? undefined,
    category: params.get("category") ?? undefined,
    status: params.get("status") ?? undefined,
    tier: params.get("tier") ?? undefined,
    health: params.get("health") ?? undefined,
    source: params.get("source") ?? undefined,
    origin: params.get("origin") ?? undefined,
    collection: params.get("collection") ?? undefined,
    pack: params.get("pack") ?? undefined,
    inclusion: params.get("inclusion") ?? undefined,
    view: params.get("view") ?? undefined,
    selected: params.get("selected") ?? undefined,
    page: params.get("page") ?? undefined,
  });
  return propAssetListParams(filter, filter.page).toString();
}

function listContext(filter: PropAssetListFilter): string {
  return propAssetListParams(filter, filter.page).toString();
}

function detailHref(assetId: string, context: string): string {
  const path = `/manager${PROP_ASSET_ADMIN_BASE_PATH}/${encodeURIComponent(assetId)}`;
  return context ? `${path}?back=${encodeURIComponent(context)}` : path;
}

function manageHref(asset: Pick<PropAssetSummary, "id">, filter: PropAssetListFilter): string {
  return detailHref(asset.id, listContext(filter));
}

function actionPath(asset: Pick<PropAssetSummary, "id">, suffix: string, back?: string): string {
  const path = assetPath(asset, suffix);
  return back ? `${path}?back=${encodeURIComponent(back)}` : path;
}

function inlineTransition(
  asset: PropAssetSummary,
  action: "publish" | "enable" | "disable",
  filter: PropAssetListFilter,
) {
  const query = propAssetListParams(filter, filter.page);
  query.set("returnTo", "list");
  const buttonClass = action === "disable" ? "mini-btn mini-btn-danger" : "mini-btn";
  const ariaLabel = `${action.charAt(0).toUpperCase()}${action.slice(1)} ${asset.displayName}`;
  return `<form method="post" action="${esc(`${assetPath(asset, `/${action}`)}?${query}`)}" data-swap-row>${hiddenVersion(asset)}<button class="${buttonClass}" type="submit" aria-label="${esc(ariaLabel)}">${action}</button></form>`;
}

// Publish stays a one-time promotion button; the ongoing published availability
// (Live⇄Disabled) is one segmented toggle showing its current state — unifying the
// old enable/disable buttons, with a confirm on the disabling direction.
function availabilityToggle(asset: PropAssetSummary, filter: PropAssetListFilter): string {
  const live = displayStatus(asset) === "live";
  const query = propAssetListParams(filter, filter.page);
  query.set("returnTo", "list");
  const action = live ? assetPath(asset, "/disable") : assetPath(asset, "/enable");
  const confirmAttr = live
    ? ` data-confirm="Disable ${esc(asset.displayName)}? New placements are blocked until you re-enable it (existing instances stay)."`
    : "";
  const seg = (kind: "live" | "off", label: string, current: boolean) =>
    current
      ? `<span class="seg-on seg-${kind}" aria-current="true">${label}</span>`
      : `<button class="seg-act${kind === "off" ? " seg-to-off" : ""}" type="submit" aria-label="${kind === "off" ? "Disable" : "Set live"} ${esc(asset.displayName)}">${label}</button>`;
  return `<form method="post" action="${esc(`${action}?${query}`)}" class="seg-toggle" data-swap-row${confirmAttr} aria-label="Availability for ${esc(asset.displayName)}">${hiddenVersion(asset)}${seg("live", "Live", live)}${seg("off", "Disabled", !live)}</form>`;
}

/** One control per row, and only one that works: a prop whose picture is waiting
 * for approval gets the way to it instead of a lit "Live" it cannot honour. */
function rowActions(asset: PropAssetSummary, filter: PropAssetListFilter): string {
  if (asset.healthStatus === "pending") {
    return `<div class="actions"><a class="mini-link" href="${esc(`${manageHref(asset, filter)}#review`)}">look closer</a></div>`;
  }
  if (asset.healthStatus !== "healthy") return "";
  const status = displayStatus(asset);
  if (status === "draft") {
    return `<div class="actions">${inlineTransition(asset, "publish", filter)}</div>`;
  }
  if (status === "live" || status === "disabled") {
    return `<div class="actions">${availabilityToggle(asset, filter)}</div>`;
  }
  return "";
}

function tagSummary(tags: string[]): string {
  return tags.length
    ? tags.map((tag) => `<code>${esc(tag)}</code>`).join(" ")
    : `<span class="dim">none</span>`;
}

const TILE_PIXELS = 32;

/** Whole-number enlargement so small pixel art stays crisp; art larger than the
 * box is fitted by the stylesheet (object-fit: contain) at the box size. */
function previewSize(
  asset: Pick<PropAssetSummary, "widthTiles" | "heightTiles">,
  boxWidth: number,
  boxHeight: number,
  maxScale: number,
): { width: number; height: number } {
  const width = Math.max(1, asset.widthTiles) * TILE_PIXELS;
  const height = Math.max(1, asset.heightTiles) * TILE_PIXELS;
  if (width > boxWidth || height > boxHeight) return { width: boxWidth, height: boxHeight };
  const scale = Math.max(
    1,
    Math.min(maxScale, Math.floor(Math.min(boxWidth / width, boxHeight / height))),
  );
  return { width: width * scale, height: height * scale };
}

/** The picture is the way into the prop's own page (the name is the keyboard and
 * screen-reader link, so this one stays out of the tab order). Nothing is drawn
 * over it: a mark on the art hid the very thing a review has to look at. */
function renderListPreview(
  asset: PropAssetSummary,
  filter: PropAssetListFilter,
  large: boolean,
): string {
  const href = esc(manageHref(asset, filter));
  const box = large ? 128 : 64;
  const sizeClass = large ? " prop-thumb-lg" : "";
  if (!asset.imageUrl) {
    return `<a class="prop-thumb prop-thumb-missing${sizeClass}" href="${href}" tabindex="-1" aria-hidden="true">&mdash;</a><span class="sr-only">source image unavailable</span>`;
  }
  const { width, height } = previewSize(asset, box, box, 4);
  return `<a class="prop-thumb${sizeClass}" href="${href}" tabindex="-1" aria-hidden="true"><img src="${esc(asset.imageUrl)}" alt="" loading="lazy" width="${width}" height="${height}"></a>`;
}

function kindAndSize(asset: Pick<PropAssetSummary, "className" | "widthTiles" | "heightTiles">) {
  const size = `${asset.widthTiles}&times;${asset.heightTiles} tiles`;
  return asset.className === "prop" ? size : `${size} &middot; ${esc(asset.className)}`;
}

function audienceChip(tier: PropAssetSummary["tier"]): string {
  if (tier === "public") return `<span class="dim">public</span>`;
  return `<span class="status status-source">${tier === "gm" ? "GM only" : "staff only"}</span>`;
}

export function renderPropAssetRow(
  asset: PropAssetSummary,
  filter: PropAssetListFilter,
  categories: readonly PropPresentationCategory[],
): string {
  const dim = asset.availabilityState === "retired" ? ' class="dim"' : "";
  // Where changed pictures are approved, they are shown large enough to judge.
  const large = filter.health === "pending";
  const tags = asset.tags.length ? `<br>${tagSummary(asset.tags)}` : "";
  return `<tr${dim}>
    <td class="tick-cell"><label class="tick"><input type="checkbox" name="ids" value="${esc(asset.id)}" form="prop-bulk-form" autocomplete="off" aria-label="Select ${esc(asset.displayName)}"></label></td>
    <td class="thumb-cell">${renderListPreview(asset, filter, large)}</td>
    <td><a class="row-name" href="${esc(manageHref(asset, filter))}"><b>${esc(asset.displayName)}</b></a></td>
    <td>${esc(categoryLabel(asset.presentationCategory, categories))}${tags}</td>
    <td>${kindAndSize(asset)}</td>
    <td>${audienceChip(asset.tier)}</td>
    <td>${statusChips(asset)}</td>
    <td>${rowActions(asset, filter)}</td>
  </tr>`;
}

function selectOption(value: string, current: string | undefined, label = value): string {
  return `<option value="${esc(value)}"${current === value ? " selected" : ""}>${esc(label)}</option>`;
}

function fallbackCategoryLabel(category: string): string {
  return category
    .replace(/^mt-/u, "")
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function categoryLabel(category: string, categories: readonly PropPresentationCategory[]): string {
  return categories.find(({ id }) => id === category)?.label ?? fallbackCategoryLabel(category);
}

function orderedCategoryIds(
  definitions: readonly PropPresentationCategory[],
  observed: readonly string[] = [],
): string[] {
  const registered = [...definitions]
    .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id))
    .map(({ id }) => id);
  const registeredSet = new Set(registered);
  const unregistered = [...new Set(observed.filter((id) => !registeredSet.has(id)))].sort();
  return [...registered, ...unregistered];
}

function renderFilters(
  result: PropAssetListResult,
  filter: PropAssetListFilter,
  definitions: readonly PropPresentationCategory[],
): string {
  const categories = orderedCategoryIds(definitions, result.categories)
    .map((category) =>
      selectOption(category, filter.presentationCategory, categoryLabel(category, definitions)),
    )
    .join("");
  if (result.browser) {
    const browser = result.browser;
    const facets = (
      name: string,
      label: string,
      current: string | undefined,
      choices: readonly PropAssetFacet[],
    ) => {
      const options = choices.map((facet) => selectOption(facet.id, current, facet.label)).join("");
      const absent =
        current && !choices.some((facet) => facet.id === current)
          ? selectOption(current, current, "Unavailable selection")
          : "";
      return `<label class="field"><span class="flabel">${label}</span><select name="${name}"><option value="">all</option>${absent}${options}</select></label>`;
    };
    const more = [
      filter.origin,
      filter.collection,
      filter.pack,
      filter.inclusion,
      filter.status,
      filter.tier,
      filter.health,
      filter.source,
    ].filter(Boolean).length;
    return `<form method="get" action="/manager${PROP_ASSET_ADMIN_BASE_PATH}" class="toolbar prop-browser-toolbar" data-prop-browser-filters aria-label="Filter props">
      <label class="field prop-browser-search"><span class="flabel">Search</span><input name="q" value="${esc(filter.q)}" placeholder="name or search tag"></label>
      <label class="field"><span class="flabel">Category</span><select name="category"><option value="">all categories</option>${categories}</select></label>
      <input type="hidden" name="view" value="${filter.view === "records" ? "records" : "groups"}">
      <input type="hidden" name="selected" value="${esc(filter.selectedId ?? browser.selectedId ?? "")}">
      <details class="prop-browser-more"><summary>Filters${more ? ` (${more} active)` : ""}</summary><div class="prop-browser-extra">
        ${facets("origin", "Origin", filter.origin, browser.facets.origins)}
        ${facets("collection", "Collection", filter.collection, browser.facets.collections)}
        ${facets("pack", "Pack", filter.pack, browser.facets.packs)}
        ${facets("inclusion", "Inclusion", filter.inclusion, browser.facets.inclusion)}
        <label class="field"><span class="flabel">Status</span><select name="status"><option value="">all statuses</option>${selectOption("live", filter.status)}${selectOption("draft", filter.status, "not published")}${selectOption("disabled", filter.status)}${selectOption("retired", filter.status)}</select></label>
        <label class="field"><span class="flabel">Audience</span><select name="tier"><option value="">all audiences</option>${selectOption("public", filter.tier)}${selectOption("staff", filter.tier, "staff only")}${selectOption("gm", filter.tier, "GM only")}</select></label>
        <label class="field"><span class="flabel">Health</span><select name="health"><option value="">all health states</option>${selectOption("healthy", filter.health)}${selectOption("pending", filter.health, "awaiting review")}${selectOption("invalid", filter.health, "invalid art")}${selectOption("orphaned", filter.health, "art file missing")}</select></label>
        <label class="field"><span class="flabel">Record source</span><select name="source"><option value="">all sources</option>${selectOption("compiler", filter.source, "art build")}${selectOption("staff", filter.source, "staff")}</select></label>
      </div></details>
      <div class="actions"><button class="mini-btn mini-btn-primary" type="submit">Apply</button><a class="mini-link" href="${esc(propAssetListHref({ q: "", page: 1, pageSize: filter.pageSize, view: filter.view ?? "groups" }, 1))}">clear</a></div>
    </form>`;
  }
  // No Source filter: every prop comes from the art build, so it never narrowed
  // anything. The query parameter still works for a link that carries it.
  const source = filter.source
    ? `<input type="hidden" name="source" value="${esc(filter.source)}">`
    : "";
  return `<form method="get" action="/manager${PROP_ASSET_ADMIN_BASE_PATH}" class="toolbar">
    <label class="field"><span class="flabel">Search</span><input name="q" value="${esc(filter.q)}" placeholder="name or search tag"></label>
    <label class="field"><span class="flabel">Category</span><select name="category"><option value="">all categories</option>${categories}</select></label>
    <label class="field"><span class="flabel">Status</span><select name="status"><option value="">all statuses</option>${selectOption("live", filter.status)}${selectOption("draft", filter.status, "not published")}${selectOption("disabled", filter.status)}${selectOption("retired", filter.status)}</select></label>
    <label class="field"><span class="flabel">Audience</span><select name="tier"><option value="">all audiences</option>${selectOption("public", filter.tier)}${selectOption("staff", filter.tier, "staff only")}${selectOption("gm", filter.tier, "GM only")}</select></label>
    <label class="field"><span class="flabel">Health</span><select name="health"><option value="">all health states</option>${selectOption("healthy", filter.health)}${selectOption("pending", filter.health, "awaiting review")}${selectOption("invalid", filter.health, "invalid art")}${selectOption("orphaned", filter.health, "art file missing")}</select></label>
    ${source}<div class="actions"><button class="mini-btn mini-btn-primary" type="submit">Apply</button><a class="mini-link" href="/manager${PROP_ASSET_ADMIN_BASE_PATH}">clear</a></div>
  </form>`;
}

function propAssetListParams(filter: PropAssetListFilter, page: number): URLSearchParams {
  const query = new URLSearchParams();
  if (filter.q) query.set("q", filter.q);
  if (filter.presentationCategory) query.set("category", filter.presentationCategory);
  if (filter.status) query.set("status", filter.status);
  if (filter.tier) query.set("tier", filter.tier);
  if (filter.health) query.set("health", filter.health);
  if (filter.source) query.set("source", filter.source);
  if (filter.origin) query.set("origin", filter.origin);
  if (filter.collection) query.set("collection", filter.collection);
  if (filter.pack) query.set("pack", filter.pack);
  if (filter.inclusion) query.set("inclusion", filter.inclusion);
  if (filter.view) query.set("view", filter.view);
  if (filter.selectedId) query.set("selected", filter.selectedId);
  if (page > 1) query.set("page", String(page));
  return query;
}

export function propAssetListHref(filter: PropAssetListFilter, page: number): string {
  const query = propAssetListParams(filter, page);
  const suffix = query.toString();
  return `/manager${PROP_ASSET_ADMIN_BASE_PATH}${suffix ? `?${suffix}` : ""}`;
}

/** Pages to offer as numbers: the ends, and two either side of the current one. */
export function propAssetPageNumbers(page: number, totalPages: number): Array<number | null> {
  const wanted = new Set<number>([1, totalPages]);
  for (let offset = -2; offset <= 2; offset += 1) {
    const candidate = page + offset;
    if (candidate >= 1 && candidate <= totalPages) wanted.add(candidate);
  }
  const ordered = [...wanted].sort((left, right) => left - right);
  const out: Array<number | null> = [];
  let previous = 0;
  for (const candidate of ordered) {
    if (candidate - previous > 1) out.push(null);
    out.push(candidate);
    previous = candidate;
  }
  return out;
}

function pageCount(result: PropAssetListResult): number {
  return Math.max(1, Math.ceil(result.total / Math.max(1, result.pageSize)));
}

function renderPagination(result: PropAssetListResult, filter: PropAssetListFilter): string {
  const totalPages = pageCount(result);
  const page = Math.max(1, Math.min(result.page, totalPages));
  if (totalPages <= 1) return "";
  const previous =
    page > 1
      ? `<a class="mini-btn" rel="prev" href="${esc(propAssetListHref(filter, page - 1))}">&larr; previous</a>`
      : "";
  const next =
    page < totalPages
      ? `<a class="mini-btn" rel="next" href="${esc(propAssetListHref(filter, page + 1))}">next &rarr;</a>`
      : "";
  // Numbered links: the far end of 27 pages was 26 presses of "next" away.
  const numbers = propAssetPageNumbers(page, totalPages)
    .map((candidate) =>
      candidate === null
        ? `<span class="dim" aria-hidden="true">&hellip;</span>`
        : candidate === page
          ? `<b aria-current="page">${candidate}</b>`
          : `<a class="mini-link" href="${esc(propAssetListHref(filter, candidate))}" aria-label="Page ${candidate}">${candidate}</a>`,
    )
    .join(" ");
  return `<nav class="actions" aria-label="Prop pages">${previous}<span class="dim">page</span> ${numbers} <span class="dim">of ${totalPages}</span>${next}</nav>`;
}

function driftRows(
  kind: string,
  entries: PropAssetDriftEntry[],
): Array<{ kind: string; entry: PropAssetDriftEntry }> {
  return entries.map((entry) => ({ kind, entry }));
}

const DRIFT_PAGE_SIZE = 50;

function driftHref(filter: PropAssetListFilter, driftPage: number): string {
  const query = propAssetListParams(filter, filter.page);
  if (driftPage > 1) query.set("driftPage", String(driftPage));
  const suffix = query.toString();
  return `/manager${PROP_ASSET_ADMIN_BASE_PATH}${suffix ? `?${suffix}` : ""}#prop-drift`;
}

function renderDriftPagination(
  filter: PropAssetListFilter,
  page: number,
  totalPages: number,
): string {
  if (totalPages <= 1) return "";
  const previous =
    page > 1
      ? `<a class="mini-btn" rel="prev" href="${esc(driftHref(filter, page - 1))}">← previous</a>`
      : "";
  const next =
    page < totalPages
      ? `<a class="mini-btn" rel="next" href="${esc(driftHref(filter, page + 1))}">next →</a>`
      : "";
  return `<nav class="actions" aria-label="Reconciliation pages">${previous}<span class="dim">page ${page} of ${totalPages}</span>${next}</nav>`;
}

function renderDrift(
  drift: PropAssetDriftSummary,
  filter: PropAssetListFilter,
  driftPage: number,
): string {
  const rows = [
    ...driftRows("missing registry", drift.missingRegistry),
    ...driftRows("orphaned", drift.orphaned),
    ...driftRows("spine review", drift.sourceSpine),
    ...driftRows("served catalog", drift.servedCatalog.drift),
  ];
  const allSourcesCurrent =
    !drift.missingRegistry.length &&
    !drift.orphaned.length &&
    !drift.sourceSpine.length &&
    drift.servedCatalog.state === "current";
  if (allSourcesCurrent) {
    return `<details id="prop-drift"><summary class="mini-btn">Catalog check <span class="dim">(for engineers)</span> <span class="status status-active">in sync</span></summary>
    <p>Compiler manifest, reviewed DB registry, and the served prop collection agree on all ${drift.servedCatalog.itemCount ?? drift.servedCatalog.expectedItemCount} props.</p></details>`;
  }
  const servedCount =
    drift.servedCatalog.itemCount === null
      ? "count unavailable"
      : `${drift.servedCatalog.itemCount} served / ${drift.servedCatalog.expectedItemCount} expected`;
  const servedDetail = drift.servedCatalog.detail ? ` — ${esc(drift.servedCatalog.detail)}` : "";
  const servedClass = drift.servedCatalog.state === "current" ? "status-active" : "status-warn";
  const servedLabel = ["missing", "malformed", "unreachable"].includes(drift.servedCatalog.state)
    ? `unverified (${drift.servedCatalog.state})`
    : drift.servedCatalog.state;
  const servedStatus = `<span class="status ${servedClass}">${esc(servedLabel)}</span> ${servedCount}${servedDetail}`;
  const totalPages = Math.max(1, Math.ceil(rows.length / DRIFT_PAGE_SIZE));
  const page = Math.max(1, Math.min(driftPage, totalPages));
  const visible = rows.slice((page - 1) * DRIFT_PAGE_SIZE, page * DRIFT_PAGE_SIZE);
  const tableRows = visible
    .map(({ kind, entry }) => {
      const inspect = entry.assetId
        ? `<a class="mini-link" href="${esc(detailHref(entry.assetId, listContext(filter)))}">inspect</a>`
        : "";
      return `<tr><td><span class="status status-warn">${esc(kind)}</span></td><td><code>${esc(entry.manifestKey)}</code></td><td>${esc(entry.detail ?? "—")}</td><td>${inspect}</td></tr>`;
    })
    .join("\n");
  const summaryChip = rows.length
    ? `<span class="status status-warn">${rows.length} drift record${rows.length === 1 ? "" : "s"}</span>`
    : `<span class="status status-warn">needs review</span>`;
  return `<details id="prop-drift"${page > 1 ? " open" : ""}><summary class="mini-btn">Catalog check <span class="dim">(for engineers)</span> ${summaryChip}</summary>
    <p>Compiler geometry remains read-only. A changed source spine blocks new placement until staff review; existing map instances continue to render.</p>
    <p class="statline"><b>${drift.missingRegistry.length}</b> missing registry · <b>${drift.orphaned.length}</b> orphaned · <b>${drift.sourceSpine.length}</b> awaiting spine review</p>
    <p class="statline">Served prop collection: ${servedStatus}</p>
    ${tableRows ? `<div class="table-wrap"><table><thead><tr><th>Drift</th><th>Manifest key</th><th>Detail</th><th></th></tr></thead><tbody>${tableRows}</tbody></table></div>${renderDriftPagination(filter, page, totalPages)}` : ""}</details>`;
}

type BulkActionCopy = {
  value: PropAssetBulkAction;
  /** What the action list offers. */
  label: string;
  /** What the result notice says was done to N props. */
  done: string;
  /** Asked before it runs; {n} becomes "this prop" or "these 12 props". */
  confirm: string;
};

const BULK_ACTION_COPY: readonly BulkActionCopy[] = [
  {
    value: "publish",
    label: "publish",
    done: "published",
    confirm: "Publish {n}? Builders will be able to add them to maps.",
  },
  {
    value: "enable",
    label: "enable",
    done: "enabled",
    confirm: "Enable {n}? Builders will be able to add them to maps again.",
  },
  {
    value: "disable",
    label: "disable",
    done: "disabled",
    confirm:
      "Disable {n}? Builders cannot add them to maps until someone enables them again. Copies already on maps stay.",
  },
  {
    value: "set-category",
    label: "move to a category",
    done: "moved to the new category",
    confirm: "Move {n} to the chosen category? Each one leaves the category it is in now.",
  },
  {
    value: "add-search-tag",
    label: "add a search tag",
    done: "tagged",
    confirm: "Add the tag to {n}? A tag can only be taken off again one prop at a time.",
  },
  {
    value: "set-audience-tier",
    label: "change the audience",
    done: "given the new audience",
    confirm: "Change who can use {n}? Each one loses the audience it has now.",
  },
  {
    value: "review-spine",
    label: "approve the changed picture",
    done: "approved",
    confirm:
      "Approve the changed picture of {n}? Builders will be able to place them again, and your note is kept on each one.",
  },
];

/** The view says what the visit is for, so the action list starts there. */
function defaultBulkAction(filter: PropAssetListFilter): PropAssetBulkAction | undefined {
  if (filter.health === "pending") return "review-spine";
  if (filter.status === "draft") return "publish";
  return undefined;
}

/** The one bulk bar. It works as a plain form; the shared bulk-select script
 * (see _layout.ts) adds the count, shows only the box the chosen action needs,
 * and asks before it runs. Sticky, so it stays in reach under a 60-row table. */
function renderBulkBar(
  filter: PropAssetListFilter,
  definitions: readonly PropPresentationCategory[],
  explicitUse = false,
): string {
  const context = listContext(filter);
  const browse = explicitUse && filter.view === "groups";
  const action = `/manager${PROP_ASSET_ADMIN_BASE_PATH}/bulk${context ? `?${context}` : ""}`;
  const preset = defaultBulkAction(filter);
  const actionOptions = BULK_ACTION_COPY.map(({ value, label, confirm }) => {
    const useCopy: Partial<Record<PropAssetBulkAction, string>> = {
      publish:
        "Publish {n}? Runtime placement will follow the audience and source checks. Map authoring is separate.",
      enable: "Enable {n}? This removes the disabled state; the other use checks still apply.",
      disable:
        "Disable {n}? This stops new placement and map-builder use. Copies already on maps stay.",
      "review-spine":
        "Approve the changed picture of {n}? Runtime placement can use the reviewed source if the other checks allow it. Your note is kept on each one.",
    };
    return `<option value="${value}" data-confirm-template="${esc(explicitUse ? (useCopy[value] ?? confirm) : confirm)}"${value === preset ? " selected" : ""}>${label}</option>`;
  }).join("");
  const categoryOptions = [...definitions]
    .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id))
    .map(({ id, label }) => selectOption(id, undefined, label))
    .join("");
  return `<form method="post" action="${esc(action)}" id="prop-bulk-form" class="toolbar bulk-bar${browse ? " prop-browser-bulk" : ""}" data-bulk-form${browse ? ` data-prop-browser-context data-max-selected="${PROP_ASSET_BULK_MAX_IDS}" tabindex="-1"` : ""} autocomplete="off" aria-label="Bulk actions">
    ${browse ? `<p class="bulk-scope">Tick variants below, then choose an action. View does not change your ticks.</p><label class="tick bulk-page-select" data-prop-select-page hidden><input type="checkbox" data-select-all="prop-bulk-form" aria-label="Select all listed variants on this page" hidden><span>Select all listed variants on this page</span></label><p data-prop-limit role="alert" tabindex="-1" hidden></p>` : ""}
    <p class="bulk-count" data-selected-count hidden></p>
    <label class="field"><span class="flabel">With the ticked props</span><select name="action" required><option value="">choose&hellip;</option>${actionOptions}</select></label>
    <label class="field" data-bulk-for="set-category"><span class="flabel">Category to move to</span><select name="category"><option value="">choose&hellip;</option>${categoryOptions}</select></label>
    <label class="field" data-bulk-for="add-search-tag"><span class="flabel">Search tag to add</span><input name="tag" maxlength="64"></label>
    <label class="field" data-bulk-for="set-audience-tier"><span class="flabel">New audience</span><select name="tier"><option value="">choose&hellip;</option>${selectOption("public", undefined)}${selectOption("staff", undefined, "staff only")}${selectOption("gm", undefined, "GM only")}</select></label>
    <label class="field bulk-note" data-bulk-for="review-spine"><span class="flabel">${browse ? "Review note (required for approval): what did you check?" : "Review note: what did you check?"}</span><input name="reason" maxlength="1000"></label>
    <div class="actions"><button class="mini-btn mini-btn-primary" type="submit" data-selected-label="Apply to {n} ticked">Apply to the ticked props</button></div>
  </form>`;
}

function countedProps(count: number): string {
  return `<b>${count.toLocaleString("en-US")}</b> ${count === 1 ? "prop" : "props"}`;
}

/** What an update brought was looked at before it was sent out, so nobody has to tick it all. */
function renderPublishNew(count: number, explicitUse = false, catalogWide = false): string {
  if (count === 0) return "";
  const all = count === 1 ? "the new prop" : `all ${count.toLocaleString("en-US")} new props`;
  const them = count === 1 ? "it" : "them";
  const confirm = explicitUse
    ? `Publish ${all}? Runtime placement will follow their audience and source checks. You can still disable any prop later.`
    : `Publish ${all}? Players and builders can place ${them} right away. You can still disable any prop later.`;
  return `<form method="post" action="/manager${PROP_ASSET_ADMIN_BASE_PATH}/publish-new" data-confirm="${esc(catalogWide ? `${confirm} This publishes all new props across the catalog, regardless of filters or ticks.` : confirm)}" class="publish-new"><button class="mini-btn mini-btn-primary" type="submit">${catalogWide ? `Publish all ${count} new ${count === 1 ? "prop" : "props"}` : `Publish ${all}`}</button>${catalogWide ? '<span class="dim">Across the catalog; not limited by filters or selection.</span>' : ""}</form>`;
}

/** Says, above the table, what is waiting on staff and where to find it: the
 * filters alone hid both the counts and the next step. */
function renderWaiting(result: PropAssetListResult, filter: PropAssetListFilter): string {
  const explicitUse = Boolean(result.browser);
  const atTable = !explicitUse || filter.view === "records";
  const base = {
    q: "",
    page: 1,
    pageSize: filter.pageSize,
    ...(explicitUse ? { view: "records" as const } : {}),
  };
  const notes: string[] = [];
  const changed = result.drift.sourceSpine.length;
  if (explicitUse && !atTable) {
    const browseBase = { ...base, view: "groups" as const };
    const links = [
      changed
        ? `<a href="${esc(propAssetListHref({ ...browseBase, health: "pending" }, 1))}">Review changed pictures</a>`
        : "",
      result.unpublishedCount
        ? `<a href="${esc(propAssetListHref({ ...browseBase, status: "draft" }, 1))}">Review unpublished props</a>`
        : "",
    ].filter(Boolean);
    return (
      (links.length ? `<p class="prop-browser-review">${links.join(" · ")}</p>` : "") +
      renderPublishNew(result.newCount ?? 0, true, true)
    );
  }
  if (changed) {
    const them = changed === 1 ? "it" : "them";
    const next =
      filter.health === "pending" && atTable
        ? ` Look ${them} over below, tick the ones that are right (the box at the top of the table ticks the whole page) and approve them with the bar under the table.`
        : ` <a href="${esc(propAssetListHref({ ...base, health: "pending" }, 1))}">Show ${them}</a>`;
    notes.push(
      `<p class="notes" role="status">${countedProps(changed)} ${changed === 1 ? "has" : "have"} a changed picture and ${changed === 1 ? "is" : "are"} awaiting review. ${explicitUse ? `Runtime placement of ${them} is blocked until someone approves the change.` : `Builders cannot place ${them} until someone approves the change.`}${next}</p>`,
    );
  }
  const unpublished = result.unpublishedCount ?? 0;
  if (unpublished) {
    // Some may be drafts because staff took them back.
    const newCount = result.newCount ?? 0;
    const isAllNew = newCount === unpublished;
    const them = unpublished === 1 ? "it" : "them";
    const next =
      filter.status === "draft" && atTable
        ? ` Tick the ones to release and publish them with the bar under the table.`
        : ` <a href="${esc(propAssetListHref({ ...base, status: "draft" }, 1))}">Show ${them}</a>`;
    notes.push(
      `<p class="notes" role="status">${countedProps(unpublished)} ${unpublished === 1 ? "is" : "are"} ${isAllNew ? "new and " : ""}not published yet, so ${explicitUse ? `runtime placement of ${them} is blocked` : `builders cannot use ${them}`}.${next}</p>${renderPublishNew(newCount, explicitUse)}`,
    );
  }
  return notes.join("\n  ");
}

function renderBulkNotice(bulk: PropAssetBulkNotice | undefined): string {
  if (!bulk) return "";
  const done = BULK_ACTION_COPY.find(({ value }) => value === bulk.action)?.done ?? "changed";
  const changed = bulk.updated
    ? `${countedProps(bulk.updated)} ${done}.`
    : `<b>Nothing was changed.</b>`;
  const skipped = bulk.skipped
    ? ` ${bulk.skipped.toLocaleString("en-US")} skipped${bulk.reason ? `: ${esc(bulk.reason)}` : ""}.`
    : "";
  const ok = bulk.updated > 0;
  return `<p class="${ok ? "ok-note" : "err-note"}" role="${ok ? "status" : "alert"}">${changed}${skipped}</p>`;
}

function renderBrowserPagination(
  browser: PropAssetBrowserResult,
  filter: PropAssetListFilter,
): string {
  const totalPages = Math.max(1, browser.pagination.totalPages);
  const page = Math.max(1, Math.min(browser.pagination.page, totalPages));
  if (totalPages === 1) return "";
  const href = (target: number) => esc(propAssetListHref({ ...filter, view: "groups" }, target));
  const numbers = propAssetPageNumbers(page, totalPages)
    .map((candidate) =>
      candidate === null
        ? '<span class="dim" aria-hidden="true">…</span>'
        : candidate === page
          ? `<b aria-current="page">${candidate}</b>`
          : `<a class="mini-link" data-prop-browser-context href="${href(candidate)}" aria-label="Browse page ${candidate}">${candidate}</a>`,
    )
    .join(" ");
  return `<nav class="actions prop-browser-pages" aria-label="Browse pages">${page > 1 ? `<a class="mini-btn" data-prop-browser-context rel="prev" href="${href(page - 1)}">← previous</a>` : ""}<span class="dim">page</span> ${numbers} <span class="dim">of ${totalPages}</span>${page < totalPages ? `<a class="mini-btn" data-prop-browser-context rel="next" href="${href(page + 1)}">next →</a>` : ""}</nav>`;
}

function renderBrowserEmpty(
  result: PropAssetListResult,
  filter: PropAssetListFilter,
  hasError: boolean,
): string {
  const table = propAssetListHref({ ...filter, view: "records" }, 1);
  const clear = propAssetListHref({ q: "", page: 1, pageSize: filter.pageSize, view: "groups" }, 1);
  if (hasError)
    return `<div class="prop-browser-empty"><h3>No props to show for this request</h3><p>The message above explains the problem. Your filters are kept.</p><a class="mini-btn" href="${esc(propAssetListHref(filter, filter.page))}">Try again</a></div>`;
  if (
    (filter.view === "groups" && result.browser && result.browser.groupCount > 0) ||
    (filter.view === "records" && result.total > 0)
  )
    return `<div class="prop-browser-empty"><h3>This page is empty</h3><p>The matching results are on other pages.</p><a class="mini-btn" href="${esc(propAssetListHref(filter, 1))}">Go to the first page</a></div>`;
  if (result.browser && result.browser.recordCount > 0)
    return `<div class="prop-browser-empty"><h3>Matching records are in the table</h3><p>Equivalent drawings are hidden in Browse. The administration table keeps every matching prop record.</p><a class="mini-btn" href="${esc(table)}">Open administration table</a></div>`;
  const available = result.browser?.collections.some(
    (collection) => !collection.inclusion.included,
  );
  return `<div class="prop-browser-empty"><h3>No deployed props match these filters</h3><p>${available ? "The collections below can be prepared for a later build or import. They do not add runtime props here yet." : "Try a broader search or clear a filter."}</p><a class="mini-btn" href="${esc(clear)}">Clear filters</a></div>`;
}

export function renderPropAssetList(
  result: PropAssetListResult,
  filter: PropAssetListFilter,
  options: PropAssetListRenderOptions = {},
): string {
  const errorNotice = options.error
    ? `<p class="err-note" role="alert"><b>${esc(options.error.title)}</b> ${esc(options.error.message)}</p>`
    : "";
  const categories = options.categories ?? [];
  const browser = result.browser;
  if (browser) {
    const view = filter.view ?? "groups";
    const current = { ...filter, view };
    const views = `<nav class="prop-browser-views" aria-label="Prop views"><a data-prop-browser-context href="${esc(propAssetListHref({ ...filter, view: "groups" }, 1))}"${view === "groups" ? ' aria-current="page"' : ""}>Browse</a><a data-prop-browser-context aria-label="Administration table" href="${esc(propAssetListHref({ ...filter, view: "records" }, 1))}"${view === "records" ? ' aria-current="page"' : ""}>Table</a></nav>`;
    const preparationOnly =
      !options.error &&
      browser.recordCount === 0 &&
      browser.collections.some((collection) => !collection.inclusion.included);
    const collections = renderPropBrowserCollections(
      browser.collections,
      filter.inclusion === "available" || preparationOnly,
    );
    const summary = preparationOnly
      ? ""
      : view === "groups"
        ? `<p><b>${browser.groupCount}</b> ${browser.groupCount === 1 ? "result" : "results"}</p>`
        : `<p><b>${result.total}</b> prop ${result.total === 1 ? "record" : "records"}</p>`;
    let content: string;
    if (view === "groups") {
      content = browser.cards.length
        ? renderBulkBar(current, categories, true) +
          renderPropBrowserCards(browser, {
            detailHref: (id) => detailHref(id, listContext({ ...current, selectedId: id })),
            viewHref: (id) => propAssetListHref({ ...current, selectedId: id }, current.page),
          })
        : preparationOnly
          ? ""
          : renderBrowserEmpty(result, current, Boolean(options.error));
      content += renderBrowserPagination(browser, current) + collections;
    } else {
      const review = filter.health === "pending" ? " prop-assets-review" : "";
      content = result.items.length
        ? `<div class="table-wrap"><table class="prop-assets-table${review}"><thead><tr><th class="tick-cell"><label class="tick"><input type="checkbox" data-select-all="prop-bulk-form" aria-label="Tick all ${result.items.length} on this page" hidden><span class="sr-only">Select</span></label></th><th>Preview</th><th>Prop</th><th>Category</th><th>Size</th><th>Audience</th><th>Status</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${result.items.map((asset) => renderPropAssetRow(asset, current, categories)).join("\n")}</tbody></table></div>${renderBulkBar(current, categories, true)}${renderPagination(result, current)}`
        : preparationOnly
          ? ""
          : renderBrowserEmpty(result, current, Boolean(options.error));
      content += collections;
    }
    const drift = result.drift;
    const hasCatalogProblem =
      drift.missingRegistry.length ||
      drift.orphaned.length ||
      drift.sourceSpine.length ||
      drift.servedCatalog.state !== "current";
    const footer =
      view === "records"
        ? `<details><summary class="mini-link">About these choices</summary><p class="prop-browser-legend">${esc(browser.scope.explanation)} Bulk actions apply only to the checked prop records and are checked again by the server.</p></details>${renderDrift(drift, current, options.driftPage ?? 1)}`
        : hasCatalogProblem
          ? `<p class="prop-browser-review"><a href="${esc(propAssetListHref({ ...current, view: "records" }, 1))}#prop-drift">Catalog needs attention</a></p>`
          : `<p class="prop-browser-review"><a href="${esc(propAssetListHref({ ...current, view: "records" }, 1))}#prop-drift">Catalog status</a></p>`;
    return `${PROP_BROWSER_STYLE}<div class="prop-browser">${errorNotice}${renderBulkNotice(options.bulk)}<div class="section-head prop-browser-head"><h2>Prop catalog</h2><a class="mini-btn" href="/manager/assets/add">Add art</a></div>${views}<div class="prop-browser-summary">${summary}${view === "groups" ? renderWaiting(result, current) : ""}</div>${view === "records" ? renderWaiting(result, current) : ""}${renderFilters(result, current, categories)}${content}${footer}</div>${PROP_BROWSER_SCRIPT}`;
  }
  const totalPages = pageCount(result);
  const page = Math.max(1, Math.min(result.page, totalPages));
  const review = filter.health === "pending" ? " prop-assets-review" : "";
  const rows = result.items.length
    ? `<div class="table-wrap"><table class="prop-assets-table${review}">
      <thead><tr><th class="tick-cell"><label class="tick"><input type="checkbox" data-select-all="prop-bulk-form" aria-label="Tick all ${result.items.length} on this page" hidden><span class="sr-only">Select</span></label></th><th>Preview</th><th>Prop</th><th>Category</th><th>Size</th><th>Audience</th><th>Status</th><th><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${result.items.map((asset) => renderPropAssetRow(asset, filter, categories)).join("\n")}</tbody>
    </table></div>
    ${renderBulkBar(filter, categories)}`
    : `<p class="notes">No props match these filters.</p>`;
  const paging = totalPages > 1 ? ` &middot; page ${page} of ${totalPages}` : "";
  return `${errorNotice}${renderBulkNotice(options.bulk)}<div class="section-head"><h2>Prop catalog</h2><p>The props map builders can pick in the map editor. Here you can rename them, move them between categories, add search tags, limit who can use them, and take them out of use. Their pictures, sizes and collision come from the art build and cannot be changed here.</p></div>
  <p class="statline">${countedProps(result.total)}${paging}</p>
  ${renderWaiting(result, filter)}
  ${renderFilters(result, filter, categories)}
  ${rows}
  ${renderPagination(result, filter)}
  ${renderDrift(result.drift, filter, options.driftPage ?? 1)}`;
}

/** Reports-surface timestamp idiom: Intl medium/short UTC inside a machine-readable <time>. */
function renderTimestamp(value: Date | string): string {
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return esc(String(value));
  const formatted = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(parsed);
  return `<time datetime="${esc(parsed.toISOString())}">${esc(formatted)}</time>`;
}

function failureNotice(options: PropAssetDetailRenderOptions): string {
  return options.error
    ? `<p class="err-note" role="alert"><b>${esc(options.error.title)}</b> ${esc(options.error.message)} Nothing was saved. What you typed is still in the form below.</p>`
    : "";
}

function renderAliasHistory(aliases: string[]): string {
  if (!aliases.length) return "";
  return `<p><span class="flabel">Earlier names</span>${aliases
    .map((alias) => `<code>${esc(alias)}</code>`)
    .join(" ")}<br><span class="dim">Search still finds the prop by these.</span></p>`;
}

function detailNotice(asset: PropAssetDetail, query: PropAssetDetailNoticeQuery): string {
  if (query.saved) return `<p class="ok-note" role="status">Saved.</p>`;
  if (query.licenseAdded)
    return `<p class="ok-note" role="status">Credit line added. Earlier entries are unchanged.</p>`;
  if (query.spineReviewed)
    return `<p class="ok-note" role="status">Changed picture approved. ${
      asset.effectiveUse
        ? "The current runtime and map-authoring decisions are shown below."
        : displayStatus(asset) === "live"
          ? "Builders can place this prop again."
          : "Builders can place this prop once it is published and enabled."
    }</p>`;
  if (
    asset.effectiveUse &&
    query.transition &&
    ["publish", "enable", "restore"].includes(query.transition)
  )
    return `<p class="ok-note" role="status">${query.transition === "publish" ? "Published." : query.transition === "enable" ? "Enabled." : "Restored."} The current runtime and map-authoring decisions are shown below.</p>`;
  const messages: Record<string, string> = {
    publish: "Published. Builders can now add this prop to maps.",
    enable: "Enabled. Builders can add this prop to maps again.",
    disable: "Disabled. Builders cannot add it to maps; copies already on maps stay.",
    revoke: "Unpublished. It is a draft again; copies already on maps stay.",
    retire: "Retired. Builders cannot add it to maps; copies already on maps stay.",
    restore:
      asset.moderationState === "live"
        ? "Restored, still disabled. Enable it when it should be in use."
        : "Restored as a draft. Publish it when it should be in use.",
  };
  return query.transition && messages[query.transition]
    ? `<p class="ok-note" role="status">${messages[query.transition]}</p>`
    : "";
}

function transitionForm(
  asset: PropAssetDetail,
  action: "publish" | "enable" | "disable" | "restore",
  label: string,
  back?: string,
): string {
  const buttonClass = action === "disable" ? "mini-btn mini-btn-danger" : "mini-btn";
  // Same question the list's own switch asks before it disables.
  const confirm =
    action === "disable"
      ? ` data-confirm="Disable ${esc(asset.displayName)}? Builders cannot add it to maps until someone enables it again. Copies already on maps stay."`
      : "";
  return `<form method="post" action="${esc(actionPath(asset, `/${action}`, back))}"${confirm}>${hiddenVersion(asset)}<button class="${buttonClass}" type="submit">${esc(label)}</button></form>`;
}

function renderStateControls(
  asset: PropAssetDetail,
  options: PropAssetDetailRenderOptions,
): string {
  const status = displayStatus(asset);
  const submitted = options.submitted?.form === "transition" ? options.submitted : undefined;
  const submittedReason = (action: PropAssetTransition): string =>
    submitted?.action === action ? submitted.reason : "";
  const toggle =
    status === "live"
      ? transitionForm(asset, "disable", "Disable", options.back)
      : status === "disabled" && asset.healthStatus === "healthy"
        ? transitionForm(asset, "enable", "Enable", options.back)
        : "";
  const publish =
    status === "draft" && asset.healthStatus === "healthy"
      ? transitionForm(asset, "publish", "Publish", options.back)
      : "";
  const healthBlock =
    asset.healthStatus === "pending"
      ? `<p class="dim">${asset.effectiveUse ? "Runtime placement is blocked until the changed picture is approved (top of this page)." : "Builders cannot place this prop until its changed picture is approved (top of this page)."} ${status === "disabled" ? "It is also disabled, and stays so after the approval until someone enables it." : "Copies already on maps stay."}</p>`
      : asset.healthStatus !== "healthy"
        ? `<p class="dim">${asset.effectiveUse ? "Runtime placement is blocked" : "Builders cannot place this prop"} while its art is ${esc(asset.healthStatus)}; that needs an engineer. Copies already on maps stay.</p>`
        : "";
  const restore =
    status === "retired"
      ? `${transitionForm(asset, "restore", `Restore (${asset.moderationState === "live" ? "comes back disabled" : "comes back as a draft"})`, options.back)}`
      : "";
  const revoke =
    ((status === "live" || status === "disabled") && asset.publishedAt) ||
    submitted?.action === "revoke"
      ? `<form method="post" action="${esc(actionPath(asset, "/revoke", options.back))}" class="fields local-character-form">
          ${hiddenVersion(asset)}
          <p class="dim">${asset.effectiveUse ? "Unpublish: it becomes a draft again. Runtime placement is blocked until it is published." : "Unpublish: it becomes a draft again and has to be published before builders can use it."}</p>
          <label class="field field-stacked"><span class="flabel">Why unpublish it?</span><textarea name="reason" maxlength="1000" required>${esc(submittedReason("revoke"))}</textarea></label>
          <div class="actions"><button class="mini-btn mini-btn-danger" type="submit">Unpublish</button></div>
        </form>`
      : "";
  const retire =
    status !== "retired" || submitted?.action === "retire"
      ? `<form method="post" action="${esc(actionPath(asset, "/retire", options.back))}" class="fields local-character-form">
          ${hiddenVersion(asset)}
          <p class="dim">Retire: out of use for good. It can be restored, but never straight back into use.</p>
          <label class="field field-stacked"><span class="flabel">Why retire it?</span><textarea name="reason" maxlength="1000" required>${esc(submittedReason("retire"))}</textarea></label>
          <div class="actions"><button class="mini-btn mini-btn-danger" type="submit">Retire</button></div>
        </form>`
      : "";
  // Unpublish and retire are the rare ones, so they wait behind a fold (opened
  // when one of them was just refused, so the typed reason is in view).
  const rare =
    revoke || retire
      ? `<details${submitted?.action === "revoke" || submitted?.action === "retire" ? " open" : ""}><summary class="mini-btn">Take it out of use for longer</summary>${revoke}${retire}</details>`
      : "";
  return `<div class="panel panel-main"><h2>${asset.effectiveUse ? "Runtime availability" : "In use"}</h2><p class="dim">${asset.effectiveUse ? "Publication controls placement during play. Disabled and retired props are also unavailable for map authoring. The current decisions are shown above." : "These only decide whether builders can add new copies."} Copies already on maps stay and can still be edited.</p>${healthBlock}<div class="actions">${publish}${toggle}${restore}</div>${rare}</div>`;
}

function renderLicenseBlock(asset: PropAssetDetail, options: PropAssetDetailRenderOptions): string {
  const submitted = options.submitted?.form === "license" ? options.submitted : undefined;
  return renderLicenseSurfacing({
    actionPath: actionPath(asset, "/license", options.back),
    hiddenVersion: hiddenVersion(asset),
    electedLicense: asset.electedLicense,
    shareAlike: asset.licenseShareAlike,
    additions: asset.licenseAddl,
    submitted: submitted
      ? { licenseKind: submitted.licenseKind, value: submitted.value }
      : undefined,
    provenanceNote: "Compiler-owned election; exact shipped attribution remains authoritative.",
  });
}

function conciseValue(value: unknown): string {
  if (value === undefined || value === null) return "—";
  let rendered: string;
  if (typeof value === "string") rendered = value;
  else {
    try {
      rendered = JSON.stringify(value);
    } catch {
      rendered = String(value);
    }
  }
  return rendered.length > 500 ? `${rendered.slice(0, 497)}…` : rendered;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Two snapshots of the whole record tell a reader nothing at a glance: show
 * only the fields that differ between them. */
function changedFields(before: Record<string, unknown>, after: Record<string, unknown>): string {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const changes = keys
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .map(
      (key) =>
        `<code>${esc(key)}</code>: ${esc(conciseValue(before[key]))} &rarr; ${esc(conciseValue(after[key]))}`,
    );
  return changes.length ? changes.join("<br>") : `<span class="dim">no field changed</span>`;
}

function auditChange(entry: PropAssetAuditEntry): string {
  if (entry.field) {
    return `<code>${esc(entry.field)}</code>: ${esc(conciseValue(entry.oldValue))} &rarr; ${esc(conciseValue(entry.newValue))}`;
  }
  if (isRecord(entry.fromState) && isRecord(entry.toState)) {
    return changedFields(entry.fromState, entry.toState);
  }
  if (entry.fromState || entry.toState) {
    return entry.fromState
      ? `${esc(conciseValue(entry.fromState))} &rarr; ${esc(conciseValue(entry.toState))}`
      : `<span class="dim">first recorded</span>`;
  }
  return "&mdash;";
}

function renderAuditHistory(entries: PropAssetAuditEntry[]): string {
  if (!entries.length) return `<p class="dim">Nothing recorded yet.</p>`;
  // Reason sits before Change: a long change used to push it off the screen.
  return `<div class="table-wrap"><table><thead><tr><th>When (UTC)</th><th>Who</th><th>Action</th><th>Reason</th><th>Change</th></tr></thead><tbody>${entries
    .map(
      (entry) =>
        `<tr><td>${renderTimestamp(entry.at)}</td><td>${esc(entry.actor ?? "system")}</td><td>${esc(entry.action)}</td><td>${esc(entry.reason ?? "")}</td><td>${auditChange(entry)}</td></tr>`,
    )
    .join("\n")}</tbody></table></div>`;
}

function spineChanged(asset: PropAssetDetail): boolean {
  return Boolean(
    asset.currentSourceSpineSha256 &&
    asset.currentSourceSpineSha256 !== asset.reviewedSourceSpineSha256,
  );
}

/** The approval a changed picture waits for. It leads the page, beside the
 * picture it is about, instead of sitting under the technical details. */
function renderSpineReview(asset: PropAssetDetail, options: PropAssetDetailRenderOptions): string {
  const submitted = options.submitted?.form === "spine-review" ? options.submitted : undefined;
  if (!submitted && !spineChanged(asset)) return "";
  return `<div class="panel panel-full" id="review"><h2>Changed picture, awaiting review</h2><p class="err-note" role="alert">This prop's picture, size or collision changed in the art build. ${asset.effectiveUse ? "Runtime placement is blocked" : "Builders cannot place it"} until someone looks at it and approves it. The picture below is the new one; the old one is not kept.</p><form method="post" action="${esc(actionPath(asset, "/review-spine", options.back))}" class="fields local-character-form">${hiddenVersion(asset)}<label class="field field-stacked"><span class="flabel">Review note: what did you check?</span><textarea name="reason" maxlength="1000" required>${esc(submitted?.reason ?? "")}</textarea></label><div class="actions"><button class="mini-btn mini-btn-primary" type="submit">Approve the changed picture</button></div></form></div>`;
}

function renderHealthReasons(asset: PropAssetDetail): string {
  if (!asset.healthReasons.length) return "";
  return `<ul class="skills">${asset.healthReasons.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul>`;
}

function readonlyGrid(grid: number[][] | null): string {
  if (!grid) return "none";
  return grid.map((row) => row.join("")).join(" / ");
}

/** Listed categories only (the server rejects everything else). A prop still
 * filed under an old category shows that as a note and starts on an empty
 * "choose" option, so the browser asks for a choice. It used to start on the old
 * category as a disabled option, which a failed save silently swapped for the
 * first listed category. */
function pickerCategorySelect(
  options: PropAssetDetailRenderOptions,
  asset: Pick<PropAssetDetail, "presentationCategory">,
  submitted: string,
): { select: string; note: string } {
  const definitions = options.categories ?? [];
  const listed = [...definitions].sort(
    (left, right) => left.order - right.order || left.id.localeCompare(right.id),
  );
  const chosen = listed.some(({ id }) => id === submitted) ? submitted : undefined;
  const choose = chosen ? "" : `<option value="" selected>choose a category&hellip;</option>`;
  const current = asset.presentationCategory;
  const note =
    current && !listed.some(({ id }) => id === current)
      ? `<p class="dim">This prop is filed under an old category (${esc(fallbackCategoryLabel(current))}) that the map editor no longer lists. Choose one of the listed categories to save any change.</p>`
      : "";
  return {
    select: `${choose}${listed.map(({ id, label }) => selectOption(id, chosen, label)).join("")}`,
    note,
  };
}

export function renderPropAssetDetail(
  asset: PropAssetDetail,
  query: PropAssetDetailNoticeQuery = {},
  options: PropAssetDetailRenderOptions = {},
): string {
  const metadata =
    options.submitted?.form === "metadata"
      ? options.submitted
      : {
          displayName: asset.displayName,
          presentationCategory: asset.presentationCategory,
          tags: asset.tags.join(", "),
          tier: asset.tier,
        };
  // Small pixel art is enlarged by whole numbers so it can be judged here.
  const size = previewSize(asset, 480, 320, 6);
  const preview = asset.imageUrl
    ? `<div class="prop-detail-preview"><img src="${esc(asset.imageUrl)}" alt="${esc(asset.displayName)}" loading="eager" width="${size.width}" height="${size.height}"></div>`
    : `<div class="prop-detail-preview prop-thumb-missing"><span>source image unavailable</span></div>`;
  const backHref = `/manager${PROP_ASSET_ADMIN_BASE_PATH}${options.back ? `?${options.back}` : ""}`;
  const category = pickerCategorySelect(options, asset, metadata.presentationCategory);
  const spineStatus = spineChanged(asset)
    ? `<p><span class="status status-warn">awaiting review</span> The art build's copy differs from the one last approved.</p>`
    : `<p><span class="status status-active">reviewed</span> The art build's copy matches the one last approved.</p>`;
  return `${asset.effectiveUse ? PROP_BROWSER_STYLE : ""}${failureNotice(options)}${detailNotice(asset, query)}
  <p class="page-tools"><a class="mini-link" href="${esc(backHref)}">&larr; Props</a></p>
  <div class="section-head"><h2>${esc(asset.displayName)} ${statusChips(asset)}</h2><p>${esc(categoryLabel(asset.presentationCategory, options.categories ?? []))} &middot; ${kindAndSize(asset)} &middot; ${audienceChip(asset.tier)}</p></div>
  <div class="detail-grid">
    ${renderSpineReview(asset, options)}
    ${renderPropUseSummary(asset)}
    <div class="panel panel-side"><h2>Preview</h2>${preview}</div>
    <div class="panel panel-main"><h2>In the map editor</h2><p class="dim">The category is the tab builders find it under. Search tags only help them find it by typing.</p><form method="post" action="${esc(actionPath(asset, "/metadata", options.back))}" class="fields local-character-form">${hiddenVersion(asset)}<label class="field"><span class="flabel">Name</span><input name="displayName" maxlength="200" value="${esc(metadata.displayName)}" required></label><label class="field"><span class="flabel">Category</span><select name="presentationCategory" required>${category.select}</select></label>${category.note}<label class="field field-stacked"><span class="flabel">Search tags (separate with commas)</span><textarea name="tags" maxlength="4096">${esc(metadata.tags)}</textarea></label><label class="field"><span class="flabel">Audience</span><select name="tier">${selectOption("public", metadata.tier)}${selectOption("staff", metadata.tier, "staff only")}${selectOption("gm", metadata.tier, "GM only")}</select></label><div class="actions"><button class="btn-primary" type="submit">Save</button></div></form>${renderAliasHistory(asset.aliases)}</div>
    ${renderStateControls(asset, options)}
    <details class="panel panel-full"><summary><b>Technical details</b> <span class="dim">(read-only, from the art build)</span></summary><p>id <code>${esc(asset.manifestKey)}</code> &middot; source <code>${esc(asset.sourceName)}</code> &middot; pack <code>${esc(asset.packName)}</code>${asset.imagePath ? ` &middot; file <code>${esc(asset.imagePath)}</code>` : ""}</p><p>category id <code>${esc(asset.presentationCategory)}</code> &middot; class <b>${esc(asset.className)}</b> &middot; health <b>${esc(asset.healthStatus)}</b></p><p>footprint rows <b>${asset.footprintRows}</b> &middot; inset <b>${asset.footprint ? `${asset.footprint.x}+${asset.footprint.width}` : "full width"}</b></p><p>collision <code>${esc(readonlyGrid(asset.collisionGrid))}</code></p><p>source tags ${tagSummary(asset.sourceTags)}</p>${renderHealthReasons(asset)}${spineStatus}<p class="dim">current <code>${esc(asset.currentSourceSpineSha256 ?? "missing")}</code><br>reviewed <code>${esc(asset.reviewedSourceSpineSha256 ?? "never")}</code></p><p class="dim">published ${asset.publishedAt ? renderTimestamp(asset.publishedAt) : "never"} &middot; updated ${renderTimestamp(asset.updatedAt)} (UTC)</p></details>
    ${renderLicenseBlock(asset, options)}
    <div class="panel panel-full"><h2>History</h2>${renderAuditHistory(asset.auditHistory)}</div>
  </div>`;
}
