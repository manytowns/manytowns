/**
 * The radio, for staff: load a programme, take it off the air, listen to a clip and take
 * one out. What it plays, and when, is in src/radio-schedule.ts.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Db, RadioBlock } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import {
  CLIP_KINDS,
  clipAudio,
  loadPack,
  loadProgramme,
  MAX_PACK_MB,
  MAX_PIECE_BYTES,
  PIECE_SIZE,
  RadioPackError,
  readPack,
  readPiece,
  removeClip,
  setOnAir,
  setStatic,
  STATIC,
  type Clip,
  type Static,
} from "../../radio.ts";
import { blockAt, playingAt, songsFor } from "../../radio-schedule.ts";
import { esc } from "../_layout.ts";
import { managerLayout } from "./pages.ts";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const NOTICES: Record<string, string> = {
  loaded: "Program loaded.",
  on: "The radio is on the air.",
  off: "The radio is off the air. Sets go quiet within half a minute.",
  static: "Saved. It can take a clip or two until you hear it.",
  removed: "Clip removed. Load the file again to bring it back.",
};

const length = (seconds: number): string => {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};
const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" });

/** Minutes after midnight, the way people say them. */
const hour = (at: number): string => {
  if (at % 1440 === 0) return "midnight";
  if (at === 720) return "noon";
  const [hours, minutes] = [Math.floor(at / 60), at % 60];
  return `${hours % 12 || 12}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""} ${hours < 12 ? "AM" : "PM"}`;
};
const minutes = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

const WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const daysOf = ({ days }: RadioBlock): string => {
  const said = days.join("");
  if (days.length === 7) return "Every day";
  if (said === "12345") return "Weekdays";
  return said === "06" ? "Weekends" : days.map((at) => WEEK[at]).join(", ");
};
const zoneName = (zone: string): string =>
  new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longGeneric" })
    .formatToParts(0)
    .find(({ type }) => type === "timeZoneName")!.value;

function renderBlocks(blocks: readonly RadioBlock[], zone: string, clips: readonly Clip[]): string {
  if (blocks.length === 0) return "";
  const rows = blocks.map((block) => {
    const songs = songsFor(clips, block);
    const isAll = !songs.every(({ style }) => style && block.styles.includes(style));
    return `<tr><td><b class="row-name">${esc(block.name)}</b></td>
      <td>${daysOf(block)}</td>
      <td>${hour(minutes(block.from))} to ${hour(minutes(block.to))}</td>
      <td>${isAll || songs.length === 0 ? "All (none of its own)" : songs.length}</td></tr>`;
  });
  return `<div class="section-head" style="margin-top:1.5rem"><h3>Schedule</h3>
    <p>${esc(zoneName(zone))}. Where two blocks overlap, the one higher up plays. At other hours the radio plays every song. To change the schedule, load another program.</p></div>
  <div class="table-wrap"><table>
    <thead><tr><th scope="col">Block</th><th scope="col">Days</th><th scope="col">Hours</th><th scope="col">Songs</th></tr></thead>
    <tbody>${rows.join("")}</tbody></table></div>`;
}

const SCRIPT = `<script>
(function(){
  var form=document.getElementById("radio-load"),say=document.getElementById("radio-say");
  function send(piece){
    return fetch("/manager/radio",{method:"POST",credentials:"same-origin",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(piece)}).then(function(r){
        if(r.ok)return;
        return r.json().catch(function(){return {};}).then(function(b){
          throw new Error(b.error||"The program could not be loaded. Nothing was changed.");});
      },function(){throw new Error("The connection dropped. Nothing was changed. Try again.");});
  }
  async function load(file){
    if(file.size>${MAX_PACK_MB}*1024*1024)throw new Error("That file is too big. The most is ${MAX_PACK_MB} MB.");
    var pack=null;
    try{pack=JSON.parse(await file.text());}catch(x){}
    var clips=pack&&Array.isArray(pack.clips)?pack.clips:[],id=crypto.randomUUID(),sent=0;
    do{
      say.textContent="Loading. Keep this page open. "+Math.floor(sent/(clips.length||1)*100)+"%";
      var some=[],size=0;
      while(sent+some.length<clips.length&&size<${PIECE_SIZE}){
        var clip=clips[sent+some.length];
        some.push(clip);size+=clip&&clip.mp3?clip.mp3.length:0;
      }
      await send({format:pack&&pack.format,station:pack&&pack.station,zone:pack&&pack.zone,blocks:pack&&pack.blocks,clips:some,load:id,sent:sent,total:clips.length});
      sent+=some.length;
    }while(sent<clips.length);
  }
  form.addEventListener("submit",function(e){
    e.preventDefault();
    var file=form.elements.file.files[0],button=form.querySelector("button");
    if(!file)return;
    button.disabled=true;say.textContent="Reading the file...";
    load(file).then(function(){location.href="/manager/radio?done=loaded";},function(x){
      say.textContent=x.message;button.disabled=false;
    });
  });
})();
</script>`;

function renderClip({
  id,
  kind,
  title,
  seconds,
  credit,
  license,
  style,
  block,
  until,
}: Clip): string {
  const ended = until && until.getTime() <= Date.now();
  const notes = [
    block && `Opens ${block}`,
    style,
    credit,
    license,
    until && `${ended ? "Ended" : "Plays until"} ${day.format(until)}`,
  ].filter(Boolean);
  return `<tr>
    <td>${CLIP_KINDS[kind]}</td>
    <td><b class="row-name">${esc(title)}</b>${notes.map((note) => `<br><span class="dim">${esc(String(note))}</span>`).join("")}
      <br><audio controls preload="none" src="/manager/radio/clips/${id}" aria-label="${esc(title)}" style="color-scheme:dark;width:min(18rem,100%);height:2.25rem;margin-top:.35rem"></audio></td>
    <td>${length(seconds)}</td>
    <td><form method="post" action="/manager/radio/clips/${id}/remove"><button class="mini-btn mini-btn-danger" aria-label="Remove ${esc(title)}">Remove</button></form></td>
  </tr>`;
}

export function renderRadioPage(
  programme: Awaited<ReturnType<typeof loadProgramme>>,
  notice?: string,
): string {
  const clips = programme?.clips ?? [];
  const [now] = programme?.onAir ? playingAt(clips, programme, Date.now()) : [];
  const block = programme && blockAt(programme, Date.now());
  const state = !programme
    ? "No program yet, so radios are silent."
    : !programme.onAir
      ? "Off the air."
      : !now
        ? "On the air, with nothing left to play."
        : `On the air. ${block ? `${block.name}, until ${hour(block.until)}. ` : ""}${now.startsIn > 0 ? "Next" : "Playing now"}: ${now.title}`;
  return `${notice ? `<p class="ok-note" role="status">${esc(notice)}</p>` : ""}
  <div class="section-head"><h2>${esc(programme?.name ?? "Radio")}</h2>
    <p>Everybody near a radio that is switched on hears the same thing at the same moment. To put a radio in a room, place "Radio desk, on air" with the map editor.</p></div>
  <div class="panel"><p>${esc(state)}</p>
    ${
      programme
        ? `<form method="post" action="/manager/radio/air">
      <input type="hidden" name="onAir" value="${programme.onAir ? "no" : "yes"}">
      <button class="btn">${programme.onAir ? "Take it off the air" : "Put it on the air"}</button></form>
    <form method="post" action="/manager/radio/static" style="margin-top:1rem">
      <p id="radio-static">Interference on every radio</p>
      <div role="group" aria-labelledby="radio-static" style="display:flex;flex-wrap:wrap;gap:.5rem">
        ${Object.entries(STATIC)
          .map(
            ([amount, label]) =>
              `<button class="btn${amount === programme.static ? " btn-primary" : ""}" name="static" value="${amount}" aria-pressed="${amount === programme.static}">${label}</button>`,
          )
          .join("")}
      </div></form>`
        : ""
    }
  </div>
  <form id="radio-load" class="panel" style="margin-top:1rem">
    <div class="field"><label for="radio-file">Load a program</label>
      <input id="radio-file" name="file" type="file" accept=".json,application/json" required>
      <p class="dim">The file the station's software makes.${clips.length ? " It replaces every clip below." : ""}</p></div>
    <button class="btn btn-primary">Load it</button>
    <p id="radio-say" role="status"></p>
  </form>
  ${renderBlocks(programme?.blocks ?? [], programme?.zone ?? "UTC", clips)}
  ${
    clips.length
      ? `<div class="table-wrap" style="margin-top:1rem"><table>
    <thead><tr><th scope="col">Kind</th><th scope="col">Clip</th><th scope="col">Length</th><th scope="col"></th></tr></thead>
    <tbody>${clips.map(renderClip).join("")}</tbody></table></div>`
      : ""
  }${SCRIPT}`;
}

/** Register only inside the authenticated, origin-checked manager scope. */
export function registerRadioAdminRoutes(app: FastifyInstance, config: ApiConfig, db: Db): void {
  const back = (reply: FastifyReply, done: string) =>
    reply.code(303).redirect(`/manager/radio?done=${done}`);

  app.get<{ Querystring: { done?: unknown } }>("/radio", async (request, reply) => {
    const { done } = request.query;
    const notice = typeof done === "string" && Object.hasOwn(NOTICES, done) ? NOTICES[done] : "";
    const page = renderRadioPage(await loadProgramme(db), notice);
    return reply.type("text/html").send(managerLayout(config, "Radio", page, { current: "radio" }));
  });

  app.post("/radio", { bodyLimit: MAX_PIECE_BYTES }, async (request, reply) => {
    try {
      const pack = readPack(request.body);
      await loadPack(db, pack, readPiece(request.body, pack.clips.length));
      return await reply.code(204).send();
    } catch (error) {
      if (!(error instanceof RadioPackError)) throw error;
      return reply.code(400).send({ error: error.message });
    }
  });

  app.post<{ Body: { onAir?: unknown } | null }>("/radio/air", async (request, reply) => {
    const onAir = request.body?.onAir === "yes";
    await setOnAir(db, onAir);
    return back(reply, onAir ? "on" : "off");
  });

  app.post<{ Body: { static?: unknown } | null }>("/radio/static", async (request, reply) => {
    const amount = String(request.body?.static);
    if (!Object.hasOwn(STATIC, amount)) return reply.code(400).send({ error: "bad_request" });
    await setStatic(db, amount as Static);
    return back(reply, "static");
  });

  app.get<{ Params: { id: string } }>("/radio/clips/:id", async (request, reply) => {
    const { id } = request.params;
    const audio = UUID.test(id) ? await clipAudio(db, id) : null;
    if (!audio) return reply.code(404).send({ error: "not_found" });
    return reply.type("audio/mpeg").header("x-content-type-options", "nosniff").send(audio);
  });

  app.post<{ Params: { id: string } }>("/radio/clips/:id/remove", async (request, reply) => {
    if (UUID.test(request.params.id)) await removeClip(db, request.params.id);
    return back(reply, "removed");
  });
}
