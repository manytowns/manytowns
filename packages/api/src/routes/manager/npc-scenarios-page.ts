import { esc } from "../_layout.ts";
import {
  STUDIO_MAX_MESSAGE_LENGTH,
  STUDIO_MAX_STEPS,
  STUDIO_MAX_WAIT_SECONDS,
  STUDIO_SAY_RADII,
} from "../../../../spatial-bot/src/scenario-studio.ts";
import { ROOM_MAP_CANVAS_SCRIPT } from "./room-map-canvas.ts";
import { npcViews } from "./npc-runtime-fields.ts";
import { NPC_SCENARIO_ADMIN_BASE_PATH, type NpcScenarioSummary } from "./npc-scenarios.ts";

export interface NpcScenarioEditorDraft {
  key: string | null;
  name: string;
  roomPath: string;
  loop: boolean;
  /** The editor's working set, JSON-encoded StudioStepInput[]. */
  stepsJson: string;
}

export interface NpcScenarioEditorOptions {
  rooms: readonly { id: string; path: string }[];
  draft: NpcScenarioEditorDraft;
  error?: string;
}

export function scenarioPath(key: string, suffix = ""): string {
  return `/manager${NPC_SCENARIO_ADMIN_BASE_PATH}/${encodeURIComponent(key)}${suffix}`;
}

export function renderNpcScenariosPage(
  scenarios: readonly NpcScenarioSummary[],
  notice?: string,
): string {
  const rows = scenarios.length
    ? scenarios
        .map(
          (scenario) => `<tr>
      <td><a class="row-name" href="${esc(scenarioPath(scenario.key, "/edit"))}"><b>${esc(scenario.name)}</b></a><br>
        <code>${esc(scenario.key)}</code></td>
      <td><code>${esc(scenario.roomPath)}</code></td>
      <td>${esc(scenario.stepCount)} steps</td>
      <td>${
        scenario.enabled
          ? '<span class="status status-active">offered</span>'
          : '<span class="status status-triaged">draft</span>'
      }</td>
      <td>
        <form method="post" action="${esc(scenarioPath(scenario.key, scenario.enabled ? "/disable" : "/enable"))}" style="display:inline">
          <button class="mini-btn" type="submit">${scenario.enabled ? "Withdraw" : "Offer to the cast"}</button>
        </form>
        <details><summary class="mini-link">Delete</summary>
          <form method="post" action="${esc(scenarioPath(scenario.key, "/delete"))}" class="fields">
            <p class="dim">Withdrawing keeps the scenario and stops new launches; deleting removes
              it for good. Refused while any cast member is bound to it.</p>
            <label class="field"><span class="flabel">Type <code>${esc(scenario.key)}</code></span>
              <input name="confirm" autocomplete="off" required></label>
            <button class="mini-btn mini-btn-danger" type="submit">Delete scenario</button>
          </form>
        </details>
      </td>
    </tr>`,
        )
        .join("")
    : '<tr><td colspan="5" class="dim">No authored scenarios yet. Shipped behaviors still work; authored ones join them here.</td></tr>';
  return `${npcViews("scenarios")}
  ${notice ? `<p class="ok-note">${esc(notice)}</p>` : ""}
  <div class="section-head"><h2>Shared routines</h2>
    <p>To make one character and say what they do, <a href="/manager/npc-builder">add an NPC</a>:
      it is quicker. This page is for a routine several characters share, also called a scenario. What a cast member does while standing: walk, speak, wait, watch for company. A scenario
      belongs to one room — its steps are places in that room. Drafts are private until offered.</p></div>
  <p><a class="mini-btn mini-btn-primary" href="/manager${NPC_SCENARIO_ADMIN_BASE_PATH}/new">Author a scenario</a></p>
  <div class="table-wrap"><table>
    <thead><tr><th scope="col">Scenario</th><th scope="col">Room</th>
      <th scope="col">Steps</th><th scope="col">State</th><th scope="col"></th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

const EDITOR_STYLE = `<style>
.scn-grid{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:1rem;align-items:start}
@media(max-width:880px){.scn-grid{grid-template-columns:1fr}}
.scn-map-wrap{border:1px solid var(--line,#33291f);border-radius:5px;position:relative;overflow:hidden;background:#111}
.scn-map-wrap canvas{display:block;width:100%;height:340px;cursor:crosshair}
.scn-steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:.4rem}
.scn-steps li{border:1px solid var(--line2,#806a50);border-radius:4px;padding:.45rem .6rem;
  display:flex;gap:.6rem;align-items:baseline}
.scn-steps li b{min-width:5.5rem;display:inline-block}
.scn-steps li .grow{flex:1;min-width:0;overflow-wrap:anywhere}
.scn-add{display:flex;gap:.4rem;flex-wrap:wrap}
</style>`;

/**
 * The editor is JS-dependent like the scene page: steps live in a hidden
 * JSON field the page maintains, walk steps come from map clicks, and the
 * server re-validates everything through the studio builder on save — the
 * page is convenience, the builder is law.
 */
export function renderNpcScenarioEditorPage(options: NpcScenarioEditorOptions): string {
  const { draft } = options;
  const editing = draft.key !== null;
  const action = editing ? scenarioPath(draft.key!) : `/manager${NPC_SCENARIO_ADMIN_BASE_PATH}`;
  const roomOptions = options.rooms
    .map(
      (room) =>
        `<option value="${esc(`/~/${room.path}`)}"${`/~/${room.path}` === draft.roomPath ? " selected" : ""}>${esc(`/~/${room.path}`)}</option>`,
    )
    .join("");
  const roomJson = JSON.stringify(options.rooms).replaceAll("<", "\\u003c");
  return `<p class="dim"><a href="/manager${NPC_SCENARIO_ADMIN_BASE_PATH}">← Shared routines</a></p>
  <div class="section-head"><h2>${editing ? `Edit ${esc(draft.name)}` : "Author a scenario"}</h2>
    <p>Steps run in order${draft.loop ? ", then repeat" : ""}. Click the map to add a
      Walk step where you clicked. Saving validates every step with the same rules the
      character follows when it plays them.</p></div>
  ${options.error ? `<p class="err-note" role="alert">${esc(options.error)}</p>` : ""}
  ${EDITOR_STYLE}
  <form method="post" action="${esc(action)}" id="scn-form" class="scn-grid">
    <div>
      <div class="scn-map-wrap"><canvas id="scn-map" aria-label="Room map for scenario waypoints"></canvas></div>
      <p class="dim" id="scn-map-status" role="status">Click a tile to append a Walk step.</p>
      <p class="dim">A passer-by wait fires when somebody NEW walks into its zone. Whoever is
        already standing there when the wait begins does not count, so a character greets people
        arriving rather than repeating itself at whoever has not moved.</p>
      <p class="dim">Looking after the lamps lights every lamp in the room at dusk and puts it out
        at dawn, by the town's clock. The character waits where its last Walk step ends. It never
        finishes, so make it the last step.</p>
      <ol class="scn-steps" id="scn-steps" aria-label="Scenario steps"></ol>
      <div class="scn-add">
        <button type="button" class="mini-btn" id="scn-add-say">+ Say a line</button>
        <button type="button" class="mini-btn" id="scn-add-wait">+ Wait</button>
        <button type="button" class="mini-btn" id="scn-add-watch">+ Wait for someone nearby</button>
        <button type="button" class="mini-btn" id="scn-add-zone">+ Wait for a passer-by</button>
        <button type="button" class="mini-btn" id="scn-add-lamps">+ Look after the lamps</button>
      </div>
    </div>
    <div class="fields">
      <label class="field"><span class="flabel">Name</span>
        <input name="name" value="${esc(draft.name)}" maxlength="80" required>
        <span class="dim">${editing ? "Renames the scenario; its key and every cast binding stay." : "Also becomes the speaker name on its lines."}</span></label>
      <label class="field"><span class="flabel">Room</span>
        <select name="roomPath" required${editing ? " disabled" : ""}>${roomOptions}</select>
        ${editing ? `<input type="hidden" name="roomPath" value="${esc(draft.roomPath)}">` : ""}
        <span class="dim">${
          editing
            ? "A scenario's steps are places in one room; author a new scenario for another room."
            : "The room whose map the steps walk."
        }</span></label>
      <label class="dim"><input type="checkbox" name="loop" value="1"${draft.loop ? " checked" : ""}>
        repeat from the top when the last step finishes</label>
      <input type="hidden" name="stepsJson" id="scn-steps-json" value="${esc(draft.stepsJson)}">
      <p class="dim">Up to ${STUDIO_MAX_STEPS} steps; lines up to ${STUDIO_MAX_MESSAGE_LENGTH}
        characters; waits up to ${STUDIO_MAX_WAIT_SECONDS / 60} minutes.</p>
      <div class="actions"><button class="btn-primary" type="submit">${editing ? "Save scenario" : "Create draft"}</button></div>
    </div>
  </form>
  <script type="application/json" id="scn-rooms">${roomJson}</script>
  ${ROOM_MAP_CANVAS_SCRIPT}
  ${EDITOR_SCRIPT}`;
}

const EDITOR_SCRIPT = `<script>
(function(){
  "use strict";
  var form=document.getElementById("scn-form");
  if(!form||!window.ManytownsRoomMap)return;
  var rooms=JSON.parse(document.getElementById("scn-rooms").textContent||"[]");
  var stepsField=document.getElementById("scn-steps-json");
  var list=document.getElementById("scn-steps");
  var status=document.getElementById("scn-map-status");
  var cv=document.getElementById("scn-map");
  var roomSelect=form.querySelector('select[name="roomPath"]');
  var steps=[];
  var zoneArmed=false,zoneCorner=null;
  var RADII=${JSON.stringify(Object.keys(STUDIO_SAY_RADII))};
  try{steps=JSON.parse(stepsField.value||"[]");}catch(e){steps=[];}
  var roomMap=window.ManytownsRoomMap.create({canvas:cv,label:null,labelPrefix:"",
    roomId:"",roomPath:"",onBackdrop:function(){draw();}});

  function sync(){stepsField.value=JSON.stringify(steps);render();draw();}
  function describe(step,i){
    if(step.type==="walk")return "walk to ("+step.x+", "+step.y+")";
    if(step.type==="say")return "say “"+step.message+"” ("+step.radius+")";
    if(step.type==="wait")return "wait "+step.seconds+"s";
    if(step.type==="wait-for-passerby")
      return "wait for a passer-by entering ("+step.x+", "+step.y+") "+step.w+"\u00d7"+step.h;
    if(step.type==="look-after-lamps")
      return "light every lamp at dusk"+(step.lighting?" “"+step.lighting+"”":"")+
        ", put them out at dawn"+(step.dousing?" “"+step.dousing+"”":"");
    return "wait for someone nearby ("+step.radius+")";
  }
  function render(){
    list.innerHTML="";
    steps.forEach(function(step,i){
      var li=document.createElement("li");
      var label=document.createElement("b");label.textContent=(i+1)+". "+step.type;
      var body=document.createElement("span");body.className="grow";
      body.textContent=describe(step,i);
      li.appendChild(label);li.appendChild(body);
      [["↑",-1],["↓",1]].forEach(function(pair){
        var b=document.createElement("button");b.type="button";b.className="mini-btn";
        b.textContent=pair[0];
        b.addEventListener("click",function(){
          var j=i+pair[1];
          if(j<0||j>=steps.length)return;
          var t=steps[i];steps[i]=steps[j];steps[j]=t;sync();
        });
        li.appendChild(b);
      });
      if(step.type==="say"||step.type==="wait-for-someone"){
        // A <select> survives the wholesale re-render this list does on every
        // map click: its change event fires after the value settles, so unlike
        // a text input it never loses a half-typed value to a rebuild.
        var pick=document.createElement("select");pick.className="mini-btn";
        pick.setAttribute("aria-label","How far this carries");
        RADII.forEach(function(name){
          var opt=document.createElement("option");
          opt.value=name;opt.textContent=name;
          if(step.radius===name)opt.selected=true;
          pick.appendChild(opt);
        });
        pick.addEventListener("change",function(){steps[i].radius=pick.value;sync();});
        li.appendChild(pick);
      }
      var del=document.createElement("button");del.type="button";
      del.className="mini-btn";del.textContent="✕";
      del.addEventListener("click",function(){steps.splice(i,1);sync();});
      li.appendChild(del);
      list.appendChild(li);
    });
  }
  function draw(){
    var f=roomMap.drawBase();
    var ctx=f.ctx,n=0;
    steps.forEach(function(step){
      if(step.type!=="wait-for-passerby")return;
      ctx.fillStyle="rgba(120,180,230,.25)";
      ctx.fillRect(f.ox+step.x*f.cell,f.oy+step.y*f.cell,step.w*f.cell,step.h*f.cell);
      ctx.strokeStyle="rgba(120,180,230,.9)";ctx.lineWidth=1;
      ctx.strokeRect(f.ox+step.x*f.cell+.5,f.oy+step.y*f.cell+.5,
        step.w*f.cell-1,step.h*f.cell-1);
    });
    if(zoneCorner){
      ctx.strokeStyle="rgba(120,180,230,.9)";ctx.lineWidth=1;
      ctx.strokeRect(f.ox+zoneCorner.x*f.cell+.5,f.oy+zoneCorner.y*f.cell+.5,f.cell-1,f.cell-1);
    }
    steps.forEach(function(step){
      if(step.type!=="walk")return;
      n+=1;
      ctx.fillStyle="rgba(230,173,85,.7)";
      ctx.fillRect(f.ox+step.x*f.cell,f.oy+step.y*f.cell,f.cell,f.cell);
      ctx.fillStyle="#1a1208";ctx.font=Math.max(9,f.cell*.6)+"px sans-serif";
      ctx.textAlign="center";ctx.textBaseline="middle";
      ctx.fillText(String(n),f.ox+(step.x+.5)*f.cell,f.oy+(step.y+.5)*f.cell);
    });
  }
  function loadRoom(){
    var value=roomSelect?roomSelect.value:stepsField.form.querySelector('input[name="roomPath"]').value;
    var path=value.replace(/^\\/~\\//,"");
    var room=null;
    for(var i=0;i<rooms.length;i++)if(rooms[i].path===path)room=rooms[i];
    if(!room){draw();return;}
    roomMap.setRoom(room.id,room.path);
    roomMap.size(220,460);draw();
    roomMap.load(function(){roomMap.size(220,460);draw();});
  }
  cv.addEventListener("pointerdown",function(e){
    if(!roomMap.room.available)return;
    var tile=roomMap.tileFromPointer(e,1,1);
    // Arming a zone takes over the next two clicks so the same canvas can
    // author both a point and a rectangle without a mode the user can forget
    // they are in: it disarms itself on the second click, every time.
    if(zoneArmed){
      if(!zoneCorner){
        zoneCorner=tile;draw();
        status.textContent="Now click the opposite corner of the zone.";
        return;
      }
      var x=Math.min(zoneCorner.x,tile.x),y=Math.min(zoneCorner.y,tile.y);
      var w=Math.abs(tile.x-zoneCorner.x)+1,h=Math.abs(tile.y-zoneCorner.y)+1;
      zoneArmed=false;zoneCorner=null;
      steps.push({type:"wait-for-passerby",x:x,y:y,w:w,h:h});sync();
      status.textContent="Passer-by zone at ("+x+", "+y+"), "+w+"\u00d7"+h+" tiles.";
      return;
    }
    steps.push({type:"walk",x:tile.x,y:tile.y});sync();
    status.textContent="Walk step "+steps.length+" at ("+tile.x+", "+tile.y+").";
  });
  document.getElementById("scn-add-zone").addEventListener("click",function(){
    zoneArmed=true;zoneCorner=null;draw();
    status.textContent="Click one corner of the zone, then the opposite corner.";
  });
  document.getElementById("scn-add-say").addEventListener("click",function(){
    var line=window.prompt("The line to speak:");
    if(!line)return;
    steps.push({type:"say",message:line,radius:"normal"});sync();
  });
  document.getElementById("scn-add-wait").addEventListener("click",function(){
    var seconds=Number(window.prompt("Wait how many seconds?","90"));
    if(!Number.isInteger(seconds)||seconds<1)return;
    steps.push({type:"wait",seconds:seconds});sync();
  });
  document.getElementById("scn-add-watch").addEventListener("click",function(){
    steps.push({type:"wait-for-someone",radius:"normal"});sync();
  });
  document.getElementById("scn-add-lamps").addEventListener("click",function(){
    var lighting=window.prompt("The line to speak at dusk, or leave empty:");
    if(lighting===null)return;
    var dousing=window.prompt("The line to speak at dawn, or leave empty:");
    if(dousing===null)return;
    steps.push({type:"look-after-lamps",lighting:lighting,dousing:dousing});sync();
  });
  if(roomSelect)roomSelect.addEventListener("change",loadRoom);
  window.addEventListener("resize",function(){roomMap.size(220,460);draw();});
  sync();loadRoom();
})();
</script>`;
