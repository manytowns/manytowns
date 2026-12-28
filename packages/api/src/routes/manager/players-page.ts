import { SILENCE_FOR } from "../../chat/rp-ooc-view.ts";
import type { AuthentikSourceConnection } from "../../authentik/admin-client.ts";
import { homeOf, isVisitor } from "../../identity.ts";
import { outsideIdentity } from "../../outside-identity.ts";
import { isGameSignIn, provenanceLabel } from "../../player-management/lint.ts";
import { readCopy } from "../../visitors/copies.ts";
import { esc } from "../_layout.ts";
import type { PlotTypeV1 } from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import {
  normalizePlayerRosterQuery,
  PLAYER_NPC_CONFIRMATION,
  type IdentityAvailability,
  type IdentityLintFinding,
  type PlayerDetail,
  type PlayerLintResult,
  type PlayerMutationResult,
  type PlayerReportQueueResult,
  type PlayerRosterItem,
  type PlayerRosterQuery,
  type PlayerRosterResult,
} from "../../player-management/types.ts";

export interface PlayerDetailRenderOptions {
  actor: { id: string; isGm: boolean };
  authentikPublicUrl?: string;
  /** Only the host has an account here (`config.hasOnlyHost`). */
  onlyHost?: boolean | undefined;
  activePlotClaims?: Array<{
    id: string;
    roomPath: string;
    areaId: string;
    areaName: string;
    plotType: PlotTypeV1;
    claimedAt: string | Date;
  }>;
  mergePrefill?: { survivorKey: string; duplicateKey: string };
  /** What the game shows of the account they brought from outside. */
  accountPanel?: string | undefined;
  notice?: string;
  error?: Exclude<PlayerMutationResult, { ok: true }>;
}

export interface PlayerCreateFormValues {
  username: string;
  email: string;
  displayName: string;
  reason: string;
}

export interface PlayerRosterRenderOptions {
  onlyHost?: boolean | undefined;
  isGm?: boolean;
  createOpen?: boolean;
  createPrefill?: PlayerCreateFormValues;
  error?: Exclude<PlayerMutationResult, { ok: true }>;
}

export interface PlayerRosterRowRenderOptions {
  onlyHost?: boolean | undefined;
  isGm?: boolean;
  error?: Exclude<PlayerMutationResult, { ok: true }>;
}

export function dateTime(value: string | Date | null): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("en-US", { timeZone: "UTC" }) + " UTC"
    : "—";
}

const ONLY_HOST = `<p class="dim">Only whoever runs this world has an account here. Everybody else comes in without one.</p>`;

function availabilityNotice(
  availability: IdentityAvailability,
  error: string | null,
  onlyHost?: boolean,
): string {
  if (onlyHost) return ONLY_HOST;
  if (availability === "available") return "";
  if (availability === "disabled") {
    return `<p class="err-note" role="status">Authentik administration is not configured. This is a platform-only view; identity lint and identity actions are unavailable.</p>`;
  }
  return `<p class="err-note" role="alert">${esc(error ?? "Authentik identity inventory is unavailable.")}</p>`;
}

function noticeBlock(options: Pick<PlayerDetailRenderOptions, "notice" | "error">): string {
  const notice = options.notice
    ? `<p class="ok-note" role="status">${esc(options.notice)}</p>`
    : "";
  const error = options.error
    ? `<div class="err-note" role="alert"><b>${esc(options.error.title)}</b><br>${esc(options.error.message)}${options.error.partial ? " Stop and reconcile before retrying." : ""}</div>`
    : "";
  return `${notice}${error}`;
}

export function statusChip(
  label: string,
  kind: "active" | "inactive" | "warn" | "source" = "source",
): string {
  return `<span class="status status-${kind}">${esc(label)}</span>`;
}

/** What the game's own sign-in is called on a chip; null for any other. */
const gameLogin = (connection: AuthentikSourceConnection): string | null =>
  isGameSignIn(connection) ? `${outsideIdentity()!.name} login` : null;

/** Somebody's or something's id in the game's own database. */
const outsideLabel = (id: string): string => `${outsideIdentity()?.name ?? ""} #${id}`.trim();

/** How somebody without an account of ours comes in; null for whoever should have one. */
function withoutAccount(item: PlayerRosterItem, onlyHost?: boolean): string | null {
  const guestOf = homeOf(item.platform?.authentikSub ?? "");
  if (guestOf)
    return `${statusChip("guest", "source")}<br><span class="dim">from ${esc(guestOf)}</span>`;
  if (item.platform && isVisitor(item.platform))
    return `${statusChip("visitor", "source")}<br><span class="dim">no account</span>`;
  if (!onlyHost) return null;
  return item.isNpc ? `<span class="dim">no login</span>` : statusChip("host", "active");
}

function loginMethods(item: PlayerRosterItem): string {
  if (item.loginProvenance === "platform-only") return statusChip("platform only", "warn");
  if (item.sourceConnections.length === 0) return statusChip("local", "source");
  return item.sourceConnections
    .map((connection) =>
      statusChip(
        gameLogin(connection) ?? connection.sourceName,
        gameLogin(connection) ? "active" : "source",
      ),
    )
    .join(" ");
}

function permissionChips(item: PlayerRosterItem): string {
  if (!item.platform) return `<span class="dim">—</span>`;
  const chips = [
    item.platform.isGm ? statusChip("GM", "active") : "",
    item.platform.isStaff ? statusChip("staff", "source") : "",
    item.isNpc ? statusChip("NPC", "warn") : "",
  ].filter(Boolean);
  return chips.length ? chips.join(" ") : `<span class="dim">player</span>`;
}

function inlinePermissions(
  item: PlayerRosterItem,
  rawQuery: PlayerRosterQuery,
  options: PlayerRosterRowRenderOptions,
): string {
  if (!options.isGm || !item.platform || item.protectedIdentity) return "";
  const query = normalizePlayerRosterQuery(rawQuery);
  return `<details><summary class="mini-link">quick edit</summary><form method="post" action="/manager/players/${encodeURIComponent(item.key)}/permissions" class="fields" data-swap-row>
    <input type="hidden" name="returnTo" value="roster">
    <input type="hidden" name="flagged" value="${query.flagged ? "1" : ""}">
    <input type="hidden" name="isNpc" value="${query.isNpc === null ? "" : query.isNpc ? "1" : "0"}">
    <input type="hidden" name="page" value="${query.page}">
    <input type="hidden" name="expectedUpdatedAt" value="${esc(item.platform.updatedAt)}">
    <input type="hidden" name="targetIsNpc" value="${item.isNpc ? "true" : "false"}">
    <label class="dim"><input type="hidden" name="isStaff" value="false"><input type="checkbox" name="isStaff" value="true"${item.platform.isStaff ? " checked" : ""}> staff</label>
    <label class="dim"><input type="hidden" name="isGm" value="false"><input type="checkbox" name="isGm" value="true"${item.platform.isGm ? " checked" : ""}> GM</label>
    <label class="field"><span class="flabel">Audit reason</span><input name="reason" maxlength="2000" required></label>
    <button class="mini-btn mini-btn-primary" type="submit">Save permissions</button>
  </form></details>`;
}

/** Compact room label from a game room URL — the map path after `/maps/` or `/built/` with the
 *  `.wam` suffix dropped — so a dense presence cell shows `settlement/mainstreet`
 *  instead of wrapping the full URL over three lines. The exact URL stays on the
 *  title attribute for staff who need it. A visitor's own copy goes by the room it is of. */
function roomLabel(url: string): string {
  try {
    const path = decodeURIComponent(new URL(url).pathname);
    const copy = readCopy(path.replace(/^\/~\//, ""));
    const captured = (copy ? `/${copy.roomPath}` : path).match(
      /\/(?:maps|built)\/(.+?)(?:\.wam)?$/,
    )?.[1];
    if (copy) return `${captured ?? copy.roomPath}, alone`;
    return captured ?? path.replace(/\.wam$/, "").replace(/^\//, "");
  } catch {
    return url.replace(/\.wam$/, "");
  }
}

function presenceText(item: PlayerRosterItem): string {
  if (item.presence.state === "unknown") return `<span class="dim">unknown</span>`;
  const room = item.presence.roomUrl
    ? `<br><code title="${esc(item.presence.roomUrl)}">${esc(roomLabel(item.presence.roomUrl))}</code>`
    : "";
  if (item.presence.state === "online") {
    return `${statusChip("online now", "active")}${room}<br><span class="dim">${esc(dateTime(item.presence.observedAt))} · live</span>`;
  }
  const state =
    item.presence.state === "recent"
      ? statusChip("recent", "active")
      : statusChip("offline", "inactive");
  return `${state}${room}<br><span class="dim">${esc(dateTime(item.presence.observedAt))} · fallback</span>`;
}

function rosterPageForm(
  query: ReturnType<typeof normalizePlayerRosterQuery>,
  page: number,
  label: string,
  rel: "prev" | "next",
): string {
  return `<form method="post" action="/manager/players/search" class="inline-form"><input type="hidden" name="q" value="${esc(query.q)}"><input type="hidden" name="flagged" value="${query.flagged ? "1" : ""}"><input type="hidden" name="isNpc" value="${query.isNpc === null ? "" : query.isNpc ? "1" : "0"}"><input type="hidden" name="page" value="${page}"><button class="mini-btn" type="submit" rel="${rel}">${label}</button></form>`;
}

function lintRail(item: PlayerRosterItem): string {
  if (item.lint.some((entry) => entry.severity === "danger")) return ` class="rail-danger"`;
  return item.lint.length ? ` class="rail-warn"` : "";
}

export function renderPlayerRosterRow(
  item: PlayerRosterItem,
  rawQuery: PlayerRosterQuery = {},
  options: PlayerRosterRowRenderOptions = {},
): string {
  const name = item.displayName || "Unnamed identity";
  const outsider = item.authentik ? null : withoutAccount(item, options.onlyHost);
  const identity = item.authentik
    ? `${statusChip(item.authentik.isActive ? "active" : "inactive", item.authentik.isActive ? "active" : "inactive")} <span class="dim">AK #${item.authentik.pk}</span><br><span class="dim">Authentik type</span> <code>${esc(item.authentik.type)}</code>`
    : statusChip("missing Authentik", "warn");
  const outside = item.platform?.outsideId
    ? `${statusChip(outsideLabel(item.platform.outsideId), "active")}<br>`
    : "";
  const warnings = item.lint.length
    ? `<br><a class="mini-link" href="/manager/players/lint">${item.lint.length} lint finding${item.lint.length === 1 ? "" : "s"}</a>`
    : "";
  const bans = item.activeBanCount
    ? ` ${statusChip(`${item.activeBanCount} active ban`, "warn")}`
    : "";
  const rowError = options.error
    ? `<div class="err-note" role="alert"><b>${esc(options.error.title)}</b><br>${esc(options.error.message)}${options.error.partial ? " Stop and reconcile before retrying." : ""}</div>`
    : "";
  return `<tr${lintRail(item)} id="${esc(item.key)}">
    <td>${rowError}<a class="row-name" href="/manager/players/${encodeURIComponent(item.key)}"><b>${esc(name)}</b></a><br><span class="dim">${esc(item.email || "no email")}</span>${warnings}</td>
    <td>${outsider ?? `${identity}<br>${loginMethods(item)}`}</td>
    <td>${outside}<span class="dim">${item.characterCount} character(s)</span></td>
    <td>${permissionChips(item)}${bans}${inlinePermissions(item, rawQuery, options)}</td>
    <td>${presenceText(item)}</td>
    <td><span class="dim">${esc(dateTime(item.createdAt))}</span></td>
  </tr>`;
}

export function renderPlayerRoster(
  result: PlayerRosterResult,
  rawQuery: PlayerRosterQuery,
  options: PlayerRosterRenderOptions = {},
): string {
  const query = normalizePlayerRosterQuery(rawQuery);
  const notice =
    typeof rawQuery.notice === "string" && rawQuery.notice
      ? `<p class="ok-note" role="status">${esc(rawQuery.notice.slice(0, 500))}</p>`
      : "";
  const totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));
  const previous =
    result.page > 1 ? rosterPageForm(query, result.page - 1, "← previous", "prev") : "";
  const next =
    result.page < totalPages ? rosterPageForm(query, result.page + 1, "next →", "next") : "";
  const rows = result.items.length
    ? result.items
        .map((item) =>
          renderPlayerRosterRow(item, rawQuery, { isGm: options.isGm, onlyHost: options.onlyHost }),
        )
        .join("")
    : `<tr><td colspan="6" class="dim">No identities match this filter.</td></tr>`;
  const createPrefill = options.createPrefill ?? {
    username: "",
    email: "",
    displayName: "",
    reason: "",
  };
  const create =
    options.isGm && result.identityAvailability === "available"
      ? `<details${options.createOpen || options.createPrefill ? " open" : ""}><summary class="mini-btn">+ Create staff identity</summary><form method="post" action="/manager/players/create" class="fields"><p class="dim">Creates an internal Authentik user with no password. The player must use the recovery flow to set credentials.</p><label class="field"><span class="flabel">Username</span><input name="username" value="${esc(createPrefill.username)}" pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,79}" required></label><label class="field"><span class="flabel">Email</span><input type="email" name="email" value="${esc(createPrefill.email)}" required></label><label class="field"><span class="flabel">Display name</span><input name="displayName" value="${esc(createPrefill.displayName)}" maxlength="150" required></label>${reasonInput("Audit reason", createPrefill.reason)}<label class="field"><span class="flabel">Type CREATE</span><input name="confirm" autocomplete="off" required></label><button class="mini-btn mini-btn-primary" type="submit">Create identity</button></form></details>`
      : "";
  const name = esc(outsideIdentity()?.name);
  const identityWord = result.total === 1 ? "identity" : "identities";
  const lintStat = result.lintCount
    ? `<a href="/manager/players/lint"><b>${result.lintCount}</b> lint finding${result.lintCount === 1 ? "" : "s"} to resolve</a>`
    : `<span class="dim">no lint findings</span>`;
  return `${notice}${noticeBlock({ error: options.error })}${availabilityNotice(result.identityAvailability, result.identityError, options.onlyHost)}
  <div class="section-head"><h2>Roster</h2>${options.onlyHost ? "" : `<p>One roster spanning Authentik, platform identity${name ? `, ${name} sync` : ""}, and live presence.</p>`}</div>
  <p class="statline"><span><b>${result.total}</b> ${identityWord} in view</span>${lintStat}</p>
  <form method="post" action="/manager/players/search" class="toolbar">
    <label class="field"><span class="flabel">Search</span><input name="q" value="${esc(query.q)}" placeholder="name, email, sub${name ? `, or ${name} id` : ""}"></label>
    <label class="field"><span class="flabel">Show</span><select name="flagged"><option value="">all identities</option><option value="1"${query.flagged ? " selected" : ""}>lint flagged only</option></select></label>
    <label class="field"><span class="flabel">Identity kind</span><select name="isNpc"><option value=""${query.isNpc === null ? " selected" : ""}>people and NPCs</option><option value="0"${query.isNpc === false ? " selected" : ""}>people only</option><option value="1"${query.isNpc === true ? " selected" : ""}>NPCs only</option></select></label>
    <div class="actions"><button class="mini-btn mini-btn-primary" type="submit">Apply</button><a class="mini-link" href="/manager/players">clear</a></div>
  </form>
  <div class="page-tools"><a class="btn" href="/manager/players/reports">In-game reports</a>${options.onlyHost ? "" : `<a class="btn" href="/manager/players/lint">Identity lint</a>`}${create}</div>
  <div class="table-wrap"><table><thead><tr><th>Player</th><th>Identity / login</th><th>${name ? `${name} / characters` : "Characters"}</th><th>Authority</th><th>Presence</th><th>Created</th></tr></thead><tbody>${rows}</tbody></table></div>
  <nav class="actions" aria-label="Player pages">${previous}<span class="dim">${result.total} result(s) · page ${result.page} of ${totalPages}</span>${next}</nav>`;
}

function lintAction(finding: IdentityLintFinding): string {
  const repairKey = finding.repairKey ?? finding.playerKeys[0];
  if (!repairKey) {
    return `<span class="dim">${finding.code === "orphan-source-connection" ? "manual Authentik review" : "manual review"}</span>`;
  }
  if (finding.code === "email-collision") {
    const duplicateKey = finding.playerKeys.find((key) => key !== repairKey);
    if (duplicateKey) {
      const query = new URLSearchParams({
        survivorKey: repairKey,
        duplicateKey,
      });
      const href = `/manager/players/${encodeURIComponent(repairKey)}?${query}#merge-duplicate`;
      return `<a class="mini-link" href="${esc(href)}">repair merge</a>`;
    }
  }
  const anchor =
    finding.code === "outside-connection-mismatch" || finding.code === "orphan-source-connection"
      ? "source-connections"
      : finding.code === "email-not-normalized" || finding.code === "connected-email-mismatch"
        ? "identity-edit"
        : "identity-actions";
  return `<a class="mini-link" href="/manager/players/${encodeURIComponent(repairKey)}#${anchor}">repair</a>`;
}

export function renderPlayerLint(result: PlayerLintResult): string {
  const rows = result.findings.length
    ? result.findings
        .map(
          (finding) =>
            `<tr class="rail-${finding.severity === "danger" ? "danger" : "warn"}"><td>${statusChip(finding.severity, "warn")}</td><td><b>${esc(finding.title)}</b><br><span class="dim">${esc(finding.detail)}</span></td><td><code>${esc(finding.code)}</code></td><td>${lintAction(finding)}</td></tr>`,
        )
        .join("")
    : `<tr><td colspan="4" class="dim">No identity invariant violations found.</td></tr>`;
  return `${availabilityNotice(result.identityAvailability, result.identityError)}
  <p><a class="mini-link" href="/manager/players">← Players</a></p>
  <div class="section-head"><h2>Identity lint</h2><p>Cross-store checks use Authentik source connections as login provenance; user <code>type</code> is not provenance.</p></div>
  <div class="table-wrap"><table><thead><tr><th>Severity</th><th>Finding</th><th>Class</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function renderPlayerReports(result: PlayerReportQueueResult): string {
  const rows = result.items.length
    ? result.items
        .map((report) => {
          const reporter = `<a class="mini-link" href="/manager/players/${encodeURIComponent(`db-${report.reporterPlayerId}`)}">${esc(report.reporterDisplayName)}</a><br><code>${esc(report.reporterPlayerId)}</code>`;
          const targetLabel =
            report.targetDisplayName || report.targetAuthentikSub || "Unknown target";
          const target = report.targetKey
            ? `<a class="mini-link" href="/manager/players/${encodeURIComponent(report.targetKey)}">${esc(targetLabel)}</a>${report.targetAuthentikSub ? `<br><code>${esc(report.targetAuthentikSub)}</code>` : ""}`
            : `${esc(targetLabel)}${report.targetAuthentikSub ? `<br><code>${esc(report.targetAuthentikSub)}</code><br><span class="dim">identity no longer present</span>` : ""}`;
          return `<tr>
            <td>${esc(dateTime(report.createdAt))}<br><span class="dim">Correlation</span> <code>${esc(report.correlationId)}</code></td>
            <td>${reporter}</td>
            <td>${target}</td>
            <td>${report.roomUrl ? `<code>${esc(report.roomUrl)}</code>` : `<span class="dim">room unavailable</span>`}</td>
            <td>${esc(report.reason)}</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="5" class="dim">No in-game player reports have been recorded.</td></tr>`;
  const truncation = result.truncated
    ? `<p class="err-note" role="status">Showing the newest 100 reports. Older rows remain in the append-only audit table.</p>`
    : "";
  return `<p><a class="mini-link" href="/manager/players">← Players</a></p>
  <div class="section-head"><div><h2>In-game report queue</h2><p>Reports players made in the game. This queue is separate from product feedback and remains append-only.</p></div></div>
  ${truncation}<div class="table-wrap"><table><thead><tr><th>Reported at</th><th>Reporter</th><th>Reported player / target</th><th>Room</th><th>Reason</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function reasonInput(label = "Audit reason", value = ""): string {
  return `<label class="field field-stacked"><span class="flabel">${esc(label)}</span><textarea name="reason" maxlength="2000" required>${esc(value)}</textarea></label>`;
}

function identityPanel(player: PlayerDetail, options: PlayerDetailRenderOptions): string {
  const user = player.authentik;
  const outsider = user ? null : withoutAccount(player, options.onlyHost);
  if (outsider) {
    return `<section class="panel panel-main" id="identity-actions"><h2>Identity</h2><p>${outsider}</p><dl><dt>Email</dt><dd>${esc(player.email || "—")}</dd></dl></section>`;
  }
  const sources = user
    ? player.sourceConnections.length
      ? player.sourceConnections
          .map(
            (connection) =>
              `<li><b>${esc(connection.sourceName)}</b> ${statusChip(gameLogin(connection) ?? "source", gameLogin(connection) ? "active" : "source")}<br><code>${esc(connection.identifier)}</code>${options.actor.isGm ? `<details><summary class="mini-btn mini-btn-danger">unlink</summary><form method="post" action="/manager/players/${encodeURIComponent(player.key)}/sources/${connection.pk}/unlink" class="fields">${reasonInput()}<label class="field"><span class="flabel">Type UNLINK</span><input name="confirm" autocomplete="off" required></label><button class="mini-btn mini-btn-danger" type="submit">Unlink login method</button></form></details>` : ""}</li>`,
          )
          .join("")
      : `<li class="dim">Local Authentik login only.</li>`
    : `<li class="dim">No Authentik user was matched.</li>`;
  const edit =
    user && options.actor.isGm
      ? `<form method="post" action="/manager/players/${encodeURIComponent(player.key)}/identity" class="fields" id="identity-edit">
      <label class="field"><span class="flabel">Email</span><input type="email" name="email" value="${esc(player.email)}" required></label>
      <label class="field"><span class="flabel">Display name</span><input name="displayName" value="${esc(player.displayName)}" maxlength="150" required></label>
      ${reasonInput()}<div class="actions"><button class="mini-btn mini-btn-primary" type="submit">Update identity</button></div>
    </form>`
      : "";
  const active =
    user && options.actor.isGm
      ? user.isActive
        ? `<details><summary class="mini-btn mini-btn-danger">Deactivate identity</summary><form method="post" action="/manager/players/${encodeURIComponent(player.key)}/active" class="fields"><input type="hidden" name="active" value="false">${reasonInput()}<label class="field"><span class="flabel">Type DEACTIVATE</span><input name="confirm" autocomplete="off" required></label><button class="mini-btn mini-btn-danger" type="submit">Deactivate identity</button></form></details>`
        : `<form method="post" action="/manager/players/${encodeURIComponent(player.key)}/active" class="fields"><input type="hidden" name="active" value="true">${reasonInput()}<button class="mini-btn" type="submit">Activate identity</button></form>`
      : "";
  const outside = outsideIdentity();
  const relinkUrl =
    outside && options.authentikPublicUrl
      ? new URL(
          `/source/oauth/login/${outside.source.slug}/`,
          options.authentikPublicUrl,
        ).toString()
      : null;
  const relink = !outside
    ? ""
    : relinkUrl
      ? `<details><summary class="mini-btn">Player relink instructions</summary><p class="err-note"><b>Do not open this URL as staff.</b> Copy it to the target player; they must open it in their own browser session and enter their own ${esc(outside.source.credentials)} credentials.</p><label class="field"><span class="flabel">Player-facing ${esc(outside.name)} relink URL</span><input value="${esc(relinkUrl)}" readonly></label></details>`
      : `<p class="dim">Player relink URL is unavailable until <code>AUTHENTIK_PUBLIC_URL</code> is configured.</p>`;
  const sourceEmail =
    user?.sourceEmail == null
      ? ""
      : `<dt>Latest ${esc(outside?.name)} source email</dt><dd>${esc(user.sourceEmail || "—")}</dd>`;
  return `<section class="panel panel-main" id="identity-actions"><div class="section-head"><h2>Identity</h2><div>${user ? statusChip(user.isActive ? "active" : "inactive", user.isActive ? "active" : "inactive") : statusChip("missing", "warn")}</div></div>
    <dl><dt>Authentik sub</dt><dd><code>${esc(user?.uid ?? player.platform?.authentikSub ?? "—")}</code></dd><dt>Authentik type</dt><dd>${esc(user?.type ?? "—")} <span class="dim">(storage class, not login provenance)</span></dd><dt>Login provenance</dt><dd>${esc(provenanceLabel(player.loginProvenance))}</dd><dt>Email</dt><dd>${esc(player.email || "—")}</dd>${sourceEmail}</dl>
    ${edit}<h3 id="source-connections">Login methods</h3><ul>${sources}</ul>${relink}${active}
  </section>`;
}

function permissionsPanel(player: PlayerDetail, options: PlayerDetailRenderOptions): string {
  if (!player.platform)
    return `<section class="panel panel-side"><h2>Permissions</h2><p class="dim">No platform row.</p></section>`;
  const pinned = player.environmentPinnedAdmin
    ? `<p class="err-note" role="status">This email is pinned by <code>PLATFORM_ADMIN_EMAILS</code>; demotion is blocked.</p>`
    : "";
  const form = options.actor.isGm
    ? `<form method="post" action="/manager/players/${encodeURIComponent(player.key)}/permissions" class="fields">
      <input type="hidden" name="expectedUpdatedAt" value="${esc(player.platform.updatedAt)}">
      <input type="hidden" name="targetIsNpc" value="${player.isNpc ? "true" : "false"}">
      <label class="dim"><input type="hidden" name="isStaff" value="false"><input type="checkbox" name="isStaff" value="true"${player.platform.isStaff ? " checked" : ""}> staff</label>
      <label class="dim"><input type="hidden" name="isGm" value="false"><input type="checkbox" name="isGm" value="true"${player.platform.isGm ? " checked" : ""}> GM</label>
      ${reasonInput()}<button class="mini-btn mini-btn-primary" type="submit">Save permissions</button>
    </form>`
    : `<p class="dim">GM authority is required to change these flags.</p>`;
  return `<section class="panel panel-side"><h2>Permissions</h2>${pinned}${form}</section>`;
}

function systemActorPanel(player: PlayerDetail, options: PlayerDetailRenderOptions): string {
  if (!player.platform) {
    return `<section class="panel panel-side"><h2>System actor</h2><p class="dim">No platform row.</p></section>`;
  }
  const status = player.isNpc ? statusChip("flag set", "warn") : statusChip("flag clear", "active");
  const priorReports =
    player.conductReportSubjectCount > 0
      ? `<div class="err-note" role="status"><b>Prior conduct reports:</b> ${esc(String(player.conductReportSubjectCount))} report${player.conductReportSubjectCount === 1 ? "" : "s"} named this account. Latest report: ${esc(dateTime(player.latestConductReportSubjectAt))}.</div>`
      : "";
  const action = options.actor.isGm
    ? `<details><summary class="mini-btn mini-btn-danger">${player.isNpc ? "Clear system actor flag" : "Set system actor flag"}</summary><form method="post" action="/manager/players/${encodeURIComponent(player.key)}/permissions" class="fields">
      <input type="hidden" name="isStaff" value="${player.platform.isStaff ? "true" : "false"}">
      <input type="hidden" name="isGm" value="${player.platform.isGm ? "true" : "false"}">
      <input type="hidden" name="targetIsNpc" value="${player.isNpc ? "false" : "true"}">
      <input type="hidden" name="expectedUpdatedAt" value="${esc(player.platform.updatedAt)}">
      ${reasonInput("System actor reason")}<label class="field"><span class="flabel">Type ${esc(PLAYER_NPC_CONFIRMATION)}</span><input name="confirm" autocomplete="off" required></label><button class="mini-btn mini-btn-danger" type="submit">${player.isNpc ? "Clear system actor flag" : "Set system actor flag"}</button>
    </form></details>`
    : "";
  return `<section class="panel panel-side"><h2>System actor</h2><p><b>Current status:</b> ${status}</p><p>Conduct reports naming this account will be refused while the flag is set.</p>${priorReports}${action}</section>`;
}

function sessionsPanel(player: PlayerDetail, options: PlayerDetailRenderOptions): string {
  const body =
    player.sessionsAvailability === "error"
      ? `<p class="err-note" role="alert">${esc(player.sessionsError ?? "Sessions unavailable.")}</p>`
      : player.sessions.length
        ? `<ul>${player.sessions.map((session) => `<li><code>${esc(session.uuid)}</code><br><span class="dim">last used ${esc(dateTime(session.lastUsed))} · expires ${esc(dateTime(session.expires))}</span></li>`).join("")}</ul>`
        : `<p class="dim">No active sessions returned.</p>`;
  const revoke =
    player.authentik && options.actor.isGm
      ? `<details><summary class="mini-btn mini-btn-danger">Revoke all sessions</summary><form method="post" action="/manager/players/${encodeURIComponent(player.key)}/sessions/revoke" class="fields">${reasonInput()}<label class="field"><span class="flabel">Type REVOKE</span><input name="confirm" autocomplete="off" required></label><button class="mini-btn mini-btn-danger" type="submit">Revoke sessions</button></form></details>`
      : "";
  return `<section class="panel panel-side"><h2>Sessions</h2>${body}${revoke}</section>`;
}

function charactersPanel(player: PlayerDetail, options: PlayerDetailRenderOptions): string {
  const body = player.characters.length
    ? `<ul>${player.characters
        .map((character) => {
          const appearanceActions = options.actor.isGm
            ? `<div class="actions"><a class="mini-link" href="/characters/${encodeURIComponent(character.id)}/appearance">Edit appearance</a><details><summary class="mini-btn mini-btn-danger">Reset to default</summary><form method="post" action="/manager/players/${encodeURIComponent(player.key)}/characters/${encodeURIComponent(character.id)}/appearance/reset" class="fields"><p class="dim">The reason is player-visible on this character's sheet.</p>${reasonInput("Player-visible reason")}<button class="mini-btn mini-btn-danger" type="submit">Reset to default</button></form></details></div>`
            : "";
          return `<li><b>${esc(character.name)}</b> ${statusChip(character.status, character.selected ? "active" : "source")}${character.selected ? " selected" : ""}${character.outsideId ? ` · <span class="dim">${esc(outsideLabel(character.outsideId))}</span>` : ""}${appearanceActions}</li>`;
        })
        .join("")}</ul>`
    : `<p class="dim">No characters.</p>`;
  return `<section class="panel panel-main"><h2>Characters (${player.characters.length})</h2>${body}</section>`;
}

function liveKickControl(player: PlayerDetail): string {
  if (player.presence.state !== "online" || !player.presence.roomUrl) {
    return `<div class="err-note" role="status"><b>Kick unavailable:</b> this player is not confirmed online by the game server. Fallback observations do not prove a current connection.</div>
    <button class="mini-btn" type="button" disabled>Kick unavailable</button>`;
  }
  return `<details><summary class="mini-btn mini-btn-danger">Kick from current room</summary><form method="post" action="/manager/players/${encodeURIComponent(player.key)}/kick" class="fields">
    <input type="hidden" name="roomUrl" value="${esc(player.presence.roomUrl)}">
    <p class="dim">Current room: <code>${esc(player.presence.roomUrl)}</code>. If immediate removal cannot be confirmed, a room ban will deny the next transition and the result will say so explicitly.</p>
    ${reasonInput("Kick reason")}<label class="field"><span class="flabel">Type KICK</span><input name="confirm" autocomplete="off" required></label><button class="mini-btn mini-btn-danger" type="submit">Kick player</button>
  </form></details>`;
}

/** Whether they may write out of character in the game's chat. */
function chatControl(player: PlayerDetail): string {
  const { chatSilence } = player;
  const form = (summary: string, fields: string, button: string) =>
    `<details><summary class="mini-btn mini-btn-danger">${summary}</summary><form method="post" action="/manager/players/${encodeURIComponent(player.key)}/chat/silence" class="fields">${fields}<button class="mini-btn mini-btn-danger" type="submit">${button}</button></form></details>`;
  if (chatSilence) {
    const until = chatSilence.until ? `until ${esc(dateTime(chatSilence.until))}` : "until lifted";
    return `<p><b>Out-of-character chat</b> ${statusChip("stopped", "warn")} ${until}<br><span class="dim">${esc(chatSilence.reason)}</span></p>${form(
      "Let them write again",
      `<input type="hidden" name="length" value="none">${reasonInput("Reason")}`,
      "Let them write again",
    )}`;
  }
  const lengths = SILENCE_FOR.map(([key, name]) => `<option value="${key}">${name}</option>`);
  return form(
    "Stop out-of-character chat",
    `<p class="dim">They can still play and speak in character.</p><label class="field"><span class="flabel">For how long</span><select name="length">${lengths.join("")}</select></label>${reasonInput("Reason (they will see it)")}`,
    "Stop them writing",
  );
}

function moderationPanel(player: PlayerDetail): string {
  if (!player.platform)
    return `<section class="panel panel-main"><h2>Moderation</h2><p class="dim">No platform row.</p></section>`;
  const active = player.bans.filter((ban) => ban.active);
  const activeList = active.length
    ? `<ul>${active.map((ban) => `<li class="rail-danger"><b>${esc(ban.scope)} ban</b>${ban.roomUrl ? ` · <code>${esc(ban.roomUrl)}</code>` : ""}<br>${esc(ban.reason)} · <span class="dim">${esc(dateTime(ban.issuedAt))}${ban.expiresAt ? ` until ${esc(dateTime(ban.expiresAt))}` : ""}</span><details><summary class="mini-btn mini-btn-danger">Lift ban</summary><form method="post" action="/manager/players/${encodeURIComponent(player.key)}/bans/${encodeURIComponent(ban.id)}/lift" class="fields"><input type="hidden" name="confirm" value="UNBAN">${reasonInput("Lift reason")}<button class="mini-btn mini-btn-danger" type="submit">Lift ban</button></form></details></li>`).join("")}</ul>`
    : `<p class="dim">No active platform bans.</p>`;
  const systemActorWarning = player.isNpc
    ? `<div class="err-note" role="status"><b>System actor warning:</b> this account runs an NPC. A kick can fall back to a room ban, and a platform ban stops its automated account within that scope. Confirm only if that interruption is intentional.</div>`
    : "";
  return `<section class="panel panel-main"><h2>Moderation</h2>${systemActorWarning}<p>${presenceText(player)}</p>
    <div class="actions">${liveKickControl(player)}${chatControl(player)}</div>
    <h3>Active bans</h3>${activeList}
    <details><summary class="mini-btn mini-btn-danger">Issue ban</summary><form method="post" action="/manager/players/${encodeURIComponent(player.key)}/bans" class="fields">
      <label class="field"><span class="flabel">Scope</span><select name="scope"><option value="world">world</option><option value="room">room</option></select></label>
      <label class="field"><span class="flabel">Room URL (room scope)</span><input type="url" name="roomUrl" value="${esc(player.presence.roomUrl ?? "")}"></label>
      <label class="field"><span class="flabel">Expires (optional UTC)</span><input type="datetime-local" name="expiresAt"></label>
      ${reasonInput("Ban reason")}<label class="field"><span class="flabel">Type BAN</span><input name="confirm" autocomplete="off" required></label><button class="mini-btn mini-btn-danger" type="submit">Issue platform ban</button>
    </form></details>
  </section>`;
}

function housingPanel(player: PlayerDetail, options: PlayerDetailRenderOptions): string {
  if (!player.platform) {
    return `<section class="panel panel-main"><h2>Properties</h2><p class="dim">No platform row.</p></section>`;
  }
  const claims = options.activePlotClaims ?? [];
  const body = claims.length
    ? `<ul>${claims
        .map(
          (
            claim,
          ) => `<li><b>${esc(claim.areaName)}</b> · <span class="dim">${esc(claim.plotType)}</span><br><code>${esc(claim.roomPath)}</code><br><span class="dim">Area <code>${esc(claim.areaId)}</code> · claimed ${esc(dateTime(claim.claimedAt))}</span>
      <details><summary class="mini-btn mini-btn-danger">Revoke plot claim</summary><form method="post" action="/manager/players/${encodeURIComponent(player.key)}/plot-claims/${encodeURIComponent(claim.id)}/revoke" class="fields">
        <p class="dim">Ownership will be removed from the served map before the database mirror is released. Existing furniture remains in place for recovery.</p>
        ${reasonInput("Revoke reason")}<label class="field"><span class="flabel">Type REVOKE</span><input name="confirm" autocomplete="off" required></label><button class="mini-btn mini-btn-danger" type="submit">Revoke plot claim</button>
      </form></details></li>`,
        )
        .join("")}</ul>`
    : `<p class="dim">No active property claims.</p>`;
  return `<section class="panel panel-main"><h2>Properties</h2>${body}</section>`;
}

function lintPanel(player: PlayerDetail): string {
  const body = player.lint.length
    ? `<ul>${player.lint.map((finding) => `<li class="rail-${finding.severity === "danger" ? "danger" : "warn"}"><b>${esc(finding.title)}</b><br><span class="dim">${esc(finding.detail)}</span></li>`).join("")}</ul>`
    : `<p class="dim">No findings for this identity.</p>`;
  return `<section class="panel panel-full"><h2>Identity lint</h2>${body}</section>`;
}

function deleteAccountPanel(player: PlayerDetail, options: PlayerDetailRenderOptions): string {
  if (!player.canDeleteAccount || !options.actor.isGm) return "";
  return `<section class="panel panel-full rail-danger"><h2>Delete account</h2>
    <p>For a player who asked for it. Their sign-in and email address go, and their characters' names, looks and notes. Reports and bans stay. This can't be undone.</p>
    <div class="actions"><details><summary class="mini-btn mini-btn-danger">Delete account</summary><form method="post" action="/manager/players/${encodeURIComponent(player.key)}/account/delete" class="fields">${reasonInput("Reason (kept, so leave their address out)")}<label class="field"><span class="flabel">Type their email address</span><input name="confirm" type="email" autocomplete="off" required></label><button class="mini-btn mini-btn-danger" type="submit">Delete for good</button></form></details></div></section>`;
}

function destructiveIdentityPanel(
  player: PlayerDetail,
  options: PlayerDetailRenderOptions,
): string {
  if (!player.authentik || !options.actor.isGm) return "";
  const remove = player.canDeleteIdentity
    ? `<details><summary class="mini-btn mini-btn-danger">Delete zero-data identity</summary><form method="post" action="/manager/players/${encodeURIComponent(player.key)}/delete" class="fields">${reasonInput()}<label class="field"><span class="flabel">Type DELETE</span><input name="confirm" autocomplete="off" required></label><button class="mini-btn mini-btn-danger" type="submit">Delete identity</button></form></details>`
    : player.canDeleteAccount
      ? ""
      : `<p class="dim">Delete is unavailable because this identity has a platform row or characters. Deactivate it instead.</p>`;
  const merge = `<details id="merge-duplicate"${options.mergePrefill ? " open" : ""}><summary class="mini-btn mini-btn-danger">Merge duplicate identities</summary><form method="post" action="/manager/players/merge" class="fields"><label class="field"><span class="flabel">Survivor key</span><input name="survivorKey" value="${esc(options.mergePrefill?.survivorKey ?? player.key)}" required></label><label class="field"><span class="flabel">Zero-data duplicate key</span><input name="duplicateKey" value="${esc(options.mergePrefill?.duplicateKey ?? "")}" placeholder="ak-123" required></label><label class="field"><span class="flabel">Canonical survivor email</span><input type="email" name="email" value="${esc(player.email.toLowerCase())}" required></label>${reasonInput()}<label class="field"><span class="flabel">Type MERGE</span><input name="confirm" autocomplete="off" required></label><button class="mini-btn mini-btn-danger" type="submit">Run composed merge</button></form></details>`;
  return `<section class="panel panel-full rail-danger"><h2>Destructive identity actions</h2><p class="dim">External writes are not transactional with the platform audit. Partial outcomes stop with a visible reconciliation warning.</p><div class="actions">${remove}${merge}</div></section>`;
}

function auditPanel(player: PlayerDetail): string {
  const summary = (label: string, values: string[]): string =>
    values.length
      ? `<div><b>${esc(label)}:</b><ul>${values.map((value) => `<li>${esc(value)}</li>`).join("")}</ul></div>`
      : "";
  const rows = player.audit.length
    ? player.audit
        .map(
          (entry) =>
            `<tr><td>${esc(dateTime(entry.createdAt))}<br><span class="dim">Correlation</span><br><code>${esc(entry.correlationId)}</code></td><td><b>${esc(entry.actorDisplayName)}</b><br><code>${esc(entry.actorPlayerId)}</code></td><td><code>${esc(entry.action)}</code><br>${statusChip(entry.outcome, entry.outcome === "failed" ? "warn" : entry.outcome === "succeeded" ? "active" : "source")}</td><td>${esc(entry.reason)}</td><td>${summary("Before", entry.beforeSummary)}${summary("After", entry.afterSummary) || `<span class="dim">No public change summary.</span>`}</td></tr>`,
        )
        .join("")
    : `<tr><td colspan="5" class="dim">No player-admin audit rows.</td></tr>`;
  return `<section class="panel panel-full"><h2>Admin audit</h2><p class="dim">Only an allow-listed projection of before/after data is shown; credentials and unknown JSON fields are never rendered.</p><div class="table-wrap"><table><thead><tr><th>At</th><th>Actor</th><th>Action / outcome</th><th>Reason</th><th>Selected changes</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

export function renderPlayerDetail(
  player: PlayerDetail,
  options: PlayerDetailRenderOptions,
): string {
  const guestOf = homeOf(player.platform?.authentikSub ?? "");
  const withoutEmail = guestOf
    ? `Guest from ${guestOf}`
    : player.platform && isVisitor(player.platform)
      ? "Visitor without an account, deleted a day after they were last here"
      : "No email";
  return `${noticeBlock(options)}<p><a class="mini-link" href="/manager/players">← Players</a></p>
  <div class="section-head"><div><h2>${esc(player.displayName || "Unnamed identity")}</h2><p>${esc(player.email || withoutEmail)} · <code>${esc(player.key)}</code></p></div><div>${player.lint.length ? statusChip(`${player.lint.length} lint`, "warn") : statusChip("lint clean", "active")}</div></div>
  <div class="detail-cols">
    <div class="detail-col">${permissionsPanel(player, options)}${systemActorPanel(player, options)}${options.accountPanel ?? ""}${sessionsPanel(player, options)}</div>
    <div class="detail-col">${identityPanel(player, options)}${housingPanel(player, options)}${moderationPanel(player)}${charactersPanel(player, options)}</div>
  </div>
  <div class="detail-stack">${lintPanel(player)}${deleteAccountPanel(player, options)}${destructiveIdentityPanel(player, options)}${auditPanel(player)}</div>`;
}
