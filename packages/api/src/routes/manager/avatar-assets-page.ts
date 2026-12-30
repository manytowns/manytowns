import { esc } from "../_layout.ts";
import { renderLicenseSurfacing } from "./license-block.ts";
import {
  AVATAR_ASSET_ADMIN_BASE_PATH,
  AVATAR_PRESENTATION_CATEGORIES,
  normalizeAvatarAssetListQuery,
  type AvatarAssetAuditEntry,
  type AvatarAssetDetail,
  type AvatarAssetDriftEntry,
  type AvatarAssetDriftSummary,
  type AvatarAssetLicenseAddition,
  type AvatarAssetListFilter,
  type AvatarAssetListQuery,
  type AvatarAssetListResult,
  type AvatarAssetSummary,
  type AvatarAssetTransition,
} from "./avatar-assets.ts";

export interface AvatarAssetDetailNoticeQuery {
  saved?: string;
  licenseAdded?: string;
  transition?: string;
  refreshPending?: string;
  /** Serialized list context (filter + page) restored by the back link and redirects. */
  back?: string;
}

export type AvatarAssetSubmittedForm =
  | {
      form: "metadata";
      displayName: string;
      presentationCategory: string;
      tags: string;
      tier: string;
    }
  | { form: "license"; licenseKind: string; value: string }
  | { form: "transition"; action: AvatarAssetTransition; reason: string }
  | { form: "delete"; reason: string; confirm: string };

export interface AvatarAssetDetailRenderOptions {
  error?: { title: string; message: string };
  submitted?: AvatarAssetSubmittedForm;
}

export interface AvatarAssetBulkFailureNotice {
  id: string;
  manifestKey?: string;
  displayName?: string;
  reason: string;
}

export interface AvatarAssetBulkNotice {
  updated: number;
  skipped: number;
  reason?: string;
  failures: AvatarAssetBulkFailureNotice[];
}

export type AvatarAssetListRenderOptions = Pick<
  AvatarAssetListQuery,
  "deleted" | "refreshPending" | "driftPage"
> & {
  error?: { title: string; message: string };
  bulk?: AvatarAssetBulkNotice;
};

type DisplayStatus = "live" | "draft" | "disabled" | "retired";

function displayStatus(asset: AvatarAssetSummary): DisplayStatus {
  if (asset.availabilityState === "retired") return "retired";
  if (asset.moderationState === "draft" || asset.availabilityState === "draft") return "draft";
  if (asset.availabilityState === "disabled") return "disabled";
  return "live";
}

function statusBadge(asset: AvatarAssetSummary): string {
  const status = displayStatus(asset);
  if (asset.healthStatus !== "healthy") {
    return `<span class="status status-warn" title="${esc(`${status}; unavailable while catalog health is ${asset.healthStatus}`)}">policy blocked</span>`;
  }
  // Draft is a neutral not-published state, not a danger state, so it renders in
  // slate (status-triaged) rather than borrowing the rust warn hue.
  const meta: Record<DisplayStatus, { cls: string; hint: string }> = {
    live: { cls: "status-active", hint: "published and available" },
    draft: { cls: "status-triaged", hint: "not published" },
    disabled: { cls: "status-inactive", hint: "published but unavailable" },
    retired: { cls: "status-retired", hint: "retired from selection" },
  };
  return `<span class="status ${meta[status].cls}" title="${esc(meta[status].hint)}">${status}</span>`;
}

/** Healthy is the normal state and renders NO chip; only exceptions are chipped. */
function healthChip(asset: AvatarAssetSummary): string {
  if (asset.healthStatus === "healthy") return "";
  const cls = asset.healthStatus === "pending" ? "status-triaged" : "status-warn";
  return ` <span class="status ${cls}">${esc(asset.healthStatus)}</span>`;
}

function hiddenVersion(asset: Pick<AvatarAssetSummary, "version">): string {
  return `<input type="hidden" name="expectedVersion" value="${esc(asset.version)}">`;
}

function assetPath(asset: Pick<AvatarAssetSummary, "id">, suffix = ""): string {
  return `/manager${AVATAR_ASSET_ADMIN_BASE_PATH}/${encodeURIComponent(asset.id)}${suffix}`;
}

function previewPath(asset: Pick<AvatarAssetSummary, "manifestKey">): string {
  return `/manager${AVATAR_ASSET_ADMIN_BASE_PATH}/preview/${encodeURIComponent(asset.manifestKey)}`;
}

function wearerSentence(count: number): string {
  return count === 1 ? "1 player currently wears this." : `${count} players currently wear this.`;
}

function avatarAssetListParams(filter: AvatarAssetListFilter, page: number): URLSearchParams {
  const query = new URLSearchParams();
  if (filter.q) query.set("q", filter.q);
  if (filter.presentationCategory) query.set("category", filter.presentationCategory);
  if (filter.status) query.set("status", filter.status);
  if (filter.tier) query.set("tier", filter.tier);
  if (filter.source) query.set("source", filter.source);
  if (filter.health) query.set("health", filter.health);
  if (page > 1) query.set("page", String(page));
  return query;
}

export function avatarAssetListHref(filter: AvatarAssetListFilter, page: number): string {
  const query = avatarAssetListParams(filter, page);
  const suffix = query.toString();
  return `/manager${AVATAR_ASSET_ADMIN_BASE_PATH}${suffix ? `?${suffix}` : ""}`;
}

/**
 * Whitelist an untrusted `back` query value by round-tripping it through the
 * list-filter normalizer and this module's own serializer. The result contains
 * only supported list keys with supported values (or "" when nothing survives),
 * so redirects and links composed from it can never carry foreign parameters.
 */
export function avatarAssetBackQuery(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 512) return "";
  const filter = normalizeAvatarAssetListQuery(Object.fromEntries(new URLSearchParams(value)));
  return avatarAssetListParams(filter, filter.page).toString();
}

/** The serialized list context a detail link should carry back out of this list view. */
function listBackContext(filter: AvatarAssetListFilter): string {
  return avatarAssetListParams(filter, filter.page).toString();
}

function backSuffixFor(back: string): string {
  return back ? `?back=${encodeURIComponent(back)}` : "";
}

function detailHref(asset: Pick<AvatarAssetSummary, "id">, filter: AvatarAssetListFilter): string {
  return `${assetPath(asset)}${backSuffixFor(listBackContext(filter))}`;
}

/** Compact top-left state glyph — exceptional states only (draft/blocked/retired). */
function cornerStateGlyph(asset: AvatarAssetSummary): string {
  const status = displayStatus(asset);
  const state =
    asset.healthStatus !== "healthy"
      ? { glyph: "⚠", label: `policy blocked (${asset.healthStatus})` }
      : status === "retired"
        ? { glyph: "✕", label: "retired" }
        : status === "draft"
          ? { glyph: "☐", label: "draft" }
          : null;
  if (!state) return "";
  return `<span class="corner-act corner-act-tl" role="img" aria-label="${esc(state.label)}" title="${esc(state.label)}">${state.glyph}</span>`;
}

function renderListPreview(asset: AvatarAssetSummary, filter: AvatarAssetListFilter): string {
  const media =
    asset.healthStatus === "orphaned"
      ? `<span class="prop-thumb-missing">unavailable</span>`
      : `<img src="${esc(previewPath(asset))}" alt="" loading="lazy" width="64" height="64" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span class="prop-thumb-missing" hidden>unavailable</span>`;
  const manage = `<a class="corner-act" href="${esc(detailHref(asset, filter))}" aria-label="Manage ${esc(asset.displayName)}">✎</a>`;
  return `<span class="prop-thumb corner-host">${media}${manage}${cornerStateGlyph(asset)}</span>`;
}

function renderDetailPreview(asset: AvatarAssetDetail): string {
  if (asset.healthStatus === "orphaned") {
    return `<div class="prop-detail-preview prop-thumb-missing"><span>preview unavailable</span></div>`;
  }
  return `<div class="prop-detail-preview">
    <img src="${esc(previewPath(asset))}" alt="Preview of ${esc(asset.displayName)}" loading="eager" onerror="this.hidden=true;this.nextElementSibling.hidden=false">
    <span class="prop-thumb-missing" hidden>preview unavailable</span>
  </div>`;
}

function inlineTransition(
  asset: AvatarAssetSummary,
  action: "publish" | "enable" | "disable" | "restore",
  filter: AvatarAssetListFilter,
) {
  const labels = { publish: "publish", enable: "enable", disable: "disable", restore: "restore" };
  const query = avatarAssetListParams(filter, filter.page);
  query.set("returnTo", "list");
  const buttonClass = action === "disable" ? "mini-btn mini-btn-danger" : "mini-btn";
  const ariaLabel = `${action.charAt(0).toUpperCase()}${action.slice(1)} ${asset.displayName}`;
  return `<form method="post" action="${esc(`${assetPath(asset, `/${action}`)}?${query}`)}" data-swap-row>${hiddenVersion(asset)}<button class="${buttonClass}" type="submit" aria-label="${esc(ariaLabel)}">${labels[action]}</button></form>`;
}

// Publish is a one-time promotion out of draft, so it stays its own button; the
// ongoing published availability (Live⇄Disabled) is one segmented toggle showing
// its current state, which unifies the old enable/disable buttons and is far
// harder to misfire (the Live→Disabled direction also confirms).
function availabilityToggle(asset: AvatarAssetSummary, filter: AvatarAssetListFilter): string {
  const live = displayStatus(asset) === "live";
  const query = avatarAssetListParams(filter, filter.page);
  query.set("returnTo", "list");
  const action = live ? assetPath(asset, "/disable") : assetPath(asset, "/enable");
  const confirmAttr = live
    ? ` data-confirm="Disable ${esc(asset.displayName)}? ${esc(wearerSentence(asset.wearerCount))} Players can no longer select it until you re-enable it."`
    : "";
  const seg = (kind: "live" | "off", label: string, current: boolean) =>
    current
      ? `<span class="seg-on seg-${kind}" aria-current="true">${label}</span>`
      : `<button class="seg-act${kind === "off" ? " seg-to-off" : ""}" type="submit" aria-label="${kind === "off" ? "Disable" : "Set live"} ${esc(asset.displayName)}">${label}</button>`;
  return `<form method="post" action="${esc(`${action}?${query}`)}" class="seg-toggle" data-swap-row${confirmAttr} aria-label="Availability for ${esc(asset.displayName)}">${hiddenVersion(asset)}${seg("live", "Live", live)}${seg("off", "Disabled", !live)}</form>`;
}

function rowActions(asset: AvatarAssetSummary, filter: AvatarAssetListFilter): string {
  const status = displayStatus(asset);
  const healthy = asset.healthStatus === "healthy";
  const quickAction =
    status === "retired"
      ? inlineTransition(asset, "restore", filter)
      : status === "draft" && healthy
        ? inlineTransition(asset, "publish", filter)
        : status === "live" || (status === "disabled" && healthy)
          ? availabilityToggle(asset, filter)
          : "";
  return `<div class="actions"><a class="mini-link" href="${esc(detailHref(asset, filter))}">manage</a>${quickAction}</div>`;
}

function tagSummary(tags: string[]): string {
  return tags.length
    ? tags.map((tag) => `<code>${esc(tag)}</code>`).join(" ")
    : `<span class="dim">—</span>`;
}

export function renderAvatarAssetRow(
  asset: AvatarAssetSummary,
  filter: AvatarAssetListFilter,
): string {
  const dim = asset.availabilityState === "retired" ? ' class="dim"' : "";
  return `<tr${dim}>
    <td><input type="checkbox" name="ids" value="${esc(asset.id)}" form="avatar-bulk-form" aria-label="Select ${esc(asset.displayName)}"></td>
    <td>${renderListPreview(asset, filter)}</td>
    <td><a class="row-name" href="${esc(detailHref(asset, filter))}"><b>${esc(asset.displayName)}</b></a><br><code>${esc(asset.manifestKey)}</code></td>
    <td><code>${esc(asset.typeName)}</code></td>
    <td>${esc(asset.presentationCategory)}<br>${tagSummary(asset.tags)}</td>
    <td>${asset.wearerCount}</td>
    <td><span class="status status-source">${esc(asset.tier)}</span></td>
    <td>${statusBadge(asset)}${healthChip(asset)}</td>
    <td>${rowActions(asset, filter)}</td>
  </tr>`;
}

function selectOption(value: string, current: string | undefined, label = value): string {
  return `<option value="${esc(value)}"${current === value ? " selected" : ""}>${esc(label)}</option>`;
}

function renderFilters(filter: AvatarAssetListFilter): string {
  return `<form method="get" action="/manager${AVATAR_ASSET_ADMIN_BASE_PATH}" class="toolbar">
    <label class="field"><span class="flabel">Search</span><input name="q" value="${esc(filter.q)}" placeholder="name or manifest key"></label>
    <label class="field"><span class="flabel">Picker category</span><select name="category"><option value="">all categories</option>${AVATAR_PRESENTATION_CATEGORIES.map((category) => selectOption(category, filter.presentationCategory)).join("")}</select></label>
    <label class="field"><span class="flabel">Status</span><select name="status"><option value="">all statuses</option>${selectOption("live", filter.status)}${selectOption("draft", filter.status)}${selectOption("disabled", filter.status)}${selectOption("retired", filter.status)}</select></label>
    <label class="field"><span class="flabel">Audience</span><select name="tier"><option value="">all audiences</option>${selectOption("public", filter.tier)}${selectOption("staff", filter.tier)}${selectOption("gm", filter.tier, "GM")}</select></label>
    <label class="field"><span class="flabel">Source</span><select name="source"><option value="">all sources</option>${selectOption("compiler", filter.source)}${selectOption("staff", filter.source)}</select></label>
    <label class="field"><span class="flabel">Health</span><select name="health"><option value="">all health states</option>${selectOption("healthy", filter.health)}${selectOption("pending", filter.health)}${selectOption("invalid", filter.health)}${selectOption("orphaned", filter.health)}</select></label>
    <div class="actions"><button class="mini-btn mini-btn-primary" type="submit">Apply</button><a class="mini-link" href="/manager${AVATAR_ASSET_ADMIN_BASE_PATH}">clear</a></div>
  </form>`;
}

function renderPagination(result: AvatarAssetListResult, filter: AvatarAssetListFilter): string {
  const pageSize = Math.max(1, result.pageSize);
  const totalPages = Math.max(1, Math.ceil(result.total / pageSize));
  const page = Math.max(1, Math.min(result.page, totalPages));
  if (totalPages <= 1) return "";
  const previous =
    page > 1
      ? `<a class="mini-btn" rel="prev" href="${esc(avatarAssetListHref(filter, page - 1))}">← previous</a>`
      : "";
  const next =
    page < totalPages
      ? `<a class="mini-btn" rel="next" href="${esc(avatarAssetListHref(filter, page + 1))}">next →</a>`
      : "";
  return `<nav class="actions" aria-label="Asset pages">${previous}<span class="dim">page ${page} of ${totalPages}</span>${next}</nav>`;
}

/** Post-table bulk bar mirrors the prop manager and submits repeated checkbox keys. */
function renderBulkBar(filter: AvatarAssetListFilter): string {
  const context = listBackContext(filter);
  const action = `/manager${AVATAR_ASSET_ADMIN_BASE_PATH}/bulk${context ? `?${context}` : ""}`;
  const categoryOptions = AVATAR_PRESENTATION_CATEGORIES.map((category) =>
    selectOption(category, undefined),
  ).join("");
  return `<form method="post" action="${esc(action)}" id="avatar-bulk-form" class="toolbar" aria-label="Bulk actions">
    <label class="field"><span class="flabel">Bulk action</span><select name="action" required><option value="">choose an action…</option><option value="publish">publish</option><option value="enable">enable</option><option value="disable">disable</option><option value="set-category">set category</option><option value="add-search-tag">add search tag</option><option value="set-audience-tier">set audience tier</option></select></label>
    <label class="field"><span class="flabel">Category (set category)</span><select name="category"><option value="">—</option>${categoryOptions}</select></label>
    <label class="field"><span class="flabel">Tag (add search tag)</span><input name="tag" maxlength="64"></label>
    <label class="field"><span class="flabel">Tier (set audience tier)</span><select name="tier"><option value="">—</option>${selectOption("public", undefined)}${selectOption("staff", undefined)}${selectOption("gm", undefined, "GM")}</select></label>
    <div class="actions"><button class="mini-btn mini-btn-primary" type="submit">Apply to selected</button></div>
  </form>`;
}

export function renderAvatarBulkDisableConfirmation(
  assets: AvatarAssetSummary[],
  selectedIds: readonly string[],
  filter: AvatarAssetListFilter,
): string {
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
  const rows = selectedIds
    .map((id) => {
      const asset = assetsById.get(id);
      return asset
        ? `<tr><td><b>${esc(asset.displayName)}</b><br><code>${esc(asset.manifestKey)}</code></td><td>${statusBadge(asset)}</td><td>${esc(wearerSentence(asset.wearerCount))}</td></tr>`
        : `<tr><td><code>${esc(id)}</code></td><td><span class="status status-warn">not found</span></td><td>Wearer count unavailable.</td></tr>`;
    })
    .join("\n");
  const context = listBackContext(filter);
  const action = `/manager${AVATAR_ASSET_ADMIN_BASE_PATH}/bulk${context ? `?${context}` : ""}`;
  const hiddenIds = selectedIds
    .map((id) => `<input type="hidden" name="ids" value="${esc(id)}">`)
    .join("");
  return `<p class="page-tools"><a class="mini-link" href="${esc(avatarAssetListHref(filter, filter.page))}">← Avatar catalog</a></p>
  <div class="section-head"><h2>Confirm bulk avatar disable</h2><p>Review every selected layer and its current wearer count. Each disable still runs through the guarded, audited single-asset service.</p></div>
  <div class="table-wrap"><table><thead><tr><th>Avatar layer</th><th>Status</th><th>Current wearers</th></tr></thead><tbody>${rows}</tbody></table></div>
  <form method="post" action="${esc(action)}" class="toolbar" aria-label="Confirm bulk disable">
    ${hiddenIds}<input type="hidden" name="action" value="disable"><input type="hidden" name="confirm" value="1">
    <div class="actions"><button class="mini-btn mini-btn-danger" type="submit">Disable selected avatars</button><a class="mini-link" href="${esc(avatarAssetListHref(filter, filter.page))}">cancel</a></div>
  </form>`;
}

function driftRows(
  kind: string,
  entries: AvatarAssetDriftEntry[],
): Array<{ kind: string; entry: AvatarAssetDriftEntry }> {
  return entries.map((entry) => ({ kind, entry }));
}

const DRIFT_PAGE_SIZE = 50;

function driftPageNumber(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1;
}

function driftPageHref(filter: AvatarAssetListFilter, driftPage: number): string {
  const query = avatarAssetListParams(filter, filter.page);
  if (driftPage > 1) query.set("driftPage", String(driftPage));
  const suffix = query.toString();
  return `/manager${AVATAR_ASSET_ADMIN_BASE_PATH}${suffix ? `?${suffix}` : ""}#drift`;
}

function renderDrift(
  drift: AvatarAssetDriftSummary,
  filter: AvatarAssetListFilter,
  driftPageRaw: string | undefined,
): string {
  const rows = [
    ...driftRows("missing registry", drift.missingRegistry),
    ...driftRows("orphaned", drift.orphaned),
    ...driftRows("immutable spine", drift.immutableSpine),
  ];
  if (!rows.length) {
    return `<details id="drift">
      <summary><b>Catalog drift</b> <span class="status status-active">in sync</span></summary>
      <p class="dim">Catalog identity and registry policy rows agree.</p>
    </details>`;
  }
  const totalPages = Math.max(1, Math.ceil(rows.length / DRIFT_PAGE_SIZE));
  const page = Math.max(1, Math.min(driftPageNumber(driftPageRaw), totalPages));
  const visible = rows.slice((page - 1) * DRIFT_PAGE_SIZE, page * DRIFT_PAGE_SIZE);
  const tableRows = visible
    .map(({ kind, entry }) => {
      const inspect = entry.assetId
        ? `<a class="mini-link" href="${esc(detailHref({ id: entry.assetId }, filter))}">inspect</a>`
        : "";
      return `<tr><td><span class="status status-warn">${esc(kind)}</span></td><td><code>${esc(entry.manifestKey)}</code></td><td>${esc(entry.detail ?? "—")}</td><td>${inspect}</td></tr>`;
    })
    .join("\n");
  const previous =
    page > 1
      ? `<a class="mini-btn" rel="prev" href="${esc(driftPageHref(filter, page - 1))}">← previous</a>`
      : "";
  const next =
    page < totalPages
      ? `<a class="mini-btn" rel="next" href="${esc(driftPageHref(filter, page + 1))}">next →</a>`
      : "";
  const pagination =
    totalPages > 1
      ? `<nav class="actions" aria-label="Drift pages">${previous}<span class="dim">drift page ${page} of ${totalPages}</span>${next}</nav>`
      : "";
  return `<details id="drift"${page > 1 ? " open" : ""}>
    <summary><b>Catalog drift</b> <span class="status status-warn">${rows.length} drift record${rows.length === 1 ? "" : "s"}</span></summary>
    <p class="dim">Read-only reconciliation against the current LPC catalog. Activation remains a controlled service operation.</p>
    <p class="statline"><b>${drift.missingRegistry.length}</b> missing registry · <b>${drift.orphaned.length}</b> orphaned · <b>${drift.immutableSpine.length}</b> immutable-spine drift</p>
    <div class="table-wrap"><table><thead><tr><th>Drift</th><th>Manifest key</th><th>Detail</th><th></th></tr></thead><tbody>${tableRows}</tbody></table></div>
    ${pagination}
  </details>`;
}

export function renderAvatarAssetList(
  result: AvatarAssetListResult,
  filter: AvatarAssetListFilter,
  query: AvatarAssetListRenderOptions = {},
): string {
  const successNotice = query.deleted
    ? `<p class="ok-note" role="status">Staff draft deleted. Its audit record was retained.</p>`
    : "";
  const refreshNotice = query.refreshPending
    ? `<p class="err-note" role="alert">The registry change was saved, but global avatar-cache refresh is pending. Newly issued signed avatar URLs remain policy-safe.</p>`
    : "";
  const errorNotice = query.error
    ? `<p class="err-note" role="alert"><b>${esc(query.error.title)}</b> ${esc(query.error.message)} The filtered list has been refreshed; the asset may no longer match this view.</p>`
    : "";
  const bulkNotice = query.bulk
    ? `<div class="${query.bulk.skipped > 0 ? "err-note" : "ok-note"}" role="${query.bulk.skipped > 0 ? "alert" : "status"}"><p>Bulk action: ${query.bulk.updated} updated · ${query.bulk.skipped} skipped${query.bulk.reason ? ` — ${esc(query.bulk.reason)}` : ""}.</p>${query.bulk.failures.length ? `<ul>${query.bulk.failures.map((failure) => `<li>${failure.displayName ? `<b>${esc(failure.displayName)}</b> ` : ""}${failure.manifestKey ? `<code>${esc(failure.manifestKey)}</code> ` : ""}<code>${esc(failure.id)}</code>: ${esc(failure.reason)}</li>`).join("")}</ul>` : ""}</div>`
    : "";
  const rows = result.items.length
    ? `<div class="table-wrap"><table class="prop-assets-table">
      <thead><tr><th><span class="sr-only">Select</span></th><th>Preview</th><th>Avatar layer</th><th>Slot</th><th>Picker category</th><th>Wearers</th><th>Audience</th><th>Status</th><th></th></tr></thead>
      <tbody>${result.items.map((asset) => renderAvatarAssetRow(asset, filter)).join("\n")}</tbody>
    </table></div>
    ${renderBulkBar(filter)}`
    : `<p class="notes">No avatar assets match these filters.</p>`;
  return `${successNotice}${refreshNotice}${errorNotice}${bulkNotice}
  <p class="page-tools"><a class="mini-link" href="/manager/assets/registry-changes">Recent registry changes →</a></p>
  <div class="section-head"><h2>Avatar catalog</h2><p>The clothes, hair and other parts players make a character from. Here you can rename them, sort them, limit who can use them, and take them out of use. Their pictures can't be changed here.</p></div>
  <p class="statline"><b>${result.total}</b> matching avatar layer${result.total === 1 ? "" : "s"}</p>
  ${renderFilters(filter)}
  ${rows}
  ${renderPagination(result, filter)}
  ${renderDrift(result.drift, filter, query.driftPage)}`;
}

function formatDate(value: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(value);
}

function timeElement(value: Date | string): string {
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return esc(String(value));
  return `<time datetime="${esc(parsed.toISOString())}">${esc(formatDate(parsed))}</time>`;
}

function readonlyList(values: Array<string | number>): string {
  return values.length ? values.map((value) => `<code>${esc(value)}</code>`).join(" ") : "—";
}

function renderAliasHistory(aliases: string[]): string {
  if (!aliases.length) {
    return `<p><span class="flabel">Alias history</span><span class="dim">No previous display names.</span></p>`;
  }
  return `<p><span class="flabel">Alias history</span>${aliases
    .map((alias) => `<code>${esc(alias)}</code>`)
    .join(" ")}<br><span class="dim">Previous display names remain searchable.</span></p>`;
}

function failureNotice(options: AvatarAssetDetailRenderOptions): string {
  return options.error
    ? `<p class="err-note" role="alert"><b>${esc(options.error.title)}</b> ${esc(options.error.message)} Your submitted values remain in the form below; review the latest state and try again.</p>`
    : "";
}

function detailNotice(asset: AvatarAssetDetail, query: AvatarAssetDetailNoticeQuery): string {
  const refreshNotice = query.refreshPending
    ? `<p class="err-note" role="alert">The registry change was saved, but global avatar-cache refresh is pending. Newly issued signed avatar URLs remain policy-safe.</p>`
    : "";
  if (query.saved)
    return `<p class="ok-note" role="status">Presentation metadata saved.</p>${refreshNotice}`;
  if (query.licenseAdded)
    return `<p class="ok-note" role="status">License metadata appended. Existing entries remain unchanged.</p>${refreshNotice}`;
  const messages: Record<string, string> = {
    publish: "Asset published and enabled.",
    enable: "Asset enabled.",
    disable: "Asset disabled.",
    revoke: "Approval revoked. The asset returned to draft and is unavailable until republished.",
    retire: "Asset retired.",
    restore:
      asset.moderationState === "live"
        ? "Asset restored to disabled. Enable it separately when ready."
        : asset.publishedAt
          ? "Revoked asset restored to draft. Republish it separately when ready."
          : "Never-published asset restored to draft. Publish it separately when ready.",
  };
  return query.transition && messages[query.transition]
    ? `<p class="ok-note" role="status">${messages[query.transition]}</p>${refreshNotice}`
    : refreshNotice;
}

function transitionForm(
  asset: AvatarAssetDetail,
  action: "publish" | "enable" | "disable" | "restore",
  label: string,
  backSuffix: string,
): string {
  const buttonClass = action === "disable" ? "mini-btn mini-btn-danger" : "mini-btn";
  const confirmAttr =
    action === "disable"
      ? ` data-confirm="${esc(`${wearerSentence(asset.wearerCount)} Disable this avatar layer?`)}"`
      : "";
  return `<form method="post" action="${esc(`${assetPath(asset, `/${action}`)}${backSuffix}`)}"${confirmAttr}>${hiddenVersion(asset)}<button class="${buttonClass}" type="submit">${esc(label)}</button></form>`;
}

function renderStateControls(
  asset: AvatarAssetDetail,
  options: AvatarAssetDetailRenderOptions,
  backSuffix: string,
): string {
  const status = displayStatus(asset);
  const submitted = options.submitted?.form === "transition" ? options.submitted : undefined;
  const submittedReason = (action: AvatarAssetTransition): string =>
    submitted?.action === action ? submitted.reason : "";
  const toggle =
    status === "live"
      ? transitionForm(asset, "disable", "Disable now", backSuffix)
      : status === "disabled" && asset.healthStatus === "healthy"
        ? transitionForm(asset, "enable", "Enable", backSuffix)
        : "";
  const wearerNotice =
    status === "live" ? `<p class="dim">${esc(wearerSentence(asset.wearerCount))}</p>` : "";
  const publish =
    status === "draft" && asset.healthStatus === "healthy"
      ? transitionForm(asset, "publish", "Publish", backSuffix)
      : "";
  const healthBlock =
    asset.healthStatus !== "healthy"
      ? `<p class="dim">This asset is policy-blocked while catalog health is ${esc(asset.healthStatus)}. Resolve catalog drift before publishing or enabling it.</p>`
      : "";
  const restoredState = asset.moderationState === "live" ? "disabled" : "draft";
  const restore =
    status === "retired"
      ? `${transitionForm(asset, "restore", `Restore to ${restoredState}`, backSuffix)}<p class="dim">Restore never makes an asset live automatically.</p>`
      : "";
  const revoke =
    ((status === "live" || status === "disabled") && asset.publishedAt) ||
    submitted?.action === "revoke"
      ? `<form method="post" action="${esc(`${assetPath(asset, "/revoke")}${backSuffix}`)}" class="fields local-character-form">
          ${hiddenVersion(asset)}
          <label class="field field-stacked"><span class="flabel">Approval-revocation reason</span><textarea name="reason" maxlength="1000" required>${esc(submittedReason("revoke"))}</textarea></label>
          <div class="actions"><button class="mini-btn mini-btn-danger" type="submit">Revoke approval</button></div>
        </form>`
      : "";
  const retire =
    status !== "retired" || submitted?.action === "retire"
      ? `<form method="post" action="${esc(`${assetPath(asset, "/retire")}${backSuffix}`)}" class="fields local-character-form">
          ${hiddenVersion(asset)}
          <label class="field field-stacked"><span class="flabel">Retirement reason</span><textarea name="reason" maxlength="1000" required>${esc(submittedReason("retire"))}</textarea></label>
          <div class="actions"><button class="mini-btn mini-btn-danger" type="submit">Retire</button></div>
        </form>`
      : "";
  const submittedDelete = options.submitted?.form === "delete" ? options.submitted : undefined;
  const deleteDraft =
    asset.canDeleteDraft || submittedDelete
      ? `<div class="panel panel-main">
        <h3>Delete never-published staff draft</h3>
        <p class="dim">Permanent deletion is limited to staff-authored drafts that have never been live. The service re-checks that rule and retains the audit event.</p>
        <form method="post" action="${esc(`${assetPath(asset, "/delete")}${backSuffix}`)}" class="fields local-character-form">
          ${hiddenVersion(asset)}
          <label class="field field-stacked"><span class="flabel">Deletion reason</span><textarea name="reason" maxlength="1000" required>${esc(submittedDelete?.reason ?? "")}</textarea></label>
          <label class="field"><span class="flabel">Confirmation</span><input name="confirm" pattern="DELETE" placeholder="type DELETE" value="${esc(submittedDelete?.confirm ?? "")}" required></label>
          <div class="actions"><button class="mini-btn mini-btn-danger" type="submit">Delete draft permanently</button></div>
        </form>
      </div>`
      : "";
  return `<div class="panel panel-main">
      <h2>Availability</h2>
      ${healthBlock}
      ${wearerNotice}
      <div class="actions">${publish}${toggle}${restore}</div>
      ${revoke}
      ${retire}
    </div>${deleteDraft}`;
}

function safeHttpUrl(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      !parsed.username &&
      !parsed.password
    ) {
      return value;
    }
  } catch {
    // Render invalid historical data as text, never as an href.
  }
  return null;
}

function licenseValue(addition: AvatarAssetLicenseAddition): string {
  const url = addition.kind === "url" ? safeHttpUrl(addition.value) : null;
  return url
    ? `<a href="${esc(url)}" rel="noopener noreferrer">${esc(addition.value)}</a>`
    : esc(addition.value);
}

// The license block is shared with the prop surface via
// the license-block partial. Avatars have no compiler-elected license (the chip
// is omitted); the provenance sentence carries the catalog-derived facts.
function renderLicenseBlock(
  asset: AvatarAssetDetail,
  options: AvatarAssetDetailRenderOptions,
  backSuffix: string,
): string {
  const submitted = options.submitted?.form === "license" ? options.submitted : undefined;
  return renderLicenseSurfacing({
    actionPath: `${assetPath(asset, "/license")}${backSuffix}`,
    hiddenVersion: hiddenVersion(asset),
    shareAlike: asset.licenseShareAlike,
    additions: asset.licenseAddl,
    submitted: submitted
      ? { licenseKind: submitted.licenseKind, value: submitted.value }
      : undefined,
    provenanceNote: asset.licenseShareAlike
      ? "From the catalog's forcesShareAlike flag. Exact compositor provenance remains authoritative."
      : "The catalog does not flag share-alike. Exact compositor provenance remains authoritative.",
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

function auditChange(entry: AvatarAssetAuditEntry): string {
  if (entry.field) {
    return `<code>${esc(entry.field)}</code>: ${esc(conciseValue(entry.oldValue))} → ${esc(conciseValue(entry.newValue))}`;
  }
  if (entry.fromState || entry.toState) {
    return `${esc(conciseValue(entry.fromState))} → ${esc(conciseValue(entry.toState))}`;
  }
  return "—";
}

function renderAuditHistory(entries: AvatarAssetAuditEntry[]): string {
  if (!entries.length) return `<p class="dim">No audit events recorded.</p>`;
  return `<div class="table-wrap"><table>
    <thead><tr><th>At</th><th>Actor</th><th>Action</th><th>Change</th><th>Reason</th></tr></thead>
    <tbody>${entries
      .map(
        (entry) =>
          `<tr><td>${timeElement(entry.at)}</td><td>${esc(entry.actor ?? "system")}</td><td>${esc(entry.action)}</td><td>${auditChange(entry)}</td><td>${esc(entry.reason ?? "—")}</td></tr>`,
      )
      .join("\n")}</tbody>
  </table></div>`;
}

export function renderAvatarAssetDetail(
  asset: AvatarAssetDetail,
  query: AvatarAssetDetailNoticeQuery = {},
  options: AvatarAssetDetailRenderOptions = {},
): string {
  const back = avatarAssetBackQuery(query.back);
  const backSuffix = backSuffixFor(back);
  const metadata =
    options.submitted?.form === "metadata"
      ? options.submitted
      : {
          displayName: asset.displayName,
          presentationCategory: asset.presentationCategory,
          tags: asset.tags.join(", "),
          tier: asset.tier,
        };
  return `${failureNotice(options)}${detailNotice(asset, query)}
  <p class="page-tools"><a class="mini-link" href="${esc(`/manager${AVATAR_ASSET_ADMIN_BASE_PATH}${back ? `?${back}` : ""}`)}">← Avatars</a></p>
  <div class="section-head"><h2>${esc(asset.displayName)} ${statusBadge(asset)}</h2><p><code>${esc(asset.manifestKey)}</code> · <span class="status status-source">${esc(asset.source)}</span></p></div>
  <div class="facts">
    <span>slot <b><code>${esc(asset.typeName)}</code></b></span>
    <span>region <b>${esc(asset.region ?? "—")}</b></span>
    <span>audience <b>${esc(asset.tier)}</b></span>
    <span>wearers <b>${asset.wearerCount}</b></span>
    <span>health <b>${esc(asset.healthStatus)}</b></span>
    <span>published <b>${asset.publishedAt ? timeElement(asset.publishedAt) : "never"}</b></span>
    <span>updated <b>${timeElement(asset.updatedAt)}</b></span>
  </div>
  <div class="detail-grid">
    <div class="panel panel-side">
      <h2>Preview</h2>
      ${renderDetailPreview(asset)}
    </div>
    <div class="panel panel-main">
      <h2>Presentation metadata</h2>
      ${renderAliasHistory(asset.aliases)}
      <form method="post" action="${esc(`${assetPath(asset, "/metadata")}${backSuffix}`)}" class="fields local-character-form">
        ${hiddenVersion(asset)}
        <label class="field"><span class="flabel">Display name</span><input name="displayName" value="${esc(metadata.displayName)}" maxlength="200" required></label>
        <label class="field"><span class="flabel">Picker category</span><select name="presentationCategory">${AVATAR_PRESENTATION_CATEGORIES.map((category) => selectOption(category, metadata.presentationCategory)).join("")}</select></label>
        <label class="field field-stacked"><span class="flabel">Discovery tags (comma or newline separated)</span><textarea name="tags" maxlength="2079">${esc(metadata.tags)}</textarea></label>
        <label class="field"><span class="flabel">Audience</span><select name="tier">${selectOption("public", metadata.tier)}${selectOption("staff", metadata.tier)}${selectOption("gm", metadata.tier, "GM")}</select></label>
        <div class="actions"><button class="btn-primary" type="submit">Save metadata</button></div>
      </form>
    </div>
    ${renderStateControls(asset, options, backSuffix)}
    <div class="panel panel-full">
      <h2>Immutable catalog spine</h2>
      <p class="facts"><span>slot <b>${esc(asset.typeName)}</b></span><span>body types <b>${readonlyList(asset.supportedBodyTypes)}</b></span><span>z bands <b>${readonlyList(asset.zPositions)}</b></span></p>
      <p><span class="flabel">Catalog source tags</span>${readonlyList(asset.sourceTags)}</p>
      <p><span class="flabel">Required tags</span>${readonlyList(asset.requiredTags)}</p>
      <p><span class="flabel">Variants</span>${readonlyList(asset.variants)}</p>
    </div>
    ${renderLicenseBlock(asset, options, backSuffix)}
    <div class="panel panel-full"><h2>Audit history</h2>${renderAuditHistory(asset.auditHistory)}</div>
  </div>`;
}
