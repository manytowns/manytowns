import { esc } from "../_layout.ts";
import {
  NPC_ADMIN_BASE_PATH,
  type NpcFormDraft,
  type NpcLifecycle,
  type NpcSummary,
} from "./npcs.ts";
import { npcViews } from "./npc-runtime-fields.ts";
import { describeNpcSchedule, npcScheduleFormValues } from "./npc-schedule-form.ts";
import { WORLD_TIME_ZONE } from "../../../../spatial-bot/src/npc-schedule.ts";

export interface NpcEditorOptions {
  draft?: NpcFormDraft;
  error?: string;
  saved?: boolean;
}

function enabledChip(enabled: boolean): string {
  return enabled
    ? '<span class="status status-active">enabled</span>'
    : '<span class="status status-declined">disabled</span>';
}

function npcPath(key: string, suffix = ""): string {
  return esc(`/manager${NPC_ADMIN_BASE_PATH}/${encodeURIComponent(key)}${suffix}`);
}

function schedule(npc: NpcSummary): string {
  if (npc.lifecycle !== "scheduled" || !npc.scheduleWindow) return esc(npc.lifecycle);
  return `scheduled<br><span class="dim">${esc(describeNpcSchedule(npc.scheduleWindow))}</span>`;
}

function npcRow(npc: NpcSummary): string {
  const enabled = npc.enabled;
  const action = enabled ? "disable" : "enable";
  return `<tr>
    <td><b class="row-name">${esc(npc.displayName)}</b><br><code>${esc(npc.key)}</code></td>
    <td><code>${esc(npc.roomPath)}</code><br><span class="dim">area: ${esc(npc.areaName)}</span></td>
    <td>${npc.lines.length} line${npc.lines.length === 1 ? "" : "s"}<br><span class="dim">${esc(npc.lines[0]?.text ?? "")}</span></td>
    <td>${schedule(npc)}</td>
    <td>${enabledChip(enabled)}</td>
    <td><time datetime="${esc(npc.updatedAt.toISOString())}">${esc(npc.updatedAt.toISOString())}</time></td>
    <td><div class="actions"><a class="mini-link" href="${npcPath(npc.key, "/edit")}">edit</a>
      <form method="post" action="${npcPath(npc.key, `/${action}`)}">
        <button class="mini-btn${enabled ? " mini-btn-danger" : ""}" type="submit">${enabled ? "Disable" : "Enable"}</button>
      </form></div></td>
  </tr>`;
}

export function renderNpcsPage(npcs: readonly NpcSummary[], notice?: string): string {
  // The route composes the text so a duty toggle can NAME the NPC it toggled
  // instead of borrowing the dialogue-update banner.
  const noticeText = notice ?? "";
  const rows = npcs.length
    ? npcs.map(npcRow).join("")
    : '<tr><td colspan="7" class="dim">No area messages yet.</td></tr>';
  return `${npcViews("scripts")}
  ${noticeText ? `<p class="ok-note">${noticeText}</p>` : ""}
  <div class="section-head"><h2>Area messages</h2>
    <p>Words that come up when somebody walks into an area. Nobody is seen saying them: to put a
      character in a town, <a href="/manager/npc-builder">add an NPC</a> instead.</p></div>
  <p><a class="mini-btn mini-btn-primary" href="/manager/npcs/new">Create an area message</a></p>
  <div class="table-wrap"><table>
    <thead><tr><th scope="col">NPC</th><th scope="col">Placement</th>
      <th scope="col">Dialogue</th><th scope="col">Lifecycle</th>
      <th scope="col">State</th><th scope="col">Updated</th>
      <th scope="col">Actions</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

export function npcDraft(npc?: NpcSummary): NpcFormDraft {
  const scheduleValues = npcScheduleFormValues(npc?.scheduleWindow);
  return {
    key: npc?.key ?? "",
    displayName: npc?.displayName ?? "",
    roomPath: npc?.roomPath ?? "",
    areaName: npc?.areaName ?? "",
    lines: npc?.lines.map(({ text }) => text).join("\n") ?? "",
    lifecycle: npc?.lifecycle ?? "always",
    ...scheduleValues,
    enabled: npc?.enabled ?? true,
  };
}

function lifecycleOption(value: NpcLifecycle, selected: string, label: string): string {
  return `<option value="${value}"${value === selected ? " selected" : ""}>${label}</option>`;
}

function scheduleKindOptions(selected: string): string {
  const invalid =
    selected !== "absolute" && selected !== "daily"
      ? `<option value="${esc(selected)}" selected>invalid: ${esc(selected)}</option>`
      : "";
  return `${invalid}<option value="absolute"${selected === "absolute" ? " selected" : ""}>absolute window</option>
      <option value="daily"${selected === "daily" ? " selected" : ""}>daily recurring window</option>`;
}

export function renderNpcEditorPage(
  npc: NpcSummary | undefined,
  options: NpcEditorOptions = {},
): string {
  const draft = options.draft ?? npcDraft(npc);
  const editing = npc !== undefined;
  const action = editing ? npcPath(npc.key) : `/manager${NPC_ADMIN_BASE_PATH}`;
  const heading = editing ? `Edit ${esc(npc.displayName)}` : "Create an area message";
  return `${npcViews("scripts")}
  <p><a class="mini-link" href="/manager/npcs">← Area messages</a></p>
  ${options.saved ? '<p class="ok-note">NPC updated. New dialogue is live on the next request.</p>' : ""}
  ${options.error ? `<p class="err-note" role="alert">${esc(options.error)}</p>` : ""}
  <div class="section-head"><h2>${heading}</h2>
    <p>This layer shows an authored banner when a player enters the matching map area.
      Saving changes does not require a deploy.</p></div>
  <form method="post" action="${action}" class="fields local-character-form">
    <label class="field"><span class="flabel">Key</span>
      <input name="key" value="${esc(draft.key)}" pattern="[a-z0-9]+(-[a-z0-9]+)*" required>
      <span class="dim">Unique lowercase slug, for example my-town-gate-guide.</span></label>
    <label class="field"><span class="flabel">Display name</span>
      <input name="displayName" value="${esc(draft.displayName)}" required></label>
    <label class="field"><span class="flabel">Room path</span>
      <input name="roomPath" value="${esc(draft.roomPath)}" placeholder="maps/my-town.wam" required></label>
    <label class="field"><span class="flabel">Map area name</span>
      <input name="areaName" value="${esc(draft.areaName)}" required>
      <span class="dim">Must exactly match an area declared by that map. A typo is valid data
        but will never trigger in-game.</span></label>
    <label class="field field-stacked"><span class="flabel">Dialogue lines</span>
      <textarea name="lines" rows="7" required>${esc(draft.lines)}</textarea>
      <span class="dim">One nonblank banner line per row. Changes are served per request.</span></label>
    <label class="field"><span class="flabel">Lifecycle</span><select name="lifecycle">
      ${lifecycleOption("always", draft.lifecycle, "always")}
      ${lifecycleOption("scheduled", draft.lifecycle, "scheduled")}
      ${
        // Layer-1 summoning has no mechanism yet: the evaluator keeps it inactive, so offering it
        // on a fresh NPC is a silent no-show trap. Rendered only when the row
        // already carries it, so an existing choice survives an unrelated edit.
        draft.lifecycle === "summoned"
          ? lifecycleOption(
              "summoned",
              draft.lifecycle,
              "summoned — inactive until a summoning mechanism exists",
            )
          : ""
      }
    </select>
      <span class="dim">Summoned NPCs stay inactive until a future summoning mechanism exists.</span></label>
    <label class="field"><span class="flabel">Schedule kind</span>
      <select name="scheduleKind">${scheduleKindOptions(draft.scheduleKind)}</select>
      <span class="dim">Scheduled only. Daily windows recur in ${esc(WORLD_TIME_ZONE)}.</span></label>
    <label class="field"><span class="flabel">Schedule starts</span>
      <input name="startsAt" value="${esc(draft.startsAt)}" placeholder="2026-08-14T20:00:00Z">
      <span class="dim">Absolute schedule only. ISO timestamp with timezone.</span></label>
    <label class="field"><span class="flabel">Schedule ends</span>
      <input name="endsAt" value="${esc(draft.endsAt)}" placeholder="2026-08-15T02:00:00Z">
      <span class="dim">Absolute windows are inclusive at the start and exclusive at the end.</span></label>
    <label class="field"><span class="flabel">Daily start</span>
      <input name="startTime" value="${esc(draft.startTime)}" placeholder="22:00">
      <span class="dim">Daily schedule only. Local 24-hour HH:mm.</span></label>
    <label class="field"><span class="flabel">Daily end</span>
      <input name="endTime" value="${esc(draft.endTime)}" placeholder="02:00">
      <span class="dim">An end before the start wraps past midnight.</span></label>
    <label class="dim"><input type="hidden" name="enabled" value="false"><input
      type="checkbox" name="enabled" value="true"${draft.enabled ? " checked" : ""}> enabled</label>
    <div class="actions"><button class="btn-primary" type="submit">${editing ? "Save NPC" : "Create NPC"}</button></div>
  </form>
  ${
    editing
      ? `<div class="panel rail-danger" style="margin-top:1rem"><h2>Delete</h2>
    <p>Deletion is immediate and permanent. Disable the NPC instead if it may return.</p>
    <details><summary class="mini-btn mini-btn-danger">Delete NPC</summary>
      <form method="post" action="${npcPath(npc.key, "/delete")}" class="fields">
        <label class="field"><span class="flabel">Type ${esc(npc.key)}</span>
          <input name="confirm" autocomplete="off" required></label>
        <button class="mini-btn mini-btn-danger" type="submit">Delete permanently</button>
      </form></details></div>`
      : ""
  }`;
}
