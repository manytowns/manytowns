/**
 * Presentation shared by the NPC runtime duty board and the per-NPC page.
 *
 * The split exists because the board reports and the detail page acts. Both
 * need the same vocabulary for what a runtime *is* — who is driving it, whether
 * it is healthy, how its schedule reads — so those live here, and neither page
 * imports the other.
 */
import { esc } from "../_layout.ts";
import { WORLD_TIME_ZONE } from "../../../../spatial-bot/src/npc-schedule.ts";
import type { NpcScheduleFormValues } from "./npc-schedule-form.ts";
import {
  NPC_RUNTIME_ADMIN_BASE_PATH,
  type NpcRuntimeCadenceFormValues,
  type NpcRuntimeSummary,
} from "./npc-runtimes.ts";

import { STALE_HEARTBEAT_AFTER_MS } from "./npc-readiness.ts";

export { STALE_HEARTBEAT_AFTER_MS };
export const POSTGRES_INTEGER_MAX = 2_147_483_647;

export interface NpcRuntimeScheduleEdit {
  key: string;
  form: NpcScheduleFormValues;
  error: string;
}

export interface NpcRuntimeCadenceEdit {
  key: string;
  form: NpcRuntimeCadenceFormValues;
  error: string;
}

const NPC_VIEWS = [
  ["cast", NPC_RUNTIME_ADMIN_BASE_PATH, "NPCs"],
  ["scenarios", "/npc-scenarios", "Shared routines"],
  ["scripts", "/npcs", "Area messages"],
] as const;

export function npcViews(current: (typeof NPC_VIEWS)[number][0]): string {
  const links = NPC_VIEWS.map(([view, path, label]) =>
    view === current
      ? `<b aria-current="page">${label}</b>`
      : `<a href="/manager${path}">${label}</a>`,
  );
  return `<p class="dim">${links.join(" · ")}</p>`;
}

/** A room by the name players know it by, or its path when it has none. */
export function roomLabel(
  roomPath: string,
  names: ReadonlyMap<string, string> | undefined,
): string {
  return names?.get(roomPath) ?? roomPath;
}

export function runtimePath(key: string, suffix = ""): string {
  return `/manager${NPC_RUNTIME_ADMIN_BASE_PATH}/${encodeURIComponent(key)}${suffix}`;
}

const WORLD_CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: WORLD_TIME_ZONE,
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

export function timestamp(value: Date | null, empty: string): string {
  if (!value || !Number.isFinite(value.getTime())) return `<span class="dim">${empty}</span>`;
  const iso = value.toISOString();
  // Staff read the world's clock, not UTC: schedules are authored in the world
  // zone and scenes are planned in it. The ISO instant stays machine-readable
  // in datetime= and hover-readable in title= for log correlation.
  return `<time datetime="${esc(iso)}" title="${esc(iso)}">${esc(WORLD_CLOCK.format(value))}</time>`;
}

export function possessionIsCurrent(runtime: NpcRuntimeSummary, now: Date): boolean {
  return Boolean(
    runtime.possessedByPlayerId &&
    runtime.possessionStartedAt &&
    runtime.possessionExpiresAt &&
    runtime.possessionReason &&
    runtime.possessionExpiresAt.valueOf() > now.valueOf(),
  );
}

export function identitySessionWarning(runtime: NpcRuntimeSummary): string {
  if (runtime.identitySessionState === "unleased") {
    return '<span class="status status-declined">session drift</span><br><span class="dim">Authentik has an NPC login session with no matching hold; do not treat this seat as free</span>';
  }
  if (runtime.identitySessionState === "unavailable") {
    return '<span class="status status-warn">session check unavailable</span><br><span class="dim">Authentik session state could not be checked; do not treat this seat as free</span>';
  }
  return "";
}

/**
 * Who is driving this NPC right now: a GM, the bot, or nobody — and, when we
 * cannot tell, a refusal to guess. Report only; the controls live on the
 * per-NPC page so this stays readable in a table cell.
 */
export function driverStatus(
  runtime: NpcRuntimeSummary,
  now: Date,
  actorPlayerId?: string,
): string {
  const sessionWarning = identitySessionWarning(runtime);
  const suffix = sessionWarning ? `<br>${sessionWarning}` : "";
  if (possessionIsCurrent(runtime, now)) {
    // "you" because a GM scanning the board for their own held seat should not
    // have to recognize themselves by display name.
    const label = runtime.possessedByPlayerId === actorPlayerId ? "GM (you)" : "GM";
    return `<span class="status status-warn">${label}</span><br>
      <b>${esc(runtime.possessedByDisplayName ?? "Unknown staff")}</b><br>
      <span class="dim">until ${timestamp(runtime.possessionExpiresAt, "unknown")}<br>
      ${esc(runtime.possessionReason ?? "")}</span>${suffix}`;
  }
  if (runtime.possessedByPlayerId) {
    // Lease expired but not yet cleared: the seat is mid-handover, not free.
    return `<span class="status status-warn">releasing</span><br><span class="dim">expired hold; the bot stays stopped until release finishes</span>${suffix}`;
  }
  if (sessionWarning) return sessionWarning;
  if (runtime.state === "running" || runtime.state === "starting") {
    return '<span class="status status-active">bot</span>';
  }
  return '<span class="status status-triaged">nobody</span>';
}

/** A summon is applying right now, so the runtime stands at its station. */
export function summonWindow(
  runtime: NpcRuntimeSummary,
): { startsAt: string; endsAt: string } | null {
  return runtime.summonStartsAt && runtime.summonEndsAt
    ? {
        startsAt: runtime.summonStartsAt.toISOString(),
        endsAt: runtime.summonEndsAt.toISOString(),
      }
    : null;
}

export function stateChip(runtime: NpcRuntimeSummary, now: Date, duty?: string): string {
  if (runtime.state === "stopped" && runtime.enabled) {
    if (duty === "inactive") {
      // A closed summon window and a schedule that has not come round read
      // differently to staff, and the runtime knows which it is.
      return `<span class="status status-triaged">${
        summonWindow(runtime) ? "summon ended" : "off schedule"
      }</span>`;
    }
    if (duty === "invalid") {
      return '<span class="status status-declined">invalid schedule</span>';
    }
  }
  const heartbeatAge = runtime.lastHeartbeatAt
    ? now.valueOf() - runtime.lastHeartbeatAt.valueOf()
    : Number.POSITIVE_INFINITY;
  if (
    runtime.state === "running" &&
    (!Number.isFinite(heartbeatAge) ||
      heartbeatAge > STALE_HEARTBEAT_AFTER_MS ||
      heartbeatAge < -STALE_HEARTBEAT_AFTER_MS)
  ) {
    return (
      '<span class="status status-declined">stale</span>' +
      '<br><span class="dim">reported running</span>'
    );
  }
  const chip =
    runtime.state === "running"
      ? "status-active"
      : runtime.state === "starting"
        ? "status-warn"
        : runtime.state === "failed"
          ? "status-declined"
          : "status-triaged";
  return `<span class="status ${chip}">${esc(runtime.state)}</span>`;
}

export function enabledChip(enabled: boolean): string {
  return enabled
    ? '<span class="status status-active">on duty</span>'
    : '<span class="status status-declined">off duty</span>';
}

export function cadenceFormValues(runtime: NpcRuntimeSummary): NpcRuntimeCadenceFormValues {
  return {
    requireAudience: runtime.requireAudience ? "true" : "false",
    speechGapSeconds: runtime.speechGapSeconds === null ? "" : String(runtime.speechGapSeconds),
    startOffsetSeconds:
      runtime.startOffsetSeconds === null ? "" : String(runtime.startOffsetSeconds),
  };
}

export function describeCadence(runtime: NpcRuntimeSummary): string {
  const audience = runtime.requireAudience ? "audience required" : "audience not required";
  const gap =
    runtime.speechGapSeconds === null
      ? "scenario waits"
      : `${esc(runtime.speechGapSeconds)}s gap override`;
  const offset =
    runtime.startOffsetSeconds === null || runtime.startOffsetSeconds === 0
      ? "no start offset"
      : `${esc(runtime.startOffsetSeconds)}s start offset`;
  return `${audience}<br>${gap}<br>${offset}`;
}

export function cadenceFields(values: NpcRuntimeCadenceFormValues, disabled = false): string {
  const disabledAttribute = disabled ? " disabled" : "";
  const checked = values.requireAudience === "true" ? " checked" : "";
  // Pacing belongs to the SCENARIO now (the studio authors the waits between
  // lines), so the everyday surface is one plain-language sentence. The two
  // numeric overrides survive for operators, behind a disclosure that opens
  // itself whenever either carries a value — a hidden override that silently
  // changes behavior would be worse than the jargon was.
  const advancedOpen = values.speechGapSeconds !== "" || values.startOffsetSeconds !== "";
  return `<fieldset class="field" style="border:0;padding:0;margin:0"><legend class="flabel">Speaking</legend>
        <label class="dim"><input type="hidden" name="requireAudience" value="false"${disabledAttribute}><input
          type="checkbox" name="requireAudience" value="true"${checked}${disabledAttribute}> stay quiet unless someone is nearby</label></fieldset>
      <details${advancedOpen ? " open" : ""}><summary class="mini-link">Advanced pacing overrides</summary>
        <label class="field"><span class="flabel">Force a fixed pause between lines (seconds)</span>
          <input type="number" name="speechGapSeconds" value="${esc(values.speechGapSeconds)}"
            min="0" max="${POSTGRES_INTEGER_MAX}" step="1"${disabledAttribute}>
          <span class="dim">Blank keeps the scenario's own pacing — the usual right answer. A value
            overrides every authored wait with this one.</span></label>
        <label class="field"><span class="flabel">Delay the first step once (seconds)</span>
          <input type="number" name="startOffsetSeconds" value="${esc(values.startOffsetSeconds)}"
            min="0" max="${POSTGRES_INTEGER_MAX}" step="1"${disabledAttribute}>
          <span class="dim">Staggers cast members sharing a room so they do not move and speak in
            lockstep. Blank or zero starts immediately.</span></label>
      </details>`;
}

function scheduleKindOptions(selected: string): string {
  const invalid =
    selected !== "" && selected !== "absolute" && selected !== "daily"
      ? `<option value="${esc(selected)}" selected>invalid: ${esc(selected)}</option>`
      : "";
  // "None" is a real answer, not an absent one: a runtime with no schedule
  // stands whenever it is on duty. That used to be spelled lifecycle=always.
  return `${invalid}<option value=""${selected === "" ? " selected" : ""}>none — stands whenever on duty</option>
          <option value="absolute"${selected === "absolute" ? " selected" : ""}>absolute window</option>
          <option value="daily"${selected === "daily" ? " selected" : ""}>daily recurring window</option>`;
}

export function scheduleFields(values: NpcScheduleFormValues, disabled = false): string {
  const disabledAttribute = disabled ? " disabled" : "";
  return `<label class="field"><span class="flabel">Schedule kind</span>
        <select name="scheduleKind"${disabledAttribute}>${scheduleKindOptions(values.scheduleKind)}</select>
        <span class="dim">Daily windows recur in ${esc(WORLD_TIME_ZONE)}.</span></label>
      <label class="field"><span class="flabel">Absolute start</span>
        <input name="startsAt" value="${esc(values.startsAt)}"
          placeholder="2026-08-15T20:00:00-04:00"${disabledAttribute}></label>
      <label class="field"><span class="flabel">Absolute end</span>
        <input name="endsAt" value="${esc(values.endsAt)}"
          placeholder="2026-08-16T02:00:00-04:00"${disabledAttribute}></label>
      <label class="field"><span class="flabel">Daily start</span>
        <input name="startTime" value="${esc(values.startTime)}"
          placeholder="22:00"${disabledAttribute}></label>
      <label class="field"><span class="flabel">Daily end</span>
        <input name="endTime" value="${esc(values.endTime)}"
          placeholder="02:00"${disabledAttribute}>
        <span class="dim">An end before the start wraps past midnight.</span></label>`;
}
