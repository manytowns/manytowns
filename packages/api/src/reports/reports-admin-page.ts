import { esc } from "../routes/_layout.ts";
import type {
  ReportAuditEntry,
  ReportDetail,
  ReportInboxStatusFilter,
  ReportListResult,
  ReportListSort,
  ReportType,
} from "./triage-service.ts";

export interface ReportAdminNoticeQuery {
  status?: unknown;
  type?: unknown;
  sort?: unknown;
  limit?: unknown;
  offset?: unknown;
  /** Serialized list context (filters + page) restored by back links and redirects. */
  back?: unknown;
  auditId?: unknown;
  approved?: string;
  needsInfo?: string;
  dismissed?: string;
  merged?: string;
  linked?: string;
  shipped?: string;
  declined?: string;
  undone?: string;
  backlinkPending?: string;
  backlinkPosted?: string;
  githubSyncResumed?: string;
  roadmapUpdated?: string;
  roadmapUndone?: string;
  assetReviewed?: string;
  assetClassified?: string;
  assetHandoffPrepared?: string;
  assetHandoffUpdated?: string;
  evidencePurged?: string;
}

export interface ReportInboxViewState {
  status: ReportInboxStatusFilter;
  type: ReportType | null;
  sort: ReportListSort;
  limit: number;
  offset: number;
}

/** Submitted form values preserved across a validation-failure re-render (D1). */
export type ReportSubmittedForm =
  | { form: "needs_info"; reason: string }
  | { form: "dismiss"; reason: string }
  | { form: "decline"; reason: string }
  | { form: "merge"; survivorId: string; reason: string }
  | { form: "github_link"; issueNumber: string }
  | {
      form: "roadmap";
      lane: string;
      rank: string;
      publicNote: string;
      published: boolean;
      expectedUpdatedAt: string;
    }
  | { form: "asset_classify"; route: string; placementUse: string; reason: string }
  | { form: "asset_review_approve"; reviewJson: string; reason: string }
  | { form: "asset_review_reject"; curatorBrief: string; reason: string }
  | { form: "handoff_state"; handoffId: string; state: string; reason: string };

export interface ReportDetailRenderOptions {
  error?: { title: string; message: string };
  submitted?: ReportSubmittedForm;
}

const UNDOABLE_ACTIONS = new Set([
  "approve",
  "needs_info",
  "dismiss",
  "status_shipped",
  "status_declined",
  "link_github_created",
  "link_github_existing",
  "github_sync_resumed",
  "merge_duplicate",
]);
const ROADMAP_UNDOABLE_ACTIONS = new Set(["roadmap_published", "roadmap_unpublished"]);

const INBOX_STATUSES = new Set<ReportInboxStatusFilter>([
  "active",
  "all",
  "new",
  "triaged",
  "linked",
  "shipped",
  "declined",
  "duplicate",
]);
const INBOX_TYPES = new Set<ReportType>(["bug", "feature", "asset"]);

function formatDate(value: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(value);
}

function status(value: string): string {
  return `<span class="status status-${esc(value)}">${esc(value)}</span>`;
}

// Semantic row rail per report status (P5): the inbox is a triage dashboard, so
// actionable rows scan down the left gutter instead of hiding in a small chip.
// New needs triage, declined is a hard no, shipped is done, duplicate is folded
// away; in-flight states (triaged/in-progress) stay unrailed to avoid noise.
const REPORT_RAILS: Record<string, string> = {
  new: "rail-warn",
  declined: "rail-danger",
  shipped: "rail-ok",
  duplicate: "rail-neutral",
};

// Report type as a humanized, hue-neutral pill (a category, matching the Status
// pill's shape but not its semantic colour). Both storage spellings map to one
// label so the pill agrees with the Bug/Feature/Asset filter vocabulary.
const TYPE_LABELS: Record<string, string> = {
  bug: "Bug",
  feature: "Feature",
  asset: "Asset",
  asset_request: "Asset",
};
function typePill(value: string): string {
  return `<span class="status status-type">${esc(TYPE_LABELS[value] ?? value)}</span>`;
}

function firstQueryString(value: unknown): string {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === "string" ? first.trim() : "";
}

function boundedQueryInteger(value: unknown, fallback: number, maximum: number): number {
  const normalized = firstQueryString(value);
  if (!normalized || !/^[0-9]+$/.test(normalized)) return fallback;
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(parsed, maximum);
}

/** One normalizer for the inbox list state: routes and back-param round trips share it. */
export function normalizeReportInboxQuery(query: ReportAdminNoticeQuery): ReportInboxViewState {
  const requestedStatus = firstQueryString(query.status).toLowerCase();
  const requestedType = firstQueryString(query.type).toLowerCase();
  const requestedSort = firstQueryString(query.sort).toLowerCase();
  const statusFilter = INBOX_STATUSES.has(requestedStatus as ReportInboxStatusFilter)
    ? (requestedStatus as ReportInboxStatusFilter)
    : "active";
  const type = INBOX_TYPES.has(requestedType as ReportType) ? (requestedType as ReportType) : null;
  const sort: ReportListSort =
    requestedSort === "votes" || requestedSort === "occurrences" ? requestedSort : "newest";
  const requestedLimit = boundedQueryInteger(query.limit, 25, 100);
  const limit = requestedLimit === 50 || requestedLimit === 100 ? requestedLimit : 25;
  const requestedOffset = boundedQueryInteger(query.offset, 0, 1_000_000);
  return {
    status: statusFilter,
    type,
    sort,
    limit,
    offset: Math.floor(requestedOffset / limit) * limit,
  };
}

function reportListParams(view: ReportInboxViewState): URLSearchParams {
  const query = new URLSearchParams({
    status: view.status,
    limit: String(view.limit),
    offset: String(Math.max(0, view.offset)),
  });
  if (view.type) query.set("type", view.type);
  if (view.sort !== "newest") query.set("sort", view.sort);
  return query;
}

/**
 * Whitelist an untrusted `back` query value by round-tripping it through the
 * inbox normalizer and this module's own serializer (the avatar-assets idiom).
 * The result contains only supported list keys with supported values, so links
 * and redirects composed from it can never carry foreign parameters.
 */
export function reportBackQuery(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 512) return "";
  return reportListParams(
    normalizeReportInboxQuery(Object.fromEntries(new URLSearchParams(value))),
  ).toString();
}

function backSuffixFor(back: string): string {
  return back ? `?back=${encodeURIComponent(back)}` : "";
}

function notice(query: ReportAdminNoticeQuery, detail?: ReportDetail): string {
  const message = query.approved
    ? "Report approved for triage."
    : query.needsInfo
      ? "The reporter was asked for more information."
      : query.dismissed
        ? "Report dismissed and subscribers notified."
        : query.merged
          ? "Duplicate merged; votes, subscribers, reporters, and wording were retained."
          : query.linked
            ? "Report linked to its canonical GitHub issue."
            : query.shipped
              ? "Report marked shipped and subscribers notified."
              : query.declined
                ? "Report declined with a reason; subscribers were notified."
                : query.undone
                  ? "The action was undone with a compensating audit entry."
                  : query.githubSyncResumed
                    ? "GitHub follow mode resumed from the latest verified projection."
                    : query.roadmapUpdated
                      ? "The public roadmap projection was updated."
                      : query.roadmapUndone
                        ? "The roadmap change was undone."
                        : query.assetReviewed
                          ? "The asset provenance review was recorded append-only."
                          : query.assetClassified
                            ? "The legacy asset request was manually classified and audited."
                            : query.assetHandoffPrepared
                              ? "A digest-bound curator handoff was prepared. No asset was imported or published."
                              : query.assetHandoffUpdated
                                ? "The curator handoff state was updated."
                                : query.evidencePurged
                                  ? "Evidence purged. The staff-only screenshot is permanently removed."
                                  : null;
  const pending = query.backlinkPending
    ? `<p class="err-note" role="status">The issue was linked, but its convenience backlink comment is pending.</p>`
    : "";
  const posted = query.backlinkPosted
    ? `<p class="ok-note" role="status">The staff-only GitHub backlink is present.</p>`
    : "";
  const auditIdValue = firstQueryString(query.auditId);
  const auditId = /^[1-9][0-9]*$/.test(auditIdValue) ? auditIdValue : null;
  const expectedActions = query.approved
    ? new Set(["approve"])
    : query.needsInfo
      ? new Set(["needs_info"])
      : query.dismissed
        ? new Set(["dismiss"])
        : query.merged
          ? new Set(["merge_duplicate"])
          : query.linked
            ? new Set(["link_github_created", "link_github_existing"])
            : query.shipped
              ? new Set(["status_shipped"])
              : query.declined
                ? new Set(["status_declined"])
                : query.githubSyncResumed
                  ? new Set(["github_sync_resumed"])
                  : query.roadmapUpdated
                    ? new Set(["roadmap_published", "roadmap_unpublished"])
                    : null;
  const reversedAuditIds = new Set(
    detail?.audit
      .map((entry) => entry.reversesAuditId)
      .filter((id): id is bigint => id !== null)
      .map(String) ?? [],
  );
  const matchingAudit =
    detail && auditId
      ? detail.audit.find(
          (entry) =>
            String(entry.id) === auditId &&
            Boolean(expectedActions?.has(entry.action)) &&
            (UNDOABLE_ACTIONS.has(entry.action) || ROADMAP_UNDOABLE_ACTIONS.has(entry.action)) &&
            !reversedAuditIds.has(auditId),
        )
      : null;
  const backSuffix = backSuffixFor(reportBackQuery(query.back));
  const undoPath =
    detail && matchingAudit
      ? query.roadmapUpdated
        ? `/manager/reports/${encodeURIComponent(detail.item.id)}/roadmap/audit/${matchingAudit.id.toString()}/undo${backSuffix}`
        : `/manager/reports/${encodeURIComponent(detail.item.id)}/audit/${matchingAudit.id.toString()}/undo${backSuffix}`
      : null;
  const undo = message && undoPath ? actionForm(undoPath, "Undo") : "";
  return `${
    message
      ? `<div class="panel"><p class="ok-note" role="status">${esc(message)}</p>${undo}</div>`
      : ""
  }${pending}${posted}`;
}

function pageHref(view: ReportInboxViewState, offset: number): string {
  return `/manager/reports?${reportListParams({ ...view, offset }).toString()}`;
}

function filterHref(view: ReportInboxViewState, change: Partial<ReportInboxViewState>): string {
  return pageHref({ ...view, ...change }, 0);
}

function filterTab(href: string, label: string, current: boolean): string {
  return `<a class="mini-btn${current ? " mini-btn-primary" : ""}" href="${esc(href)}"${current ? ' aria-current="page"' : ""}>${esc(label)}</a>`;
}

function issueCluster(item: ReportListResult["items"][number]): string {
  // Defensive against null OR undefined (the type is number | null, but an
  // unlinked report reaching here as undefined must still read "—", never
  // "#undefined"), and each count only renders when it is a finite number so a
  // partial cluster can never print "undefined occurrences".
  if (item.linkedIssueNumber == null) return "—";
  const cluster = item.linkedIssueCluster;
  const parts: string[] = [];
  if (cluster && Number.isFinite(cluster.reportCount)) {
    parts.push(`${cluster.reportCount} ${cluster.reportCount === 1 ? "report" : "reports"}`);
  }
  if (cluster && Number.isFinite(cluster.occurrenceCount)) {
    parts.push(
      `${cluster.occurrenceCount} ${cluster.occurrenceCount === 1 ? "occurrence" : "occurrences"}`,
    );
  }
  return parts.length
    ? `#${item.linkedIssueNumber} <span class="dim">(${parts.join(", ")})</span>`
    : `#${item.linkedIssueNumber}`;
}

export function renderReportInbox(
  result: ReportListResult,
  view: ReportInboxViewState,
  query: ReportAdminNoticeQuery = {},
): string {
  // Serialize the SERVED list state (post-clamp limit/offset) so row links and
  // the detail back link restore exactly this page.
  const listState: ReportInboxViewState = {
    ...view,
    limit: result.limit,
    offset: result.offset,
  };
  const backContext = reportListParams(listState).toString();
  const rowSuffix = `?back=${encodeURIComponent(backContext)}`;
  const rows = result.items
    .map(
      (
        item,
      ) => `<tr id="report-${esc(item.id)}"${REPORT_RAILS[item.status] ? ` class="${REPORT_RAILS[item.status]}"` : ""}>
        <td><a href="/manager/reports/${encodeURIComponent(item.id)}${rowSuffix}">${esc(item.title)}</a></td>
        <td><code class="dim">${esc(item.id.slice(0, 8))}</code></td>
        <td class="col-center">${typePill(item.type)}</td>
        <td class="col-center">${status(item.status)}</td>
        <td>${esc(item.category)}</td>
        <td>${item.voteCount}</td>
        <td>${item.occurrenceCount}</td>
        <td>${issueCluster(item)}</td>
        <td><time datetime="${esc(item.createdAt.toISOString())}">${esc(formatDate(item.createdAt))}</time></td>
      </tr>`,
    )
    .join("");
  const first = result.total === 0 ? 0 : result.offset + 1;
  const last = Math.min(result.total, result.offset + result.items.length);
  const previous =
    result.offset > 0
      ? `<a class="mini-btn" href="${esc(pageHref(listState, result.offset - result.limit))}">Previous</a>`
      : "";
  const next =
    result.offset + result.items.length < result.total
      ? `<a class="mini-btn" href="${esc(pageHref(listState, result.offset + result.limit))}">Next</a>`
      : "";
  return `${notice(query)}
    <p class="dim">Bugs and ideas that players sent in. What players say about each other is under <a href="/manager/conduct">Conduct</a>.</p>
    <div class="toolbar">
      <nav class="actions" aria-label="Report status filters">
        <span class="flabel">Status</span>
        ${[
          ["active", "Active"],
          ["all", "All"],
          ["new", "New"],
          ["triaged", "Triaged"],
          ["linked", "Linked"],
          ["shipped", "Shipped"],
          ["declined", "Declined"],
          ["duplicate", "Duplicate"],
        ]
          .map(([value, label]) =>
            filterTab(
              filterHref(listState, { status: value as ReportInboxStatusFilter }),
              label!,
              view.status === value,
            ),
          )
          .join("")}
      </nav>
      <nav class="actions" aria-label="Report type filters">
        <span class="flabel">Type</span>
        ${filterTab(filterHref(listState, { type: null }), "All", view.type === null)}
        ${(["bug", "feature", "asset"] as const)
          .map((value) =>
            filterTab(
              filterHref(listState, { type: value }),
              value[0]!.toUpperCase() + value.slice(1),
              view.type === value,
            ),
          )
          .join("")}
      </nav>
      <form method="get" action="/manager/reports" class="actions">
        <input type="hidden" name="status" value="${esc(view.status)}">
        ${view.type ? `<input type="hidden" name="type" value="${esc(view.type)}">` : ""}
        <label class="field"><span class="flabel">Sort</span><select name="sort">
          <option value="newest"${view.sort === "newest" ? " selected" : ""}>newest</option>
          <option value="votes"${view.sort === "votes" ? " selected" : ""}>most votes</option>
          <option value="occurrences"${view.sort === "occurrences" ? " selected" : ""}>most occurrences</option>
        </select></label>
        <label class="field"><span class="flabel">Per page</span><select name="limit">
          ${[25, 50, 100].map((value) => `<option value="${value}"${result.limit === value ? " selected" : ""}>${value}</option>`).join("")}
        </select></label>
        <button class="mini-btn mini-btn-primary" type="submit">Apply</button>
        <a class="mini-btn" href="/manager/reports">Reset to active</a>
      </form>
    </div>
    <p class="dim">Showing ${first}–${last} of ${result.total} matching reports.</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Report</th><th>ID</th><th class="col-center">Type</th><th class="col-center">Status</th><th>Category</th><th>Votes</th><th>Occurrences</th><th>Issue cluster</th><th>Created (UTC)</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="9" class="dim">No matching reports.</td></tr>`}</tbody>
    </table></div>
    <nav class="actions" aria-label="Report inbox pages">${previous}${next}</nav>`;
}

function actionForm(action: string, label: string, primary = false): string {
  return `<form method="post" action="${esc(action)}"><button class="mini-btn${primary ? " mini-btn-primary" : ""}" type="submit">${esc(label)}</button></form>`;
}

interface CreatedGitHubLink {
  issueNumber: number;
  backlinkPosted: boolean;
}

function createdGitHubLink(detail: ReportDetail): CreatedGitHubLink | null {
  const linkEntry = detail.audit.find((entry) => entry.action === "link_github_created");
  if (!linkEntry || linkEntry.newValue === null || typeof linkEntry.newValue !== "object") {
    return null;
  }
  const value = linkEntry.newValue as {
    issueNumber?: unknown;
    backlinkPosted?: unknown;
  };
  if (!Number.isSafeInteger(value.issueNumber) || (value.issueNumber as number) < 1) return null;
  return {
    issueNumber: value.issueNumber as number,
    backlinkPosted:
      value.backlinkPosted === true ||
      detail.audit.some(
        (entry) =>
          entry.action === "github_backlink_posted" &&
          entry.newValue !== null &&
          typeof entry.newValue === "object" &&
          (entry.newValue as { issueNumber?: unknown }).issueNumber === value.issueNumber,
      ),
  };
}

function renderBacklinkRepair(
  detail: ReportDetail,
  githubEnabled: boolean,
  backSuffix: string,
): string {
  const issueNumber = detail.item.linkedIssueNumber;
  const completed = detail.audit.some(
    (entry) =>
      entry.action === "github_backlink_posted" &&
      entry.newValue !== null &&
      typeof entry.newValue === "object" &&
      (entry.newValue as { issueNumber?: unknown }).issueNumber === issueNumber,
  );
  const linkStates = detail.audit.filter(
    (entry) =>
      (entry.action === "link_github_created" || entry.action === "link_github_existing") &&
      entry.newValue !== null &&
      typeof entry.newValue === "object" &&
      (entry.newValue as { issueNumber?: unknown }).issueNumber === issueNumber,
  );
  const knownPresent = linkStates.some(
    (entry) => (entry.newValue as { backlinkPosted?: unknown }).backlinkPosted === true,
  );
  const pending = linkStates.some(
    (entry) => (entry.newValue as { backlinkPosted?: unknown }).backlinkPosted === false,
  );
  if (!githubEnabled || issueNumber === null || completed || knownPresent || !pending) {
    return "";
  }
  const base = `/manager/reports/${encodeURIComponent(detail.item.id)}`;
  return `<div class="panel"><p class="err-note">GitHub issue #${issueNumber} is linked, but its one staff-only backlink is still pending.</p>${actionForm(`${base}/github/backlink${backSuffix}`, "Retry staff backlink", true)}</div>`;
}

function renderGitHubSyncControl(detail: ReportDetail, backSuffix: string): string {
  const item = detail.item;
  if (!item.linkedIssueNumber || item.githubSyncMode !== "manual") return "";
  const base = `/manager/reports/${encodeURIComponent(item.id)}`;
  return `<div class="panel"><p class="err-note">GitHub auto-sync is paused because staff set a manual terminal status.</p>${actionForm(`${base}/github/resume${backSuffix}`, "Resume GitHub sync", true)}</div>`;
}

function renderMergeCandidates(
  detail: ReportDetail,
  base: string,
  backSuffix: string,
  options: ReportDetailRenderOptions,
): string {
  if (!detail.mergeCandidates.length) {
    return `<section class="panel"><h3>Merge duplicate</h3><p class="dim">No active same-type survivor candidates are available.</p></section>`;
  }
  const submitted = options.submitted?.form === "merge" ? options.submitted : undefined;
  return `<section class="panel panel-full"><h3>Merge duplicate</h3>
    <p class="dim">Choose the report that will remain visible. Candidates are ordered by fingerprint, title, category, and recency; staff confirmation is still required.</p>
    <div class="pools">${detail.mergeCandidates
      .map(({ item, reason }) => {
        const issue =
          item.linkedIssueNumber === null ? "not linked" : `issue #${item.linkedIssueNumber}`;
        const submittedReason = submitted?.survivorId === item.id ? submitted.reason : "";
        return `<form class="fields panel" method="post" action="${base}/merge${backSuffix}">
          <input type="hidden" name="survivorId" value="${esc(item.id)}">
          <p><b>${esc(item.title)}</b> ${status(item.status)}</p>
          <p><code>${esc(item.id)}</code></p>
          <p class="dim">Suggested because: ${esc(reason)} · ${item.occurrenceCount} ${item.occurrenceCount === 1 ? "occurrence" : "occurrences"} · ${item.voteCount} ${item.voteCount === 1 ? "vote" : "votes"} · ${esc(issue)}</p>
          <label class="field"><span class="flabel">Merge reason</span><textarea name="reason" maxlength="2000" required>${esc(submittedReason)}</textarea></label>
          <label><input type="checkbox" name="confirmSurvivor" value="${esc(item.id)}" required> Confirm “${esc(item.title)}” remains as the survivor</label>
          <button class="mini-btn" type="submit">Merge into this</button>
        </form>`;
      })
      .join("")}</div>
  </section>`;
}

/** Triage forms (needs-info / dismiss / close-the-loop) render only for these states. */
function triageFormsShown(detail: ReportDetail): boolean {
  const value = detail.item.status;
  return value === "new" || value === "triaged" || value === "linked";
}

function assetLifecycleActive(detail: ReportDetail): boolean {
  return (
    detail.item.type === "asset" &&
    detail.item.visibility === "public" &&
    detail.item.mergedIntoId === null &&
    triageFormsShown(detail)
  );
}

function roadmapFormShown(detail: ReportDetail): boolean {
  const item = detail.item;
  return (
    item.visibility === "public" &&
    (item.type === "feature" || item.type === "asset") &&
    item.status !== "duplicate" &&
    item.status !== "shipped" &&
    item.status !== "declined"
  );
}

function handoffTransitions(
  detail: ReportDetail,
  handoff: ReportDetail["assetHandoffs"][number],
): string[] {
  const active = assetLifecycleActive(detail);
  return handoff.state === "prepared"
    ? active
      ? ["claimed", "rejected", "superseded"]
      : ["rejected", "superseded"]
    : handoff.state === "claimed"
      ? active
        ? ["accepted", "rejected", "superseded"]
        : ["rejected", "superseded"]
      : [];
}

function renderActions(
  detail: ReportDetail,
  githubEnabled: boolean,
  backSuffix: string,
  options: ReportDetailRenderOptions,
): string {
  const item = detail.item;
  if (item.status === "duplicate") {
    const survivor = detail.mergeSurvivor;
    return `<p class="dim">Merged into <a href="/manager/reports/${encodeURIComponent(item.mergedIntoId ?? "")}">${esc(survivor?.title ?? item.mergedIntoId)}</a>${survivor ? ` · <code>${esc(survivor.id)}</code>` : ""}.</p>`;
  }
  if (item.status === "shipped" || item.status === "declined") {
    return `<p class="dim">This report is terminal. Use the audit history's Undo button to reopen it.</p>${renderGitHubSyncControl(detail, backSuffix)}${renderBacklinkRepair(detail, githubEnabled, backSuffix)}`;
  }
  const base = `/manager/reports/${encodeURIComponent(item.id)}`;
  const createdLink = createdGitHubLink(detail);
  const reasonFor = (form: "needs_info" | "dismiss" | "decline"): string =>
    options.submitted?.form === form ? options.submitted.reason : "";
  const submittedIssueNumber =
    options.submitted?.form === "github_link" ? options.submitted.issueNumber : "";
  const issueValue = submittedIssueNumber || (createdLink ? String(createdLink.issueNumber) : "");
  const githubActions = !githubEnabled
    ? `<p class="dim">GitHub App bridge is not configured. DB triage remains available.${createdLink ? ` Retained issue #${createdLink.issueNumber} can be relinked after configuration is restored.` : ""}</p>`
    : item.status === "linked"
      ? `<p class="dim">This report is already linked to its canonical issue.</p>${renderBacklinkRepair(detail, githubEnabled, backSuffix)}`
      : `<div class="actions">
          ${
            createdLink
              ? `<p class="dim">Undo retained GitHub issue #${createdLink.issueNumber}. Relink it here; creating a second issue is disabled.</p>`
              : actionForm(`${base}/github/create${backSuffix}`, "Create canonical issue", true)
          }
          <form method="post" action="${base}/github/link${backSuffix}"><label class="field"><span class="flabel">Existing issue number</span><input name="issueNumber" type="number" min="1" step="1"${issueValue ? ` value="${esc(issueValue)}"` : ""} required></label><button class="mini-btn" type="submit">Link and ensure one bot backlink</button></form>
        </div>`;
  return `<div class="panel panel-full">
    <h2>Triage actions</h2>
    <div class="actions">
      ${item.status === "new" ? actionForm(`${base}/approve${backSuffix}`, "Approve", true) : ""}
    </div>
    <div class="sheet-grid">
      <form class="fields panel" method="post" action="${base}/needs-info${backSuffix}">
        <h3>Needs information</h3>
        <label class="field"><span class="flabel">Question / reason</span><textarea name="reason" maxlength="2000" required>${esc(reasonFor("needs_info"))}</textarea></label>
        <button class="mini-btn" type="submit">Ask reporter</button>
      </form>
      <form class="fields panel" method="post" action="${base}/dismiss${backSuffix}">
        <h3>Dismiss</h3>
        <label class="field"><span class="flabel">Required reason</span><textarea name="reason" maxlength="2000" required>${esc(reasonFor("dismiss"))}</textarea></label>
        <button class="mini-btn" type="submit">Dismiss report</button>
      </form>
      <section class="panel"><h3>Close the loop</h3>
        <form method="post" action="${base}/status${backSuffix}"><input type="hidden" name="status" value="shipped"><button class="mini-btn" type="submit">Mark shipped and notify</button></form>
        <form class="fields" method="post" action="${base}/status${backSuffix}">
          <input type="hidden" name="status" value="declined">
          <label class="field"><span class="flabel">Player-facing decline reason</span><textarea name="reason" maxlength="2000" required>${esc(reasonFor("decline"))}</textarea></label>
          <button class="mini-btn mini-btn-danger" type="submit">Decline and notify</button>
        </form>
      </section>
    </div>
    ${item.status === "linked" ? "" : renderMergeCandidates(detail, base, backSuffix, options)}
    <h3>Canonical GitHub issue</h3>
    ${githubActions}${renderGitHubSyncControl(detail, backSuffix)}
  </div>`;
}

function auditChange(entry: ReportAuditEntry): string {
  if (entry.field && (entry.oldValue !== null || entry.newValue !== null)) {
    const oldValue =
      typeof entry.oldValue === "string" ? entry.oldValue : JSON.stringify(entry.oldValue);
    const newValue =
      typeof entry.newValue === "string" ? entry.newValue : JSON.stringify(entry.newValue);
    return `${esc(entry.field)}: ${esc(oldValue ?? "—")} → ${esc(newValue ?? "—")}`;
  }
  return "State recorded";
}

function renderAudit(itemId: string, entries: ReportAuditEntry[], backSuffix: string): string {
  const reversed = new Set(
    entries
      .map((entry) => entry.reversesAuditId)
      .filter((id): id is bigint => id !== null)
      .map(String),
  );
  const rows = entries
    .map((entry) => {
      const canUndo =
        (UNDOABLE_ACTIONS.has(entry.action) || ROADMAP_UNDOABLE_ACTIONS.has(entry.action)) &&
        !reversed.has(String(entry.id));
      return `<tr id="audit-${entry.id.toString()}">
        <td><time datetime="${esc(entry.createdAt.toISOString())}">${esc(formatDate(entry.createdAt))}</time></td>
        <td>${esc(entry.actor)}</td><td>${esc(entry.action)}</td><td>${auditChange(entry)}</td><td>${esc(entry.reason ?? "—")}</td>
        <td>${
          canUndo
            ? actionForm(
                ROADMAP_UNDOABLE_ACTIONS.has(entry.action)
                  ? `/manager/reports/${encodeURIComponent(itemId)}/roadmap/audit/${entry.id.toString()}/undo${backSuffix}`
                  : `/manager/reports/${encodeURIComponent(itemId)}/audit/${entry.id.toString()}/undo${backSuffix}`,
                "Undo",
              )
            : "—"
        }</td>
      </tr>`;
    })
    .join("");
  return `<div class="table-wrap"><table><thead><tr><th>At (UTC)</th><th>Actor</th><th>Action</th><th>Change</th><th>Reason</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="6" class="dim">No audit events recorded.</td></tr>`}</tbody></table></div>`;
}

function renderRoadmap(
  detail: ReportDetail,
  backSuffix: string,
  options: ReportDetailRenderOptions,
): string {
  if (!roadmapFormShown(detail)) return "";
  const item = detail.item;
  const base = `/manager/reports/${encodeURIComponent(item.id)}`;
  const row = detail.roadmap;
  const submitted = options.submitted?.form === "roadmap" ? options.submitted : undefined;
  const lane = submitted?.lane ?? row?.lane ?? "considering";
  const rank = submitted ? submitted.rank : String(row?.rank ?? 0);
  const publicNote = submitted ? submitted.publicNote : (row?.publicNote ?? "");
  const published = submitted ? submitted.published : Boolean(row?.publishedAt);
  // Optimistic-concurrency token: the row's driver-surfaced
  // millisecond timestamp. Always re-read from the FRESH row, so a 409
  // re-render carries a token that can succeed on resubmit.
  const expectedUpdatedAt = row?.updatedAt.toISOString() ?? "";
  return `<section class="panel panel-full" id="roadmap"><h2>Public roadmap</h2>
    <p class="dim">Curated projection only. Raw votes stay public; weighted signal remains staff-only.</p>
    <form class="fields" method="post" action="${base}/roadmap${backSuffix}">
      <input type="hidden" name="expectedUpdatedAt" value="${esc(expectedUpdatedAt)}">
      <label class="field"><span class="flabel">Lane</span><select name="lane">
        ${["considering", "planned", "in_progress"].map((value) => `<option value="${value}"${lane === value ? " selected" : ""}>${esc(value.replace("_", " "))}</option>`).join("")}
      </select></label>
      <label class="field"><span class="flabel">Manual rank</span><input name="rank" type="number" min="0" value="${esc(rank)}" required></label>
      <label class="field"><span class="flabel">Public note</span><textarea name="publicNote" maxlength="500">${esc(publicNote)}</textarea></label>
      <label><input name="published" type="checkbox"${published ? " checked" : ""}> Published</label>
      <button class="mini-btn mini-btn-primary" type="submit">Save roadmap projection</button>
    </form></section>`;
}

function renderCaptures(detail: ReportDetail, backSuffix: string): string {
  const attachmentByCapture = new Map(
    detail.attachments.map((attachment) => [attachment.captureId, attachment]),
  );
  const rows = detail.captures
    .map((capture) => {
      const attachment = attachmentByCapture.get(capture.id);
      const diagnostics = capture.diagnostics?.entries.length ?? 0;
      const evidence =
        attachment?.state === "ready"
          ? `<a href="/manager/reports/${encodeURIComponent(detail.item.id)}/evidence/${encodeURIComponent(attachment.id)}.png" target="_blank" rel="noopener">View staff-only screenshot</a>
             <form method="post" action="/manager/reports/${encodeURIComponent(detail.item.id)}/evidence/${encodeURIComponent(attachment.id)}/purge${backSuffix}" class="inline-form"><label><input type="checkbox" name="confirmPurge" value="${esc(attachment.id)}" required> Confirm this evidence is purged permanently</label><button class="mini-btn mini-btn-danger" type="submit">Purge evidence</button></form>`
          : attachment
            ? esc(attachment.state)
            : "—";
      return `<tr><td>${esc(formatDate(capture.createdAt))}</td><td>${esc(capture.roomId ?? "—")}</td><td>${esc(capture.buildId ?? "—")}</td><td>${diagnostics}</td><td>${evidence}</td></tr>`;
    })
    .join("");
  return `<section class="panel panel-full" id="captures"><h2>Submission captures</h2>
    <p class="dim">Diagnostics describe the report panel iframe only. Evidence never appears on public, roadmap, Dispatches, or GitHub surfaces.</p>
    <div class="table-wrap"><table><thead><tr><th>At (UTC)</th><th>Room</th><th>Build</th><th>Panel diagnostics</th><th>Evidence</th></tr></thead><tbody>${rows || `<tr><td colspan="5" class="dim">No captures.</td></tr>`}</tbody></table></div>
  </section>`;
}

function renderAssetRouting(
  detail: ReportDetail,
  backSuffix: string,
  options: ReportDetailRenderOptions,
): string {
  if (detail.item.type !== "asset") return "";
  const base = `/manager/reports/${encodeURIComponent(detail.item.id)}`;
  const active = assetLifecycleActive(detail);
  const route = detail.assetRequest?.route ?? "world_prop";
  const template = JSON.stringify(
    {
      approval: "approved",
      route,
      curatorBrief: "Staff-written, PII-reviewed instructions for the asset curator.",
      provenance: {
        sourceLane: "reference_only",
        sourceUrls: ["https://example.invalid/origin"],
        offeredLicenseIds: ["CC-BY-4.0"],
        electedLicenseId: "CC-BY-4.0",
        licenseEvidenceUrls: ["https://example.invalid/license"],
        authors: ["Verified author"],
        attributionUrls: ["https://example.invalid/credit"],
      },
    },
    null,
    2,
  );
  const submitted = options.submitted;
  const approveSubmitted = submitted?.form === "asset_review_approve" ? submitted : undefined;
  const rejectSubmitted = submitted?.form === "asset_review_reject" ? submitted : undefined;
  const classifySubmitted = submitted?.form === "asset_classify" ? submitted : undefined;
  const handoffSubmitted = submitted?.form === "handoff_state" ? submitted : undefined;
  const reviews = detail.assetReviews
    .map(
      (review) =>
        `<tr><td>${review.id.toString()}</td><td>${esc(review.decision)}</td><td>${esc(review.route)}</td><td>${esc(review.policyVersion)}</td><td>${esc(formatDate(review.createdAt))}</td></tr>`,
    )
    .join("");
  const handoffs = detail.assetHandoffs
    .map((handoff) => {
      const transitions = handoffTransitions(detail, handoff);
      const submittedHere =
        handoffSubmitted?.handoffId === handoff.id ? handoffSubmitted : undefined;
      const submittedState =
        submittedHere && transitions.includes(submittedHere.state) ? submittedHere.state : "";
      // No default-selected destructive transition (D3/R4): the first option is a
      // disabled placeholder, so a misclick cannot record `claimed`.
      const controls = transitions.length
        ? `<form method="post" action="${base}/asset/handoffs/${encodeURIComponent(handoff.id)}/state${backSuffix}"><select name="state" required aria-label="Handoff transition"><option value="" disabled${submittedState ? "" : " selected"}>choose…</option>${transitions.map((next) => `<option value="${next}"${submittedState === next ? " selected" : ""}>${next}</option>`).join("")}</select><input name="reason" placeholder="Reason (required for rejected / superseded)" value="${esc(submittedHere?.reason ?? "")}"><button class="mini-btn" type="submit">Record handoff state</button></form>`
        : `<span class="dim">Closed</span>`;
      return `<tr><td><a href="${base}/asset/handoffs/${encodeURIComponent(handoff.id)}.json">${esc(handoff.id)}</a></td><td>${esc(handoff.route)}</td><td>${esc(handoff.state)}</td><td><code>${esc(handoff.payloadSha256)}</code></td><td>${controls}</td></tr>`;
    })
    .join("");
  const classification =
    active && detail.assetRequest?.classificationState === "needs_manual_classification"
      ? `<form class="fields panel" method="post" action="${base}/asset/classify${backSuffix}">
        <h3>Classify legacy request</h3>
        <p class="dim">Legacy rows stay blocked until staff explicitly choose the curator lane and record the intended use.</p>
        <label class="field"><span class="flabel">Curator lane</span><select name="route" required><option value="world_prop"${classifySubmitted?.route === "avatar_layer" ? "" : " selected"}>World prop</option><option value="avatar_layer"${classifySubmitted?.route === "avatar_layer" ? " selected" : ""}>Avatar layer</option></select></label>
        <label class="field"><span class="flabel">Placement and intended use</span><textarea name="placementUse" maxlength="1000" required>${esc(classifySubmitted?.placementUse ?? "")}</textarea></label>
        <label class="field"><span class="flabel">Classification reason</span><textarea name="reason" maxlength="2000" required>${esc(classifySubmitted?.reason ?? "")}</textarea></label>
        <button class="mini-btn mini-btn-primary" type="submit">Record classification</button>
      </form>`
      : "";
  const lifecycleControls = active
    ? `<div class="sheet-grid">
      <form class="fields panel" method="post" action="${base}/asset/review${backSuffix}">
        <h3>Approve vetted provenance</h3><input type="hidden" name="decision" value="approved">
        <label class="field"><span class="flabel">Approved review JSON</span><textarea name="reviewJson" maxlength="20000" rows="14" required>${esc(approveSubmitted?.reviewJson ?? template)}</textarea></label>
        <label class="field"><span class="flabel">Review reason</span><textarea name="reason" maxlength="2000" required>${esc(approveSubmitted?.reason ?? "")}</textarea></label>
        <button class="mini-btn" type="submit">Append approved review</button>
      </form>
      <form class="fields panel" method="post" action="${base}/asset/review${backSuffix}">
        <h3>Reject provenance</h3><input type="hidden" name="decision" value="rejected">
        <label class="field"><span class="flabel">Curator note</span><textarea name="curatorBrief" maxlength="2000" required>${esc(rejectSubmitted?.curatorBrief ?? "")}</textarea></label>
        <label class="field"><span class="flabel">Required reason</span><textarea name="reason" maxlength="2000" required>${esc(rejectSubmitted?.reason ?? "")}</textarea></label>
        <button class="mini-btn" type="submit">Append rejection</button>
      </form>
    </div>
    ${actionForm(`${base}/asset/handoff${backSuffix}`, "Prepare digest-bound curator handoff", true)}`
    : `<p class="err-note">This request is hidden, merged, or terminal. New classification, review, preparation, claim, and acceptance are disabled; an open handoff may only be rejected or superseded.</p>`;
  return `<section class="panel panel-full" id="asset-handoff"><h2>License-vetted asset handoff</h2>
    <p class="dim">Classification: ${esc(detail.assetRequest?.classificationState ?? "missing")} · route: ${esc(detail.assetRequest?.route ?? "unclassified")}. Preparing or accepting a handoff does not generate, import, publish, upload, transfer, activate, or mark the request shipped.</p>
    ${classification}
    ${lifecycleControls}
    <h3>Reviews</h3><div class="table-wrap"><table><thead><tr><th>ID</th><th>Decision</th><th>Route</th><th>Policy</th><th>At</th></tr></thead><tbody>${reviews || `<tr><td colspan="5">No reviews.</td></tr>`}</tbody></table></div>
    <h3>Handoffs</h3><div class="table-wrap"><table><thead><tr><th>ID</th><th>Route</th><th>State</th><th>Digest</th><th>Transition</th></tr></thead><tbody>${handoffs || `<tr><td colspan="5">No handoffs.</td></tr>`}</tbody></table></div>
  </section>`;
}

/** Validation-failure banner: rendered above the page so
 * a 400/409 keeps the staffer on the same detail page with an explicit alert. */
function failureNotice(options: ReportDetailRenderOptions): string {
  return options.error
    ? `<p class="err-note" role="alert"><b>${esc(options.error.title)}</b> ${esc(options.error.message)} Your submitted values are preserved below; review the latest state and try again.</p>`
    : "";
}

/**
 * D1 backstop: when a failure re-render can no longer show the form the values
 * were typed into (the state moved on and the form is gone), echo the typed
 * text verbatim so a 2000-char reason or 20k review JSON is never discarded.
 */
function submittedEcho(
  detail: ReportDetail,
  githubEnabled: boolean,
  options: ReportDetailRenderOptions,
): string {
  const submitted = options.submitted;
  if (!submitted || !options.error) return "";
  const lost: Array<[string, string]> = [];
  const keep = (label: string, value: string, shown: boolean): void => {
    if (!shown && value) lost.push([label, value]);
  };
  const triage = triageFormsShown(detail);
  switch (submitted.form) {
    case "needs_info":
      keep("Question / reason", submitted.reason, triage);
      break;
    case "dismiss":
      keep("Dismiss reason", submitted.reason, triage);
      break;
    case "decline":
      keep("Player-facing decline reason", submitted.reason, triage);
      break;
    case "merge":
      keep(
        "Merge reason",
        submitted.reason,
        triage &&
          detail.item.status !== "linked" &&
          detail.mergeCandidates.some((candidate) => candidate.item.id === submitted.survivorId),
      );
      break;
    case "github_link":
      keep(
        "Existing issue number",
        submitted.issueNumber,
        githubEnabled && triage && detail.item.status !== "linked",
      );
      break;
    case "roadmap":
      keep("Public note", submitted.publicNote, roadmapFormShown(detail));
      break;
    case "asset_classify": {
      const shown =
        assetLifecycleActive(detail) &&
        detail.assetRequest?.classificationState === "needs_manual_classification";
      keep("Placement and intended use", submitted.placementUse, shown);
      keep("Classification reason", submitted.reason, shown);
      break;
    }
    case "asset_review_approve": {
      const shown = assetLifecycleActive(detail);
      keep("Approved review JSON", submitted.reviewJson, shown);
      keep("Review reason", submitted.reason, shown);
      break;
    }
    case "asset_review_reject": {
      const shown = assetLifecycleActive(detail);
      keep("Curator note", submitted.curatorBrief, shown);
      keep("Rejection reason", submitted.reason, shown);
      break;
    }
    case "handoff_state": {
      const handoff = detail.assetHandoffs.find((row) => row.id === submitted.handoffId);
      const shown =
        detail.item.type === "asset" &&
        Boolean(handoff) &&
        handoffTransitions(detail, handoff!).length > 0;
      keep("Handoff reason", submitted.reason, shown);
      break;
    }
  }
  if (!lost.length) return "";
  return `<div class="panel rail-warn"><p class="dim">The action did not run and its form is no longer available on this page. Your submitted text is preserved here — copy it before retrying.</p>${lost
    .map(([label, value]) => `<p class="flabel">${esc(label)}</p><pre>${esc(value)}</pre>`)
    .join("")}</div>`;
}

export function renderReportDetail(
  detail: ReportDetail,
  githubEnabled: boolean,
  query: ReportAdminNoticeQuery = {},
  options: ReportDetailRenderOptions = {},
): string {
  const item = detail.item;
  const back = reportBackQuery(query.back);
  const backSuffix = backSuffixFor(back);
  const comments = detail.comments
    .map(
      (comment) =>
        `<article class="panel"><p>${esc(comment.body)}</p><p class="dim">Retained from ${esc(comment.persona)} · ${esc(formatDate(comment.createdAt))} UTC</p></article>`,
    )
    .join("");
  const reporters = detail.reporters
    .map(
      (reporter) =>
        `<li>${esc(reporter.persona)} <span class="dim">(${esc(reporter.authentikSub)})</span></li>`,
    )
    .join("");
  const cluster = detail.linkedIssueCluster;
  return `<p class="back-link"><a href="/manager/reports${back ? `?${esc(back)}` : ""}">← Reports</a></p>
    ${failureNotice(options)}
    ${submittedEcho(detail, githubEnabled, options)}
    ${notice(query, detail)}
    <div class="panel">
      <div class="facts"><span>Type <b>${esc(item.type)}</b></span><span>Status ${status(item.status)}</span><span>Visibility <b>${esc(item.visibility)}</b></span><span>Category <b>${esc(item.category)}</b></span></div>
      <h2>${esc(item.title)}</h2>
      <p>${esc(item.body)}</p>
      <div class="field"><label class="flabel" for="report-id">Report ID</label><input id="report-id" value="${esc(item.id)}" readonly></div>
      <div class="facts"><span>Room <b>${esc(item.roomId ?? "not captured")}</b></span><span>Build <b>${esc(item.buildId ?? "not captured")}</b></span><span>Coordinates <b>${item.coords ? `${item.coords.x}, ${item.coords.y}` : "not captured"}</b></span><span>User agent <b>${esc(item.userAgent ?? "not captured")}</b></span><span>Votes <b>${item.voteCount}</b></span><span>Weighted staff signal <b>${item.weightedSignal}</b></span><span>Occurrences <b>${item.occurrenceCount}</b></span>${cluster ? `<span>Linked issue reports <b>${cluster.reportCount}</b></span><span>Linked issue occurrences <b>${cluster.occurrenceCount}</b></span>` : ""}<span>GitHub sync <b>${esc(item.githubSyncMode)} / ${esc(item.statusSource)}</b></span></div>
      ${item.referenceImageRef ? `<p><b>Staff-only asset reference:</b> ${esc(item.referenceImageRef)}</p>` : ""}
      ${item.licenseNote ? `<p><b>Source / license note:</b> ${esc(item.licenseNote)}</p>` : ""}
      ${item.linkedIssueNumber ? `<p><b>Canonical issue:</b> #${item.linkedIssueNumber} <span class="dim">(${esc(item.linkedIssueNodeId)}${cluster ? ` · ${cluster.reportCount} ${cluster.reportCount === 1 ? "report" : "reports"} · ${cluster.occurrenceCount} ${cluster.occurrenceCount === 1 ? "occurrence" : "occurrences"}` : ""})</span></p>` : ""}
      ${item.declineReason ? `<p><b>Decline reason:</b> ${esc(item.declineReason)}</p>` : ""}
    </div>
    ${renderCaptures(detail, backSuffix)}
    ${renderRoadmap(detail, backSuffix, options)}
    ${renderAssetRouting(detail, backSuffix, options)}
    <div class="sheet-grid">
      <section class="panel"><h2>Reporters</h2><ul>${reporters || `<li class="dim">No reporter rows.</li>`}</ul></section>
      <section class="panel"><h2>Retained wording</h2>${comments || `<p class="dim">No merged wording.</p>`}</section>
    </div>
    ${renderActions(detail, githubEnabled, backSuffix, options)}
    <div class="panel panel-full" id="audit"><h2>Append-only audit</h2>${renderAudit(item.id, detail.audit, backSuffix)}</div>`;
}
