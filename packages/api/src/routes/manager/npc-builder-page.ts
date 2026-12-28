/**
 * One page that makes an NPC: tap where they go, say what they do, put them in
 * town. It covers what the cast, scenario and duty pages do in three visits, and
 * edits an NPC's routine the same way afterwards.
 */
import { WORLD_TIME_ZONE } from "../../../../spatial-bot/src/npc-schedule.ts";
import {
  STUDIO_MAX_MESSAGE_LENGTH,
  STUDIO_MAX_STEPS,
  STUDIO_MAX_WAIT_SECONDS,
  type StudioStepInput,
} from "../../../../spatial-bot/src/scenario-studio.ts";
import { esc } from "../_layout.ts";
import { NPC_BUILDER_SCRIPT } from "./npc-builder-script.ts";
import { ROOM_MAP_CANVAS_SCRIPT } from "./room-map-canvas.ts";

export const NPC_BUILDER_BASE_PATH = "/npc-builder";

export const NPC_BUILDER_ROOM_GROUPS = ["Towns", "Other rooms", "Test and demo rooms"] as const;

export interface NpcBuilderRoom {
  id: string;
  /** Registry path, "maps/x.wam". */
  path: string;
  name: string;
  group: (typeof NPC_BUILDER_ROOM_GROUPS)[number];
}

export interface NpcBuilderDraft {
  name: string;
  /** Registry path of the chosen room. */
  roomPath: string;
  steps: readonly StudioStepInput[];
  /** "dates" keeps a one-off window set on the NPC's own page. */
  when: "always" | "daily" | "dates";
  startTime: string;
  endTime: string;
}

export interface NpcBuilderPageOptions {
  rooms: readonly NpcBuilderRoom[];
  draft: NpcBuilderDraft;
  /** Set when changing somebody who already exists. */
  npc?: { key: string; onDuty: boolean; sharedWith: number };
  /** Where on the map they were asked for: their first spot. */
  at?: { x: number; y: number };
  error?: string;
  /** Why nobody new can be made right now. */
  unavailable?: string;
}

const STYLE = `<style>
.nb-grid{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(320px,1fr);gap:1rem;align-items:start}
.nb-map{position:sticky;top:.5rem;border:var(--border-hairline);border-radius:var(--radius-lg);overflow:hidden;background:#100d0a}
.nb-map canvas{display:block;width:100%;height:min(72vh,640px);touch-action:none;cursor:grab}
.nb-map.picking{border-color:var(--do-amber);box-shadow:0 0 0 1px var(--do-amber)}
.nb-map.picking canvas{cursor:crosshair}
.nb-banner{position:absolute;left:.5rem;right:3.6rem;top:.5rem;display:flex;gap:.6rem;align-items:center;
  background:rgba(13,11,9,.88);border-radius:var(--radius-md);padding:.45rem .65rem;font-size:.85rem}
.nb-banner span{flex:1}
.nb-banner.bad{box-shadow:inset 3px 0 0 var(--do-low)}
.nb-zoom{position:absolute;right:.5rem;top:.5rem;display:flex;flex-direction:column;gap:.35rem}
.nb-zoom button{width:2.6rem;height:2.6rem;padding:0;font-size:1.15rem;background:rgba(13,11,9,.88)}
.nb-play{position:absolute;left:.5rem;bottom:.5rem;background:rgba(13,11,9,.88)}
.nb-side{display:flex;flex-direction:column;gap:.9rem}
.nb-side h2{margin:0 0 .5rem}
.nb-starters{display:grid;grid-template-columns:1fr 1fr;gap:.5rem}
.nb-starters button{text-align:left;padding:.65rem .7rem;background:var(--do-panel-2);color:var(--do-ink);
  border:var(--border-control);border-radius:var(--radius-md);line-height:1.35}
.nb-starters button:hover{border-color:var(--do-amber)}
.nb-starters b{display:block;color:var(--do-amber)}
.nb-starters small{color:var(--do-dim-panel);font-size:.8rem}
.nb-steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:.5rem}
.nb-steps li{border:var(--border-control);border-radius:var(--radius-md);background:var(--do-panel-2);padding:.55rem .6rem}
.nb-steps li.on{border-color:var(--do-amber)}
.nb-steps li.missing{border-color:var(--do-low)}
.nb-head{display:flex;gap:.5rem;align-items:center}
.nb-head .num{flex:none;width:1.6rem;height:1.6rem;border-radius:50%;background:var(--do-amber);color:var(--do-on-amber);
  display:grid;place-items:center;font-weight:700;font-size:.85rem}
.nb-head b{flex:1}
.nb-head button{min-width:2.2rem;min-height:2.2rem;padding:.2rem .4rem}
.nb-body{display:flex;flex-wrap:wrap;gap:.45rem;align-items:center;margin-top:.45rem;font-size:.9rem}
.nb-body textarea{width:100%;min-height:3.4rem;resize:vertical}
.nb-body textarea,.nb-body input,.nb-body select{background:var(--do-bg);color:var(--do-ink);border:var(--border-control);
  border-radius:var(--radius-sm);padding:.4rem;font:inherit;max-width:100%}
.nb-body input[type=number]{width:4.6rem}
.nb-add{display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.6rem}
.nb-add button{min-height:2.2rem}
.nb-again{margin:.6rem 0 0;font-size:.85rem}
.nb-when{display:flex;flex-wrap:wrap;gap:.4rem .9rem;align-items:center}
.nb-when label{display:inline-flex;gap:.35rem;align-items:center;min-height:2.2rem}
.nb-hours{display:flex;gap:.5rem;align-items:center;margin-top:.4rem}
.nb-hours input{background:var(--do-bg);color:var(--do-ink);border:var(--border-control);padding:.4rem;font:inherit}
@media(max-width:880px){.nb-grid{grid-template-columns:minmax(0,1fr)}
  .nb-map{top:0;z-index:5}.nb-map canvas{height:44vh}
  .nb-body textarea,.nb-body input,.nb-body select,.nb-hours input,.nb-side .field input,.nb-side .field select{font-size:16px}}
[hidden]{display:none!important}
</style>`;

function roomOptions(rooms: readonly NpcBuilderRoom[], chosen: string): string {
  return NPC_BUILDER_ROOM_GROUPS.map((group) => {
    const options = rooms
      .filter((room) => room.group === group)
      .map(
        ({ path, name }) =>
          `<option value="${esc(path)}"${path === chosen ? " selected" : ""}>${esc(name)}</option>`,
      )
      .join("");
    return options && `<optgroup label="${group}">${options}</optgroup>`;
  }).join("");
}

const json = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

export function renderNpcBuilderPage(options: NpcBuilderPageOptions): string {
  const { draft, npc, rooms } = options;
  const room = rooms.find(({ path }) => path === draft.roomPath);
  const action = `/manager${NPC_BUILDER_BASE_PATH}${npc ? `/${encodeURIComponent(npc.key)}` : ""}`;
  const back = npc
    ? `/manager/npc-runtimes/${encodeURIComponent(npc.key)}`
    : "/manager/npc-runtimes";
  const when = (value: NpcBuilderDraft["when"], label: string): string =>
    `<label><input type="radio" name="when" value="${value}"${
      draft.when === value ? " checked" : ""
    }> ${label}</label>`;
  const who = npc
    ? `<input type="hidden" name="roomPath" value="${esc(draft.roomPath)}">
      <p><b>${esc(draft.name)}</b> in <b>${esc(room?.name ?? draft.roomPath)}</b></p>
      ${
        npc.sharedWith > 0
          ? `<p class="err-note">${npc.sharedWith === 1 ? "One other NPC does" : `${npc.sharedWith} other NPCs do`}
            the same routine, so a change here changes them too.</p>`
          : ""
      }`
    : `<label class="field"><span class="flabel">Their name</span>
        <input name="name" value="${esc(draft.name)}" maxlength="80" required autocomplete="off"
          placeholder="Old Marta"></label>
      <label class="field" style="margin-top:.6rem"><span class="flabel">Where they live</span>
        <select name="roomPath">${roomOptions(rooms, draft.roomPath)}</select></label>`;
  const save = npc?.onDuty
    ? '<button class="btn-primary" type="submit" name="duty" value="town">Save changes</button>'
    : `<button class="btn-primary" type="submit" name="duty" value="town">Put them in town</button>
      <button class="mini-btn" type="submit" name="duty" value="offstage">Save, keep them out of sight</button>`;
  return `${STYLE}<p class="dim"><a href="${esc(back)}">← ${npc ? esc(draft.name) : "All NPCs"}</a></p>
  <div class="section-head"><h2>${npc ? `What ${esc(draft.name)} does` : "Add an NPC"}</h2>
    <p>${
      npc
        ? "Change the steps below or drag the numbers on the map."
        : "Pick what they do, tap the map to say where, then put them in town."
    }</p></div>
  ${options.error ? `<p class="err-note" role="alert">${esc(options.error)}</p>` : ""}
  ${options.unavailable ? `<p class="err-note" role="status">${esc(options.unavailable)}</p>` : ""}
  <form method="post" action="${esc(action)}" id="nb-form" class="nb-grid" novalidate>
    <input type="hidden" name="stepsJson" value="${esc(JSON.stringify(draft.steps))}">
    <div class="nb-map" id="nb-map">
      <canvas id="nb-canvas" role="img" aria-label="Map of the place, with this NPC's spots numbered"></canvas>
      <div class="nb-banner" id="nb-banner" role="status"><span></span>
        <button class="mini-btn" type="button" hidden>Done</button></div>
      <div class="nb-zoom">
        <button class="mini-btn" type="button" data-zoom="in" aria-label="Zoom in">+</button>
        <button class="mini-btn" type="button" data-zoom="out" aria-label="Zoom out">−</button>
        <button class="mini-btn" type="button" data-zoom="all" aria-label="Show the whole place">⤢</button>
      </div>
      <button class="mini-btn nb-play" id="nb-play" type="button" hidden>▶ Watch it</button>
    </div>
    <div class="nb-side">
      <section class="panel"><h2>Who</h2>${who}</section>
      <section class="panel"><h2>What they do</h2>
        <div class="nb-starters" id="nb-starters">
          <button type="button" data-start="stand"><b>Stand somewhere</b><small>Keeps to one spot.</small></button>
          <button type="button" data-start="round"><b>Walk a round</b><small>Goes from spot to spot, over and over.</small></button>
          <button type="button" data-start="greet"><b>Greet people</b><small>Says something when somebody comes by.</small></button>
          <button type="button" data-start="lamps"><b>Look after the lamps</b><small>Lights every lamp at dusk, puts them out at dawn.</small></button>
        </div>
        <ol class="nb-steps" id="nb-steps"></ol>
        <div class="nb-add" id="nb-add">
          <button class="mini-btn" type="button" data-add="walk">+ Go to a spot</button>
          <button class="mini-btn" type="button" data-add="say">+ Say something</button>
          <button class="mini-btn" type="button" data-add="wait">+ Wait a while</button>
          <button class="mini-btn" type="button" data-add="wait-for-passerby">+ Wait for somebody to come by</button>
          <button class="mini-btn" type="button" data-add="look-after-lamps">+ Look after the lamps</button>
        </div>
        <p class="dim nb-again" id="nb-again"></p>
      </section>
      <section class="panel"><h2>When they are about</h2>
        <div class="nb-when">${when("always", "All the time")}${when("daily", "Certain hours each day")}${
          draft.when === "dates" ? when("dates", "The dates already set") : ""
        }</div>
        <div class="nb-hours" id="nb-hours">
          <input type="time" name="startTime" value="${esc(draft.startTime)}" aria-label="From">
          <span>to</span>
          <input type="time" name="endTime" value="${esc(draft.endTime)}" aria-label="Until">
          <span class="dim">${esc(WORLD_TIME_ZONE.replace("America/", "").replace("_", " "))} time</span>
        </div>
      </section>
      <div>
        <p class="err-note" id="nb-problem" role="alert" hidden></p>
        <div class="actions" style="margin-top:0">${options.unavailable ? "" : save}</div>
        <p class="dim" style="margin-top:.5rem">${
          npc
            ? "Changes show in the game within a few seconds."
            : "They get a look of their own, which you can change afterwards."
        }</p>
      </div>
    </div>
  </form>
  <script type="application/json" id="nb-data">${json({
    rooms,
    at: options.at,
    maxSteps: STUDIO_MAX_STEPS,
    maxLine: STUDIO_MAX_MESSAGE_LENGTH,
    maxWait: STUDIO_MAX_WAIT_SECONDS,
  })}</script>
  ${ROOM_MAP_CANVAS_SCRIPT}${NPC_BUILDER_SCRIPT}`;
}
