import { MAP_SIZE } from "@manytowns/wa-maps/src/plan/edit.ts";
import { townSlug } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import type { StudioConfig } from "@manytowns/wa-maps/studio/page.ts";
import type { ApiConfig } from "../../config.ts";
import { WORLD_TIME_ZONE } from "../../../../spatial-bot/src/npc-schedule.ts";
import { esc } from "../_layout.ts";
import type { MapPlanRow } from "./map-plans.ts";
import { openingAsks } from "./map-rooms.ts";

/** What a new map can begin as. */
const STARTS = [
  { value: "street", name: "A small street", about: "A road, three houses and trees" },
  { value: "town", name: "A copy of the starter town", about: "Six buildings with rooms inside" },
  { value: "empty", name: "Empty ground", about: "Nothing but grass" },
] as const;
export type MapStart = (typeof STARTS)[number]["value"];
/** The start a form names. One without a choice, from before there was one, is empty ground. */
export const startOf = (value: string | undefined): MapStart =>
  STARTS.find((start) => start.value === value)?.value ?? "empty";

export interface NewMapPrefill {
  name?: string;
  width?: string;
  height?: string;
  start?: MapStart;
}

export interface MapsPageOptions {
  error?: string;
  notice?: string;
  prefill?: NewMapPrefill;
  /** Maps we drew that nobody has opened here yet. */
  ours: readonly { slug: string; label: string }[];
}

const when = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: WORLD_TIME_ZONE,
});
const day = (at: Date): string =>
  `<time datetime="${at.toISOString()}">${esc(when.format(at))}</time>`;

/** Where the map stands, as HTML. */
function state(row: MapPlanRow): string {
  const doors = row.access.keyless
    .map(({ id, name }) => `<a href="/manager/doors/${esc(id)}">${esc(name)}</a>`)
    .join(", ");
  return `${esc(standing(row))}${doors ? `<br><span class="dim">Opens for nobody yet: ${doors}</span>` : ""}`;
}

function standing(row: MapPlanRow): string {
  if (row.builtVersion === null) {
    return row.slug === townSlug()
      ? "Draft. Players see the town from the last release"
      : "Draft, not in the game";
  }
  const inGame =
    row.builtVersion === row.version ? "In the game" : "In the game, with changes since";
  if (!row.room) return inGame;
  if (row.room.retired) return `${inGame}. Its room is retired`;
  const { open, shut } = row.access;
  if (!open) return `${inGame}. Staff only`;
  return `${inGame}. Open to players${shut.length ? `, all but ${shut.join(", ")}` : ""}`;
}

function actions(row: MapPlanRow): string {
  const post = (what: string, label: string, ask: string) =>
    `<form method="post" action="/manager/maps/${esc(row.id)}/${what}" data-confirm="${esc(ask)}"><button class="mini-btn" type="submit">${esc(label)}</button></form>`;
  const { open, shut } = row.access;
  const inGame = row.room && !row.room.retired;
  return [
    `<a class="mini-link" href="/manager/maps/${esc(row.id)}">Edit</a>`,
    row.room
      ? `<a class="mini-link" href="/manager/rooms#room-${esc(encodeURIComponent(row.room.id))}">Room</a>`
      : "",
    inGame && shut.length
      ? post("open", open ? "Open the rest" : "Open to players", openingAsks(row.name, shut))
      : "",
    inGame && open
      ? post(
          "shut",
          "Shut to players",
          `Shut "${row.name}" and its rooms to players? Anyone inside stays until they leave.`,
        )
      : "",
    row.builtVersion === null
      ? post("delete", "Throw away", `Throw away "${row.name}"? This cannot be undone.`)
      : row.builtVersion === row.version
        ? row.hasPrevious
          ? post(
              "previous",
              "Version before",
              `Bring back "${row.name}" as it was before the version in the game? Nothing changes for players until you put it in the game.`,
            )
          : ""
        : post(
            "back",
            "Drop changes",
            `Go back to "${row.name}" as it is in the game? The changes since then are lost.`,
          ),
  ].join(" ");
}

export function renderMapsPage(rows: readonly MapPlanRow[], options: MapsPageOptions): string {
  const { prefill = {} } = options;
  const size = (name: "width" | "height", label: string, value: string) =>
    `<label class="field map-size"><span class="flabel">${label}</span><input type="number" name="${name}" min="${MAP_SIZE.min}" max="${MAP_SIZE.max}" value="${esc(prefill[name] ?? value)}" required></label>`;
  const table = rows.length
    ? `<div class="table-wrap"><table>
    <thead><tr><th>Map</th><th>State</th><th>Last saved</th><th>Actions</th></tr></thead>
    <tbody>${rows
      .map(
        (row) => `<tr>
      <td><a href="/manager/maps/${esc(row.id)}"><b>${esc(row.name)}</b></a><br><code>${esc(row.slug)}</code></td>
      <td>${state(row)}</td>
      <td>${day(row.updatedAt)}${row.updatedBy ? `<br>${esc(row.updatedBy)}` : ""}</td>
      <td><div class="actions">${actions(row)}</div></td>
    </tr>`,
      )
      .join("\n")}</tbody></table></div>`
    : `<p class="dim">No maps yet. Start one below.</p>`;
  return `${options.error ? `<p class="err-note" role="alert">${esc(options.error)}</p>` : ""}${options.notice ? `<p class="ok-note">${esc(options.notice)}</p>` : ""}
  <p class="dim">Draw a whole map here: ground, trees, buildings, walls, and ways in and out. A map saves by itself, which changes nothing in the game. A map put in the game is for staff only until you open it to players.</p>
  ${table}
  <div class="section-head"><h2>New map</h2></div>
  <style>.map-start label{display:block;padding:.35rem 0}form:has([value="street"]:checked,[value="town"]:checked) .map-size{display:none}</style>
  <form method="post" action="/manager/maps" class="fields local-character-form">
    <label class="field"><span class="flabel">Name</span><input name="name" value="${esc(prefill.name ?? "")}" maxlength="60" required></label>
    <fieldset class="field map-start" style="border:0;padding:0;margin:0"><legend class="flabel">Start with</legend>${STARTS.map(
      ({ value, name, about }) =>
        `<label><input type="radio" name="base" value="${value}"${value === (prefill.start ?? "street") ? " checked" : ""}> ${name}. <span class="dim">${about}.</span></label>`,
    ).join("")}</fieldset>
    ${size("width", "Tiles across", "80")}
    ${size("height", "Tiles down", "60")}
    <p class="dim map-size">A person stands on one tile. The starter town is 54 by 38, and a large town about 120 by 88.</p>
    <div class="actions"><button class="btn-primary" type="submit">Start the map</button></div>
  </form>
  ${options.ours.length ? `<div class="section-head"><h2>Maps that came with the game</h2><p>Open one to change it. Players see nothing of it until you put it in the game.</p></div>` : ""}
  ${options.ours
    .map(
      ({ slug, label }) =>
        `<form method="post" action="/manager/maps" class="actions"><input type="hidden" name="start" value="${esc(slug)}"><button class="btn" type="submit">${esc(label)}</button></form>`,
    )
    .join("\n  ")}`;
}

export type MapPageConfig = Omit<
  StudioConfig,
  "save" | "publish" | "open" | "saveShape" | "removeShape"
> & {
  id: string;
  version: number;
};

/** The map page itself: it fills the window, so it leaves the manager's frame behind. */
export function renderMapBuilder(
  config: ApiConfig,
  page: MapPageConfig,
  assets: { script: string; style: string },
): string {
  const json = JSON.stringify(page).replace(/</gu, "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(page.plan.name)} - ${esc(config.brandName)}</title>
<link rel="icon" type="image/png" href="/assets/theme/icon.png">
<link rel="stylesheet" href="${esc(assets.style)}"></head>
<body><div id="studio"></div>
<script type="application/json" id="map-config">${json}</script>
<script type="module">
import { startStudio } from ${JSON.stringify(assets.script)};
const { id, version: opened, ...config } = JSON.parse(document.getElementById("map-config").textContent);
let version = opened;
const failed = (text, more) => Object.assign(new Error(text), more);
async function send(what, body, of = id) {
  let response;
  try {
    response = await fetch("/manager/maps/" + (of ? of + "/" : "") + what, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw failed("The server did not answer.", { next: "again", isUnsure: true });
  }
  const answer = await response.json().catch(() => null);
  const { status } = response;
  // Somebody signed out is sent to the sign-in page, which is no answer to this.
  if (status === 401 || status === 403 || (response.ok && !answer)) {
    throw failed("You are signed out. Sign in again in another tab, and keep this one open.", { next: "again" });
  }
  if (!response.ok) {
    throw failed(
      answer?.error || "The server refused it (" + status + ").",
      status >= 500 ? { next: "again", isUnsure: true }
        : status === 429 ? { next: "again" }
        : status === 404 || status === 409 ? { next: "stop" } : {},
    );
  }
  return answer;
}
config.save = async (plan) => {
  version = (await send("save", { plan, version })).version;
};
config.publish = () => send("publish", { version });
config.open = async () => (await send("open", {})).message;
config.saveShape = (name, shape) => send("shapes", { name, ...shape }, null);
config.removeShape = (id) => send("remove", {}, "shapes/" + id);
await startStudio(document.getElementById("studio"), config);
</script></body></html>`;
}
