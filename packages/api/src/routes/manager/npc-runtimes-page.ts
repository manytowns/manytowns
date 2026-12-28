/**
 * The NPC duty board: a read-only answer to "is anything wrong, and who is
 * driving what". Every control lives on the per-NPC page, because four separate
 * edit surfaces embedded in table cells had already made this unreadable and
 * each new one made it worse.
 */
import { esc } from "../_layout.ts";
import { evaluateNpcDuty } from "../../../../spatial-bot/src/npc-schedule.ts";
import { npcScheduleFormValues } from "./npc-schedule-form.ts";
import type { NpcReadinessFinding, NpcReadinessResult } from "./npc-readiness.ts";
import {
  cadenceFields,
  driverStatus,
  enabledChip,
  npcViews,
  roomLabel,
  runtimePath,
  scheduleFields,
  stateChip,
  summonWindow,
  timestamp,
} from "./npc-runtime-fields.ts";
import {
  NPC_RUNTIME_ADMIN_BASE_PATH,
  type NpcRuntimeFormValues,
  type NpcRuntimeSummary,
} from "./npc-runtimes.ts";

const BOARD_COLUMNS = 6;

/**
 * How this runtime is standing, derived rather than stored. There used to be a
 * lifecycle enum saying exactly this, which is what made a summon permanent.
 */
function describeDuty(runtime: NpcRuntimeSummary, duty: string): string {
  if (duty === "summoned") return "summoned";
  if (runtime.scheduleWindow) return "scheduled";
  return "always";
}

function healthCell(runtime: NpcRuntimeSummary): string {
  const heartbeat = timestamp(runtime.lastHeartbeatAt, "never");
  const restarts =
    runtime.restartCount === 0
      ? ""
      : `<br><span class="dim">${esc(runtime.restartCount)} restart${runtime.restartCount === 1 ? "" : "s"}</span>`;
  const error =
    runtime.lastError === null
      ? ""
      : `<br><span class="status status-declined">last error</span><br><span class="dim">${esc(runtime.lastError)}</span>`;
  return `<span class="dim">${heartbeat}</span>${restarts}${error}`;
}

function renderRuntimeRow(
  runtime: NpcRuntimeSummary,
  now: Date,
  { actorPlayerId, roomNames }: NpcRuntimesPageOptions,
): string {
  const duty = evaluateNpcDuty(
    runtime.scheduleWindow,
    summonWindow(runtime),
    now,
    runtime.summonRestoresEnabled,
  );
  const href = esc(runtimePath(runtime.key));
  return `<tr id="runtime-${esc(runtime.key)}">
    <td><a class="row-name" href="${href}"><b>${esc(runtime.displayName)}</b></a><br>
      <code>${esc(runtime.key)}</code></td>
    <td>${esc(roomLabel(runtime.roomPath, roomNames))}<br>
      <span class="dim">${esc(runtime.scenarioKey)}</span></td>
    <td>${enabledChip(runtime.enabled)}<br>
      <span class="dim">${esc(describeDuty(runtime, duty))}</span></td>
    <td>${driverStatus(runtime, now, actorPlayerId)}</td>
    <td>${stateChip(runtime, now, duty)}</td>
    <td>${healthCell(runtime)}</td>
  </tr>`;
}

export interface NpcRuntimesPageOptions {
  scenarioKeys: readonly string[];
  /** Game join paths of active registry rooms; the create form offers a select. */
  roomPaths?: readonly string[];
  roomNames?: ReadonlyMap<string, string>;
  canCreate: boolean;
  canEditAppearance: boolean;
  actorPlayerId?: string;
  actorIsGm?: boolean;
  /** Directing an NPC is a GM act today; the Authentik flow gates it again. */
  canPossess?: boolean;
  createUnavailableReason?: string;
  form?: NpcRuntimeFormValues;
  error?: string;
  /** Board-level notices. Everything else lands on the runtime's own page. */
  summoning?: string;
  /** A retired NPC has no page left to be told about it on. */
  retired?: { displayName: string; retained: boolean };
  readiness?: NpcReadinessResult;
}

function readinessAction(finding: NpcReadinessFinding): string {
  if (!finding.repairKey) return '<span class="dim">manual review</span>';

  const playerRepair = finding.code === "no-runtime" || finding.code === "human-account-marked-npc";
  // Runtime repairs now land on the NPC's own page, where the control that
  // fixes them actually lives, rather than an anchor into a row that only reports.
  const href = playerRepair
    ? `/manager/players/${encodeURIComponent(finding.repairKey)}`
    : runtimePath(finding.repairKey);
  return `<a class="mini-link" href="${esc(href)}">${playerRepair ? "review player" : "open its page"}</a>`;
}

function renderReadinessFinding(finding: NpcReadinessFinding): string {
  const tone =
    finding.severity === "danger"
      ? { rail: "rail-danger", chip: "status-declined", label: "danger" }
      : finding.severity === "warning"
        ? { rail: "rail-warn", chip: "status-warn", label: "warning" }
        : { rail: "rail-neutral", chip: "status-triaged", label: "info" };
  const id = `readiness-${encodeURIComponent(finding.id)}`;
  return `<article class="card ${tone.rail}" id="${esc(id)}" data-readiness-code="${esc(finding.code)}" data-readiness-severity="${tone.label}">
    <div class="card-main"><span class="status ${tone.chip}">${tone.label}</span>
      <span class="card-copy"><span class="name">${esc(finding.title)}</span>
        <span class="dim">${esc(finding.detail)}</span></span></div>
    <span class="badges">${readinessAction(finding)}</span>
  </article>`;
}

function renderReadiness(result: NpcReadinessResult | undefined): string {
  if (!result) return "";

  const identityUnknown =
    result.identityInventory === "unknown"
      ? '<p class="dim rail-neutral" role="status" data-readiness-identity="unknown"><b>Identity readiness unknown.</b> Authentik identity inventory is unavailable. Duty and schedule findings remain available.</p>'
      : "";
  // Named here so an operator socket outage reads as infrastructure rather than
  // as possession behaving strangely: taking a stage still works and the bot
  // still stands down, but neither can be confirmed empty, so both refuse to say
  // the seat is clear.
  const presenceUnavailable =
    result.presenceObservation === "unavailable"
      ? '<p class="dim rail-warn" role="status" data-readiness-presence="unavailable"><b>Room occupancy cannot be observed.</b> The connection to the game server is down, so taking or releasing a stage cannot confirm the NPC\'s seat is empty. Possession still holds the lease and keeps the bot stopped; a GM can force a release if this persists.</p>'
      : "";
  const findings = result.findings.length
    ? `<div class="cards">${result.findings.map(renderReadinessFinding).join("")}</div>`
    : '<p class="dim">No readiness findings.</p>';
  return `<section class="panel panel-full" id="npc-readiness">
    <div class="section-head"><h2>Needs attention</h2>
      <p>Why an NPC may not be standing, plus identity and roster notes worth reviewing.</p></div>
    ${identityUnknown}${presenceUnavailable}${findings}
  </section>`;
}

function renderCreateForm(options: NpcRuntimesPageOptions): string {
  if (!options.canCreate) return "";

  const scenarioKey = options.form?.scenarioKey ?? options.scenarioKeys[0] ?? "";
  const values: NpcRuntimeFormValues = options.form ?? {
    displayName: "",
    roomPath: "",
    scenarioKey,
    ...npcScheduleFormValues(null, ""),
    requireAudience: "true",
    speechGapSeconds: "",
    startOffsetSeconds: "",
  };
  const unavailable = Boolean(options.createUnavailableReason) || options.scenarioKeys.length === 0;
  const scenarioOptions = options.scenarioKeys
    .map(
      (key) =>
        `<option value="${esc(key)}"${key === scenarioKey ? " selected" : ""}>${esc(key)}</option>`,
    )
    .join("");
  const error = options.error ? `<p class="err-note" role="alert">${esc(options.error)}</p>` : "";
  const unavailableReason =
    options.createUnavailableReason ??
    (options.scenarioKeys.length === 0
      ? "NPC creation is unavailable until a production scenario is deployed."
      : undefined);
  const unavailableNote = unavailableReason
    ? `<p class="err-note" role="status">${esc(unavailableReason)}</p>`
    : "";
  const disabled = unavailable ? " disabled" : "";

  const open = options.form || options.error || options.createUnavailableReason ? " open" : "";
  return `<details class="panel panel-full" id="create-npc"${open}>
    <summary class="mini-link">Add one who does a shared routine</summary>
    <p class="dim">For a routine that already exists on the Shared routines page. They are created
      off duty, with a look of their own you can change.</p>
    ${error}${unavailableNote}
    <form method="post" action="/manager${NPC_RUNTIME_ADMIN_BASE_PATH}"
      class="fields local-character-form" id="npc-runtime-create-form">
      <label class="field"><span class="flabel">Display name</span>
        <input name="displayName" value="${esc(values.displayName)}" maxlength="80"
          required${disabled}></label>
      <label class="field"><span class="flabel">Room</span>
        ${
          options.roomPaths?.length
            ? `<select name="roomPath" required${disabled}>${[...options.roomPaths]
                .map(
                  (path) =>
                    `<option value="${esc(path)}"${path === values.roomPath ? " selected" : ""}>${esc(roomLabel(path, options.roomNames))}</option>`,
                )
                .join("")}</select>`
            : `<input name="roomPath" value="${esc(values.roomPath)}" maxlength="2000"
          placeholder="/~/maps/my-town.wam" required${disabled}>`
        }</label>
      <label class="field"><span class="flabel">Routine</span>
        <select name="scenarioKey" required${disabled}>${scenarioOptions}</select></label>
      ${scheduleFields(values, unavailable)}
      ${cadenceFields(values, unavailable)}
      <p class="dim">New NPCs are created off duty so you can check the placement and
        cadence before anyone meets them; put one on duty when it should stand a shift.
        Scheduled characters start and stop within a few seconds of their window.
        Use Run a scene for a temporary posting.</p>
      <div class="actions"><button class="btn-primary" type="submit"${disabled}>
        Create NPC (off duty)</button></div>
    </form>
  </details>`;
}

export function renderNpcRuntimesPage(
  runtimes: readonly NpcRuntimeSummary[],
  options: NpcRuntimesPageOptions,
  now = new Date(),
): string {
  const rows = runtimes.length
    ? runtimes.map((runtime) => renderRuntimeRow(runtime, now, options)).join("")
    : `<tr><td colspan="${BOARD_COLUMNS}" class="dim">Nobody yet. Press “Add an NPC” to make the first one.</td></tr>`;
  const notice = options.summoning
    ? `<p class="ok-note"><b>Summoning ${esc(options.summoning)}…</b> Expect the NPC at its post in about 20–60 seconds.</p>`
    : options.retired
      ? options.retired.retained
        ? // Says which of the two happened. "Retired" alone would leave staff
          // unsure whether the identity is really gone.
          `<p class="ok-note"><b>${esc(options.retired.displayName)} is retired.</b> Its account and standing records are gone, but retained history &mdash; a player report, a whisper, or a staff audit record &mdash; still refers to the identity, so the player row remains as a tombstone.</p>`
        : `<p class="ok-note"><b>${esc(options.retired.displayName)} is gone.</b> Its account, character, and records were all removed; nothing referred to it.</p>`
      : "";
  const add = options.canCreate
    ? '<a class="mini-btn mini-btn-primary" href="/manager/npc-builder">Add an NPC</a>'
    : "";
  return `${npcViews("cast")}
${notice}
  <div class="section-head"><h2>NPCs</h2>
    <p>Everybody the game plays. Open one to change what they do, how they look or when they are
      about. One reported running is marked stale after 45 seconds without a heartbeat.</p></div>
  <div class="actions">${add}
    <a class="mini-btn" href="/manager${NPC_RUNTIME_ADMIN_BASE_PATH}/summon">Run a scene</a></div>
${renderReadiness(options.readiness)}
  <div class="table-wrap"><table>
    <thead><tr><th scope="col">Character</th><th scope="col">Where and what</th>
      <th scope="col">Duty</th><th scope="col">Driver</th>
      <th scope="col">State</th><th scope="col">Health</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
${renderCreateForm(options)}`;
}
