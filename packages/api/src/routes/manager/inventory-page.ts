import { esc } from "../_layout.ts";
import {
  groupInventory,
  type DbRoomInv,
  type DriftStatus,
  type InventoryRow,
  playerReachability,
  type Reachability,
  type RoomsInventoryFilter,
  type WorldGroup,
} from "./inventory.ts";
import type { ServableMapsResult } from "./map-storage.ts";

// `rail` is the semantic row-edge class (P5): drift states that need action get a
// left rail so they're scannable down the gutter of a populated table; healthy
// "served" rows stay unrailed to avoid noise; retired is neutral (not an error).
const STATUS_META: Record<DriftStatus, { label: string; cls: string; hint: string; rail: string }> =
  {
    ok: { label: "served", cls: "status-active", hint: "registered + servable", rail: "" },
    retired: {
      label: "retired",
      cls: "status-retired",
      hint: "soft-deleted from the registry",
      rail: "rail-neutral",
    },
    "registered-not-served": {
      label: "no map",
      cls: "status-warn",
      hint: "in the registry, but map-storage isn't serving it",
      rail: "rail-warn",
    },
    "built-not-registered": {
      label: "unregistered",
      cls: "status-warn",
      hint: "servable, but no registry row",
      rail: "rail-warn",
    },
  };

const EMPTY_FILTER: RoomsInventoryFilter = {
  q: "",
  status: "",
  world: "",
  visibility: "",
  source: "",
  policy: "",
  reach: "",
};

function renderReachChip(reach: Reachability): string {
  if (reach.state === "reachable")
    return `<span class="status status-active" title="Players can arrive: public room, public hub, active default world">players: yes</span>`;
  if (reach.state === "behind-door")
    return `<span class="status status-source" title="A door leads here. Players get in only through it, whatever the room's visibility.">behind a door</span>`;
  if (reach.state === "module-gated")
    return `<span class="status status-source" title="Module room — arrival is gated by signups, not the registry conjunction">module-gated</span>`;
  return `<span class="status status-warn" title="Players are refused at the arrival gate">players: no — ${esc(reach.reason)}</span>`;
}

function renderPolicyChip(room: DbRoomInv): string {
  if (room.overlayPolicy === "merge")
    return `<span class="status status-active" title="In-game staff edits survive releases (merged during preparation)">merge</span>`;
  if (room.overlayPolicy === "frozen")
    return `<span class="status status-active" title="Staff own the whole overlay; the served WAM ships as-is">frozen</span>`;
  return `<span class="status status-warn" title="In-game staff edits to this room are WIPED at the next release">regenerate</span>`;
}

function flags(room: DbRoomInv): string {
  return [
    room.isEntry ? "entry" : "",
    room.isListed ? "" : "unlisted",
    room.editorVisible ? "" : "no-editor",
  ]
    .filter(Boolean)
    .join(" ");
}

function renderRoomActions(room: DbRoomInv): string {
  const roomId = encodeURIComponent(room.id);
  const roomName = esc(room.name);
  const lifecycle = room.retiredAt
    ? `<form method="post" action="/manager/rooms/${roomId}/restore"><button class="mini-btn" type="submit" aria-label="Restore ${roomName}">restore</button></form>`
    : `<a class="mini-link" href="/manager/rooms/${roomId}/edit#lifecycle" aria-label="Retire ${roomName}">retire…</a>`;
  const map = room.mapPlanId
    ? `<a class="mini-link" href="/manager/maps/${esc(room.mapPlanId)}" aria-label="Open the map ${roomName} is drawn on">map</a>`
    : "";
  return `<div class="actions"><a class="mini-link" href="/manager/rooms/${roomId}/edit">edit</a>${map}${lifecycle}</div>`;
}

function renderRoomRow(r: InventoryRow, arrivalPath?: string | null): string {
  const room = r.room!;
  const s = STATUS_META[r.status];
  const f = flags(room);
  const rowCls = [room.retiredAt ? "dim" : "", s.rail].filter(Boolean).join(" ");
  return `<tr id="room-${esc(room.id)}"${rowCls ? ` class="${rowCls}"` : ""}>
    <td><input type="checkbox" name="ids" value="${esc(room.id)}" form="rooms-bulk" aria-label="Select ${esc(room.name)} for a bulk action"></td>
    <td><b>${esc(room.name)}</b>${room.path === arrivalPath ? ` <span class="status status-active" title="START_ROOM_URL points here — every player arrives in this room; retire and staff-flip are guarded">arrival</span>` : ""}${r.servedName && r.servedName !== room.name ? `<br><span class="dim">served: ${esc(r.servedName)}</span>` : ""}</td>
    <td><code>${esc(room.path)}</code></td>
    <td><span class="status status-source">${esc(room.source)}</span></td>
    <td>${esc(room.visibility)}${f ? ` <span class="dim">${esc(f)}</span>` : ""}</td>
    <td>${renderReachChip(playerReachability(room))}</td>
    <td>${renderPolicyChip(room)}</td>
    <td><span class="status ${s.cls}" title="${esc(s.hint)}">${esc(s.label)}</span></td>
    <td>${renderRoomActions(room)}</td>
  </tr>`;
}

function renderRoomTable(rows: InventoryRow[], arrivalPath?: string | null): string {
  return `<div class="table-wrap"><table>
    <thead><tr><th aria-label="Select"></th><th>Room</th><th>Path</th><th>Source</th><th>Visibility</th><th>Players</th><th>Overlay</th><th>Status</th><th></th></tr></thead>
    <tbody>${rows.map((r) => renderRoomRow(r, arrivalPath)).join("\n")}</tbody>
  </table></div>`;
}

/** The locked-doors incident class: a hub whose ACTIVE rooms disagree on
 * player reachability (town open, interiors staff-gated) gets an explicit
 * warning line instead of relying on someone reading every row. */
function renderHubMixedWarning(rows: InventoryRow[]): string {
  const active = rows.filter((r) => r.room && !r.room.retiredAt && r.room.source !== "module");
  if (active.length < 2) return "";
  const states = new Set(active.map((r) => playerReachability(r.room!).state));
  if (!(states.has("reachable") && states.has("blocked"))) return "";
  const blocked = active.filter((r) => playerReachability(r.room!).state === "blocked");
  return `<p class="freeze-banner" role="note"><b>Mixed player access in this hub.</b> ${blocked.length} of ${active.length} active rooms are unreachable by players (${esc(
    blocked
      .slice(0, 4)
      .map((r) => r.room!.name)
      .join(", "),
  )}${blocked.length > 4 ? ", …" : ""}) — players can enter the hub but bounce off these doors.</p>`;
}

function renderWorldSection(w: WorldGroup, arrivalPath?: string | null): string {
  const hubBlocks = w.hubs
    .map(
      (h) =>
        `<h3>${esc(h.name)} <span class="dim">· ${h.rows.length}</span></h3>${renderHubMixedWarning(h.rows)}${renderRoomTable(h.rows, arrivalPath)}`,
    )
    .join("\n");
  const noHubBlock = w.noHub.length
    ? `<h3>No hub <span class="dim">· ${w.noHub.length}</span></h3>${renderRoomTable(w.noHub, arrivalPath)}`
    : "";
  return `<div class="section-head"><h2>${esc(w.name)}</h2><p class="dim">world · ${esc(w.slug)}</p></div>${hubBlocks}${noHubBlock}`;
}

function renderOrphanSection(orphans: InventoryRow[]): string {
  const body = orphans
    .map(
      (r) => `<tr>
      <td><code>${esc(r.path)}</code></td>
      <td>${esc(r.servedName ?? "—")}</td>
      <td><a class="mini-btn" href="/manager/rooms/new?path=${encodeURIComponent(r.path)}">register</a></td>
    </tr>`,
    )
    .join("\n");
  return `<div class="section-head"><h2>Unregistered maps</h2><p>Servable in map-storage but not in the registry — register to make them navigable.</p></div>
  <div class="table-wrap"><table>
    <thead><tr><th>Path</th><th>Served name</th><th></th></tr></thead>
    <tbody>${body}</tbody>
  </table></div>`;
}

/** The inventory URL for a filter state — statline counts and the toolbar's clear
 * link route through it so q/world context survives a status pivot. */
function roomsFilterHref(filter: RoomsInventoryFilter, status: DriftStatus | ""): string {
  const params = new URLSearchParams();
  if (filter.q) params.set("q", filter.q);
  if (status) params.set("status", status);
  if (filter.world) params.set("world", filter.world);
  if (filter.visibility) params.set("visibility", filter.visibility);
  if (filter.source) params.set("source", filter.source);
  if (filter.policy) params.set("policy", filter.policy);
  if (filter.reach) params.set("reach", filter.reach);
  const query = params.toString();
  return `/manager/rooms${query ? `?${query}` : ""}`;
}

/** The prop-assets bulk idiom on rooms: checkboxes across every hub table
 * post to one form via the form= attribute; retire shares one reason. The
 * arrival room is route-side excluded from staff-flip/retire (skipped). */
function renderBulkBar(): string {
  return `<form method="post" action="/manager/rooms/bulk" id="rooms-bulk" class="toolbar" data-confirm="Apply this bulk action to every checked room?">
    <label class="field"><span class="flabel">Bulk action</span><select name="action">
      <option value="set-visibility-public">visibility → public</option>
      <option value="set-visibility-staff">visibility → staff</option>
      <option value="set-listed">list in travel</option>
      <option value="set-unlisted">unlist from travel</option>
      <option value="retire">retire…</option>
    </select></label>
    <label class="field"><span class="flabel">Retire reason (bulk retire only)</span><input name="reason" maxlength="1000" placeholder="required for retire"></label>
    <div class="actions"><button class="mini-btn mini-btn-danger" type="submit">Apply to checked</button></div>
  </form>`;
}

function renderBulkNotice(query: InventoryNoticeQuery): string {
  const q = query as InventoryNoticeQuery & { bulkUpdated?: string; bulkSkipped?: string };
  if (q.bulkUpdated === undefined) return "";
  const updated = Number(q.bulkUpdated) || 0;
  const skipped = Number(q.bulkSkipped) || 0;
  return `<p class="ok-note">Bulk action applied to ${updated} room${updated === 1 ? "" : "s"}${
    skipped ? ` — ${skipped} skipped (arrival room or already retired)` : ""
  }.</p>`;
}

function renderRoomsToolbar(filter: RoomsInventoryFilter, worldOptions: string[]): string {
  const statusOption = (value: DriftStatus) =>
    `<option value="${value}"${filter.status === value ? " selected" : ""}>${STATUS_META[value].label}</option>`;
  const worldOpts = worldOptions
    .map(
      (slug) =>
        `<option value="${esc(slug)}"${filter.world === slug ? " selected" : ""}>${esc(slug)}</option>`,
    )
    .join("");
  const more = filter.world || filter.visibility || filter.source || filter.policy || filter.reach;
  return `<form method="get" action="/manager/rooms" class="toolbar">
    <label class="field"><span class="flabel">Search</span><input name="q" value="${esc(filter.q)}" placeholder="room name or path"></label>
    <label class="field"><span class="flabel">Status</span><select name="status"><option value="">all</option>${statusOption("ok")}${statusOption("registered-not-served")}${statusOption("built-not-registered")}${statusOption("retired")}</select></label>
    <details class="more-filters"${more ? " open" : ""}><summary>More filters</summary>
    <label class="field"><span class="flabel">World</span><select name="world"><option value="">all worlds</option>${worldOpts}</select></label>
    <label class="field"><span class="flabel">Visibility</span><select name="visibility"><option value="">all</option><option value="public"${filter.visibility === "public" ? " selected" : ""}>public</option><option value="staff"${filter.visibility === "staff" ? " selected" : ""}>staff</option></select></label>
    <label class="field"><span class="flabel">Source</span><select name="source"><option value="">all</option>${(["compiler", "staff", "module", "claimed"] as const).map((s) => `<option value="${s}"${filter.source === s ? " selected" : ""}>${s}</option>`).join("")}</select></label>
    <label class="field"><span class="flabel">Overlay</span><select name="policy"><option value="">all</option><option value="merge"${filter.policy === "merge" ? " selected" : ""}>merge</option><option value="regenerate"${filter.policy === "regenerate" ? " selected" : ""}>regenerate</option><option value="frozen"${filter.policy === "frozen" ? " selected" : ""}>frozen</option></select></label>
    <label class="field"><span class="flabel">Players</span><select name="reach"><option value="">all</option><option value="reachable"${filter.reach === "reachable" ? " selected" : ""}>reachable</option><option value="blocked"${filter.reach === "blocked" ? " selected" : ""}>blocked</option></select></label>
    </details>
    <div class="actions"><button class="mini-btn mini-btn-primary" type="submit">Apply</button><a class="mini-link" href="/manager/rooms">clear</a></div>
  </form>`;
}

export interface InventoryNoticeQuery {
  saved?: string;
  created?: string;
  retired?: string;
  restored?: string;
}

export interface InventoryRenderOptions {
  error?: string;
  /** Registry path of the platform arrival room (START_ROOM_URL) — badged, and
   * guarded against retire/staff-flip in the write routes. */
  arrivalPath?: string | null;
  filter?: RoomsInventoryFilter;
  /** Per-status counts from the q/world-scoped but status-unfiltered set, so the
   *  statline overview does not collapse when a status filter is applied. */
  statusCounts?: Record<string, number>;
  worldOptions?: string[];
}

export function renderInventory(
  rows: InventoryRow[],
  servable: ServableMapsResult,
  query: InventoryNoticeQuery,
  options: InventoryRenderOptions = {},
): string {
  const filter = options.filter ?? EMPTY_FILTER;
  // Prefer the route's q/world-scoped, status-UNfiltered breakdown so the statline
  // stays a stable per-status overview; fall back to the rendered rows when unset.
  const counts =
    options.statusCounts ??
    rows.reduce<Record<string, number>>(
      (acc, r) => ((acc[r.status] = (acc[r.status] ?? 0) + 1), acc),
      {},
    );
  const notice = query.created
    ? `<p class="ok-note">Room registered.</p>`
    : query.saved
      ? `<p class="ok-note">Saved.</p>`
      : query.retired
        ? `<p class="ok-note">Room retired.</p>`
        : query.restored
          ? `<p class="ok-note">Room restored.</p>`
          : "";
  const error = options.error ? `<p class="err-note" role="alert">${esc(options.error)}</p>` : "";
  const storageState = servable.maps
    ? `<span class="dim">map-storage serving <b>${rows.filter((r) => r.served).length}</b> · build <code>${esc(servable.maps.version.slice(0, 8))}</code></span>`
    : `<span class="status status-warn">map-storage unreachable${servable.error ? ` — ${esc(servable.error)}` : ""}</span>`;
  const { worlds, orphans } = groupInventory(rows);
  const statLink = (status: DriftStatus) =>
    `<a href="${esc(roomsFilterHref(filter, status))}"><b>${counts[status] ?? 0}</b> ${status === "ok" ? "served" : status === "registered-not-served" ? "no-map" : status === "built-not-registered" ? "unregistered" : "retired"}</a>`;
  const body = rows.length
    ? `${worlds.map((w) => renderWorldSection(w, options.arrivalPath)).join("\n")}
  ${orphans.length ? renderOrphanSection(orphans) : ""}`
    : `<p class="dim">No rooms match.</p>`;

  return `${error}${renderBulkNotice(query)}${notice}
  <div class="section-head"><h2>Room overview</h2><p>${storageState}</p></div>
  <p class="dim">A map drawn on <a href="/manager/maps">Maps</a> is opened and shut there, all its rooms at once.</p>
  <p class="statline">
    ${statLink("ok")} ·
    ${statLink("registered-not-served")} ·
    ${statLink("built-not-registered")} ·
    ${statLink("retired")}
  </p>
  ${renderRoomsToolbar(filter, options.worldOptions ?? [])}
  ${renderBulkBar()}
  <div class="page-tools"><a class="btn" href="/manager/rooms/new">+ New room</a> <a class="btn" href="/manager/hubs/new">+ New hub</a> <a class="btn" href="/manager/manifest">Ingest manifest</a></div>
  ${body}`;
}
