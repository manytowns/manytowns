import { esc } from "../_layout.ts";
import {
  MANSARD_FAMILIES,
  FLAT_ROOF_FAMILIES,
  ROOF_FAMILIES,
  ROOF_RECIPES,
  STOREFRONT_FAMILIES,
  WALL_VICTORIAN,
} from "@manytowns/wa-maps/packs/building-bands.ts";
import type { BuildingRecord } from "@manytowns/wa-maps/packs/building-bands.ts";
import {
  TIMBER_RECIPES,
  TIMBER_ROOF_FAMILIES,
  TIMBER_WALL_FAMILIES,
  timberRecipe,
} from "@manytowns/wa-maps/packs/timber-buildings.ts";
import {
  MATERIAL_SWATCH_ATLAS,
  MATERIAL_SWATCH_ATLAS_SIZE,
} from "./material-swatches.generated.ts";
import {
  buildingDoorPrefabs,
  buildingSignPrefabs,
  buildingWindowPrefabs,
} from "@manytowns/wa-maps/packs/prop-prefabs.ts";
import { studioConfigPayload } from "./buildings-studio-data.ts";
import {
  BUILDINGS_CAPABLE_PATHS,
  validateForWorld,
  type BuildingRoom,
  type StoredBuilding,
} from "./buildings.ts";
import { ROOM_MAP_CANVAS_SCRIPT } from "./room-map-canvas.ts";

/**
 * Buildings manager — the Option B "preview-first studio" (owner-approved
 * flagship of the manager UX audit). A live elevation canvas and a placement
 * map over the room's REAL layout replace the blind coordinate form: staff
 * see the building and where it lands before placing it. The submitted
 * contract is unchanged — the studio syncs hidden inputs into the same
 * POST /manager/buildings/add the old form used, and the audit table +
 * guarded delete remain below as the governance surface.
 *
 * Floors read Ground / First / Second bottom-up; the storefront is the
 * ground floor's Shopfront|Wall choice — a UI reframe over the existing
 * floors[]+storefront record (Wall ground → floors=[ground,…uppers];
 * Shopfront ground → storefront=family, floors=[…uppers], which the grammar
 * requires to be non-empty). A validation error re-opens the studio exactly
 * as submitted (audit P10) via the restore payload.
 */

function errNote(error: string | undefined): string {
  return error ? `<p class="err-note" role="alert">${esc(error)}</p>` : "";
}

function roomSelector(rooms: readonly BuildingRoom[], selectedId: string): string {
  // Rooms no compiler pass consumes are visible (legacy rows may need
  // removal) but labeled — and the /add route refuses saves into them.
  const options = rooms
    .map(
      (room) =>
        `<option value="${esc(room.id)}"${room.id === selectedId ? " selected" : ""}>${esc(room.path)}${BUILDINGS_CAPABLE_PATHS.has(room.path) ? "" : " — no build pass"}</option>`,
    )
    .join("");
  return `<form method="get" action="/manager/buildings" class="toolbar">
    <label class="field"><span class="flabel">Room</span><select name="room">${options}</select></label>
    <div class="actions"><button class="mini-btn" type="submit">View room</button></div>
  </form>`;
}

function buildingRow(
  building: StoredBuilding,
  roomId: string,
  enabled: ReadonlySet<string>,
): string {
  const roofFamilies = {
    banded: ROOF_FAMILIES,
    mansard: MANSARD_FAMILIES,
    timber: TIMBER_ROOF_FAMILIES,
    // Only maps drawn in the map maker have these.
    block: FLAT_ROOF_FAMILIES,
  }[building.kind];
  const roof = roofFamilies.find((f) => f.id === building.roofFamily)?.name;
  const shape = building.kind === "timber" ? timberRecipe(building.roofRecipe)?.name : undefined;
  const floors = building.floors.map((f) => f.family.replace("brick-", "")).join(" / ");
  // A stored record whose family was later disabled is silently skipped at
  // build time (build-buildings WARN) — badge it so the table stops lying.
  const invalid = validateForWorld(building, enabled);
  const validity = invalid
    ? `<span class="status status-warn" title="The release build will SKIP this record: ${esc(invalid)}">will skip</span>`
    : `<span class="status status-active" title="Validates against the current family toggles">will build</span>`;
  return `<tr>
    <td><code>${esc(building.kind)}</code>${shape ? `<br>${esc(shape)}` : ""}</td>
    <td>(${building.x},${building.y}) ${building.width}×${building.depth}</td>
    <td>${esc(roof ?? building.roofFamily)}</td>
    <td>${building.floors.length} (${esc(floors)})</td>
    <td>${building.storefront ? esc(building.storefront.replace("storefront-", "")) : "—"}</td>
    <td>${validity}</td>
    <td>${esc(building.createdBy ?? "—")}<br><span class="dim">${esc(
      new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(
        building.createdAt,
      ),
    )}</span></td>
    <td><div class="actions"><a class="mini-btn" href="/manager/buildings?room=${encodeURIComponent(roomId)}&edit=${encodeURIComponent(building.id)}" aria-label="Edit building ${esc(building.id)} in the studio">edit</a><form method="post" action="/manager/buildings/${esc(building.id)}/delete" data-confirm="Remove this building placement? A redeploy will not restore it."><input type="hidden" name="roomId" value="${esc(roomId)}"><button class="mini-btn mini-btn-danger" type="submit" aria-label="Remove building ${esc(building.id)}">remove</button></form></div></td>
  </tr>`;
}

function optionList(
  items: readonly { id: string; name: string }[],
  enabled: ReadonlySet<string>,
  namespace: string,
): string {
  return items
    .filter((item) => enabled.has(`${namespace}:${item.id}`))
    .map((item) => `<option value="${esc(item.id)}">${esc(item.name)}</option>`)
    .join("");
}

/** No-JS fallback: the pre-studio form, kept inside <noscript>. */
function legacyAddForm(roomId: string, enabled: ReadonlySet<string>): string {
  const roofRecipes = ROOF_RECIPES.filter((r) => !r.experimental && !r.flat)
    .map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`)
    .join("");
  const bandedRoofs = optionList(ROOF_FAMILIES, enabled, "roof");
  const mansardRoofs = optionList(MANSARD_FAMILIES, enabled, "roof");
  const walls = optionList(WALL_VICTORIAN.families, enabled, "wall");
  const stores = optionList(STOREFRONT_FAMILIES, enabled, "storefront");
  const doors = buildingDoorPrefabs()
    .map((d) => `<option value="${esc(d.name)}">${esc(d.name)}</option>`)
    .join("");
  const signs = buildingSignPrefabs()
    .map((s) => `<option value="${esc(s.name)}">${esc(s.name)}</option>`)
    .join("");
  const windows = buildingWindowPrefabs()
    .map((w) => `<option value="${esc(w.name)}">${esc(w.name)}</option>`)
    .join("");
  const doorAndWindows = `
    <label class="field"><span class="flabel">Door (optional)</span><select name="doorPrefab"><option value="">(none)</option>${doors}</select></label>
    <label class="field"><span class="flabel">Door column</span><input type="number" name="doorCol" value="0" min="0"></label>
    <label class="field"><span class="flabel">Windows (optional)</span><select name="windowPrefab"><option value="">(none)</option>${windows}</select></label>`;
  const timberRoofs = optionList(TIMBER_ROOF_FAMILIES, enabled, "roof");
  const timberWalls = optionList(TIMBER_WALL_FAMILIES, enabled, "wall");
  const cabinForm =
    timberRoofs && timberWalls
      ? `<h3>Add a cabin (no-script form)</h3>
  <form method="post" action="/manager/buildings/add" class="detail-grid">
    <input type="hidden" name="roomId" value="${esc(roomId)}">
    <input type="hidden" name="kind" value="timber">
    <label class="field"><span class="flabel">Shape</span><select name="roofRecipe">${Object.values(
      TIMBER_RECIPES,
    )
      .map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`)
      .join("")}</select></label>
    <label class="field"><span class="flabel">Roof</span><select name="roofFamily">${timberRoofs}</select></label>
    <label class="field"><span class="flabel">Walls</span><select name="floors">${timberWalls}</select></label>
    <label class="field"><span class="flabel">Footprint X</span><input type="number" name="x" value="0" min="0"></label>
    <label class="field"><span class="flabel">Footprint Y</span><input type="number" name="y" value="0" min="0"></label>
    <label class="field"><span class="flabel">Width</span><input type="number" name="width" value="6" min="1"></label>
    <label class="field"><span class="flabel">Depth</span><input type="number" name="depth" value="1" min="1"></label>${doorAndWindows}
    <div class="actions"><button class="mini-btn" type="submit">Place cabin</button></div>
  </form>`
      : "";
  return `<h3>Add a building (no-script form)</h3>
  <form method="post" action="/manager/buildings/add" class="detail-grid">
    <input type="hidden" name="roomId" value="${esc(roomId)}">
    <label class="field"><span class="flabel">Kind</span><select name="kind"><option value="banded">Banded</option><option value="mansard">Mansard</option></select></label>
    <label class="field"><span class="flabel">Roof recipe (banded)</span><select name="roofRecipe">${roofRecipes}</select></label>
    <label class="field"><span class="flabel">Roof — banded family</span><select name="roofFamily">${bandedRoofs || `<option value="">(none enabled)</option>`}</select></label>
    <label class="field"><span class="flabel">Roof — mansard family (if mansard)</span><select name="roofFamilyMansard">${mansardRoofs || `<option value="">(none enabled)</option>`}</select></label>
    <label class="field"><span class="flabel">Footprint X</span><input type="number" name="x" value="0" min="0"></label>
    <label class="field"><span class="flabel">Footprint Y</span><input type="number" name="y" value="0" min="0"></label>
    <label class="field"><span class="flabel">Width</span><input type="number" name="width" value="5" min="1"></label>
    <label class="field"><span class="flabel">Depth</span><input type="number" name="depth" value="2" min="1"></label>
    <label class="field"><span class="flabel">Floor 1 (bottom)</span><select name="floors">${walls}</select></label>
    <label class="field"><span class="flabel">Floor 2 (optional)</span><select name="floors"><option value="">(none)</option>${walls}</select></label>
    <label class="field"><span class="flabel">Storefront (optional)</span><select name="storefront"><option value="">(none)</option>${stores}</select></label>${doorAndWindows}
    <label class="field"><span class="flabel">Sign over the door (optional)</span><select name="doorSign"><option value="">(none)</option>${signs}</select></label>
    <div class="actions"><button class="mini-btn" type="submit">Place building</button></div>
  </form>${cabinForm}`;
}

const STUDIO_STYLE = `<style>
.studio{display:grid;grid-template-columns:minmax(0,1fr) 302px;gap:1rem;align-items:start;margin:.8rem 0 1.2rem}
@media(max-width:860px){.studio{grid-template-columns:1fr}}
.studio-stage{display:flex;flex-direction:column;gap:.6rem;min-width:0}
.studio-rail{display:flex;flex-direction:column;gap:.85rem}
.studio-fieldset{border:1px solid var(--line,#33291f);border-radius:5px;padding:.75rem .85rem}
.studio-fieldset>.studio-leg{font-size:.62rem;letter-spacing:.1em;text-transform:uppercase;opacity:.85;margin-bottom:.55rem}
.studio-stack{display:flex;flex-direction:column;gap:.7rem}
.studio-row{display:flex;gap:.7rem;flex-wrap:wrap}
.studio-canvas-wrap{border:1px solid var(--line,#33291f);border-radius:5px;position:relative;overflow:hidden;background:#111}
.studio-canvas-wrap canvas{display:block;width:100%}
#studio-elev{height:230px}
.studio-maptag{position:absolute;top:.4rem;left:.5rem;font-size:.56rem;letter-spacing:.1em;text-transform:uppercase;opacity:.8;background:rgba(0,0,0,.55);padding:.1rem .45rem;border-radius:3px;z-index:2}
.studio-maphint{position:absolute;bottom:.4rem;right:.5rem;font-size:.56rem;opacity:.7;background:rgba(0,0,0,.55);padding:.1rem .45rem;border-radius:3px;z-index:2}
.studio-readout{font-size:.72rem;display:flex;gap:.9rem;flex-wrap:wrap;opacity:.9}
.studio-readout b{font-weight:700}
.studio-bounds-ok{color:var(--ok,#7da46a)}
.studio-bounds-bad{color:var(--danger-ink,#e08a72)}
.studio-seg{display:inline-flex;border:1px solid var(--line2,#806a50);border-radius:4px;overflow:hidden;flex-wrap:wrap}
.studio-seg button{background:transparent;border:0;border-right:1px solid var(--line2,#806a50);padding:.35rem .7rem;font:inherit;font-size:.74rem;cursor:pointer;color:inherit}
.studio-seg button:last-child{border-right:0}
.studio-seg button[aria-pressed=true]{background:var(--accent,#d99a3d);color:#1a1208;font-weight:700}
.studio-swatches{display:flex;flex-wrap:wrap;gap:.32rem;max-height:138px;overflow-y:auto}
.studio-sw{width:26px;height:26px;border-radius:4px;border:2px solid transparent;cursor:pointer;padding:0;background-color:#333;background-image:var(--swatch-atlas);background-repeat:no-repeat;image-rendering:pixelated}
.studio-sw[aria-pressed=true]{border-color:var(--accent,#d99a3d)}
.studio-stepper{display:inline-flex;align-items:center;border:1px solid var(--line2,#806a50);border-radius:4px;overflow:hidden}
.studio-stepper button{background:transparent;border:0;color:inherit;width:24px;height:28px;cursor:pointer;font-size:1rem}
.studio-stepper input{border:0;border-left:1px solid var(--line2,#806a50);border-right:1px solid var(--line2,#806a50);width:44px;text-align:center;background:transparent;color:inherit;font:inherit;appearance:textfield}
.studio-ctl{display:flex;flex-direction:column;gap:.3rem}
.studio-floorrow{display:flex;align-items:center;gap:.5rem;justify-content:space-between}
.studio-floorrow .studio-fn{font-size:.66rem;letter-spacing:.06em;text-transform:uppercase;opacity:.8;min-width:3.4rem}
.studio-x{background:transparent;border:1px solid var(--line2,#806a50);border-radius:3px;width:22px;height:22px;cursor:pointer;font-size:.8rem;line-height:1;color:inherit}
.studio-addfloor{background:transparent;border:1px dashed var(--line2,#806a50);border-radius:4px;padding:.3rem .6rem;font:inherit;font-size:.72rem;cursor:pointer;width:100%;color:inherit}
.studio-addfloor[disabled]{opacity:.4;cursor:not-allowed}
.studio-select{font:inherit;font-size:.78rem;max-width:100%}
.studio-legend{display:flex;gap:.8rem;flex-wrap:wrap;font-size:.68rem;opacity:.85}
.studio-legend i{width:10px;height:10px;border-radius:2px;display:inline-block;margin-right:.3rem;vertical-align:-1px}
</style>`;

export interface BuildingsPageOptions {
  error?: string;
  saved?: boolean;
  removed?: boolean;
  /** Rejected submission to reopen the studio with (audit P10). */
  restore?: BuildingRecord;
  /** Edit mode: the stored building being replaced; the form posts to its
   * update route and the studio hydrates from the record. */
  editing?: { id: string; record: BuildingRecord };
}

const MAKER_NOTE = `<p class="notes">To put up a building, open its map on <a href="/manager/maps">Maps</a> and pick Buildings there. This page works only for rooms that a game builds from its own files.</p>`;

export function renderBuildingsPage(
  rooms: readonly BuildingRoom[],
  selected: BuildingRoom | undefined,
  buildings: readonly StoredBuilding[],
  enabled: ReadonlySet<string>,
  options: BuildingsPageOptions = {},
): string {
  if (!rooms.length) {
    return `${MAKER_NOTE}${errNote(options.error)}<div class="section-head"><h2>Placement overview</h2></div>
    <p class="notes">No rooms are registered yet — seed the room registry first.</p>`;
  }
  const notice = options.saved
    ? `<p class="ok-note">Building placed.</p>`
    : options.removed
      ? `<p class="ok-note">Building removed.</p>`
      : "";
  const list = buildings.length
    ? `<div class="table-wrap"><table>
      <thead><tr><th>Kind</th><th>Footprint</th><th>Roof</th><th>Floors</th><th>Storefront</th><th>Build</th><th>Placed by</th><th>Actions</th></tr></thead>
      <tbody>${buildings.map((b) => buildingRow(b, selected?.id ?? "", enabled)).join("\n")}</tbody>
    </table></div>`
    : `<p class="dim">No buildings placed in this room yet.</p>`;
  const studio = selected
    ? renderStudio(
        selected,
        buildings,
        enabled,
        options.editing?.record ?? options.restore,
        options.editing?.id,
      )
    : "";
  return `${MAKER_NOTE}${errNote(options.error)}${notice}
  <div class="section-head"><h2>Building studio</h2><p>Preview the structure and drop it on the room map — the placement only becomes world geometry on the next map deploy. The in-game constructor is the primary path; this surface previews, places, reviews, and removes.</p></div>
  ${roomSelector(rooms, selected?.id ?? "")}
  ${studio}
  <div class="section-head"><h2>Placed in this room</h2></div>
  ${selected ? `<p class="dim"><b>${buildings.length}</b> building${buildings.length === 1 ? "" : "s"} in <code>${esc(selected.path)}</code>.</p>${list}` : ""}`;
}

function renderStudio(
  selected: BuildingRoom,
  buildings: readonly StoredBuilding[],
  enabled: ReadonlySet<string>,
  restore?: BuildingRecord,
  editingId?: string,
): string {
  const payload = studioConfigPayload(
    selected.id,
    selected.path,
    // In edit mode the building being moved must not collide with itself —
    // mirror of the update route's exclude-self overlap check.
    editingId ? buildings.filter((b) => b.id !== editingId) : buildings,
    enabled,
    restore ? (restore as unknown as Record<string, unknown>) : undefined,
  );
  const { wall, timberRoof, timberWall } = payload.families;
  if (!wall.length && !(timberRoof.length && timberWall.length)) {
    return `<p class="notes">No wall families are enabled for this room's world — enable some in <a href="/manager/materials">Materials</a> first.</p>`;
  }
  const configJson = JSON.stringify(payload).replaceAll("</", "<\\/");
  const atlas = JSON.stringify({
    size: MATERIAL_SWATCH_ATLAS_SIZE,
  }).replaceAll("</", "<\\/");
  return `${STUDIO_STYLE}
  <style>.studio-sw{--swatch-atlas:url("${MATERIAL_SWATCH_ATLAS}")}</style>
  <div class="studio" id="studio" data-atlas='${atlas}'>
    <div class="studio-stage">
      <div class="studio-canvas-wrap"><span class="studio-maptag">Structure · elevation</span><canvas id="studio-elev" aria-label="Building elevation preview"></canvas></div>
      <div class="studio-readout" id="studio-readout" role="status"></div>
      <div class="studio-canvas-wrap"><span class="studio-maptag" id="studio-maplabel">Placement</span><span class="studio-maphint">click / drag to place</span><canvas id="studio-map" aria-label="Room placement map"></canvas></div>
      <div class="studio-legend" id="studio-legend"></div>
    </div>
    <div class="studio-rail" id="studio-rail"></div>
  </div>
  ${editingId ? `<p class="ok-note">Editing a placed building — saving replaces it in place (same validation as a new placement).</p>` : ""}
  <form method="post" action="${editingId ? `/manager/buildings/${esc(editingId)}/update` : "/manager/buildings/add"}" id="studio-form" hidden>
    <input type="hidden" name="roomId" value="${esc(selected.id)}">
    <input type="hidden" name="editingId" value="${esc(editingId ?? "")}">
    <input type="hidden" name="kind" value="banded">
    <input type="hidden" name="roofRecipe" value="">
    <input type="hidden" name="roofFamily" value="">
    <input type="hidden" name="roofFamilyMansard" value="">
    <input type="hidden" name="x" value="0">
    <input type="hidden" name="y" value="0">
    <input type="hidden" name="width" value="5">
    <input type="hidden" name="depth" value="2">
    <span id="studio-floor-inputs"></span>
    <input type="hidden" name="storefront" value="">
    <input type="hidden" name="doorPrefab" value="">
    <input type="hidden" name="doorCol" value="">
    <input type="hidden" name="doorSign" value="">
    <input type="hidden" name="windowPrefab" value="">
  </form>
  <noscript>${legacyAddForm(selected.id, enabled)}</noscript>
  <script type="application/json" id="studio-config">${configJson}</script>
  ${ROOM_MAP_CANVAS_SCRIPT}
  ${STUDIO_SCRIPT}`;
}

/**
 * The studio's client behavior, ported from the owner-approved Option B
 * mockup: seg/swatch/stepper controls, the vector elevation render, and the
 * placement map with a ghosted top-down roof. Adapted to real data — family
 * colors are sampled from the swatch atlas (so they track the real band
 * tiles), the map backdrop is the room's real layout when
 * room-map.json can provide it, and constraints come from the band grammar.
 * Whether the building may stand there, and a cabin's outline, are asked of
 * the server (POST /manager/buildings/check): the rules live in one place.
 */
const STUDIO_SCRIPT = `<script>
(function(){
  "use strict";
  var cfgEl=document.getElementById("studio-config");
  var root=document.getElementById("studio");
  if(!cfgEl||!root)return;
  var CONFIG=JSON.parse(cfgEl.textContent||"{}");
  var FAM=CONFIG.families,CON=CONFIG.constraints;
  var FLOOR_LABELS=["Ground","First","Second","Third","Fourth"];
  var elevCv=document.getElementById("studio-elev");
  var mapCv=document.getElementById("studio-map");
  var readout=document.getElementById("studio-readout");
  var legend=document.getElementById("studio-legend");
  var mapLabel=document.getElementById("studio-maplabel");
  var rail=document.getElementById("studio-rail");
  var form=document.getElementById("studio-form");
  var floorInputs=document.getElementById("studio-floor-inputs");
  var roomMap=window.ManytownsRoomMap.create({
    canvas:mapCv,label:mapLabel,labelPrefix:"Placement",
    roomId:CONFIG.roomId,roomPath:CONFIG.roomPath,onBackdrop:function(){render();}
  });
  var ROOM=roomMap.room;

  // ---- family colors sampled from the real swatch atlas ----
  var COLORS={};
  var FALLBACK={roof:"#7a5a45",wall:"#8a4535",storefront:"#8a7a5a"};
  function sampleColors(done){
    var img=new Image();
    var style=getComputedStyle(document.querySelector(".studio-sw")||root);
    var url=(style.getPropertyValue("--swatch-atlas")||"").trim();
    var m=url.match(/^url\\("?(.*?)"?\\)$/);
    if(!m){done();return;}
    img.onload=function(){
      try{
        var cv=document.createElement("canvas");cv.width=1;cv.height=1;
        var cx=cv.getContext("2d",{willReadFrequently:true});
        ["roof","mansard","wall","storefront","timberRoof","timberWall"].forEach(function(ns){
          (FAM[ns]||[]).forEach(function(f){
            if(!f.rect)return;
            cx.clearRect(0,0,1,1);
            cx.drawImage(img,f.rect.x+f.rect.w/2,f.rect.y+f.rect.h/2,1,1,0,0,1,1);
            var d=cx.getImageData(0,0,1,1).data;
            COLORS[ns+":"+f.id]="rgb("+d[0]+","+d[1]+","+d[2]+")";
          });
        });
      }catch(e){}
      done();
    };
    img.onerror=function(){done();};
    img.src=m[1];
  }
  function famColor(ns,id){return COLORS[ns+":"+id]||FALLBACK[ns==="mansard"||ns==="timberRoof"?"roof":ns==="timberWall"?"wall":ns]||"#777";}
  function shade(color,f){
    var m=color.match(/rgb\\((\\d+),(\\d+),(\\d+)\\)/);
    var r,g,b;
    if(m){r=+m[1];g=+m[2];b=+m[3];}
    else{var n=parseInt(color.slice(1),16);r=(n>>16)&255;g=(n>>8)&255;b=n&255;}
    r=Math.max(0,Math.min(255,r*f|0));g=Math.max(0,Math.min(255,g*f|0));b=Math.max(0,Math.min(255,b*f|0));
    return "rgb("+r+","+g+","+b+")";
  }

  // ---- state ----
  var wall0=(FAM.wall[0]||{}).id;
  var BRICK=FAM.wall.length>0,CABINS=FAM.timberRoof.length>0&&FAM.timberWall.length>0;
  var cfg={kind:BRICK?"banded":"timber",
    timber:{recipe:(CON.timber[0]||{}).id||"",roof:(FAM.timberRoof[0]||{}).id||"",wall:(FAM.timberWall[0]||{}).id||""},
    roofRecipe:(CON.recipes[0]||{}).id||"",
    roofFamily:((FAM.roof[0]||FAM.mansard[0]||{}).id)||"",
    mansardFamily:((FAM.mansard[0]||{}).id)||"",
    ground:{type:FAM.storefront.length?"storefront":"wall",
      family:FAM.storefront.length?FAM.storefront[0].id:wall0},
    upperFloors:[wall0],
    door:null,
    windows:null,
    x:2,y:2,w:6,d:4};
  if(CONFIG.restore)restoreFrom(CONFIG.restore);else fitWidth();
  function restoreFrom(r){
    cfg.kind=r.kind==="mansard"||r.kind==="timber"?r.kind:"banded";
    if(r.roofRecipe&&cfg.kind==="banded")cfg.roofRecipe=r.roofRecipe;
    if(cfg.kind==="timber"){cfg.timber={recipe:r.roofRecipe||cfg.timber.recipe,roof:r.roofFamily||cfg.timber.roof,
      wall:((r.floors||[])[0]||{}).family||cfg.timber.wall};}
    else if(cfg.kind==="mansard"){cfg.mansardFamily=r.roofFamily||cfg.mansardFamily;}
    else{cfg.roofFamily=r.roofFamily||cfg.roofFamily;}
    var floors=(r.floors||[]).map(function(f){return f.family;}).filter(Boolean);
    if(cfg.kind==="timber"){}
    else if(r.storefront){cfg.ground={type:"storefront",family:r.storefront};cfg.upperFloors=floors.length?floors:[wall0];}
    else if(floors.length){cfg.ground={type:"wall",family:floors[0]};cfg.upperFloors=floors.slice(1);}
    if(Number.isInteger(r.x))cfg.x=r.x;if(Number.isInteger(r.y))cfg.y=r.y;
    if(Number.isInteger(r.width))cfg.w=r.width;if(Number.isInteger(r.depth))cfg.d=r.depth;
    if(r.door&&typeof r.door.prefab==="string")cfg.door={prefab:r.door.prefab,col:r.door.col|0,sign:r.door.sign||""};
    if(r.windows&&typeof r.windows.prefab==="string")cfg.windows={prefab:r.windows.prefab};
  }
  function activeRoofFamily(){return cfg.kind==="timber"?cfg.timber.roof:cfg.kind==="mansard"?cfg.mansardFamily:cfg.roofFamily;}
  function roofNs(){return cfg.kind==="mansard"?"mansard":"roof";}
  function cabin(){for(var i=0;i<CON.timber.length;i++)if(CON.timber[i].id===cfg.timber.recipe)return CON.timber[i];return CON.timber[0]||{minWidth:4,evenWidth:true,walls:true};}
  function hasWalls(){return cfg.kind!=="timber"||cabin().walls;}
  function recipe(){for(var i=0;i<CON.recipes.length;i++)if(CON.recipes[i].id===cfg.roofRecipe)return CON.recipes[i];return CON.recipes[0]||{minWidth:4,maxWidth:null};}
  function minW(){return cfg.kind==="timber"?cabin().minWidth:cfg.kind==="mansard"?CON.mansardMinWidth:(recipe().minWidth||4);}
  function maxW(){var r=cfg.kind==="banded"?recipe().maxWidth:null;return r==null?24:r;}
  function stepW(){return cfg.kind==="timber"&&cabin().evenWidth?2:1;}
  // After a change of kind or recipe: the nearest width it can be built at.
  function fitWidth(){
    cfg.w=Math.max(minW(),Math.min(maxW(),cfg.w));
    if(cfg.w%stepW())cfg.w+=1;
  }
  function floorsForRecord(){
    if(cfg.kind==="timber")return [cfg.timber.wall];
    return cfg.ground.type==="wall"?[cfg.ground.family].concat(cfg.upperFloors):cfg.upperFloors.slice();
  }
  function doorEntry(){
    if(!cfg.door)return null;
    for(var i=0;i<CONFIG.doors.length;i++)if(CONFIG.doors[i].name===cfg.door.prefab)return CONFIG.doors[i];
    return null;
  }
  function clampDoor(){
    var entry=doorEntry();
    if(!entry){cfg.door=null;return;}
    cfg.door.col=Math.max(0,Math.min(cfg.w-entry.w,cfg.door.col|0));
  }
  // A sign needs brick to hang on and a single door to hang over.
  function canSign(){var e=doorEntry();return cfg.kind!=="timber"&&Boolean(e)&&e.w===1;}
  function windowEntry(){
    if(!cfg.windows)return null;
    for(var i=0;i<CONFIG.windows.length;i++)if(CONFIG.windows[i].name===cfg.windows.prefab)return CONFIG.windows[i];
    return null;
  }
  function windowEntryByName(name){
    for(var i=0;i<CONFIG.windows.length;i++)if(CONFIG.windows[i].name===name)return CONFIG.windows[i];
    return null;
  }
  // Mirrors of buildingWindowLayout and shopWindows (wa-maps
  // packs/building-bands.ts): the stamp derives placements from the same rules.
  // buildings-studio.test.ts holds the two together.
  function windowColumns(w,winW){
    var step=winW+1,count=Math.floor((w-1)/step),out=[],c;
    if(count<1)return out;
    var spare=w-1-count*step;
    if(spare%2!==0){
      for(c=1;c+winW<w/2;c+=step)out.push(c,w-winW-c);
      if(out.length)return out.sort(function(a,b){return a-b;});
      if(w%2===0&&w/2-winW>=1)return [w/2-winW,w/2];
    }
    for(c=0;c<count;c++)out.push(1+Math.floor(spare/2)+c*step);
    return out;
  }
  function windowColumnsByDoor(w,winW,door){
    var end=door.col+door.w,all=windowColumns(w,winW);
    function clear(c){return c+winW<door.col||c>end;}
    if(Math.abs(door.col+end-w)<=1){
      var pairs=all.filter(function(c){return clear(c)&&clear(w-winW-c);});
      if(pairs.length)return pairs;
    }
    function side(cols){return cols.some(clear)?cols.filter(clear):cols;}
    return side(all.filter(function(c){return c+winW<=door.col;}))
      .concat(side(all.filter(function(c){return c>=end;})));
  }
  function windowLayout(w,wallFloors,hasStore,winW,winH,door){
    var S=CONFIG.stamp,out=[],lift=winH>=S.rowsPerFloor?0:1;
    for(var f=0;f<wallFloors;f++){
      var base=(hasStore?S.storefrontRows:0)+f*(S.rowsPerFloor+1);
      var cols=f===0&&!hasStore&&door?windowColumnsByDoor(w,winW,door):windowColumns(w,winW);
      cols.forEach(function(col){out.push({col:col,rowsUp:base+lift,floor:f,w:winW,h:winH});});
    }
    return out;
  }
  function shopWindows(w,door){
    var runs=door?[[1,door.col],[door.col+door.w,w-1]]:[[1,w-1]],out=[];
    runs.forEach(function(r){
      var len=r[1]-r[0];if(len<1)return;
      var n=Math.max(1,Math.floor(len/3));
      function edge(i){return r[0]+Math.round(i*len/n);}
      for(var i=0;i<n;i++)out.push({col:edge(i),w:edge(i+1)-edge(i)});
    });
    return out;
  }

  // ---- canvas helpers ----
  function fitCanvas(cv){
    var ctx=cv.getContext("2d"),DPR=Math.min(2,window.devicePixelRatio||1);
    var W=cv.clientWidth||360,H=cv.clientHeight||200;
    cv.width=W*DPR;cv.height=H*DPR;ctx.setTransform(DPR,0,0,DPR,0,0);
    ctx.clearRect(0,0,W,H);return {ctx:ctx,W:W,H:H};
  }

  // ---- cabins: drawn from the outline the server works out ----
  // look: {x,y,width,shape,roof,wall,door,win}; tiles land at (ox,oy)+tile*cell.
  function drawCabin(ctx,cell,ox,oy,look,alpha){
    var sh=look.shape,roof=famColor("timberRoof",look.roof),wall=famColor("timberWall",look.wall);
    function each(cells,draw){cells.forEach(function(c){draw(ox+c[0]*cell,oy+c[1]*cell,c);});}
    ctx.save();ctx.globalAlpha=alpha;
    // Wall and roof share the slope's edge tiles: wall below, roof over it.
    each(sh.walls,function(px,py){
      ctx.fillStyle=wall;ctx.fillRect(px,py,cell+.5,cell+.5);
      ctx.fillStyle=shade(wall,.75);
      for(var i=1;i<4;i++)ctx.fillRect(px,py+cell*i/4,cell+.5,Math.max(.5,cell*.04));
    });
    each(sh.roof,function(px,py,c){
      ctx.fillStyle=shade(roof,c[0]<look.x+look.width/2?.92:.66);ctx.fillRect(px,py,cell+.5,cell+.5);
      ctx.fillStyle=shade(roof,.52);ctx.fillRect(px,py+cell*.5,cell+.5,Math.max(.5,cell*.05));
    });
    each(sh.deck,function(px,py){
      ctx.fillStyle="#6b4a2f";ctx.fillRect(px+cell*.38,py,cell*.24,cell);
      ctx.fillRect(px,py+cell*.3,cell,cell*.14);
    });
    // The wall's own bottom row, west part first: a hall's door hangs on the
    // hall, which stands behind its wing.
    var base={};
    sh.walls.forEach(function(c){base[c[0]]=Math.max(base[c[0]]==null?-1:base[c[0]],c[1]);});
    if(look.win){
      ctx.fillStyle="rgba(146,180,212,.9)";
      for(var c=1;c+look.win.w<look.width;c+=look.win.w+1){
        if(look.door&&c<look.door.col+look.door.w&&look.door.col<c+look.win.w)continue;
        var wb=base[look.x+c];if(wb==null)continue;
        ctx.fillRect(ox+(look.x+c)*cell+cell*.15,oy+(wb+1-look.win.h)*cell+cell*.15,look.win.w*cell-cell*.3,look.win.h*cell-cell*.5);
      }
    }
    if(look.door&&base[look.x+look.door.col]!=null){
      var db=base[look.x+look.door.col]+1,dx=ox+(look.x+look.door.col)*cell;
      ctx.fillStyle="rgba(16,12,8,.92)";ctx.fillRect(dx+cell*.12,oy+(db-2)*cell+cell*.1,look.door.w*cell-cell*.24,2*cell-cell*.1);
      ctx.strokeStyle="rgba(230,173,85,.9)";ctx.lineWidth=1;
      ctx.strokeRect(dx+cell*.12,oy+(db-2)*cell+cell*.1,look.door.w*cell-cell*.24,2*cell-cell*.1);
    }
    ctx.restore();
  }
  function sizeOf(name,list){for(var i=0;i<list.length;i++)if(list[i].name===name)return list[i];return null;}
  /** The cabin being drawn, once the server has sent its outline. */
  function cabinLook(){
    var a=answer&&answer.shape;if(!a||answer.kind!=="timber")return null;
    // While a drag is ahead of the server, carry the last outline along.
    var dx=cfg.x-answer.x,dy=cfg.y+cfg.d-answer.base;
    function move(cells){return cells.map(function(c){return [c[0]+dx,c[1]+dy];});}
    var de=hasWalls()?doorEntry():null;
    return {x:cfg.x,y:cfg.y,width:answer.w,shape:{walls:move(a.walls),roof:move(a.roof),deck:move(a.deck)},
      roof:cfg.timber.roof,wall:cfg.timber.wall,door:de?{col:cfg.door.col,w:de.w}:null,win:hasWalls()?windowEntry():null};
  }
  function drawCabinElevation(){
    var f=fitCanvas(elevCv),look=cabinLook();if(!look)return;
    var all=look.shape.walls.concat(look.shape.roof,look.shape.deck);
    var x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
    all.forEach(function(c){x0=Math.min(x0,c[0]);x1=Math.max(x1,c[0]+1);y0=Math.min(y0,c[1]);y1=Math.max(y1,c[1]+1);});
    var cell=Math.min((f.W-40)/(x1-x0),(f.H-40)/(y1-y0),30);
    var ox=(f.W-(x1-x0)*cell)/2-x0*cell,oy=(f.H-(y1-y0)*cell)/2-y0*cell+6;
    f.ctx.fillStyle="rgba(0,0,0,.35)";f.ctx.beginPath();
    f.ctx.ellipse(f.W/2,oy+y1*cell+4,(x1-x0)*cell*.56,7,0,0,7);f.ctx.fill();
    drawCabin(f.ctx,cell,ox,oy,look,1);
  }

  // ---- the server's verdict on the placement, and a cabin's outline ----
  var answer=null,asked="",askTimer=0;
  function ask(){
    var body=new URLSearchParams(new FormData(form)).toString();
    if(body===asked)return;
    asked=body;answerFresh=false;clearTimeout(askTimer);
    var at={kind:cfg.kind,x:cfg.x,base:cfg.y+cfg.d,w:cfg.w};
    askTimer=setTimeout(function(){
      fetch("/manager/buildings/check",{method:"POST",credentials:"same-origin",
        headers:{"content-type":"application/x-www-form-urlencoded"},body:body})
        .then(function(res){if(!res.ok)throw new Error(String(res.status));return res.json();})
        .then(function(got){
          if(body!==asked)return;
          answer={kind:at.kind,x:at.x,base:at.base,w:at.w,shape:got.shape,reason:got.reason};
          answerFresh=true;render();
        })
        // Saving runs the same check, so a lost answer only costs the preview.
        .catch(function(){if(body===asked){answer=null;answerFresh=true;asked="";showVerdict();}});
    },answer?120:0);
  }
  var answerFresh=false;

  // A hip roof whose ridge runs along the front: a side slope at each end, lit
  // on the left and shaded on the right, and the front slope between them.
  function longRidge(ctx,x,y,w,h,inset,c){
    var i=Math.min(inset,w/2);
    function face(fill,pts){
      ctx.fillStyle=fill;ctx.beginPath();
      pts.forEach(function(p,n){if(n)ctx.lineTo(p[0],p[1]);else ctx.moveTo(p[0],p[1]);});
      ctx.closePath();ctx.fill();
    }
    face(shade(c,1.15),[[x,y],[x,y-h*.8],[x+i*.7,y-h],[x+i,y-h]]);
    face(shade(c,.62),[[x+w,y],[x+w,y-h*.8],[x+w-i*.7,y-h],[x+w-i,y-h]]);
    face(c,[[x,y],[x+i,y-h],[x+w-i,y-h],[x+w,y]]);
    ctx.strokeStyle=shade(c,1.3);ctx.lineWidth=1.5;ctx.beginPath();
    ctx.moveTo(x,y);ctx.lineTo(x+i,y-h);ctx.lineTo(x+w-i,y-h);ctx.lineTo(x+w,y);ctx.stroke();
  }

  // The two roofs whose ridge shows as a bar: a steep hip leans in at both
  // ends, a side gable runs straight from wall to wall.
  function barRidge(ctx,x,y,w,h,inset,c){
    var top=y-h,mid=y-h*.6;
    ctx.fillStyle=c;ctx.fillRect(x,top,w,h);
    ctx.fillStyle=shade(c,1.18);ctx.fillRect(x,top,w,mid-top);
    if(inset){
      ctx.fillStyle=shade(c,.66);
      [[x,1],[x+w,-1]].forEach(function(e){
        ctx.beginPath();ctx.moveTo(e[0],y);ctx.lineTo(e[0],mid);ctx.lineTo(e[0]+e[1]*inset,top);
        ctx.lineTo(e[0]+e[1]*inset,mid);ctx.closePath();ctx.fill();
      });
    }
    ctx.strokeStyle=shade(c,1.35);ctx.lineWidth=1.5;ctx.beginPath();
    ctx.moveTo(x+inset,top);ctx.lineTo(x+w-inset,top);ctx.moveTo(x+inset,mid);ctx.lineTo(x+w-inset,mid);ctx.stroke();
  }
  // What stands on a brick roof: the row of dormers a recipe carries, and the
  // chimney every one has (chimneySpot, wa-maps packs/building-bands.ts).
  function roofTop(ctx,kind,recipeId,x,y,w,h,tile,c){
    var n=Math.round(w/tile),side=recipeId.indexOf("side-gable")===0;
    if(/-dormers$/.test(recipeId)){
      var count=Math.ceil((n-3)/2),first=n%2?2:1.5;
      for(var i=0;i<count;i++){
        var dx=x+(first+i*2)*tile,dy=y-h*.18,dw=tile,dh=h*.42;
        ctx.fillStyle=shade(c,.55);ctx.beginPath();ctx.moveTo(dx-tile*.2,dy-dh*.55);
        ctx.lineTo(dx+dw/2,dy-dh*1.25);ctx.lineTo(dx+dw*1.2,dy-dh*.55);ctx.closePath();ctx.fill();
        ctx.fillRect(dx,dy-dh*.6,dw,dh*.6);
        ctx.fillStyle="rgba(150,185,215,.82)";ctx.fillRect(dx+dw*.25,dy-dh*.55,dw*.5,dh*.45);
      }
    }
    var col=kind==="mansard"?n-3:recipeId==="pyramid-hip"?Math.floor(n/2):side?n-2:n-3;
    ctx.fillStyle="#8a4535";ctx.fillRect(x+col*tile+tile*.15,y-h-tile*1.1,tile*.7,tile*1.6);
    ctx.fillStyle="#6b6250";ctx.fillRect(x+col*tile+tile*.05,y-h-tile*1.3,tile*.9,tile*.3);
  }

  // ---- elevation (ported from the approved mockup) ----
  function drawStructure(){
    if(cfg.kind==="timber"){drawCabinElevation();return;}
    var f=fitCanvas(elevCv),ctx=f.ctx,W=f.W,H=f.H;
    var upper=cfg.upperFloors.slice();
    var tile=Math.max(12,Math.min(30,(W*0.6)/cfg.w)),bw=cfg.w*tile;
    var floorH=tile*1.5,groundStore=cfg.ground.type==="storefront";
    var groundH=groundStore?tile*1.3:floorH,roofH=cfg.kind==="mansard"?tile*2.1:tile*1.9;
    var totalH=roofH+upper.length*floorH+groundH;
    var x0=(W-bw)/2,yTop=Math.max(tile*1.4,(H-totalH)/2),baseY=yTop+totalH;
    ctx.fillStyle="rgba(0,0,0,.35)";ctx.beginPath();ctx.ellipse(W/2,baseY+6,bw*.62,8,0,0,7);ctx.fill();
    var y=baseY;
    // With a window style chosen, elevation marks follow the shared layout
    // rule's columns for the band's wall-floor index; otherwise the generic
    // every-column marks.
    var elevWin=windowEntry();
    var elevLay=elevWin?windowLayout(cfg.w,floorsForRecord().length,groundStore,
      elevWin.w,elevWin.h,cfg.door&&doorEntry()?{col:cfg.door.col,w:doorEntry().w}:null):null;
    function wallBand(bx,by,bw2,bh,c,floorIdx){
      ctx.fillStyle=c;ctx.fillRect(bx,by,bw2,bh);
      ctx.strokeStyle=shade(c,.82);ctx.lineWidth=1;
      for(var ry=by+4;ry<by+bh-2;ry+=5){ctx.beginPath();ctx.moveTo(bx,ry);ctx.lineTo(bx+bw2,ry);ctx.stroke();}
      ctx.strokeStyle=shade(c,1.25);
      if(elevLay){
        ctx.fillStyle="rgba(150,185,215,.82)";
        elevLay.forEach(function(wn){
          if(wn.floor!==floorIdx)return;
          var wx=bx+wn.col*tile+tile*.14,ww=wn.w*tile-tile*.28,wy=by+bh*.18,wh=bh*.56;
          ctx.fillRect(wx,wy,ww,wh);ctx.strokeRect(wx,wy,ww,wh);
        });
      } else {
        ctx.fillStyle="rgba(12,10,8,.5)";
        for(var i=0;i<cfg.w;i++){var wx2=bx+i*tile+tile*.28,wy2=by+bh*.22,ww2=tile*.44,wh2=bh*.5;ctx.fillRect(wx2,wy2,ww2,wh2);ctx.strokeRect(wx2,wy2,ww2,wh2);}
      }
      ctx.fillStyle=shade(c,1.2);ctx.fillRect(bx,by,bw2,2);
    }
    y-=groundH;
    if(groundStore){
      var sc=famColor("storefront",cfg.ground.family);
      ctx.fillStyle=sc;ctx.fillRect(x0,y,bw,groundH);
      ctx.fillStyle=shade(sc,.7);ctx.fillRect(x0,y,bw,3);
      ctx.fillStyle="rgba(10,8,6,.55)";
      var sd=cfg.door&&doorEntry()?{col:cfg.door.col,w:doorEntry().w}:null;
      if(sd)ctx.fillRect(x0+sd.col*tile+tile*.15,y+groundH*.25,sd.w*tile-tile*.3,groundH*.75);
      shopWindows(cfg.w,sd).forEach(function(sw){ctx.fillRect(x0+sw.col*tile+tile*.4,y+groundH*.28,sw.w*tile-tile*.8,groundH*.4);});
      ctx.fillStyle=shade(sc,1.3);ctx.fillRect(x0,y+groundH*.18,bw,3);
    } else wallBand(x0,y,bw,groundH,famColor("wall",cfg.ground.family),0);
    for(var u=0;u<upper.length;u++){y-=floorH;wallBand(x0,y,bw,floorH,famColor("wall",upper[u]),groundStore?u:u+1);}
    if(!groundStore&&cfg.door&&doorEntry()){
      ctx.fillStyle="rgba(10,8,6,.75)";
      ctx.fillRect(x0+cfg.door.col*tile+tile*.15,baseY-groundH*.6,doorEntry().w*tile-tile*.3,groundH*.6);
    }
    if(canSign()&&cfg.door.sign){
      var sx0=x0+cfg.door.col*tile+tile*.15,sy0=groundStore?baseY-groundH-tile*.1:baseY-groundH*.95;
      ctx.fillStyle="#2b2118";ctx.fillRect(sx0,sy0,tile*.7,tile*.55);
      ctx.strokeStyle="rgba(230,173,85,.9)";ctx.lineWidth=1;ctx.strokeRect(sx0,sy0,tile*.7,tile*.55);
    }
    var topWall=upper.length?upper[upper.length-1]:(groundStore?wall0:cfg.ground.family);
    ctx.fillStyle=shade(famColor("wall",topWall),1.35);ctx.fillRect(x0-2,y-3,bw+4,4);
    var rc=famColor(roofNs(),activeRoofFamily()),rTop=y-roofH,ridge=shade(rc,1.2),shadow=shade(rc,.72);
    ctx.lineJoin="round";
    if(cfg.kind==="mansard"){
      var inset=bw*.16,capH=roofH*.32;
      ctx.fillStyle=shadow;ctx.beginPath();ctx.moveTo(x0-3,y);ctx.lineTo(x0+inset,rTop+capH);ctx.lineTo(x0+bw-inset,rTop+capH);ctx.lineTo(x0+bw+3,y);ctx.closePath();ctx.fill();
      ctx.fillStyle=rc;ctx.fillRect(x0+inset,rTop,bw-inset*2,capH+2);
      ctx.strokeStyle=ridge;ctx.lineWidth=1.5;ctx.strokeRect(x0+inset,rTop,bw-inset*2,capH+2);
      ctx.fillStyle="rgba(12,10,8,.5)";
      for(var mi=0;mi<cfg.w;mi+=2)ctx.fillRect(x0+mi*tile+tile*.3,rTop+capH+capH*.6,tile*.4,capH*.9);
    } else if(cfg.roofRecipe==="long-ridge"){
      longRidge(ctx,x0-3,y,bw+6,roofH,3*tile,rc);
    } else if(/^(steep-hip|side-gable)/.test(cfg.roofRecipe)){
      barRidge(ctx,x0-3,y,bw+6,roofH,cfg.roofRecipe.indexOf("steep")===0?tile:0,rc);
    } else {
      ctx.fillStyle=rc;ctx.beginPath();ctx.moveTo(x0-3,y);ctx.lineTo(W/2,rTop);ctx.lineTo(x0+bw+3,y);ctx.closePath();ctx.fill();
      ctx.fillStyle=shadow;ctx.beginPath();ctx.moveTo(W/2,rTop);ctx.lineTo(x0+bw+3,y);ctx.lineTo(W/2,y);ctx.closePath();ctx.fill();
      ctx.strokeStyle=ridge;ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(W/2,rTop);ctx.lineTo(x0-3,y);ctx.moveTo(W/2,rTop);ctx.lineTo(x0+bw+3,y);ctx.stroke();
    }
    roofTop(ctx,cfg.kind,cfg.kind==="mansard"?"":cfg.roofRecipe,x0,y,bw,roofH,tile,rc);
    ctx.strokeStyle=shade(rc,.6);ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(x0-4,y);ctx.lineTo(x0+bw+4,y);ctx.stroke();
  }

  // ---- placement map ----
  // Frontage mini: the building drawn the way the compiler stamps it — base
  // row at the footprint's SOUTH edge (yBase = y + depth - 1), rising
  // northward, band heights from the grammar's real row counts — so the ghost
  // is scale-true to what the next map deploy builds.
  function stampRows(look){
    var S=CONFIG.stamp;
    var store=look.storefront?S.storefrontRows:0;
    var floors=look.floors.length;
    var wallRows=store+floors*S.rowsPerFloor+(floors-1)+1;
    var roofRows;
    if(look.kind==="mansard"){roofRows=S.mansardRoofRows;}
    else{var rr=S.roofRows[look.roofRecipe]||{rows:3,finial:false};
      roofRows=rr.rows+(rr.finial&&look.w%2===1?1:0);}
    return {wallRows:wallRows,roofRows:roofRows,total:wallRows+roofRows};
  }
  function drawFrontage(ctx,cell,ox,oy,look,alpha){
    var rows=stampRows(look);
    var w=look.w,bw=w*cell;
    var x0=ox+look.x*cell;
    var yBase=oy+(look.y+look.d)*cell;           // bottom edge of the base row
    var yWallTop=yBase-rows.wallRows*cell;
    var yRoofTop=yWallTop-rows.roofRows*cell;
    ctx.save();
    ctx.globalAlpha=alpha*.4;ctx.fillStyle="#000";
    ctx.fillRect(x0+2,yRoofTop+2,bw,yBase-yRoofTop);
    ctx.globalAlpha=alpha;
    var y=yBase,S=CONFIG.stamp,i;
    // storefront band
    if(look.storefront){
      var sh=S.storefrontRows*cell;y-=sh;
      var sc=famColor("storefront",look.storefront);
      ctx.fillStyle=sc;ctx.fillRect(x0,y,bw,sh);
      ctx.fillStyle=shade(sc,1.3);ctx.fillRect(x0,y,bw,Math.max(1,cell*.25));
      ctx.fillStyle="rgba(10,8,6,.6)";
      shopWindows(w,look.door).forEach(function(sw){
        ctx.fillRect(x0+sw.col*cell+cell*.4,y+sh*.25,sw.w*cell-cell*.8,sh*.5);});
    }
    // wall floors bottom-up: floor band, then string course (except after top),
    // cornice above the top floor.
    for(i=0;i<look.floors.length;i++){
      var fh=S.rowsPerFloor*cell;y-=fh;
      var wc=famColor("wall",look.floors[i]);
      ctx.fillStyle=wc;ctx.fillRect(x0,y,bw,fh);
      if(!look.windows){
        ctx.fillStyle="rgba(12,10,8,.5)";
        for(var c2=0;c2<w;c2++){ctx.fillRect(x0+c2*cell+cell*.25,y+fh*.25,cell*.5,fh*.5);}
      }
      if(i<look.floors.length-1){y-=cell;ctx.fillStyle=shade(wc,1.2);ctx.fillRect(x0,y,bw,cell);}
      else{y-=cell;ctx.fillStyle=shade(wc,1.35);ctx.fillRect(x0-Math.max(1,cell*.1),y,bw+Math.max(2,cell*.2),cell);}
    }
    // Rule-placed windows: exact tile rects, mirroring the stamp's layout.
    if(look.windows){
      look.windows.forEach(function(wn){
        var wx=x0+wn.col*cell+cell*.12,wb=yBase-wn.rowsUp*cell,wt=wb-wn.h*cell;
        ctx.fillStyle="rgba(146,180,212,.85)";
        ctx.fillRect(wx,wt+cell*.1,wn.w*cell-cell*.24,wn.h*cell-cell*.2);
        ctx.strokeStyle="rgba(20,16,10,.8)";ctx.lineWidth=1;
        ctx.strokeRect(wx,wt+cell*.1,wn.w*cell-cell*.24,wn.h*cell-cell*.2);
      });
    }
    // roof at grammar height
    var rc=look.roofColor,rh=rows.roofRows*cell;
    if(look.kind==="mansard"){
      var slope=rh*.6;
      ctx.fillStyle=shade(rc,.8);
      ctx.beginPath();ctx.moveTo(x0-cell*.15,y);ctx.lineTo(x0+bw*.14,y-slope);
      ctx.lineTo(x0+bw*.86,y-slope);ctx.lineTo(x0+bw+cell*.15,y);ctx.closePath();ctx.fill();
      ctx.fillStyle=rc;ctx.fillRect(x0+bw*.14,y-rh,bw*.72,rh-slope+1);
      ctx.strokeStyle=shade(rc,1.3);ctx.lineWidth=1;
      ctx.strokeRect(x0+bw*.14,y-rh,bw*.72,rh-slope+1);
    } else if(look.roofRecipe==="flat-top-hip"){
      var topW=bw*.45,tx=x0+(bw-topW)/2;
      ctx.fillStyle=rc;
      ctx.beginPath();ctx.moveTo(x0-cell*.15,y);ctx.lineTo(tx,y-rh);ctx.lineTo(tx+topW,y-rh);
      ctx.lineTo(x0+bw+cell*.15,y);ctx.closePath();ctx.fill();
      ctx.strokeStyle=shade(rc,1.25);ctx.lineWidth=1;
      ctx.beginPath();ctx.moveTo(tx,y-rh);ctx.lineTo(tx+topW,y-rh);ctx.stroke();
    } else if(look.roofRecipe==="long-ridge"){
      longRidge(ctx,x0-cell*.15,y,bw+cell*.3,rh,3*cell,rc);
    } else if(/^(steep-hip|side-gable)/.test(look.roofRecipe)){
      barRidge(ctx,x0-cell*.15,y,bw+cell*.3,rh,look.roofRecipe.indexOf("steep")===0?cell:0,rc);
    } else {
      ctx.fillStyle=rc;
      ctx.beginPath();ctx.moveTo(x0-cell*.15,y);ctx.lineTo(x0+bw/2,y-rh);
      ctx.lineTo(x0+bw+cell*.15,y);ctx.closePath();ctx.fill();
      ctx.fillStyle=shade(rc,.72);
      ctx.beginPath();ctx.moveTo(x0+bw/2,y-rh);ctx.lineTo(x0+bw+cell*.15,y);ctx.lineTo(x0+bw/2,y);ctx.closePath();ctx.fill();
      ctx.strokeStyle=shade(rc,1.2);ctx.lineWidth=1.5;
      ctx.beginPath();ctx.moveTo(x0+bw/2,y-rh);ctx.lineTo(x0-cell*.15,y);
      ctx.moveTo(x0+bw/2,y-rh);ctx.lineTo(x0+bw+cell*.15,y);ctx.stroke();
    }
    roofTop(ctx,look.kind,look.kind==="mansard"?"":look.roofRecipe,x0,y,bw,rh,cell,rc);
    ctx.strokeStyle=shade(rc,.6);ctx.lineWidth=1.5;
    ctx.beginPath();ctx.moveTo(x0-cell*.15,y);ctx.lineTo(x0+bw+cell*.15,y);ctx.stroke();
    if(look.door){
      var doorH=Math.min(2,rows.wallRows)*cell;
      ctx.fillStyle="rgba(16,12,8,.92)";
      ctx.fillRect(x0+look.door.col*cell+cell*.12,yBase-doorH,look.door.w*cell-cell*.24,doorH);
      ctx.strokeStyle="rgba(230,173,85,.9)";ctx.lineWidth=1;
      ctx.strokeRect(x0+look.door.col*cell+cell*.12,yBase-doorH,look.door.w*cell-cell*.24,doorH);
      if(look.door.sign){ctx.fillStyle="#2b2118";ctx.fillRect(x0+(look.door.col+.15)*cell,yBase-doorH-cell*.9,cell*.7,cell*.7);
        ctx.strokeRect(x0+(look.door.col+.15)*cell,yBase-doorH-cell*.9,cell*.7,cell*.7);}
    }
    ctx.restore();
  }
  function lookFor(kind,roofRecipe,roofFamily,floors,storefront,x,y,w,d,door,windows){
    return {kind:kind,roofRecipe:roofRecipe,roofColor:famColor(kind==="mansard"?"mansard":"roof",roofFamily),
      floors:floors,storefront:storefront,x:x,y:y,w:w,d:d,door:door||null,windows:windows||null};
  }
  function geometry(){
    return roomMap.geometry();
  }
  function drawMap(){
    var f=roomMap.drawBase(),ctx=f.ctx;
    var cell=f.cell,ox=f.ox,oy=f.oy;
    // Existing placements as frontage minis — the same perspective the real
    // map draws buildings in.
    CONFIG.placements.forEach(function(p){
      var pd=null;
      if(p.door){for(var di=0;di<CONFIG.doors.length;di++)if(CONFIG.doors[di].name===p.door.prefab){pd={col:p.door.col,w:CONFIG.doors[di].w,sign:p.door.sign};break;}}
      var pw=null;
      if(p.kind==="timber"){
        if(p.shape)drawCabin(ctx,cell,ox,oy,{x:p.x,y:p.y,width:p.width,shape:p.shape,roof:p.roofFamily,
          wall:(p.floors||[])[0],door:pd,win:p.windows?windowEntryByName(p.windows.prefab):null},.95);
        return;
      }
      if(p.windows){var pe=windowEntryByName(p.windows.prefab);
        if(pe)pw=windowLayout(p.width,(p.floors||[]).length,!!p.storefront,pe.w,pe.h,pd);}
      drawFrontage(ctx,cell,ox,oy,lookFor(p.kind,p.roofRecipe||"pyramid-hip",p.roofFamily,
        p.floors||[],p.storefront,p.x,p.y,p.width,p.depth,pd,pw),.95);
    });
    var inB=cfg.x>=0&&cfg.y>=0&&cfg.x+cfg.w<=ROOM.cols&&cfg.y+cfg.d<=ROOM.rows;
    var bx=ox+cfg.x*cell,by=oy+cfg.y*cell,bw=cfg.w*cell,bh=cfg.d*cell;
    // The plan footprint (what the record occupies)…
    ctx.strokeStyle=inB?"#e6ad55":"#e08a72";ctx.lineWidth=2;ctx.strokeRect(bx,by,bw,bh);
    // …and the ghosted frontage rising from its south edge.
    if(cfg.kind==="timber"){
      var look=cabinLook();if(look)drawCabin(ctx,cell,ox,oy,look,.85);
    } else {
    var ghostDoor=null,ge=doorEntry();
    if(ge)ghostDoor={col:cfg.door.col,w:ge.w,sign:canSign()?cfg.door.sign:""};
    var ghostWin=null,we=windowEntry();
    if(we)ghostWin=windowLayout(cfg.w,floorsForRecord().length,
      cfg.ground.type==="storefront",we.w,we.h,ghostDoor);
    drawFrontage(ctx,cell,ox,oy,lookFor(cfg.kind,cfg.roofRecipe,activeRoofFamily(),
      floorsForRecord(),cfg.ground.type==="storefront"?cfg.ground.family:undefined,
      cfg.x,cfg.y,cfg.w,cfg.d,ghostDoor,ghostWin),.8);
    }
    ctx.fillStyle=inB?"#e6ad55":"#e08a72";
    ctx.font="600 10px ui-monospace,monospace";
    ctx.fillText(cfg.w+"\\u00d7"+cfg.d,bx+3,by+bh+11);
  }

  // ---- render + readout + form sync ----
  var bounds=document.createElement("span"),placeBtn=null,placing=false;
  function render(){
    syncForm();
    drawStructure();
    drawMap();
    var rn=cfg.kind==="timber"?cabin().name:cfg.kind==="mansard"?"Mansard":(recipe().name||"Banded");
    var total=floorsForRecord().length;
    var floorNote=cfg.kind==="timber"?"":"<span><b>"+total+"</b> floor(s) \\u00b7 ground "+(cfg.ground.type==="storefront"?"shopfront":"wall")+"</span>";
    readout.innerHTML="<span><b>"+rn+"</b></span>"+floorNote+"<span>footprint <b>"+cfg.w+"\\u00d7"+cfg.d+"</b> @ ("+cfg.x+","+cfg.y+")</span>";
    ask();
    showVerdict();
  }
  function showVerdict(){
    var known=answerFresh&&answer,bad=known&&answer.reason;
    bounds.className=bad?"studio-bounds-bad":"studio-bounds-ok";
    bounds.textContent=!known?(answerFresh?"":"checking\\u2026"):bad?"\\u26a0 can\\u2019t go here: "+answer.reason:"\\u2713 can be built here";
    if(placeBtn&&!placing)placeBtn.disabled=Boolean(bad);
  }
  function setHidden(name,value){var el=form.querySelector('[name="'+name+'"]');if(el)el.value=value;}
  function syncForm(){
    setHidden("kind",cfg.kind);
    setHidden("roofRecipe",cfg.kind==="timber"?cfg.timber.recipe:cfg.kind==="banded"?cfg.roofRecipe:"");
    setHidden("roofFamily",cfg.kind==="timber"?cfg.timber.roof:cfg.roofFamily);
    setHidden("roofFamilyMansard",cfg.mansardFamily);
    setHidden("x",cfg.x);setHidden("y",cfg.y);
    setHidden("width",cfg.w);setHidden("depth",cfg.d);
    setHidden("storefront",cfg.kind!=="timber"&&cfg.ground.type==="storefront"?cfg.ground.family:"");
    clampDoor();
    var door=hasWalls()?cfg.door:null;
    setHidden("doorPrefab",door?door.prefab:"");
    setHidden("doorCol",door?door.col:"");
    setHidden("doorSign",door&&canSign()?door.sign||"":"");
    setHidden("windowPrefab",hasWalls()&&cfg.windows?cfg.windows.prefab:"");
    floorInputs.replaceChildren();
    floorsForRecord().forEach(function(famId){
      var input=document.createElement("input");
      input.type="hidden";input.name="floors";input.value=famId;
      floorInputs.appendChild(input);
    });
  }
  function set(key,value){cfg[key]=value;render();}

  // ---- controls ----
  function seg(opts,val,onPick){
    var s=document.createElement("div");s.className="studio-seg";
    opts.forEach(function(o){
      var b=document.createElement("button");b.type="button";b.textContent=o[1];
      b.setAttribute("aria-pressed",String(val()===o[0]));
      b.onclick=function(){onPick(o[0]);Array.prototype.forEach.call(s.children,function(c){c.setAttribute("aria-pressed","false");});b.setAttribute("aria-pressed","true");};
      s.appendChild(b);
    });
    return s;
  }
  function swatches(fams,ns,val,onPick){
    var box=document.createElement("div");box.className="studio-swatches";
    var atlas=JSON.parse(root.dataset.atlas||"{}");
    fams.forEach(function(fm){
      var b=document.createElement("button");b.type="button";b.className="studio-sw";
      b.title=fm.name;b.setAttribute("aria-label",fm.name);
      b.setAttribute("aria-pressed",String(val()===fm.id));
      if(fm.rect&&atlas.size){
        // Fit the swatch by its LONG side and centre it — tall cells (doors,
        // 1x2 windows) would otherwise crop to their top half.
        var scale=26/Math.max(fm.rect.w,fm.rect.h);
        var padX=(26-fm.rect.w*scale)/2,padY=(26-fm.rect.h*scale)/2;
        b.style.backgroundSize=(atlas.size.w*scale)+"px "+(atlas.size.h*scale)+"px";
        b.style.backgroundPosition=(padX-fm.rect.x*scale)+"px "+(padY-fm.rect.y*scale)+"px";
      } else {
        b.style.backgroundImage="none";
        b.style.backgroundColor=famColor(ns,fm.id);
      }
      b.onclick=function(){onPick(fm.id);Array.prototype.forEach.call(box.children,function(c){c.setAttribute("aria-pressed","false");});b.setAttribute("aria-pressed","true");};
      box.appendChild(b);
    });
    return box;
  }
  function stepper(get,setV,minF,maxF,stepF){
    var w=document.createElement("div");w.className="studio-stepper";
    var dec=document.createElement("button");dec.type="button";dec.textContent="\\u2212";dec.setAttribute("aria-label","decrease");
    var inp=document.createElement("input");inp.type="number";inp.value=get();
    var inc=document.createElement("button");inc.type="button";inc.textContent="+";inc.setAttribute("aria-label","increase");
    function by(){return stepF?stepF():1;}
    function cl(v){v=Math.max(minF(),Math.min(maxF(),v|0));return v%by()?v+1:v;}
    dec.onclick=function(){inp.value=cl(+inp.value-by());setV(+inp.value);};
    inc.onclick=function(){inp.value=cl(+inp.value+by());setV(+inp.value);};
    inp.oninput=function(){setV(cl(+inp.value||minF()));};
    w.append(dec,inp,inc);
    w.sync=function(){inp.min=minF();inp.max=maxF();inp.step=by();inp.value=get();if(+inp.value!==cl(+inp.value)){inp.value=cl(+inp.value);}};
    w.value=function(){return inp;};
    return w;
  }
  function lab(t){var s=document.createElement("span");s.className="flabel";s.textContent=t;return s;}
  function ctl(t,node){var d=document.createElement("div");d.className="studio-ctl";d.append(lab(t),node);return d;}
  function fieldset(leg,kids){
    var f=document.createElement("div");f.className="studio-fieldset";
    var l=document.createElement("div");l.className="studio-leg";l.textContent=leg;f.appendChild(l);
    var s=document.createElement("div");s.className="studio-stack";kids.forEach(function(k){s.appendChild(k);});
    f.appendChild(s);return f;
  }
  function rowOf(kids){var r=document.createElement("div");r.className="studio-row";kids.forEach(function(k){r.appendChild(k);});return r;}

  function buildRail(){
    var sx=stepper(function(){return cfg.x;},function(v){set("x",v);},function(){return 0;},function(){return ROOM.cols-cfg.w;});
    var sy=stepper(function(){return cfg.y;},function(v){set("y",v);},function(){return 0;},function(){return ROOM.rows-cfg.d;});
    var sw=stepper(function(){return cfg.w;},function(v){set("w",v);clampDoor();steppers.forEach(function(s){s.sync();});},minW,maxW,stepW);
    var sd=stepper(function(){return cfg.d;},function(v){set("d",v);},function(){return 1;},function(){return CON.maxDepth;});
    var steppers=[sx,sy,sw,sd];
    window.__studioSteppers=steppers;

    var kindOptions=[];
    if(BRICK)kindOptions.push(["banded","Banded"]);
    if(BRICK&&FAM.mansard.length)kindOptions.push(["mansard","Mansard"]);
    if(CABINS)kindOptions.push(["timber","Cabin"]);
    var roofSwWrap=document.createElement("div");
    function roofSw(){
      if(cfg.kind==="timber")return swatches(FAM.timberRoof,"timberRoof",function(){return cfg.timber.roof;},function(v){cfg.timber.roof=v;render();});
      return cfg.kind==="mansard"
        ? swatches(FAM.mansard,"mansard",function(){return cfg.mansardFamily;},function(v){cfg.mansardFamily=v;render();})
        : swatches(FAM.roof,"roof",function(){return cfg.roofFamily;},function(v){cfg.roofFamily=v;render();});
    }
    roofSwWrap.appendChild(roofSw());
    var recipeCtl=null;
    var kindSeg=seg(kindOptions,function(){return cfg.kind;},function(v){
      cfg.kind=v;
      fitWidth();fillFacade();showParts();
      roofSwWrap.replaceChildren(roofSw());
      steppers.forEach(function(s){s.sync();});
      render();
    });
    var structureKids=[ctl("Kind",kindSeg)];
    if(CON.recipes.length>1){
      recipeCtl=ctl("Roof recipe",seg(CON.recipes.map(function(r){return [r.id,r.name];}),
        function(){return cfg.roofRecipe;},function(v){cfg.roofRecipe=v;fitWidth();steppers.forEach(function(s){s.sync();});render();}));
      structureKids.push(recipeCtl);
    }
    var shapeSel=document.createElement("select");shapeSel.className="studio-select";
    CON.timber.forEach(function(t){
      var o=document.createElement("option");o.value=t.id;
      o.textContent=t.name+" (from "+t.minWidth+" wide"+(t.evenWidth?", even":"")+")";shapeSel.appendChild(o);
    });
    shapeSel.value=cfg.timber.recipe;
    shapeSel.onchange=function(){cfg.timber.recipe=shapeSel.value;fitWidth();showParts();steppers.forEach(function(s){s.sync();});render();};
    var shapeCtl=ctl("Shape",shapeSel);
    var cabinWallCtl=ctl("Walls",swatches(FAM.timberWall,"timberWall",function(){return cfg.timber.wall;},function(v){cfg.timber.wall=v;render();}));
    structureKids.push(shapeCtl,ctl("Roof",roofSwWrap),cabinWallCtl);

    var groundSwWrap=document.createElement("div");
    function groundSw(){
      return cfg.ground.type==="storefront"
        ? swatches(FAM.storefront,"storefront",function(){return cfg.ground.family;},function(v){cfg.ground.family=v;render();})
        : swatches(FAM.wall,"wall",function(){return cfg.ground.family;},function(v){cfg.ground.family=v;render();});
    }
    groundSwWrap.appendChild(groundSw());
    var groundOptions=[["wall","Wall"]];
    if(FAM.storefront.length)groundOptions.unshift(["storefront","Shopfront"]);
    var groundSeg=seg(groundOptions,function(){return cfg.ground.type;},function(v){
      cfg.ground.type=v;
      cfg.ground.family=v==="storefront"?FAM.storefront[0].id:FAM.wall[0].id;
      if(v==="storefront"&&!cfg.upperFloors.length)cfg.upperFloors=[wall0];
      groundSwWrap.replaceChildren(groundSw());
      renderFloors();render();
    });

    var floorsBox=document.createElement("div");floorsBox.className="studio-stack";
    var addBtn=document.createElement("button");addBtn.className="studio-addfloor";addBtn.type="button";addBtn.textContent="+ Add floor";
    addBtn.onclick=function(){if(cfg.upperFloors.length<CON.maxUpperFloors){cfg.upperFloors.push(wall0);renderFloors();render();}};
    function renderFloors(){
      floorsBox.replaceChildren();
      cfg.upperFloors.forEach(function(famId,i){
        var row=document.createElement("div");row.className="studio-floorrow";
        var name=document.createElement("span");name.className="studio-fn";name.textContent=FLOOR_LABELS[i+1]||("Fl "+(i+1));
        var sws=swatches(FAM.wall,"wall",function(){return cfg.upperFloors[i];},function(v){cfg.upperFloors[i]=v;render();});
        var x=document.createElement("button");x.className="studio-x";x.type="button";x.textContent="\\u00d7";
        x.setAttribute("aria-label","remove "+name.textContent+" floor");
        var lastRequired=cfg.ground.type==="storefront"&&cfg.upperFloors.length===1;
        x.disabled=lastRequired;
        if(lastRequired)x.title="A shopfront ground floor needs at least one wall floor above it";
        x.onclick=function(){cfg.upperFloors.splice(i,1);renderFloors();render();};
        var left=document.createElement("div");left.style.display="flex";left.style.gap=".5rem";left.style.alignItems="center";
        left.append(name,sws);row.append(left,x);floorsBox.appendChild(row);
      });
      addBtn.disabled=cfg.upperFloors.length>=CON.maxUpperFloors;
      floorsBox.appendChild(addBtn);
    }
    renderFloors();

    // Facade door: tile-style swatches (real prefab art) + a column stepper.
    function prettyPrefab(name,prefix,wide){
      return name.replace(prefix,"").toLowerCase().replace(/_/g," ")+(wide?" (wide)":"");
    }
    // Some doors and windows are drawn for brick and don't fit a cabin.
    function suits(d){return !(d.brickOnly&&cfg.kind==="timber");}
    function tilesFor(list,prefix,none){
      return [{id:"",name:none}].concat(list.filter(suits).map(function(d){
        return {id:d.name,name:prettyPrefab(d.name,prefix,d.w>1),rect:d.rect};
      }));
    }
    var doorColStep=stepper(function(){return cfg.door?cfg.door.col:0;},
      function(v){if(cfg.door){cfg.door.col=v;render();}},
      function(){return 0;},
      function(){var e=doorEntry();return Math.max(0,cfg.w-(e?e.w:1));});
    var doorColCtl=ctl("Door column",doorColStep);
    var doorSws=document.createElement("div"),winSws=document.createElement("div");
    function fillFacade(){
      if(doorEntry()&&!suits(doorEntry()))cfg.door=null;
      if(windowEntry()&&!suits(windowEntry()))cfg.windows=null;
      doorSws.replaceChildren(doorSwatches());winSws.replaceChildren(windowSwatches());
      doorColCtl.style.display=cfg.door?"":"none";
    }
    function doorSwatches(){return swatches(tilesFor(CONFIG.doors,/^DOOR_/,"No door"),"door",function(){return cfg.door?cfg.door.prefab:"";},function(v){
      if(v){cfg.door={prefab:v,col:cfg.door?cfg.door.col:Math.floor(cfg.w/2),sign:cfg.door?cfg.door.sign:""};clampDoor();}
      else{cfg.door=null;}
      doorColCtl.style.display=cfg.door?"":"none";
      doorColStep.sync();signSel.value=cfg.door&&cfg.door.sign||"";showParts();render();
    });}
    var signSel=document.createElement("select");signSel.className="studio-select";
    [{name:""}].concat(CONFIG.signs).forEach(function(s){
      var o=document.createElement("option");o.value=s.name;
      o.textContent=s.name?prettyPrefab(s.name,/^HANGING_SHOP_SIGN_/,false):"No sign";signSel.appendChild(o);
    });
    signSel.value=cfg.door&&cfg.door.sign||"";
    signSel.onchange=function(){if(cfg.door){cfg.door.sign=signSel.value;render();}};
    var signCtl=ctl("Sign over the door",signSel);
    if(cfg.door&&!doorEntry())cfg.door=null;
    doorColCtl.style.display=cfg.door?"":"none";
    var doorFs=fieldset("Door",[ctl("Style",doorSws),doorColCtl,signCtl]);

    // Facade windows: one style, auto-placed by the shared layout rule.
    function windowSwatches(){return swatches(tilesFor(CONFIG.windows,/^WINDOW_/,"No windows"),"window",function(){return cfg.windows?cfg.windows.prefab:"";},function(v){
      cfg.windows=v?{prefab:v}:null;render();
    });}
    if(cfg.windows&&!windowEntry())cfg.windows=null;
    fillFacade();
    var winFs=fieldset("Windows",[ctl("Style \\u00b7 placed automatically",winSws)]);

    var floorsFs=fieldset("Floors (ground \\u2192 up)",[ctl("Ground floor",groundSeg),groundSwWrap,
      Object.assign(document.createElement("div"),{className:"flabel",textContent:"Upper floors"}),floorsBox]);
    // Only the controls the chosen kind of building has.
    function showParts(){
      var timber=cfg.kind==="timber";
      function show(el,on){if(el)el.style.display=on?"":"none";}
      show(recipeCtl,cfg.kind==="banded"&&CON.recipes.length>1);
      show(shapeCtl,timber);show(cabinWallCtl,timber&&cabin().walls);
      show(floorsFs,!timber);show(doorFs,hasWalls());show(signCtl,canSign());show(winFs,hasWalls());
    }
    placeBtn=document.createElement("button");placeBtn.className="mini-btn";placeBtn.type="button";placeBtn.textContent="Place building";
    placeBtn.onclick=function(){
      if(placeBtn.disabled)return;
      placing=true;placeBtn.disabled=true;
      placeBtn.textContent="Placing\u2026";
      syncForm();form.submit();
    };
    var hint=document.createElement("p");hint.className="dim";hint.style.fontSize=".72rem";
    hint.textContent="\\u2026or click / drag on the map. Placement lands on the next map deploy.";
    rail.append(
      fieldset("Structure",structureKids),
      floorsFs,
      doorFs,
      winFs,
      fieldset("Placement",[rowOf([ctl("X",sx),ctl("Y",sy)]),rowOf([ctl("Width",sw),ctl("Depth",sd)]),hint]),
      placeBtn
    );
    showParts();
    return steppers;
  }

  // ---- map interaction ----
  var steppers=buildRail();
  var dragging=false;
  function place(e){
    var tile=roomMap.tileFromPointer(e,cfg.w,cfg.d);
    var nx=tile.x,ny=tile.y;
    cfg.x=Math.max(0,Math.min(ROOM.cols-cfg.w,nx));
    cfg.y=Math.max(0,Math.min(ROOM.rows-cfg.d,ny));
    steppers.forEach(function(s){s.sync();});
    render();
  }
  mapCv.style.cursor="crosshair";
  mapCv.addEventListener("pointerdown",function(e){dragging=true;try{mapCv.setPointerCapture(e.pointerId);}catch(err){}place(e);});
  mapCv.addEventListener("pointermove",function(e){if(dragging)place(e);});
  mapCv.addEventListener("pointerup",function(){dragging=false;});

  legend.innerHTML='<span><i style="background:#8a5a3a"></i>ghost = this building, as the deploy will stamp it</span><span><i style="border:2px solid #e6ad55;background:transparent"></i>footprint plan</span><span><i style="background:#464032"></i>already placed</span>';
  legend.appendChild(bounds);

  function sizeMap(){
    roomMap.size(180,460);
  }

  // ---- boot: sample colors, fetch the real room render, first paint ----
  // The shared room canvas owns actual-art -> tone-grid -> hash fallback.
  sampleColors(function(){
    sizeMap();render();
    roomMap.load(function(available){
        if(!available)return;
        cfg.x=Math.min(cfg.x,Math.max(0,ROOM.cols-cfg.w));
        cfg.y=Math.min(cfg.y,Math.max(0,ROOM.rows-cfg.d));
        sizeMap();steppers.forEach(function(s){s.sync();});render();
      });
  });
  window.addEventListener("resize",function(){sizeMap();render();});
})();
</script>`;
