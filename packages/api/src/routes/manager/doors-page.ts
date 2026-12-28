import type { schema } from "@manytowns/db";
import type { recentDoorLog, Door, DoorRole } from "../../doors.ts";
import { esc } from "../_layout.ts";
import { DOOR_SOUNDS, SHUTS_AFTER } from "@manytowns/wa-maps/src/plan/doors.ts";
import {
  DOOR_ADMIN_BASE_PATH,
  INDOORS,
  type DoorDraft,
  type DoorPersonRow,
  type OpenerGroup,
} from "./doors.ts";

const BASE = `/manager${DOOR_ADMIN_BASE_PATH}`;

const ROLES: Record<DoorRole, string> = {
  owner: "Owner: comes and goes, and hands out keys",
  key: "Key: comes and goes",
  guest: "Guest list: comes and goes, holds no key",
};
const ROLE_NAMES: Record<DoorRole, string> = { owner: "Owner", key: "Key", guest: "Guest list" };
const OUTCOMES = {
  opened: "Went in",
  refused: "Found it locked",
  knocked: "Knocked",
  let_in: "Let in by",
  picked: "Picked the lock",
  stopped: "Stopped",
  checked: "Checked for a trap: none",
  found: "Found the trap",
  disarmed: "Disarmed the",
  failed: "Couldn't disarm the",
  set_off: "Set off the",
  relocked: "Locked it again",
} as const satisfies Record<schema.DoorOutcome, string>;
/** These read on into what it was. */
const READS_ON = new Set<schema.DoorOutcome>([
  "let_in",
  "stopped",
  "disarmed",
  "failed",
  "set_off",
]);

/** How staff name a character when a player can have several and names repeat. */
export const characterLabel = ({ name, player }: { name: string; player: string }): string =>
  `${name} (${player})`;

const SHUTS_AFTER_LABELS = { 15: "15 seconds", 60: "a minute", 600: "10 minutes" } as const;

type Room = { path: string; name: string };

/** A hidden door opens for anybody who works it out, until staff pick who for. */
const opensForText = (door: Door, opens: readonly string[], hidden: boolean): string =>
  hidden && !door.opensFor.length
    ? "Anybody who works it out"
    : ["Keys and guests", ...opens].join(", ") + (hidden ? ", once they work it out" : "");

export function renderDoorsPage(
  doors: readonly Door[],
  hidden: ReadonlySet<string>,
  rooms: readonly Room[],
  opens: ReadonlyMap<string, readonly string[]>,
  { keyless, notice }: { keyless: ReadonlySet<string>; notice?: string | undefined },
): string {
  const roomName = (path: string) => rooms.find((room) => room.path === path)?.name ?? path;
  const rows = doors.length
    ? doors
        .map((door) => {
          return `<tr>
    <td><b class="row-name"><a href="${BASE}/${esc(door.id)}">${esc(door.name)}</a></b></td>
    <td>${esc(roomName(door.roomPath))}<br><span class="dim">area: ${esc(door.areaName)}</span></td>
    <td>${door.targetPath ? esc(roomName(door.targetPath)) : "Inside the map"}</td>
    <td>${door.unlocked ? "Left unlocked" : keyless.has(door.id) ? '<span class="status status-warn">Nobody yet</span>' : esc(opensForText(door, opens.get(door.id) ?? [], hidden.has(door.id)))}</td>
  </tr>`;
        })
        .join("")
    : '<tr><td colspan="4" class="dim">No doors yet.</td></tr>';
  return `${notice ? `<p class="ok-note">${esc(notice)}</p>` : ""}
  <div class="section-head"><h2>Doors</h2>
    <p>Lock a room, or a doorway inside a map, and choose whose character gets in.</p></div>
  <p><a class="btn btn-primary" href="${BASE}/new">New door</a></p>
  <div class="table-wrap"><table>
    <thead><tr><th scope="col">Door</th><th scope="col">Stands in</th>
      <th scope="col">Leads to</th><th scope="col">Opens for</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

export interface DoorEditorOptions {
  door?: Door;
  draft: DoorDraft;
  rooms: readonly Room[];
  groups: readonly OpenerGroup[];
  /** What opens it by itself, in words. */
  opens?: readonly string[];
  /** The game's part of the page, as HTML. */
  fittings?: string;
  people?: readonly DoorPersonRow[];
  characters?: ReadonlyArray<{ name: string; player: string }>;
  log?: Awaited<ReturnType<typeof recentDoorLog>>;
  notice?: string | undefined;
  error?: string | undefined;
}

const BLANK_OPENERS = 2;

export function renderDoorEditorPage(options: DoorEditorOptions): string {
  const { door, notice, error } = options;
  return `<p><a class="mini-link" href="${BASE}">← Doors</a></p>
  ${notice ? `<p class="ok-note">${esc(notice)}</p>` : ""}
  ${error ? `<p class="err-note" role="alert">${esc(error)}</p>` : ""}
  <div class="section-head"><h2>${door ? esc(door.name) : "New door"}</h2>
    <p>Staff and GMs always get through. A player who can't is told it's locked, never why.</p></div>
  ${door?.mapPlanId ? renderMapDoor(door, options) : renderDoorForm(options)}
  ${door && !options.draft.hidden ? (options.fittings ?? "") : ""}
  ${door ? renderDoorPeople(door, options) + renderDoorLog(options) + (door.mapPlanId ? "" : renderDoorDelete(door)) : ""}`;
}

function renderDoorForm(options: DoorEditorOptions): string {
  const { door, draft, groups } = options;
  const action = door ? `${BASE}/${esc(door.id)}` : BASE;
  const roomSelect = (name: string, selected: string, extra = "") => {
    // A room retired since the door was made is still shown, so saving says what is wrong.
    const rooms =
      selected && selected !== INDOORS && !options.rooms.some(({ path }) => path === selected)
        ? [{ path: selected, name: `${selected} (retired)` }, ...options.rooms]
        : options.rooms;
    return `<select name="${name}" required><option value="">Choose a room</option>${extra}${rooms
      .map(
        ({ path, name: label }) =>
          `<option value="${esc(path)}"${path === selected ? " selected" : ""}>${esc(label)}</option>`,
      )
      .join("")}</select>`;
  };
  const openerSelect = (selected: string, index: number) =>
    `<select name="opens" aria-label="Also opens for, choice ${index + 1}"><option value="">Nothing more</option>${groups
      .map(
        ({ label, options: choices }) =>
          `<optgroup label="${esc(label)}">${choices
            .map(
              (choice) =>
                `<option value="${esc(choice.value)}"${choice.value === selected ? " selected" : ""}>${esc(choice.label)}</option>`,
            )
            .join("")}</optgroup>`,
      )
      .join("")}</select>`;
  return `<form method="post" action="${action}" class="fields local-character-form">
    <label class="field"><span class="flabel">Name</span>
      <input name="name" value="${esc(draft.name)}" maxlength="120" required>
      <span class="dim">Players see it on their keys and when somebody knocks.</span></label>
    <label class="field"><span class="flabel">Stands in</span>${roomSelect("roomPath", draft.roomPath)}</label>
    <label class="field"><span class="flabel">Map area</span>
      <input name="areaName" value="${esc(draft.areaName)}" maxlength="120" required>
      <span class="dim">Draw an area in the map editor and type its name here, exactly. For a door to another
        room, draw it in front of the door. For one inside the map, draw it over the doorway, from
        wall to wall. Players see the name when they step on it, so give nothing away in it.</span></label>
    <label class="field"><span class="flabel">Leads to</span>${roomSelect(
      "targetPath",
      draft.targetPath,
      `<option value="${INDOORS}"${draft.targetPath === INDOORS ? " selected" : ""}>Nowhere: it's a doorway inside the map</option>`,
    )}
      <span class="dim">Once a door leads to a room, players can only get in through a door. It also
        leaves the travel list. A door inside the map opens and shuts for everybody, and the room
        behind it is dark while it's shut. Keep real secrets in a room of their own: a doorway
        won't stop somebody who tampers with the game.</span></label>
    <label class="field"><span class="flabel">Arrive at</span>
      <input name="targetEntry" value="${esc(draft.targetEntry)}" maxlength="120">
      <span class="dim">A start area in the other room. Leave empty for its usual one.</span></label>
    <label class="field"><span class="flabel">Shuts</span><select name="shutsAfter">
      <option value="">When somebody shuts it</option>${SHUTS_AFTER.map(
        (seconds) =>
          `<option value="${seconds}"${String(seconds) === draft.shutsAfter ? " selected" : ""}>By itself, after ${SHUTS_AFTER_LABELS[seconds]}</option>`,
      ).join("")}</select>
      <span class="dim">Only for a door inside the map, or a hidden one.</span></label>
    <label class="field"><span class="flabel">Sounds like</span><select name="sound">
      ${DOOR_SOUNDS.map(
        ({ value, name }) =>
          `<option value="${value}"${value === draft.sound ? " selected" : ""}>${name}</option>`,
      ).join("")}</select>
      <span class="dim">Metal also keeps more talk in. A hidden door makes no sound.</span></label>
    <label class="dim"><input type="checkbox" name="locksInside" value="true"${draft.locksInside ? " checked" : ""}> Lock it from the inside too, like a cell (only for a door inside the map)</label>
    <fieldset class="field" style="border:0;padding:0;margin:0"><legend class="flabel">Also opens for</legend>
      ${[...draft.opens, ...Array.from({ length: BLANK_OPENERS }, () => "")].map(openerSelect).join("\n      ")}
      <span class="dim">Any one of these is enough. Save to get more choices. Leave a hidden door's empty
        and it opens for anybody who works it out.</span></fieldset>
    <label class="dim"><input type="checkbox" name="unlocked" value="true"${draft.unlocked ? " checked" : ""}> Leave it unlocked for everybody</label>
    ${renderHidden(draft)}
    <div class="actions"><button class="btn-primary" type="submit">${door ? "Save door" : "Create door"}</button></div>
  </form>`;
}

/** A door drawn on a map is changed there; here is only what outlasts the map. */
function renderMapDoor(door: Door, { rooms, opens = [], draft }: DoorEditorOptions): string {
  const roomName = (path: string) => rooms.find((room) => room.path === path)?.name ?? path;
  return `<p>${esc(roomName(door.roomPath))}, at "${esc(door.areaName)}". ${
    door.targetPath ? `Leads to ${esc(roomName(door.targetPath))}.` : "Stands in a doorway there."
  } Opens for: ${esc(opensForText(door, opens, draft.hidden))}.</p>
  <p><a class="mini-link" href="/manager/maps/${esc(door.mapPlanId!)}">Change it on its map</a></p>
  <form method="post" action="${BASE}/${esc(door.id)}" class="fields local-character-form">
    <label class="dim"><input type="checkbox" name="unlocked" value="true"${door.unlocked ? " checked" : ""}> Leave it unlocked for everybody</label>
    <div class="actions"><button class="btn-primary" type="submit">Save door</button></div>
  </form>`;
}

/** A door nobody is told about: what there is to touch, and what opens it. */
function renderHidden(draft: DoorDraft): string {
  const lines = (name: string, label: string, value: string, help: string) =>
    `<label class="field"><span class="flabel">${label}</span>
      <textarea name="${name}" rows="4">${esc(value)}</textarea><span class="dim">${help}</span></label>`;
  const line = (name: string, label: string, value: string, help: string) =>
    `<label class="field"><span class="flabel">${label}</span>
      <input name="${name}" value="${esc(value)}" maxlength="200"><span class="dim">${help}</span></label>`;
  return `<details class="field"${draft.hidden ? " open" : ""}><summary>A hidden door</summary>
    <p class="dim">Nothing tells a player it's there. The room has lights and panels that anybody can touch, and
      all of them ask and answer alike. When the right lights burn alone and somebody touches its panel, the
      way opens, and everybody in the room can go through until it shuts. To keep it for some, such as a
      secret club, pick who it also opens for above: keys and guests count then too, and anybody else who
      works it out sees nothing happen. You see it in the list below.</p>
    <label class="dim"><input type="checkbox" name="hidden" value="true"${draft.hidden ? " checked" : ""}> Keep this door hidden</label>
    ${lines("lights", "Lights", draft.lights, "One a line: the area in front of it = the light. A light drawn in the map goes by the column and row of its flame, such as 26,10.")}
    ${lines("leaveLit", "Leave these lit", draft.leaveLit, "One area a line. Every other light has to be out.")}
    ${lines("panels", "Panels", draft.panels, "One area a line. The door's own map area, above, is one of them. Name them alike.")}
    ${line("panelText", "What a panel says", draft.panelText, "The same for every panel.")}
    ${line("touches", "Touches in a row", draft.touches, "By the same character, on the door's own panel.")}
    ${line("opening", "Wall that opens", draft.opening, "Column, row, tiles across, tiles down. It goes dark while the way is open.")}
  </details>`;
}

function renderDoorPeople(door: Door, { people = [], characters = [] }: DoorEditorOptions): string {
  const rows = people.length
    ? people
        .map(
          (
            person,
          ) => `<tr><td>${esc(characterLabel(person))}</td><td>${ROLE_NAMES[person.role]}</td>
      <td><form method="post" action="${BASE}/${esc(door.id)}/people/remove">
        <input type="hidden" name="character" value="${esc(person.characterId)}">
        <input type="hidden" name="role" value="${person.role}">
        <button class="mini-btn mini-btn-danger" type="submit" aria-label="Remove ${esc(person.name)}, ${ROLE_NAMES[person.role]}">Remove</button>
      </form></td></tr>`,
        )
        .join("")
    : '<tr><td colspan="3" class="dim">Nobody yet.</td></tr>';
  return `<section id="people" style="margin-top:1.5rem"><h2>Keys and guests</h2>
  <div class="table-wrap"><table>
    <thead><tr><th scope="col">Character</th><th scope="col">Holds</th><th scope="col">Change</th></tr></thead>
    <tbody>${rows}</tbody></table></div>
  <form method="post" action="${BASE}/${esc(door.id)}/people" class="fields local-character-form">
    <label class="field"><span class="flabel">Character</span>
      <input name="character" list="door-characters" autocomplete="off" required></label>
    <datalist id="door-characters">${characters
      .map((character) => `<option value="${esc(characterLabel(character))}"></option>`)
      .join("")}</datalist>
    <label class="field"><span class="flabel">Gets</span><select name="role">${(
      ["key", "guest", "owner"] as const
    )
      .map((role) => `<option value="${role}">${ROLES[role]}</option>`)
      .join("")}</select></label>
    <div class="actions"><button class="mini-btn" type="submit">Add</button></div>
  </form></section>`;
}

function renderDoorLog({ log = [] }: DoorEditorOptions): string {
  const time = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/New_York",
  });
  const rows = log.length
    ? log
        .map(
          (
            entry,
          ) => `<tr><td><time datetime="${esc(entry.at.toISOString())}">${esc(time.format(entry.at))}</time></td>
      <td>${esc(characterLabel({ name: entry.character, player: entry.player }))}</td>
      <td>${entry.outcome === "failed" && !entry.detail ? "Couldn't pick the lock" : OUTCOMES[entry.outcome]}${
        entry.detail
          ? ` ${READS_ON.has(entry.outcome) ? esc(entry.detail) : `(${esc(entry.detail)})`}`
          : ""
      }</td></tr>`,
        )
        .join("")
    : '<tr><td colspan="3" class="dim">Nobody has tried this door.</td></tr>';
  return `<section style="margin-top:1.5rem"><h2>Who has tried it</h2>
  <p class="dim">The last 50, in Eastern time.</p>
  <div class="table-wrap"><table>
    <thead><tr><th scope="col">When</th><th scope="col">Character</th><th scope="col">What happened</th></tr></thead>
    <tbody>${rows}</tbody></table></div></section>`;
}

function renderDoorDelete(door: Door): string {
  return `<div class="panel rail-danger" style="margin-top:1rem"><h2>Delete</h2>
    <p>Its keys, guest list and log go too. ${
      door.targetPath
        ? `If this is the only door to that room, the room goes back to its
      usual visibility: anyone can enter it if it is public.`
        : "The doorway stands open from then on."
    }</p>
    <details><summary class="mini-btn mini-btn-danger">Delete door</summary>
      <form method="post" action="${BASE}/${esc(door.id)}/delete">
        <button class="mini-btn mini-btn-danger" type="submit">Delete for good</button>
      </form></details></div>`;
}
