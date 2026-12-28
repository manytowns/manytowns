import { existsSync } from "node:fs";

import type { ApiConfig } from "../../config.ts";
import type { ManifestActivationResult } from "../../registry/manifest-activation.ts";
import { esc, layout, type LayoutOptions } from "../_layout.ts";
import type { ManagerHub, ManagerRoom, ManagerWorld } from "./registry.ts";

export type ManagerSection =
  | "rooms"
  | "players"
  | "avatars"
  | "props"
  | "materials"
  | "buildings"
  | "maps"
  | "map-pictures"
  | "housing"
  | "doors"
  | "other-worlds"
  | "reports"
  | "conduct"
  | "releases"
  | "npc-runtimes"
  | "tables"
  | "radio"
  | "town-rules";

export type ManagerLayoutOptions = Omit<
  LayoutOptions,
  "width" | "showStaffTools" | "staffToolsCurrent"
> & {
  current?: ManagerSection;
  /** The staff home suppresses the section strip — its tiles ARE the section
   * navigation, so rendering both lists the same destinations twice.
   * Every inner page (including the 404) keeps the strip. */
  sectionNav?: boolean;
};

export function renderManagerNav(current?: ManagerSection): string {
  const link = (section: ManagerSection, href: string, label: string) =>
    `<span><a href="${href}"${current === section ? ' aria-current="page"' : ""}>${label}</a></span>`;
  const sections: ReadonlyArray<readonly [ManagerSection, string, string]> = [
    // The world first, then the people, then the news.
    ["maps", "/manager/maps", "Maps"],
    ["rooms", "/manager/rooms", "Rooms"],
    ["doors", "/manager/doors", "Doors"],
    ["other-worlds", "/manager/other-worlds", "Other worlds"],
    ["npc-runtimes", "/manager/npc-runtimes", "NPCs"],
    ["housing", "/manager/housing", "Properties"],
    ["buildings", "/manager/buildings", "Buildings"],
    ["map-pictures", "/manager/map-pictures", "Map pictures"],
    ["materials", "/manager/materials", "Materials"],
    ["props", "/manager/assets/props", "Props"],
    ["avatars", "/manager/assets/avatars", "Avatars"],
    ["players", "/manager/players", "Players"],
    ["tables", "/manager/tables", "Game tables"],
    ["radio", "/manager/radio", "Radio"],
    ["town-rules", "/manager/town-rules", "House rules"],
    ["reports", "/manager/reports", "Reports"],
    ["conduct", "/manager/conduct", "Conduct"],
    ["releases", "/manager/releases", "Releases"],
  ];
  return `<nav class="account-strip" aria-label="Manage sections">${sections
    .map(([section, href, label]) => link(section, href, label))
    .join("")}</nav>`;
}

/** A deploy freeze rejects every manager write with a 423 — surfaced here
 * BEFORE staff draft a change, not after they hit submit. Sync flag-file
 * stat: the flags dir is a read-only bind mount whose only writer is the
 * deploy pipeline, and a missing file is the normal (unfrozen) state. */
export function renderFreezeBanner(config: ApiConfig): string {
  // Partial configs (render harness, page-contract tests) carry no
  // releaseFlags section; absent config reads as "not frozen", matching the
  // documented missing-file semantics of the flags directory.
  const flagPath = config.releaseFlags?.freezeFlagPath;
  if (!flagPath || !existsSync(flagPath)) return "";
  return `<div class="freeze-banner" role="status"><b>Deploy in progress.</b> Shared-world writes are frozen — saves on these pages will be refused until the deploy completes (usually a few minutes). Drafting is safe; submitting is not.</div>`;
}

export function managerLayout(
  config: ApiConfig,
  title: string,
  body: string,
  options: ManagerLayoutOptions = {},
): string {
  const { current, sectionNav = true, ...layoutOptions } = options;
  return layout(
    config,
    title,
    `${renderFreezeBanner(config)}${sectionNav ? renderManagerNav(current) : ""}${body}`,
    {
      ...layoutOptions,
      width: "admin",
      showStaffTools: true,
      staffToolsCurrent: true,
    },
  );
}

export function renderStaffToolsHome(): string {
  return `<p class="dim">Manage playable spaces, asset libraries, and player reports from one staff workspace.</p>
  <nav class="cards home-grid" aria-label="Manage">
    <a class="card card-main" href="/manager/maps">
      <span class="card-copy"><span class="name">Maps</span><span class="dim">Draw a whole map, put it in the game, and open it to players.</span></span>
    </a>
    <a class="card card-main" href="/manager/rooms">
      <span class="card-copy"><span class="name">Rooms</span><span class="dim">See every room and hub, who can get in, and what needs fixing.</span></span>
    </a>
    <a class="card card-main" href="/manager/doors">
      <span class="card-copy"><span class="name">Doors</span><span class="dim">Lock a room, hand out its keys, and see who has tried the door.</span></span>
    </a>
    <a class="card card-main" href="/manager/other-worlds">
      <span class="card-copy"><span class="name">Other worlds</span><span class="dim">Open a way to a place that somebody else hosts, or let its players in here.</span></span>
    </a>
    <a class="card card-main" href="/manager/npc-runtimes">
      <span class="card-copy"><span class="name">NPCs</span><span class="dim">Add characters to a town, say what they do, and see who is about.</span></span>
    </a>
    <a class="card card-main" href="/manager/housing">
      <span class="card-copy"><span class="name">Properties</span><span class="dim">Author stable home and commercial plots, review occupancy and tenure history, and use reconciled release controls.</span></span>
    </a>
    <a class="card card-main" href="/manager/buildings">
      <span class="card-copy"><span class="name">Buildings</span><span class="dim">Review and place constructed buildings per room.</span></span>
    </a>
    <a class="card card-main" href="/manager/map-pictures">
      <span class="card-copy"><span class="name">Map pictures</span><span class="dim">Turn a room into a picture for your tabletop.</span></span>
    </a>
    <a class="card card-main" href="/manager/materials">
      <span class="card-copy"><span class="name">Materials</span><span class="dim">Toggle building-material sets per world for constructed structures.</span></span>
    </a>
    <a class="card card-main" href="/manager/assets/props">
      <span class="card-copy"><span class="name">Props</span><span class="dim">Manage what appears in the map editor and control new placement.</span></span>
    </a>
    <a class="card card-main" href="/manager/assets/avatars">
      <span class="card-copy"><span class="name">Avatars</span><span class="dim">Manage avatar layers and control how they appear in the character creator.</span></span>
    </a>
    <a class="card card-main" href="/manager/players">
      <span class="card-copy"><span class="name">Players</span><span class="dim">Reconcile identity stores, manage access and moderation.</span></span>
    </a>
    <a class="card card-main" href="/manager/tables">
      <span class="card-copy"><span class="name">Game tables</span><span class="dim">See who played for what, who owes whom, and every hand.</span></span>
    </a>
    <a class="card card-main" href="/manager/radio">
      <span class="card-copy"><span class="name">Radio</span><span class="dim">Load what the radios play, and take them off the air.</span></span>
    </a>
    <a class="card card-main" href="/manager/town-rules">
      <span class="card-copy"><span class="name">House rules</span><span class="dim">Choose what a town plays differently from the book.</span></span>
    </a>
    <a class="card card-main" href="/manager/reports">
      <span class="card-copy"><span class="name">Reports</span>
        <span class="dim">Triage bug, feature, and asset feedback for the public
          product backlog.</span></span>
    </a>
    <a class="card card-main" href="/manager/conduct">
      <span class="card-copy"><span class="name">Conduct</span>
        <span class="dim">Privately triage harassment and other player-conduct
          reports.</span></span>
    </a>
    <a class="card card-main" href="/manager/releases">
      <span class="card-copy"><span class="name">Releases</span><span class="dim">Write what each release changed, in player words, and publish it to the News tab.</span></span>
    </a>
  </nav>`;
}

/** Validation-failure banner (B2): rendered at the top of a re-rendered form so
 * submitted values survive the round trip instead of dead-ending on a message page. */
function errNote(error: string | undefined): string {
  return error ? `<p class="err-note" role="alert">${esc(error)}</p>` : "";
}

/** Hub options grouped per world (B5): the optgroup label carries the world name
 * so a same-named hub in another world cannot be picked by mistake. Worlds without
 * hubs are omitted rather than rendering empty optgroups. */
function hubOptgroups(
  worlds: ManagerWorld[],
  hubs: ManagerHub[],
  selectedHubId: string | null,
): string {
  return worlds
    .map((world) => {
      const options = hubs
        .filter((hub) => hub.worldId === world.id)
        .map(
          (hub) =>
            `<option value="${esc(hub.id)}"${hub.id === selectedHubId ? " selected" : ""}>${esc(hub.name)}</option>`,
        )
        .join("");
      return options ? `<optgroup label="${esc(world.name)}">${options}</optgroup>` : "";
    })
    .join("");
}

export interface NewRoomPrefill {
  worldId?: string;
  hubId?: string | null;
  path?: string;
  name?: string;
  description?: string;
  visibility?: string;
  isEntry?: boolean;
  isListed?: boolean;
  editorVisible?: boolean;
  sortOrder?: number | string;
  overlayPolicy?: string;
}

export interface NewRoomPageOptions {
  prefill?: NewRoomPrefill;
  error?: string;
}

export function renderNewRoomPage(
  worlds: ManagerWorld[],
  hubs: ManagerHub[],
  options: NewRoomPageOptions = {},
): string {
  const prefill = options.prefill ?? {};
  const worldOpts = worlds
    .map(
      (w) =>
        `<option value="${esc(w.id)}"${w.id === prefill.worldId ? " selected" : ""}>${esc(w.name)}</option>`,
    )
    .join("");
  const hubOpts = hubOptgroups(worlds, hubs, prefill.hubId ?? null);
  return `${errNote(options.error)}<p><a class="mini-link" href="/manager/rooms">← Rooms</a></p>
  <div class="section-head"><h2>New room</h2><p>Register a room without a recompile. Path is the <code>maps/*.wam</code> or <code>built/*.wam</code> key map-storage serves.</p></div>
  <form method="post" action="/manager/rooms" class="fields local-character-form">
    <label class="field"><span class="flabel">World</span><select name="worldId" required>${worldOpts}</select></label>
    <label class="field"><span class="flabel">Hub</span><select name="hubId"><option value="">(none — gated / unlisted)</option>${hubOpts}</select></label>
    <label class="field"><span class="flabel">Path</span><input name="path" value="${esc(prefill.path ?? "")}" placeholder="maps/…/room.wam" required></label>
    <label class="field"><span class="flabel">Name</span><input name="name" value="${esc(prefill.name ?? "")}" required></label>
    <label class="field field-stacked"><span class="flabel">Description</span><textarea name="description">${esc(prefill.description ?? "")}</textarea></label>
    <label class="field"><span class="flabel">Visibility</span><select name="visibility"><option value="public">public</option><option value="staff"${prefill.visibility === "staff" ? " selected" : ""}>staff</option></select></label>
    <label class="field"><span class="flabel">Overlay on deploy</span>${overlayPolicySelect(prefill.overlayPolicy ?? "merge")}</label>
    <fieldset class="field" style="border:0;padding:0;margin:0"><legend class="flabel">Flags</legend>${checkbox("isEntry", "entry", prefill.isEntry ?? false)} ${checkbox("isListed", "listed", prefill.isListed ?? true)} ${checkbox("editorVisible", "editor", prefill.editorVisible ?? true)}</fieldset>
    <label class="field"><span class="flabel">Sort order</span><input name="sortOrder" type="number" value="${esc(prefill.sortOrder ?? 500)}"></label>
    <div class="actions"><button class="btn-primary" type="submit">Create room</button></div>
  </form>`;
}

/** A boolean form field: hidden "false" + checkbox "true", so a value is always
 * sent (unchecking on the edit form yields false, not an absent key). */
function checkbox(name: string, label: string, checked: boolean): string {
  return `<label class="dim"><input type="hidden" name="${name}" value="false"><input type="checkbox" name="${name}" value="true"${checked ? " checked" : ""}> ${esc(label)}</label>`;
}

export interface EditRoomPrefill {
  hubId?: string | null;
  name?: string;
  description?: string;
  visibility?: string;
  isEntry?: boolean;
  isListed?: boolean;
  editorVisible?: boolean;
  sortOrder?: number | string;
  overlayPolicy?: string;
}

export interface RoomLifecycleOptions {
  error?: string;
  reason?: string;
}

export interface EditRoomFormOptions {
  prefill?: EditRoomPrefill;
  error?: string;
  lifecycle?: RoomLifecycleOptions;
}

/** Append-only registry history for one room (3C), newest first. */
export function renderRoomAuditPanel(
  rows: Array<{
    action: string;
    actorKind: string;
    actorName: string | null;
    reason: string | null;
    createdAt: Date;
  }>,
): string {
  if (!rows.length) {
    return `<div class="panel"><h3>Registry history</h3><p class="dim">No recorded registry changes yet (history begins with the 3C ledger).</p></div>`;
  }
  const items = rows
    .map(
      (row) =>
        `<tr><td><code>${esc(row.action)}</code></td><td>${esc(
          row.actorName ?? (row.actorKind === "system" ? "system" : "—"),
        )}</td><td>${esc(
          new Intl.DateTimeFormat("en-US", {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "UTC",
          }).format(row.createdAt),
        )}</td><td>${row.reason ? esc(row.reason) : ""}</td></tr>`,
    )
    .join("");
  return `<div class="panel"><h3>Registry history</h3><div class="table-wrap"><table>
  <thead><tr><th>Action</th><th>Actor</th><th>When</th><th>Reason</th></tr></thead>
  <tbody>${items}</tbody></table></div></div>`;
}

export function renderEditRoomForm(
  room: ManagerRoom,
  worlds: ManagerWorld[],
  hubs: ManagerHub[],
  options: EditRoomFormOptions = {},
): string {
  const prefill = options.prefill ?? {};
  const hubId = prefill.hubId !== undefined ? prefill.hubId : room.hubId;
  const visibility = prefill.visibility ?? room.visibility;
  const hubOpts = hubOptgroups(worlds, hubs, hubId);
  const vis = (v: string) => (visibility === v ? " selected" : "");
  return `${errNote(options.error)}<p><a class="mini-link" href="/manager/rooms">← Rooms</a></p>
  <div class="section-head"><h2>Edit ${esc(room.name)}</h2><p><code>${esc(room.path)}</code> · <span class="status status-source">${esc(room.source)}</span></p></div>
  <form method="post" action="/manager/rooms/${esc(room.id)}" class="fields local-character-form">
    <input type="hidden" name="expectedUpdatedAt" value="${esc(room.updatedAt.toISOString())}">
    <label class="field"><span class="flabel">Hub</span><select name="hubId"><option value="">(none)</option>${hubOpts}</select></label>
    <label class="field"><span class="flabel">Name</span><input name="name" value="${esc(prefill.name ?? room.name)}" required></label>
    <label class="field field-stacked"><span class="flabel">Description</span><textarea name="description">${esc(prefill.description ?? room.description)}</textarea></label>
    <label class="field"><span class="flabel">Visibility</span><select name="visibility"><option value="public"${vis("public")}>public</option><option value="staff"${vis("staff")}>staff</option></select></label>
    <label class="field"><span class="flabel">Overlay on deploy</span>${overlayPolicySelect(prefill.overlayPolicy ?? room.overlayPolicy)}</label>
    <fieldset class="field" style="border:0;padding:0;margin:0"><legend class="flabel">Flags</legend>${checkbox("isEntry", "entry", prefill.isEntry ?? room.isEntry)} ${checkbox("isListed", "listed", prefill.isListed ?? room.isListed)} ${checkbox("editorVisible", "editor", prefill.editorVisible ?? room.editorVisible)}</fieldset>
    <label class="field"><span class="flabel">Sort order</span><input name="sortOrder" type="number" value="${esc(prefill.sortOrder ?? room.sortOrder)}"></label>
    <div class="actions"><button class="btn-primary" type="submit">Save</button></div>
  </form>
  ${renderRoomLifecyclePanel(room, options.lifecycle ?? {})}`;
}

/** Unified lifecycle placement (B6): retire/restore live on the edit page in a
 * danger-railed panel instead of a per-row disclosure buried in a table cell. */
function renderRoomLifecyclePanel(room: ManagerRoom, lifecycle: RoomLifecycleOptions): string {
  const roomId = encodeURIComponent(room.id);
  if (room.retiredAt) {
    return `<div class="panel rail-danger" id="lifecycle" style="margin-top:1rem"><h2>Retired</h2>
    ${errNote(lifecycle.error)}<p class="dim">${esc(room.retiredReason ?? "No reason recorded.")}</p>
    <form method="post" action="/manager/rooms/${roomId}/restore"><button class="mini-btn" type="submit">Restore room</button></form>
  </div>`;
  }
  return `<div class="panel rail-danger" id="lifecycle" style="margin-top:1rem"><h2>Retire</h2>
    ${errNote(lifecycle.error)}<p class="dim">Retiring soft-deletes the room from the registry. The reason is stored on the row and shown here until the room is restored.</p>
    <form method="post" action="/manager/rooms/${roomId}/retire" class="fields">
      <label class="field field-stacked"><span class="flabel">Retirement reason</span><textarea name="reason" maxlength="1000" required>${esc(lifecycle.reason ?? "")}</textarea></label>
      <div class="actions"><button class="mini-btn mini-btn-danger" type="submit">Retire room</button></div>
    </form>
  </div>`;
}

/** Per-room deploy overlay-persistence policy select. Preserves in-game
 *  staff edits (props/areas) across map deploys. */
function overlayPolicySelect(current: string): string {
  const opt = (v: string, label: string) =>
    `<option value="${v}"${current === v ? " selected" : ""}>${label}</option>`;
  return `<select name="overlayPolicy">${opt("regenerate", "regenerate — wipe staff edits on deploy")}${opt("merge", "merge — keep staff props + areas")}${opt("frozen", "frozen — staff owns the whole overlay")}</select>`;
}

export interface NewHubPrefill {
  worldId?: string;
  slug?: string;
  name?: string;
  visibility?: string;
}

export interface NewHubPageOptions {
  prefill?: NewHubPrefill;
  error?: string;
}

export function renderNewHubPage(worlds: ManagerWorld[], options: NewHubPageOptions = {}): string {
  const prefill = options.prefill ?? {};
  const worldOpts = worlds
    .map(
      (w) =>
        `<option value="${esc(w.id)}"${w.id === prefill.worldId ? " selected" : ""}>${esc(w.name)}</option>`,
    )
    .join("");
  return `${errNote(options.error)}<p><a class="mini-link" href="/manager/rooms">← Rooms</a></p>
  <div class="section-head"><h2>New hub</h2><p>Hubs group navigable rooms in the room-switcher.</p></div>
  <form method="post" action="/manager/hubs" class="fields local-character-form">
    <label class="field"><span class="flabel">World</span><select name="worldId" required>${worldOpts}</select></label>
    <label class="field"><span class="flabel">Slug</span><input name="slug" value="${esc(prefill.slug ?? "")}" placeholder="oldtown" required></label>
    <label class="field"><span class="flabel">Name</span><input name="name" value="${esc(prefill.name ?? "")}" required></label>
    <label class="field"><span class="flabel">Visibility</span><select name="visibility"><option value="public">public</option><option value="staff"${prefill.visibility === "staff" ? " selected" : ""}>staff</option></select></label>
    <div class="actions"><button class="btn-primary" type="submit">Create hub</button></div>
  </form>`;
}

export interface ManifestFormOptions {
  manifest?: string;
  error?: string;
  expired?: boolean;
}

export function renderManifestForm(options: ManifestFormOptions = {}): string {
  const expiredNote = options.expired
    ? `<p class="dim">That report has expired — re-ingest to see details.</p>`
    : "";
  return `${errNote(options.error)}${expiredNote}
  <p class="page-tools"><a class="mini-link" href="/manager/rooms">← Rooms</a></p>
  <h2>Ingest compiler manifest</h2>
  <p class="dim">The compiler decides which rooms exist. Paste its emitted manifest to reconcile it into the registry: new rooms become staff-only drafts (assign a hub &amp; triage), and compiler rooms the build no longer produces are flagged as retire candidates. Nothing is auto-deleted.</p>
  <p class="dim">Generate it from the repo root (asset packs present, like <code>gen</code>):</p>
  <pre><code>pnpm --filter &lt;your game's maps&gt; exec tsx tools/emit-room-manifest.ts &gt; room-manifest.json</code></pre>
  <form method="post" action="/manager/manifest" class="fields local-character-form">
    <label class="field field-stacked"><span class="flabel">Manifest JSON</span><textarea name="manifest" rows="12" placeholder='{ "schemaVersion": "room-manifest@1", "rooms": [ { "path": "maps/…/room.wam", "name": "…" } ] }' required>${esc(options.manifest ?? "")}</textarea></label>
    <div class="actions"><button class="btn-primary" type="submit">Ingest manifest</button></div>
  </form>`;
}

export function renderManifestReport(r: ManifestActivationResult): string {
  const created = r.created.length
    ? `<ul style="margin:.5rem 0 .75rem">${r.created
        .map((e) => `<li><code>${esc(e.path)}</code> — ${esc(e.name || e.path)}</li>`)
        .join("")}</ul>`
    : `<p class="dim">None — every built room was already registered.</p>`;
  const orphans = r.orphaned.length
    ? `<ul style="margin:.5rem 0 .75rem">${r.orphaned
        .map(
          (o) =>
            `<li><code>${esc(o.path)}</code> — ${esc(o.name)} <a class="mini-link" href="/manager/rooms/${encodeURIComponent(o.id)}/edit#lifecycle">retire…</a></li>`,
        )
        .join("")}</ul>`
    : `<p class="dim">None — the compiler still builds every registered compiler room.</p>`;
  return `
  <p class="page-tools"><a class="mini-link" href="/manager/rooms">← Rooms</a></p>
  <h2>Manifest ingested</h2>
  <p class="dim">${r.matchedCount} already registered · ${r.created.length} created · ${r.orphaned.length} orphaned.</p>
  <h3>Created (staff-only drafts)</h3>
  <p class="dim">visibility=staff, hubless, unlisted — invisible to players until you assign a hub and triage them.</p>
  ${created}
  <h3>Orphaned compiler rooms (retire candidates)</h3>
  <p class="dim">Registered as source=compiler but no longer in the manifest. Review before retiring.</p>
  ${orphans}`;
}

export function pageMessage(config: ApiConfig, title: string, message: string): string {
  return layout(config, title, `<p class="notes">${esc(message)}</p>`);
}

export function managerPageMessage(
  config: ApiConfig,
  title: string,
  message: string,
  current: ManagerSection,
  backLink?: { href: string; label: string },
): string {
  // Refusals and confirmations land here mid-task. A message page without a
  // route back to the thing being acted on is a dead end that costs the
  // staffer the navigation they just spent — every caller that knows the
  // subject should say how to get back to it.
  const back = backLink
    ? `<p><a class="mini-link" href="${esc(backLink.href)}">&larr; ${esc(backLink.label)}</a></p>`
    : "";
  return managerLayout(config, title, `<p class="notes">${esc(message)}</p>${back}`, { current });
}
