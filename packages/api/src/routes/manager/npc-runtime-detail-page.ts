/**
 * One NPC, every control.
 *
 * These controls used to live inside the duty board's row cells, which put four
 * separate edit surfaces into a twelve-column table and made the two possession
 * actions look lopsided — release was a button, take was a disclosure hiding a
 * two-field form. Each new control made that worse, and retirement is next.
 *
 * So the board reports and this page acts. Take and release are both one click
 * from the board now, because both land here.
 */
import { esc } from "../_layout.ts";
import { evaluateNpcDuty } from "../../../../spatial-bot/src/npc-schedule.ts";
import { describeNpcSchedule, npcScheduleFormValues } from "./npc-schedule-form.ts";
import {
  cadenceFields,
  cadenceFormValues,
  describeCadence,
  driverStatus,
  enabledChip,
  possessionIsCurrent,
  roomLabel,
  runtimePath,
  scheduleFields,
  stateChip,
  summonWindow,
  timestamp,
  type NpcRuntimeCadenceEdit,
  type NpcRuntimeScheduleEdit,
} from "./npc-runtime-fields.ts";
import {
  NPC_POSSESSION_DEFAULT_DURATION_MINUTES,
  NPC_POSSESSION_MAX_DURATION_MINUTES,
  NPC_POSSESSION_REASON_MAX_LENGTH,
  NPC_RUNTIME_ADMIN_BASE_PATH,
  type NpcRuntimeSummary,
} from "./npc-runtimes.ts";

export interface NpcRuntimeMoveFormValues {
  displayName: string;
  roomPath: string;
  scenarioKey: string;
  reason: string;
}

export interface NpcRuntimeDetailOptions {
  actorPlayerId?: string;
  actorIsGm?: boolean;
  canEditAppearance?: boolean;
  canPossess?: boolean;
  /** Retirement is GM-only and has no undo. */
  canRetire?: boolean;
  scheduleEdit?: NpcRuntimeScheduleEdit;
  cadenceEdit?: NpcRuntimeCadenceEdit;
  /** A rejected take re-renders with the typed values instead of losing them. */
  possessionDraft?: { durationMinutes: string; reason: string };
  /** Active registry rooms (game join paths) for the Move form's select. */
  roomPaths?: readonly string[];
  roomNames?: ReadonlyMap<string, string>;
  /** What they do is a routine this person may change. */
  canEditRoutine?: boolean;
  /** Production scenario allowlist for the Move form's select. */
  scenarioKeys?: readonly string[];
  /** A rejected move re-renders with the typed values and the refusal. */
  moveEdit?: { form: NpcRuntimeMoveFormValues; error: string };
  notice?: string;
  alert?: string;
}

function section(title: string, blurb: string, body: string): string {
  return `<section class="panel panel-full">
    <div class="section-head"><h2>${esc(title)}</h2><p>${blurb}</p></div>
    ${body}
  </section>`;
}

function definition(term: string, value: string): string {
  return `<p><span class="flabel">${esc(term)}</span><br>${value}</p>`;
}

function stageSection(runtime: NpcRuntimeSummary, now: Date, options: NpcRuntimeDetailOptions) {
  const status = driverStatus(runtime, now);
  const held = Boolean(runtime.possessedByPlayerId);
  const mayRelease =
    (options.canPossess ?? false) &&
    ((options.actorIsGm ?? false) || runtime.possessedByPlayerId === options.actorPlayerId);

  if (held) {
    // The holder's own re-take is the designed retry for pending-vacate and
    // doubles as a lease renewal; without this form the pending alert
    // prescribes an action the page cannot perform.
    // The renewal re-posts the lease's OWN length: a 4-hour scene re-checked
    // must not silently become a 60-minute one (nor a 15-minute one grow).
    const leaseMinutes =
      runtime.possessionStartedAt && runtime.possessionExpiresAt
        ? Math.min(
            NPC_POSSESSION_MAX_DURATION_MINUTES,
            Math.max(
              1,
              Math.round(
                (runtime.possessionExpiresAt.valueOf() - runtime.possessionStartedAt.valueOf()) /
                  60_000,
              ),
            ),
          )
        : NPC_POSSESSION_DEFAULT_DURATION_MINUTES;
    const recheck =
      runtime.possessedByPlayerId === options.actorPlayerId && (options.canPossess ?? false)
        ? `<form method="post" action="${esc(runtimePath(runtime.key, "/possession"))}">
            <input type="hidden" name="durationMinutes" value="${leaseMinutes}">
            <input type="hidden" name="reason" value="${esc(runtime.possessionReason ?? "Re-checking the seat")}">
            <button class="mini-btn" type="submit">Re-check the seat &amp; extend</button>
            <span class="dim">Re-checks the seat and renews your hold.</span></form>`
        : "";
    const release = mayRelease
      ? `<form method="post" action="${esc(runtimePath(runtime.key, "/possession/release"))}">
          <button class="btn-primary" type="submit">Release the stage</button></form>
        ${
          options.actorIsGm
            ? `<details><summary class="mini-link">Force release</summary>
                <form method="post" action="${esc(runtimePath(runtime.key, "/possession/release"))}" class="fields">
                  <input type="hidden" name="force" value="1">
                  <p class="dim">Clears the hold without proving the seat is empty — skipping the
                    one proof possession exists to provide. Use only when the room cannot be
                    observed at all; the audit records it as unproven.</p>
                  <label class="field"><span class="flabel">Type the NPC's key to confirm</span>
                    <input name="confirm" autocomplete="off" required></label>
                  <button class="mini-btn mini-btn-danger" type="submit">Force release</button>
                </form>
              </details>`
            : ""
        }`
      : '<p class="dim">Only the director holding this NPC or a GM can release it.</p>';
    const expiryNote = possessionIsCurrent(runtime, now)
      ? ""
      : '<p class="dim">This lease has expired, which is what makes releasing it necessary. The bot stays stopped until the release finishes.</p>';
    return section(
      "Stage",
      "Who is speaking as this NPC right now.",
      `${status}${expiryNote}${recheck}${release}`,
    );
  }

  if (!options.canPossess) {
    return section("Stage", "Who is speaking as this NPC right now.", status);
  }
  return section(
    "Stage",
    "Who is speaking as this NPC right now.",
    `${status}
    <form method="post" action="${esc(runtimePath(runtime.key, "/possession"))}" class="fields">
      <label class="field"><span class="flabel">Hold the stage for (minutes)</span>
        <input name="durationMinutes" type="number" min="1" max="${NPC_POSSESSION_MAX_DURATION_MINUTES}"
          value="${esc(options.possessionDraft?.durationMinutes ?? String(NPC_POSSESSION_DEFAULT_DURATION_MINUTES))}" required>
        <span class="dim">A hold, not a timeout: it bounds how long a forgotten session can keep the stage.</span></label>
      <label class="field"><span class="flabel">Reason</span>
        <input name="reason" maxlength="${NPC_POSSESSION_REASON_MAX_LENGTH}" required
          value="${esc(options.possessionDraft?.reason ?? "")}"
          placeholder="Running the gate scene">
        <span class="dim">Recorded in the audit. Possession is someone speaking as a character in front of players.</span></label>
      <p class="dim">You stay signed in as yourself. Taking the stage stops the bot and dresses
        your own avatar as this NPC &mdash; reload your game tab to see it. Reports and moderation
        still name you, not the NPC.</p>
      <div class="actions"><button class="btn-primary" type="submit">Take the stage</button></div>
    </form>`,
  );
}

function dutySection(runtime: NpcRuntimeSummary, now: Date, options: NpcRuntimeDetailOptions) {
  const duty = evaluateNpcDuty(
    runtime.scheduleWindow,
    summonWindow(runtime),
    now,
    runtime.summonRestoresEnabled,
  );
  // The summon is shown alongside duty rather than instead of it. It is an
  // overlay on this NPC's own shift, not a different kind of NPC, so the
  // on/off-duty control stays available underneath it.
  const posted =
    duty === "summoned"
      ? (() => {
          const mayDismiss =
            (options.actorIsGm ?? false) || runtime.summonedByPlayerId === options.actorPlayerId;
          // The pending restore intent outranks the schedule copy: an NPC
          // that was off duty before the posting goes back off duty, whatever
          // its schedule says.
          const returns =
            runtime.summonRestoresEnabled === true
              ? "off duty, where it stood before the summon"
              : runtime.scheduleWindow
                ? "its own schedule"
                : "standing whenever it is on duty";
          return `<p><span class="status status-warn">summoned</span><br>
            <span class="dim">posted at <b>(${esc(runtime.stationX)}, ${esc(runtime.stationY)})</b>
            facing ${esc(runtime.stationFacing)} until ${timestamp(runtime.summonEndsAt, "unknown")}
            &mdash; then returns to ${returns}.</span></p>
            ${
              mayDismiss
                ? `<form method="post" action="${esc(runtimePath(runtime.key, "/dismiss"))}">
                    <button class="mini-btn" type="submit">Dismiss the summon</button>
                    <span class="dim">The NPC walks back through spawn and returns to
                      ${returns}.</span></form>`
                : '<p class="dim">Only the summoner or a GM can dismiss this posting.</p>'
            }`;
        })()
      : summonWindow(runtime)
        ? runtime.summonRestoresEnabled === true
          ? `<p class="dim">Its posting has ended. The summon borrowed this NPC from off duty, so it
            returns off duty within a few seconds rather than standing a shift.</p>`
          : '<p class="dim">Its last summon has ended; it is standing its ordinary shift again.</p>'
        : "";
  const action = runtime.enabled ? "disable" : "enable";
  // Warn before the click that sends it to a refused door — the
  // readiness board says the same thing, but this is where the button is.
  const undressed = runtime.hasAppearance
    ? ""
    : `<p><span class="status status-declined">no appearance</span><br>
      <span class="dim">Room access will turn this NPC away at the door until it is dressed —
      <a class="mini-link" href="${esc(`/characters/${encodeURIComponent(runtime.characterId)}/appearance`)}">edit its appearance</a> first.</span></p>`;
  return section(
    "Duty",
    "Whether this NPC should be standing at all.",
    `${enabledChip(runtime.enabled)}${undressed}${posted}
    <form method="post" action="${esc(runtimePath(runtime.key, `/${action}`))}">
      <button class="btn-primary" type="submit">${runtime.enabled ? "Take off duty" : "Put on duty"}</button>
      <span class="dim">${
        runtime.enabled
          ? "They leave within a few seconds."
          : "They walk in within a minute, if their hours allow it."
      }</span>
    </form>`,
  );
}

function moveForm(runtime: NpcRuntimeSummary, options: NpcRuntimeDetailOptions): string {
  if (!options.actorIsGm) return "";
  const editing = options.moveEdit !== undefined;
  const values: NpcRuntimeMoveFormValues = options.moveEdit?.form ?? {
    displayName: runtime.displayName,
    roomPath: runtime.roomPath,
    scenarioKey: runtime.scenarioKey,
    reason: "",
  };
  const error = options.moveEdit
    ? `<p class="err-note" role="alert">${esc(options.moveEdit.error)}</p>`
    : "";
  const roomField = options.roomPaths?.length
    ? `<select name="roomPath" required>${[...new Set([values.roomPath, ...options.roomPaths])]
        .map(
          (path) =>
            `<option value="${esc(path)}"${path === values.roomPath ? " selected" : ""}>${esc(roomLabel(path, options.roomNames))}</option>`,
        )
        .join("")}</select>`
    : `<input name="roomPath" value="${esc(values.roomPath)}" maxlength="2000" required>`;
  const scenarioField = options.scenarioKeys?.length
    ? `<select name="scenarioKey" required>${[
        ...new Set([values.scenarioKey, ...options.scenarioKeys]),
      ]
        .map(
          (key) =>
            `<option value="${esc(key)}"${key === values.scenarioKey ? " selected" : ""}>${esc(key)}</option>`,
        )
        .join("")}</select>`
    : `<input name="scenarioKey" value="${esc(values.scenarioKey)}" required>`;
  // Refuses while possessed, actively summoned, or not stopped — the same
  // ordering guarantees retirement keeps; the form says so up front rather
  // than collecting a doomed submission.
  return `<details${editing ? " open" : ""}><summary class="mini-link">Move / rename</summary>
      ${error}<form method="post" action="${esc(runtimePath(runtime.key, "/move"))}" class="fields">
        <label class="field"><span class="flabel">Display name</span>
          <input name="displayName" value="${esc(values.displayName)}" maxlength="80" required>
          <span class="dim">Renames the character players meet too; the key <code>${esc(runtime.key)}</code>
            and its identity never change.</span></label>
        <label class="field"><span class="flabel">Room</span>${roomField}</label>
        <label class="field"><span class="flabel">Routine</span>${scenarioField}</label>
        <label class="field"><span class="flabel">Reason</span>
          <input name="reason" value="${esc(values.reason)}" maxlength="200" required
            placeholder="Moving the gate guide to the market">
          <span class="dim">Recorded in the audit.</span></label>
        <p class="dim">Applies only while the NPC is stopped, unpossessed, and not standing a summon.
          It relaunches in the new room within a few seconds while on duty.</p>
        <button class="mini-btn" type="submit">Move</button>
      </form>
    </details>`;
}

function placementSection(runtime: NpcRuntimeSummary, options: NpcRuntimeDetailOptions, now: Date) {
  // The station was validated against the room the NPC stood in WHEN it was
  // summoned. After the posting ends — and especially after a cross-room move
  // — those coordinates are history, not a statement about where it stands.
  // The duty section still narrates the last summon; Placement claims NOW.
  const summonActive =
    runtime.summonEndsAt !== null && runtime.summonEndsAt.valueOf() > now.valueOf();
  const station =
    summonActive &&
    runtime.stationX !== null &&
    runtime.stationY !== null &&
    runtime.stationFacing !== null
      ? definition(
          "Station",
          `<b>(${esc(runtime.stationX)}, ${esc(runtime.stationY)})</b> facing ${esc(runtime.stationFacing)}`,
        )
      : "";
  const summoner =
    summonActive && runtime.summonedByPlayerId
      ? definition(
          "Summoned by",
          `${esc(runtime.summonedByDisplayName ?? "Unknown player")} <code>${esc(runtime.summonedByPlayerId)}</code>`,
        )
      : "";
  return section(
    "Placement",
    "Where this NPC lives and which routine it follows.",
    `${definition("Room", esc(roomLabel(runtime.roomPath, options.roomNames)))}
    ${definition("Routine", `<code>${esc(runtime.scenarioKey)}</code>`)}
    ${station}${summoner}${moveForm(runtime, options)}`,
  );
}

function behaviourSection(runtime: NpcRuntimeSummary, options: NpcRuntimeDetailOptions) {
  const scheduleEditing = options.scheduleEdit?.key === runtime.key;
  const scheduleValues = scheduleEditing
    ? options.scheduleEdit!.form
    : npcScheduleFormValues(runtime.scheduleWindow, "");
  const scheduleError = scheduleEditing
    ? `<p class="err-note" role="alert">${esc(options.scheduleEdit!.error)}</p>`
    : "";
  // No window is a real answer, not a missing one — describeNpcSchedule would
  // call it "invalid schedule: null", which was a false error on the commonest
  // kind of NPC. Editing is always offered: a schedule is never overwritten by
  // a summon now, so there is nothing to protect it from.
  const schedule = `${definition(
    "Schedule",
    runtime.scheduleWindow
      ? esc(describeNpcSchedule(runtime.scheduleWindow))
      : '<span class="dim">none — stands whenever it is on duty</span>',
  )}
        <details${scheduleEditing ? " open" : ""}><summary class="mini-link">Adjust schedule</summary>
          ${scheduleError}<form method="post" action="${esc(runtimePath(runtime.key, "/schedule"))}" class="fields">
            ${scheduleFields(scheduleValues)}
            <button class="mini-btn" type="submit">Save schedule</button>
          </form>
          ${
            runtime.scheduleWindow
              ? `<form method="post" action="${esc(runtimePath(runtime.key, "/schedule"))}">
            <input type="hidden" name="scheduleKind" value="">
            <button class="mini-btn" type="submit">Clear schedule &mdash; stand whenever on duty</button>
            <span class="dim">One click; the prefilled window fields above do not need blanking.</span></form>`
              : ""
          }
        </details>`;

  const cadenceEditing = options.cadenceEdit?.key === runtime.key;
  const cadenceValues = cadenceEditing ? options.cadenceEdit!.form : cadenceFormValues(runtime);
  const cadenceError = cadenceEditing
    ? `<p class="err-note" role="alert">${esc(options.cadenceEdit!.error)}</p>`
    : "";
  // Cadence is a property of the NPC. Where it happens to be standing this
  // afternoon was never a reason to stop editing how readily it speaks.
  const cadence = `${definition("Speech cadence", `<span class="dim">${describeCadence(runtime)}</span>`)}
        <details${cadenceEditing ? " open" : ""}><summary class="mini-link">Adjust cadence</summary>
          ${cadenceError}<form method="post" action="${esc(runtimePath(runtime.key, "/cadence"))}" class="fields">
            ${cadenceFields(cadenceValues)}
            <button class="mini-btn" type="submit">Save cadence</button>
          </form>
        </details>`;

  return section(
    "Behaviour",
    "When this NPC stands, and how readily it speaks.",
    `${schedule}${cadence}`,
  );
}

function healthSection(runtime: NpcRuntimeSummary, now: Date) {
  const duty = evaluateNpcDuty(
    runtime.scheduleWindow,
    summonWindow(runtime),
    now,
    runtime.summonRestoresEnabled,
  );
  return section(
    "Health",
    "The latest report from the world. A character reported running is marked stale after 45 seconds without a heartbeat.",
    `${definition("State", stateChip(runtime, now, duty))}
    ${definition("Last heartbeat", timestamp(runtime.lastHeartbeatAt, "never"))}
    ${definition("Restarts", esc(runtime.restartCount))}
    ${definition("Last error", runtime.lastError === null ? '<span class="dim">—</span>' : esc(runtime.lastError))}
    ${definition("Updated", timestamp(runtime.updatedAt, "—"))}
    ${
      runtime.state === "failed"
        ? `<form method="post" action="${esc(runtimePath(runtime.key, "/clear-failure"))}">
        <button class="mini-btn" type="submit">Clear failure and relaunch</button>
        <span class="dim">Clears the failure record and resets the restart budget. It relaunches
          within a few seconds while on duty and its schedule is active.</span></form>`
        : ""
    }`,
  );
}

function dangerSection(runtime: NpcRuntimeSummary, options: NpcRuntimeDetailOptions) {
  // The key rather than a generic word: typing RETIRE proves you meant to
  // retire something, typing the key proves you meant to retire this one.
  // While a director holds the stage the service refuses retirement anyway;
  // rendering a live confirm form would collect a typed key only to bounce it.
  const retire =
    options.canRetire && runtime.possessedByPlayerId
      ? `<p class="dim">Retirement is unavailable while
          <b>${esc(runtime.possessedByDisplayName ?? "a director")}</b> holds the stage.
          It can be retired once the stage is released.</p>`
      : options.canRetire
        ? `<form method="post" action="${esc(runtimePath(runtime.key, "/retire"))}" class="fields">
        <p class="dim">Retiring takes this NPC out of the world, deletes its Authentik account, and removes
          its standing record and everything on it &mdash; heartbeat, last error, restart count.
          Its player row is deleted too unless something retained still refers to it, such as a
          player report; in that case the row stays as a tombstone so that history keeps its
          subject. This cannot be undone.</p>
        <label class="field"><span class="flabel">Type <code>${esc(runtime.key)}</code></span>
          <input name="confirm" autocomplete="off" required></label>
        <button class="mini-btn mini-btn-danger" type="submit">Retire this NPC</button>
      </form>`
        : "";
  if (!retire) return "";
  return `<section class="panel panel-full rail-danger">
    <div class="section-head"><h2>Danger</h2>
      <p>Actions that interrupt this NPC or cannot be undone.</p></div>
    ${retire}
  </section>`;
}

export function renderNpcRuntimeDetailPage(
  runtime: NpcRuntimeSummary,
  options: NpcRuntimeDetailOptions = {},
  now = new Date(),
): string {
  const notice = options.notice ? `<p class="ok-note">${esc(options.notice)}</p>` : "";
  // role="alert" because the one thing this carries is "do not walk on yet".
  const alert = options.alert ? `<p class="err-note" role="alert">${esc(options.alert)}</p>` : "";
  // esc() over the already-encoded path: encodeURIComponent leaves an
  // apostrophe intact, and this attribute is rendered into HTML, not a URL bar.
  const link = (href: string, label: string): string =>
    `<a class="mini-btn" href="${esc(href)}">${label}</a>`;
  const routine = options.canEditRoutine
    ? link(`/manager/npc-builder/${encodeURIComponent(runtime.key)}`, "Change what they do")
    : "";
  const appearance = options.canEditAppearance
    ? link(
        `/characters/${encodeURIComponent(runtime.characterId)}/appearance`,
        "Change how they look",
      )
    : "";
  return `<p class="dim"><a href="/manager${NPC_RUNTIME_ADMIN_BASE_PATH}">&larr; All NPCs</a></p>
${notice}${alert}
  <div class="section-head"><h1>${esc(runtime.displayName)}</h1>
    <p><code>${esc(runtime.key)}</code> &middot; Authentik <code>${esc(`npc-${runtime.key}`)}</code></p></div>
  <div class="actions" style="margin:0 0 .75rem">${routine}${appearance}</div>
${dutySection(runtime, now, options)}
${stageSection(runtime, now, options)}
${placementSection(runtime, options, now)}
${behaviourSection(runtime, options)}
${healthSection(runtime, now)}
${dangerSection(runtime, options)}`;
}
