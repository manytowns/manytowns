import { esc } from "../_layout.ts";
import { NPC_RUNTIME_ADMIN_BASE_PATH, type NpcSummonCandidate } from "./npc-runtimes.ts";
import { ROOM_MAP_CANVAS_SCRIPT } from "./room-map-canvas.ts";

export interface NpcSummonFormValues {
  runtimeKey: string;
  stationX: string;
  stationY: string;
  stationFacing: string;
  durationMinutes: string;
}

export interface NpcSummonPageOptions {
  form?: NpcSummonFormValues;
  error?: string;
  /** GMs also get the "I'll play it" mode; staff see send-the-character only. */
  canPossess?: boolean;
}

const SUMMON_STYLE = `<style>
.summon-grid{display:grid;grid-template-columns:minmax(0,1fr) 290px;gap:1rem;align-items:start}
@media(max-width:820px){.summon-grid{grid-template-columns:1fr}}
.summon-map-wrap{border:1px solid var(--line,#33291f);border-radius:5px;position:relative;
  overflow:hidden;background:#111;min-width:0}
.summon-map-wrap canvas{display:block;width:100%;height:360px;cursor:crosshair}
.summon-maptag{position:absolute;top:.4rem;left:.5rem;font-size:.56rem;letter-spacing:.1em;
  text-transform:uppercase;opacity:.85;background:rgba(0,0,0,.62);padding:.1rem .45rem;
  border-radius:3px;z-index:2}
.summon-fields{display:flex;flex-direction:column;gap:.8rem}
.summon-coordinates{display:grid;grid-template-columns:1fr 1fr;gap:.6rem}
.summon-facing{display:grid;grid-template-columns:1fr 1fr;gap:.35rem}
.summon-facing label{border:1px solid var(--line2,#806a50);border-radius:4px;padding:.45rem}
</style>`;

function option(candidate: NpcSummonCandidate, selectedKey: string): string {
  const unavailable = candidate.room === null;
  // Name the states that change what a summon will DO, before the submit:
  // a held stage refuses it, and summoning a failed runtime resets its
  // failure record (by design — a summon is a fresh desired invocation).
  const flags = [
    ...(unavailable ? ["room unavailable"] : []),
    ...(candidate.possessed ? ["stage held — summon will be refused"] : []),
    ...(candidate.state === "failed" ? ["failed — summoning resets its failure record"] : []),
    ...(!candidate.possessed && candidate.state !== "failed" && !candidate.enabled
      ? ["off duty — summon puts it on duty for the posting"]
      : []),
  ];
  const suffix = flags.length > 0 ? ` — ${flags.join("; ")}` : "";
  return `<option value="${esc(candidate.key)}"${candidate.key === selectedKey ? " selected" : ""}${unavailable ? " disabled" : ""}>${esc(candidate.displayName)} · ${esc(candidate.room?.name ?? candidate.roomPath)}${esc(suffix)}</option>`;
}

export function renderNpcSummonPage(
  candidates: readonly NpcSummonCandidate[],
  options: NpcSummonPageOptions = {},
): string {
  const available = candidates.filter((candidate) => candidate.room !== null);
  const defaultKey = available[0]?.key ?? "";
  const values: NpcSummonFormValues = options.form ?? {
    runtimeKey: defaultKey,
    stationX: "",
    stationY: "",
    stationFacing: "south",
    durationMinutes: "30",
  };
  const selectedKey = candidates.some((candidate) => candidate.key === values.runtimeKey)
    ? values.runtimeKey
    : defaultKey;
  const candidateJson = JSON.stringify(
    candidates.map((candidate) => ({
      key: candidate.key,
      displayName: candidate.displayName,
      roomPath: candidate.roomPath,
      room: candidate.room,
    })),
  ).replaceAll("<", "\\u003c");
  const error = options.error ? `<p class="err-note" role="alert">${esc(options.error)}</p>` : "";
  const unavailable = available.length === 0;

  const modeToggle = options.canPossess
    ? `<fieldset class="field" style="border:0;padding:0;margin:0">
        <legend class="flabel">Who plays the character?</legend>
        <label><input type="radio" name="sceneMode" value="send" checked>
          <b>The character plays itself</b> — it walks to the spot you pick and holds it.</label>
        <label><input type="radio" name="sceneMode" value="play">
          <b>I&#39;ll play it</b> — you take the stage and speak as the character yourself.
          The spot is a note of where you plan to stand, not a teleport.</label>
      </fieldset>`
    : "";
  return `<p class="dim"><a href="/manager${NPC_RUNTIME_ADMIN_BASE_PATH}">← All NPCs</a></p>
  <div class="section-head"><h2>Run a scene</h2>
    <p>Pick a character and a spot in its room. Either the character plays itself for a set
      time, or — for GMs — you take the stage and play it yourself.</p></div>
  ${error}
  ${unavailable ? '<p class="err-note" role="status">No character has one unambiguous active room-map registration, so summoning is unavailable.</p>' : ""}
  ${SUMMON_STYLE}
  <form method="post" action="/manager${NPC_RUNTIME_ADMIN_BASE_PATH}/summon"
    id="npc-summon-form" class="summon-grid">
    <div>
      <div class="summon-map-wrap"><span class="summon-maptag" id="summon-map-label">
        Summon station · choose an NPC</span>
        <canvas id="summon-map" aria-label="Room map for the NPC summon station"></canvas>
      </div>
      <p class="dim" id="summon-map-status" role="status">
        Click one tile to set the station. The highlighted adjacent tile is the approach used
        to establish facing.</p>
    </div>
    <div class="summon-fields">
      ${modeToggle}
      <label class="field"><span class="flabel">Find an NPC</span>
        <input id="summon-search" type="search" placeholder="Filter by name or room"${unavailable ? " disabled" : ""}></label>
      <label class="field"><span class="flabel">NPC</span>
        <select id="summon-runtime" name="runtimeKey" required${unavailable ? " disabled" : ""}>
          ${candidates.map((candidate) => option(candidate, selectedKey)).join("")}
        </select></label>
      <div class="summon-coordinates">
        <label class="field"><span class="flabel">Station X</span>
          <input id="summon-x" name="stationX" type="number" min="0" step="1"
            value="${esc(values.stationX)}" required${unavailable ? " disabled" : ""}></label>
        <label class="field"><span class="flabel">Station Y</span>
          <input id="summon-y" name="stationY" type="number" min="0" step="1"
            value="${esc(values.stationY)}" required${unavailable ? " disabled" : ""}></label>
      </div>
      <fieldset class="field" style="border:0;padding:0;margin:0">
        <legend class="flabel">Facing</legend><div class="summon-facing">
          ${(["north", "south", "east", "west"] as const)
            .map(
              (facing) =>
                `<label><input type="radio" name="stationFacing" value="${facing}"${values.stationFacing === facing ? " checked" : ""}${unavailable ? " disabled" : ""}> ${facing}</label>`,
            )
            .join("")}
        </div></fieldset>
      <label class="field"><span class="flabel">Duration (minutes)</span>
        <input name="durationMinutes" type="number" min="1" max="1440" step="1"
          value="${esc(values.durationMinutes)}" required${unavailable ? " disabled" : ""}>
        <span class="dim">From 1 minute through 24 hours.</span></label>
      ${
        options.canPossess
          ? `<label class="field" id="scene-reason-field" hidden><span class="flabel">Reason</span>
        <input id="scene-reason" name="reason" maxlength="200" disabled
          placeholder="Running the gate scene">
        <span class="dim">Recorded in the audit. Playing a character happens in front of
          players.</span></label>`
          : ""
      }
      <p class="notes" id="scene-send-note"><b>This is not instant.</b> After submission the
        character comes into the world and walks to the spot. Expect it standing
        there within <b>a minute</b>.</p>
      ${
        options.canPossess
          ? `<p class="notes" id="scene-play-note" hidden>Taking the stage stops the bot and dresses
        <b>your own avatar</b> as this character — reload your game tab afterward. You stay
        signed in as yourself, and reports still name you.</p>`
          : ""
      }
      <div class="actions"><button class="btn-primary" id="summon-submit" type="submit"
        disabled>Send the character</button></div>
    </div>
  </form>
  <script type="application/json" id="summon-candidates">${candidateJson}</script>
  ${ROOM_MAP_CANVAS_SCRIPT}
  ${SUMMON_SCRIPT}`;
}

const SUMMON_SCRIPT = `<script>
(function(){
  "use strict";
  var form=document.getElementById("npc-summon-form");
  var dataEl=document.getElementById("summon-candidates");
  if(!form||!dataEl||!window.ManytownsRoomMap)return;
  var candidates=JSON.parse(dataEl.textContent||"[]");
  var select=document.getElementById("summon-runtime");
  var search=document.getElementById("summon-search");
  var cv=document.getElementById("summon-map");
  var label=document.getElementById("summon-map-label");
  var status=document.getElementById("summon-map-status");
  var xInput=document.getElementById("summon-x");
  var yInput=document.getElementById("summon-y");
  var submit=document.getElementById("summon-submit");
  var roomMap=window.ManytownsRoomMap.create({canvas:cv,label:label,
    labelPrefix:"Summon station",roomId:"",roomPath:"",onBackdrop:function(){draw();}});
  var station=null;

  function current(){
    for(var i=0;i<candidates.length;i++)if(candidates[i].key===select.value)return candidates[i];
    return null;
  }
  function facing(){
    var checked=form.querySelector('input[name="stationFacing"]:checked');
    return checked?checked.value:"";
  }
  function approach(){
    if(!station)return null;
    var f=facing(),x=station.x,y=station.y;
    if(f==="north")y++;
    else if(f==="south")y--;
    else if(f==="east")x--;
    else if(f==="west")x++;
    return {x:x,y:y};
  }
  function valid(){
    var a=approach(),room=roomMap.room;
    return !!(station&&a&&room.available&&station.x>=0&&station.y>=0&&
      station.x<room.cols&&station.y<room.rows&&a.x>=0&&a.y>=0&&
      a.x<room.cols&&a.y<room.rows);
  }
  function draw(){
    var f=roomMap.drawBase(),room=roomMap.room;
    if(station){
      var a=approach(),ctx=f.ctx;
      if(a){
        ctx.fillStyle="rgba(87,151,192,.52)";
        ctx.fillRect(f.ox+a.x*f.cell,f.oy+a.y*f.cell,f.cell,f.cell);
      }
      ctx.strokeStyle=valid()?"#e6ad55":"#e08a72";ctx.lineWidth=3;
      ctx.strokeRect(f.ox+station.x*f.cell+1,f.oy+station.y*f.cell+1,
        Math.max(1,f.cell-2),Math.max(1,f.cell-2));
      var cx=f.ox+(station.x+.5)*f.cell,cy=f.oy+(station.y+.5)*f.cell;
      var dx=0,dy=0,face=facing();
      if(face==="north")dy=-f.cell*.32;else if(face==="south")dy=f.cell*.32;
      else if(face==="east")dx=f.cell*.32;else if(face==="west")dx=-f.cell*.32;
      ctx.strokeStyle="#fff3ce";ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(cx,cy);
      ctx.lineTo(cx+dx,cy+dy);ctx.stroke();
    }
    submit.disabled=!valid();
    if(station){
      status.textContent=valid()?"Station ("+station.x+", "+station.y+") facing "+facing()+
        ". Blue is the approach tile.":"That facing needs an in-bounds adjacent approach tile.";
    }
  }
  function readCoordinates(){
    var x=Number(xInput.value),y=Number(yInput.value);
    station=Number.isInteger(x)&&Number.isInteger(y)?{x:x,y:y}:null;draw();
  }
  function loadCandidate(preserveStation){
    var candidate=current();
    if(!preserveStation){station=null;xInput.value="";yInput.value="";}
    submit.disabled=true;
    if(!candidate||!candidate.room){
      roomMap.setRoom("",candidate?candidate.roomPath:"");draw();return;
    }
    roomMap.setRoom(candidate.room.id,candidate.room.path);
    roomMap.size(220,480);draw();
    roomMap.load(function(available){
      roomMap.size(220,480);draw();
      if(!available)status.textContent="The authoritative room layout is unavailable; summoning is disabled.";
    });
  }
  search.addEventListener("input",function(){
    var query=search.value.trim().toLowerCase();
    Array.prototype.forEach.call(select.options,function(option){
      option.hidden=!!query&&!option.textContent.toLowerCase().includes(query);
    });
  });
  select.addEventListener("change",function(){loadCandidate(false);applyMode();});
  cv.addEventListener("pointerdown",function(e){
    if(!roomMap.room.available)return;
    var tile=roomMap.tileFromPointer(e,1,1);
    station={x:tile.x,y:tile.y};xInput.value=tile.x;yInput.value=tile.y;draw();
  });
  xInput.addEventListener("input",readCoordinates);yInput.addEventListener("input",readCoordinates);
  Array.prototype.forEach.call(form.querySelectorAll('input[name="stationFacing"]'),
    function(input){input.addEventListener("change",draw);});
  var reasonField=document.getElementById("scene-reason-field");
  var reasonInput=document.getElementById("scene-reason");
  var sendNote=document.getElementById("scene-send-note");
  var playNote=document.getElementById("scene-play-note");
  var summonAction=form.getAttribute("action");
  function mode(){
    var checked=form.querySelector('input[name="sceneMode"]:checked');
    return checked?checked.value:"send";
  }
  function applyMode(){
    var play=mode()==="play";
    var candidate=current();
    if(play&&candidate){
      form.setAttribute("action",summonAction.replace(/\\/summon$/,"")+"/"+
        encodeURIComponent(candidate.key)+"/possession");
    }else{
      form.setAttribute("action",summonAction);
    }
    // In play mode the spot is a non-binding note: nothing is required of the
    // map, and the coordinates are not submitted (the inputs disable).
    xInput.disabled=play;yInput.disabled=play;
    xInput.required=!play;yInput.required=!play;
    Array.prototype.forEach.call(form.querySelectorAll('input[name="stationFacing"]'),
      function(input){input.disabled=play;});
    if(reasonField){reasonField.hidden=!play;}
    if(reasonInput){reasonInput.disabled=!play;reasonInput.required=play;}
    if(sendNote){sendNote.hidden=play;}
    if(playNote){playNote.hidden=!play;}
    submit.textContent=play?"Take the stage":"Send the character";
    if(play){submit.disabled=!candidate;}else{draw();}
  }
  Array.prototype.forEach.call(form.querySelectorAll('input[name="sceneMode"]'),
    function(input){input.addEventListener("change",applyMode);});
  form.addEventListener("submit",function(){submit.disabled=true;
    submit.textContent=mode()==="play"?"Taking the stage…":"Sending…";});
  window.addEventListener("resize",function(){roomMap.size(220,480);draw();});
  if(xInput.value!==""&&yInput.value!=="")readCoordinates();
  loadCandidate(true);applyMode();
})();
</script>`;
