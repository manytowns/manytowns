import type { FastifyInstance, FastifyReply } from "fastify";
import type { ApiConfig } from "../../config.ts";
import type {
  RegistryAuditFeedEntry,
  RegistryAuditFeedFilter,
  RegistryAuditFeedResult,
  RegistryAuditFeedService,
} from "../../asset-registry/audit-feed.ts";
import { esc } from "../_layout.ts";
import { managerLayout } from "./pages.ts";

export const REGISTRY_AUDIT_ADMIN_BASE_PATH = "/assets/registry-changes";
export const REGISTRY_AUDIT_ADMIN_PAGE_SIZE = 50;

export interface RegistryAuditRouteQuery {
  actor?: string | string[];
  action?: string | string[];
  from?: string | string[];
  to?: string | string[];
  snapshot?: string | string[];
  page?: string | string[];
}

export interface RegistryAuditPageFilter {
  actor: string;
  action: string;
  from: string;
  to: string;
  snapshot: string;
  page: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const ACTION_CONTROL = /[\u0000-\u001f\u007f]/u;
const MAX_AUDIT_ID = 9_223_372_036_854_775_807n;

function queryText(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[value.length - 1] ?? "";
  return value ?? "";
}

function calendarDate(value: string): string {
  const trimmed = value.trim();
  if (!ISO_DATE.test(trimmed)) return "";
  const parsed = new Date(`${trimmed}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === trimmed
    ? trimmed
    : "";
}

function positivePage(value: string): number {
  if (!/^\d+$/u.test(value)) return 1;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? Math.min(1_000_000, Math.max(1, parsed)) : 1;
}

function snapshotId(value: string): string {
  const trimmed = value.trim();
  if (!/^\d{1,19}$/u.test(trimmed)) return "";
  const parsed = BigInt(trimmed);
  return parsed <= MAX_AUDIT_ID ? parsed.toString() : "";
}

export function normalizeRegistryAuditQuery(
  query: RegistryAuditRouteQuery,
): RegistryAuditPageFilter {
  const rawActor = queryText(query.actor).trim();
  const rawAction = queryText(query.action).trim();
  return {
    actor: rawActor === "system" || UUID.test(rawActor) ? rawActor : "",
    action: rawAction.length <= 200 && !ACTION_CONTROL.test(rawAction) ? rawAction : "",
    from: calendarDate(queryText(query.from)),
    to: calendarDate(queryText(query.to)),
    snapshot: snapshotId(queryText(query.snapshot)),
    page: positivePage(queryText(query.page)),
  };
}

function startOfUtcDate(value: string): Date | undefined {
  return value ? new Date(`${value}T00:00:00.000Z`) : undefined;
}

function dayAfterUtcDate(value: string): Date | undefined {
  if (!value) return undefined;
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date;
}

function serviceFilter(filter: RegistryAuditPageFilter): RegistryAuditFeedFilter {
  return {
    ...(filter.actor === "system"
      ? { actorKind: "system" as const }
      : filter.actor
        ? { actorPlayerId: filter.actor }
        : {}),
    ...(filter.action ? { action: filter.action } : {}),
    ...(startOfUtcDate(filter.from) ? { createdFrom: startOfUtcDate(filter.from) } : {}),
    ...(dayAfterUtcDate(filter.to) ? { createdBefore: dayAfterUtcDate(filter.to) } : {}),
    ...(filter.snapshot ? { maxAuditId: BigInt(filter.snapshot) } : {}),
    page: filter.page,
    pageSize: REGISTRY_AUDIT_ADMIN_PAGE_SIZE,
  };
}

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header("Cache-Control", "no-store");
}

function selected(current: string, value: string): string {
  return current === value ? " selected" : "";
}

function actorOptions(result: RegistryAuditFeedResult, filter: RegistryAuditPageFilter): string {
  const knownActor = result.actors.some(({ id }) => id === filter.actor);
  const unknown =
    filter.actor && filter.actor !== "system" && !knownActor
      ? `<option value="${esc(filter.actor)}" selected>Unavailable player (${esc(filter.actor)})</option>`
      : "";
  return `<option value="">all actors</option><option value="system"${selected(filter.actor, "system")}>system</option>${unknown}${result.actors
    .map(
      ({ id, displayName }) =>
        `<option value="${esc(id)}"${selected(filter.actor, id)}>${esc(displayName)}</option>`,
    )
    .join("")}`;
}

function actionOptions(result: RegistryAuditFeedResult, filter: RegistryAuditPageFilter): string {
  const knownAction = result.actions.includes(filter.action);
  const unknown =
    filter.action && !knownAction
      ? `<option value="${esc(filter.action)}" selected>${esc(filter.action)}</option>`
      : "";
  return `<option value="">all actions</option>${unknown}${result.actions
    .map(
      (action) =>
        `<option value="${esc(action)}"${selected(filter.action, action)}>${esc(action)}</option>`,
    )
    .join("")}`;
}

function renderFilters(result: RegistryAuditFeedResult, filter: RegistryAuditPageFilter): string {
  return `<form method="get" action="/manager${REGISTRY_AUDIT_ADMIN_BASE_PATH}" class="toolbar">
    <label class="field"><span class="flabel">Actor</span><select name="actor">${actorOptions(result, filter)}</select></label>
    <label class="field"><span class="flabel">Action</span><select name="action">${actionOptions(result, filter)}</select></label>
    <label class="field"><span class="flabel">From (UTC)</span><input name="from" type="date" value="${esc(filter.from)}"></label>
    <label class="field"><span class="flabel">Through (UTC)</span><input name="to" type="date" value="${esc(filter.to)}"></label>
    <div class="actions"><button class="mini-btn mini-btn-primary" type="submit">Apply</button><a class="mini-link" href="/manager${REGISTRY_AUDIT_ADMIN_BASE_PATH}">clear</a></div>
  </form>`;
}

function feedParams(filter: RegistryAuditPageFilter, page: number): URLSearchParams {
  const query = new URLSearchParams();
  if (filter.actor) query.set("actor", filter.actor);
  if (filter.action) query.set("action", filter.action);
  if (filter.from) query.set("from", filter.from);
  if (filter.to) query.set("to", filter.to);
  if (filter.snapshot) query.set("snapshot", filter.snapshot);
  if (page > 1) query.set("page", String(page));
  return query;
}

function feedHref(filter: RegistryAuditPageFilter, page: number): string {
  const query = feedParams(filter, page).toString();
  return `/manager${REGISTRY_AUDIT_ADMIN_BASE_PATH}${query ? `?${query}` : ""}`;
}

function renderPagination(
  result: RegistryAuditFeedResult,
  filter: RegistryAuditPageFilter,
): string {
  const totalPages = Math.max(1, Math.ceil(result.total / Math.max(1, result.pageSize)));
  if (totalPages <= 1) return "";
  const previous =
    result.page > 1
      ? `<a class="mini-btn" rel="prev" href="${esc(feedHref(filter, result.page - 1))}">← previous</a>`
      : "";
  const next =
    result.page < totalPages
      ? `<a class="mini-btn" rel="next" href="${esc(feedHref(filter, result.page + 1))}">next →</a>`
      : "";
  return `<nav class="actions" aria-label="Registry change pages">${previous}<span class="dim">page ${result.page} of ${totalPages}</span>${next}</nav>`;
}

function formatDate(value: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(value);
}

function timeElement(value: Date): string {
  return `<time datetime="${esc(value.toISOString())}">${esc(formatDate(value))}</time>`;
}

function conciseValue(value: unknown): string {
  if (value === undefined || value === null) return "—";
  if (typeof value === "string") return value;
  let rendered: string;
  try {
    rendered = JSON.stringify(value) ?? String(value);
  } catch {
    rendered = String(value);
  }
  return rendered.length > 500 ? `${rendered.slice(0, 497)}…` : rendered;
}

function auditChange(entry: RegistryAuditFeedEntry): string {
  if (entry.field) {
    return `<code>${esc(entry.field)}</code>: ${esc(conciseValue(entry.oldValue))} → ${esc(conciseValue(entry.newValue))}`;
  }
  if (entry.fromState || entry.toState) {
    return `${esc(conciseValue(entry.fromState))} → ${esc(conciseValue(entry.toState))}`;
  }
  return "—";
}

function assetCell(entry: RegistryAuditFeedEntry): string {
  const typeLabel =
    entry.assetType === "avatar_layer"
      ? "avatar"
      : entry.assetType === "world_prop"
        ? "prop"
        : "deleted asset";
  const label = entry.assetDisplayName ?? entry.assetManifestKey ?? entry.assetId;
  const href =
    entry.assetType === "avatar_layer"
      ? `/manager/assets/avatars/${encodeURIComponent(entry.assetId)}`
      : entry.assetType === "world_prop"
        ? `/manager/assets/props/${encodeURIComponent(entry.assetId)}`
        : null;
  const name = href
    ? `<a class="row-name" href="${esc(href)}"><b>${esc(label)}</b></a>`
    : `<b>${esc(label)}</b>`;
  const identity = entry.assetManifestKey
    ? `<code>${esc(entry.assetManifestKey)}</code>`
    : `<code>${esc(entry.assetId)}</code>`;
  return `${name}<br>${identity}<br><span class="status status-source">${typeLabel}</span>`;
}

function renderRows(items: RegistryAuditFeedEntry[]): string {
  if (!items.length) return `<p class="notes">No registry changes match these filters.</p>`;
  return `<div class="table-wrap"><table>
    <thead><tr><th>At</th><th>Asset</th><th>Actor</th><th>Action</th><th>Change</th><th>Reason</th></tr></thead>
    <tbody>${items
      .map(
        (entry) =>
          `<tr><td>${timeElement(entry.at)}</td><td>${assetCell(entry)}</td><td>${esc(entry.actor)}</td><td><code>${esc(entry.action)}</code></td><td>${auditChange(entry)}</td><td>${esc(entry.reason ?? "—")}</td></tr>`,
      )
      .join("\n")}</tbody>
  </table></div>`;
}

export function renderRegistryAuditFeed(
  result: RegistryAuditFeedResult,
  filter: RegistryAuditPageFilter,
): string {
  return `<p class="page-tools"><a class="mini-link" href="/manager/assets/avatars">← Avatar catalog</a> <a class="mini-link" href="/manager/assets/props">Prop catalog</a></p>
  <div class="section-head"><h2>Recent registry changes</h2><p>Read-only, cross-asset view of the immutable registry ledger. Dates use UTC.</p></div>
  <p class="statline"><b>${result.total}</b> matching registry change${result.total === 1 ? "" : "s"}</p>
  ${renderFilters(result, filter)}
  ${renderRows(result.items)}
  ${renderPagination(result, filter)}`;
}

/** Register inside the manager's existing trusted-identity and origin-checked scope. */
export function registerRegistryAuditRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  service: RegistryAuditFeedService,
): void {
  app.get<{ Querystring: RegistryAuditRouteQuery }>(
    REGISTRY_AUDIT_ADMIN_BASE_PATH,
    async (request, reply) => {
      const filter = normalizeRegistryAuditQuery(request.query);
      const result = await service.listRegistryAudit(serviceFilter(filter));
      return noStore(reply)
        .type("text/html")
        .send(
          managerLayout(
            config,
            "Recent registry changes",
            renderRegistryAuditFeed(result, {
              ...filter,
              snapshot: result.snapshotMaxId,
              page: result.page,
            }),
          ),
        );
    },
  );
}
