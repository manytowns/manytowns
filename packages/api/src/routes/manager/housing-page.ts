import type { StaffHousingHistoryView, StaffHousingUnitView } from "../../plot-occupancy.ts";
import type { PlotStudioAdministrationView, PlotStudioRoomView } from "../../plot-authoring.ts";
import { esc } from "../_layout.ts";

const EDITOR_AREA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export interface HousingPageOptions {
  selectedRoomPath?: string;
  error?: string;
  resized?: boolean;
  deleted?: boolean;
}

function dateTime(value: Date | null): string {
  if (!value || !Number.isFinite(value.getTime())) return "—";
  return `${value.toLocaleString("en-US", { timeZone: "UTC" })} UTC`;
}

function statusChip(label: string, kind: "active" | "inactive" | "warn" | "source"): string {
  return `<span class="status status-${kind}">${esc(label)}</span>`;
}

function ownerLabel(unit: StaffHousingUnitView): string {
  return unit.owner?.displayName ?? unit.owner?.email ?? "Unknown owner";
}

function ownerSummary(unit: StaffHousingUnitView): string {
  if (!unit.owner) return `<span class="dim">—</span>`;
  const label = ownerLabel(unit);
  const playerLink = unit.owner.playerId
    ? `<a class="mini-link" href="/manager/players/${encodeURIComponent(`db-${unit.owner.playerId}`)}">${esc(label)}</a>`
    : `<b>${esc(label)}</b>`;
  const email = unit.owner.email ? `<br><span class="dim">${esc(unit.owner.email)}</span>` : "";
  return `${playerLink}${email}<br><code>${esc(unit.owner.ownerId)}</code>`;
}

function projectionSummary(unit: StaffHousingUnitView): string {
  if (unit.projectionState === "matched") {
    return `${statusChip("reconciled", "active")}<br><span class="dim">Claimed ${esc(dateTime(unit.claimedAt))}</span>`;
  }
  if (unit.projectionState === "pending") {
    return `${statusChip("projection pending", "warn")}<br><span class="dim">The served map is occupied, but no matching active claim is recorded yet.</span>`;
  }
  if (unit.projectionState === "stale") {
    return `${statusChip("projection stale", "warn")}<br><span class="dim">The served map is vacant, but the database still records an active claim.</span>`;
  }
  return statusChip("no active claim", "inactive");
}

function revokeControl(unit: StaffHousingUnitView): string {
  if (unit.projectionState !== "matched" || !unit.activeClaimId || !unit.owner?.playerId) {
    return `<span class="dim">—</span>`;
  }
  const playerKey = `db-${unit.owner.playerId}`;
  return `<details><summary class="mini-btn mini-btn-danger">Revoke plot claim</summary><form method="post" action="/manager/players/${encodeURIComponent(playerKey)}/plot-claims/${encodeURIComponent(unit.activeClaimId)}/revoke" class="fields">
    <p class="dim">Ownership will be removed from the served map before the database mirror is released. Existing furniture remains in place for recovery. Revoke before deleting this plot.</p>
    <label class="field"><span class="flabel">Revoke reason</span><textarea name="reason" maxlength="2000" required></textarea></label><label class="field"><span class="flabel">Type REVOKE</span><input name="confirm" autocomplete="off" required></label><button class="mini-btn mini-btn-danger" type="submit">Revoke plot claim</button>
  </form></details>`;
}

function resizeControl(unit: StaffHousingUnitView): string {
  if (!EDITOR_AREA_UUID.test(unit.areaId)) {
    return `<span class="dim">Compiler-authored plot. Change its reviewed world spec instead.</span>`;
  }
  if (unit.projectionState === "pending" || unit.projectionState === "stale") {
    return `<span class="dim">Resolve the occupancy projection before changing geometry.</span>`;
  }
  const occupied = unit.projectionState === "matched";
  const policy = occupied
    ? `Affects <b>${esc(ownerLabel(unit))}</b>. Occupied plots may only expand: the new rectangle must contain ${unit.x},${unit.y} ${unit.width}×${unit.height}. The stable area id and claim are preserved.`
    : "Vacant editor plots may move or resize. The stable area id is preserved.";
  return `<details><summary class="mini-btn">Resize live plot</summary><form method="post" action="/manager/housing/plots/${encodeURIComponent(unit.areaId)}/resize" class="fields">
    <input type="hidden" name="roomPath" value="${esc(unit.roomPath)}">
    <input type="hidden" name="expectedClaimId" value="${esc(unit.activeClaimId ?? "")}">
    <p class="dim">${policy}</p>
    <div class="detail-grid">
      <label class="field"><span class="flabel">X</span><input type="number" name="x" value="${unit.x}" step="1" required></label>
      <label class="field"><span class="flabel">Y</span><input type="number" name="y" value="${unit.y}" step="1" required></label>
      <label class="field"><span class="flabel">Width</span><input type="number" name="width" value="${unit.width}" min="1" step="1" required></label>
      <label class="field"><span class="flabel">Height</span><input type="number" name="height" value="${unit.height}" min="1" step="1" required></label>
    </div>
    <label class="field"><span class="flabel">Type RESIZE</span><input name="confirm" autocomplete="off" required></label>
    <button class="mini-btn" type="submit">Apply live resize</button>
  </form></details>`;
}

function deleteControl(unit: StaffHousingUnitView): string {
  if (!EDITOR_AREA_UUID.test(unit.areaId)) return "";
  if (unit.availability !== "vacant" || unit.activeClaimId || unit.projectionState !== "none") {
    return `<span class="dim">Occupied plots cannot be deleted. Revoke the audited claim first.</span>`;
  }
  return `<details><summary class="mini-btn mini-btn-danger">Delete vacant plot</summary><form method="post" action="/manager/housing/plots/${encodeURIComponent(unit.areaId)}/delete" class="fields">
    <input type="hidden" name="roomPath" value="${esc(unit.roomPath)}">
    <p class="dim">This removes the live editor area immediately. It cannot affect a tenant because the served and durable occupancy projections are both vacant.</p>
    <label class="field"><span class="flabel">Type DELETE</span><input name="confirm" autocomplete="off" required></label>
    <button class="mini-btn mini-btn-danger" type="submit">Delete vacant plot</button>
  </form></details>`;
}

function unitRow(unit: StaffHousingUnitView): string {
  const availability =
    unit.availability === "vacant" ? statusChip("vacant", "active") : statusChip("taken", "source");
  const liveActions = `${resizeControl(unit)}${deleteControl(unit)}`;
  return `<tr><td><b>${esc(unit.areaName)}</b><br><code>${esc(unit.areaId)}</code><br><span class="dim">${unit.x},${unit.y} · ${unit.width}×${unit.height}</span></td><td>${esc(unit.plotType)}</td><td>${availability}</td><td>${ownerSummary(unit)}</td><td>${projectionSummary(unit)}</td><td>${liveActions || `<span class="dim">—</span>`}</td><td>${revokeControl(unit)}</td></tr>`;
}

function roomSections(view: PlotStudioAdministrationView): string {
  if (!view.housing.plotRooms.length) {
    return `<p class="dim">No served rooms have a compiler-designated <code>vendor.manytowns.plotType</code>.</p>`;
  }
  return view.housing.plotRooms
    .map((room) => {
      const roomUnits = view.housing.units.filter((unit) => unit.roomPath === room.path);
      const body = roomUnits.length
        ? `<div class="table-wrap"><table>
        <thead><tr><th>Plot</th><th>Type</th><th>Occupancy</th><th>Owner</th><th>Projection</th><th>Live geometry</th><th>Claim</th></tr></thead>
        <tbody>${roomUnits.map(unitRow).join("\n")}</tbody>
      </table></div>`
        : `<p class="dim">No plots are authored in this designated ${esc(room.plotType)} room yet.</p>`;
      return `<section class="panel panel-main">
        <div class="section-head"><h3>${esc(room.path)}</h3><p><b>${roomUnits.length}</b> ${esc(room.plotType)} plot${roomUnits.length === 1 ? "" : "s"} in the served WAM.</p></div>
        ${body}
      </section>`;
    })
    .join("\n");
}

function roomSelector(rooms: readonly PlotStudioRoomView[], selectedRoomPath: string): string {
  const options = rooms
    .map((room) => {
      const suffix =
        room.plotType !== null
          ? room.overlayPolicy === "merge"
            ? ` — ${room.plotType} plots`
            : ` — ${room.overlayPolicy ?? "unregistered"} overlay`
          : " — not a property room";
      return `<option value="${esc(room.roomPath)}"${room.roomPath === selectedRoomPath ? " selected" : ""}>${esc(room.roomName)} · ${esc(room.roomPath)}${esc(suffix)}</option>`;
    })
    .join("");
  return `<form method="get" action="/manager/housing" class="toolbar">
    <label class="field"><span class="flabel">Room to author</span><select name="room">${options}</select></label>
    <div class="actions"><button class="mini-btn" type="submit">Inspect room</button></div>
  </form>`;
}

function authoringPanel(room: PlotStudioRoomView | undefined, requestedPath: string): string {
  if (!room || room.plotType === null) {
    const label = room?.roomPath ?? requestedPath;
    return `<div class="err-note" role="status" data-state="plot_authoring_not_home"><b>Plot authoring unavailable in ${esc(label || "this room")}.</b><br>This room has no compiler-designated <code>vendor.manytowns.plotType</code>. Designating a new property room remains a reviewed world-spec and build-time change, so a stray live edit cannot turn an ordinary room into a claimable property.</div>`;
  }
  if (room.overlayPolicy !== "merge") {
    return `<div class="err-note" role="status" data-state="plot_authoring_overlay_blocked"><b>Plot authoring unavailable in ${esc(room.roomPath)}.</b><br>Live plots require <code>overlayPolicy = &quot;merge&quot;</code>; this room is <code>${esc(room.overlayPolicy ?? "unregistered")}</code>, which cannot guarantee that editor-authored areas survive a release.</div>`;
  }
  return `<section class="panel panel-main">
    <div class="section-head"><h3>${esc(room.plotType)} plots in ${esc(room.roomName)}</h3><p>A plot is an area of the room's map that players may claim. Add one in the map's plan, and it can be claimed as soon as the map is built.</p></div>
    <p><a class="mini-btn" href="${esc(room.roomUrl)}">Open the room</a></p>
    <p class="dim">Occupied plots cannot be deleted. Revoke through the audited control below first. Occupied geometry changes are applied here only as confirmed, non-overlapping expansions so existing furniture cannot be stranded outside the new bounds.</p>
  </section>`;
}

function historyOwner(row: StaffHousingHistoryView): string {
  const playerKey = `db-${row.owner.playerId}`;
  return `<a class="mini-link" href="/manager/players/${encodeURIComponent(playerKey)}">${esc(row.owner.displayName)}</a><br><span class="dim">${esc(row.owner.email)}</span><br><code>${esc(row.owner.ownerId)}</code>`;
}

function historyTable(history: readonly StaffHousingHistoryView[]): string {
  if (!history.length) return `<p class="dim">No property tenure has been recorded yet.</p>`;
  const rows = history
    .map(
      (row) =>
        `<tr><td><b>${esc(row.areaName)}</b><br><code>${esc(row.roomPath)}</code><br><code>${esc(row.areaId)}</code></td><td>${esc(row.plotType)}</td><td>${historyOwner(row)}</td><td>${esc(dateTime(row.claimedAt))}</td><td>${row.releasedAt ? esc(dateTime(row.releasedAt)) : statusChip("active", "active")}</td></tr>`,
    )
    .join("\n");
  return `<div class="table-wrap"><table><thead><tr><th>Property</th><th>Type</th><th>Holder</th><th>Claimed</th><th>Released</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** One staff surface for live authoring, served-WAM occupancy, and retained
 * tenancy history. A null result is deliberately all-or-nothing. */
export function renderHousingPage(
  view: PlotStudioAdministrationView | null,
  options: HousingPageOptions = {},
): string {
  if (!view) {
    return `<div class="err-note" role="alert" data-state="housing_unavailable"><b>Property view incomplete.</b><br>The served property maps could not all be read, so no occupancy or history is shown, and authoring controls are unavailable. Reload after map-storage is healthy.</div>`;
  }
  if (!view.housing.plotRooms.length) {
    return `${options.error ? `<p class="err-note" role="alert">${esc(options.error)}</p>` : ""}<p class="notes">No plots here. This page is for plots in rooms that a game builds from its own files. Homes and shops drawn on <a href="/manager/maps">Maps</a> need nothing here: players claim them at the spot. To take one away from somebody, open that player on <a href="/manager/players">Players</a>.</p>
  <div class="section-head"><h2>Who has had what</h2></div>
  <section class="panel panel-main">${historyTable(view.housing.history)}</section>`;
  }
  const preferred = options.selectedRoomPath;
  const selected =
    view.rooms.find((room) => room.roomPath === preferred) ??
    view.rooms.find((room) => room.authoringAvailable) ??
    view.rooms[0];
  const selectedPath = preferred ?? selected?.roomPath ?? "";
  const selectedRoom = view.rooms.find((room) => room.roomPath === selectedPath);
  const vacant = view.housing.units.filter((unit) => unit.availability === "vacant").length;
  const taken = view.housing.units.length - vacant;
  const notice = options.resized
    ? `<p class="ok-note">Live plot geometry updated; the stable plot id and claim were preserved.</p>`
    : options.deleted
      ? `<p class="ok-note">Vacant live plot deleted.</p>`
      : "";
  return `${options.error ? `<p class="err-note" role="alert">${esc(options.error)}</p>` : ""}${notice}
  <div class="section-head"><h2>Live plot studio</h2><p>Property type designation stays build-time; plot areas inside those reviewed rooms are authored live and survive releases through merge overlays.</p></div>
  ${view.rooms.length ? roomSelector(view.rooms, selectedPath) : ""}
  ${authoringPanel(selectedRoom, selectedPath)}
  <div class="section-head"><h2>Property occupancy</h2><p>The served WAM is authoritative for occupancy. Claim records below are a reconciliation projection and retained tenure history.</p></div>
  <p class="statline"><b>${view.housing.units.length}</b> plot${view.housing.units.length === 1 ? "" : "s"} · <b>${vacant}</b> vacant · <b>${taken}</b> taken</p>
  ${roomSections(view)}
  <div class="section-head"><h2>Property history</h2><p>Includes active and released home, shop, and market claims. Reassignment is intentionally unavailable; revoke through the audited player route, then let the player claim it again in the room.</p></div>
  <section class="panel panel-main">${historyTable(view.housing.history)}</section>`;
}
