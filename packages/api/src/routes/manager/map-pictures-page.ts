import { MAX_PICTURE_SIDE, PICTURE_TILE_SIZES } from "../../map-builder/map-picture.ts";
import { esc } from "../_layout.ts";
import type { PictureRoom } from "./map-pictures.ts";
import { ROOM_MAP_CANVAS_SCRIPT } from "./room-map-canvas.ts";

const SIZE_NAMES: Record<(typeof PICTURE_TILE_SIZES)[number], string> = {
  32: "Small, for a whole town",
  64: "Medium",
  96: "Large, for a single room",
};

const STYLE = `<style>
.pic-grid{display:grid;grid-template-columns:minmax(0,1fr) 290px;gap:1rem;align-items:start}
@media(max-width:820px){.pic-grid{grid-template-columns:minmax(0,1fr)}}
.pic-map{border:1px solid var(--do-line);border-radius:5px;overflow:hidden;background:#111}
.pic-map canvas{display:block;width:100%;height:360px;cursor:crosshair;touch-action:none}
.pic-side{display:flex;flex-direction:column;gap:.8rem}
.pic-side p{margin:0}
.pic-done{margin-top:1rem}
.pic-done .pic-link{display:flex;gap:.5rem;flex-wrap:wrap}
.pic-done p{margin:.6rem 0 0}
.pic-done input{flex:1 1 16rem;min-width:0}
.pic-done img{display:block;max-width:100%;max-height:480px;margin-top:.75rem}
</style>`;

const SCRIPT = `<script>
(function(){
  "use strict";
  var form=document.getElementById("pic-form"),cv=document.getElementById("pic-map");
  if(!form||!cv||!window.ManytownsRoomMap)return;
  var at=function(id){return document.getElementById(id);};
  var pick=at("pic-room"),size=at("pic-size"),what=at("pic-what"),say=at("pic-say");
  var make=at("pic-make"),whole=at("pic-whole"),done=at("pic-done"),guarded=at("pic-guarded");
  var MOST=${MAX_PICTURE_SIDE},area=null,from=null,ready=false,busy=false;
  var map=window.ManytownsRoomMap.create({canvas:cv,label:null,labelPrefix:"",
    roomId:"",roomPath:"",onBackdrop:draw});
  function tile(e){
    var r=cv.getBoundingClientRect(),g=map.geometry();
    var hold=function(n,most){return Math.max(0,Math.min(most-1,Math.floor(n)));};
    return {x:hold((e.clientX-r.left-g.ox)/g.cell,map.room.cols),
      y:hold((e.clientY-r.top-g.oy)/g.cell,map.room.rows)};
  }
  function draw(){
    var b=map.drawBase();
    var a=area||{x:0,y:0,width:map.room.cols,height:map.room.rows};
    var x=b.ox+a.x*b.cell,y=b.oy+a.y*b.cell,w=a.width*b.cell,h=a.height*b.cell;
    if(map.room.backdrop){
      var t=map.room.backdrop.width/map.room.cols;
      b.ctx.imageSmoothingEnabled=false;
      b.ctx.drawImage(map.room.backdrop,a.x*t,a.y*t,a.width*t,a.height*t,x,y,w,h);
    }
    b.ctx.strokeStyle="#f0b45a";b.ctx.lineWidth=2;b.ctx.strokeRect(x,y,w,h);
  }
  function tell(){
    if(!ready){make.disabled=true;whole.hidden=true;return;}
    var a=area||{width:map.room.cols,height:map.room.rows};
    var most=Math.floor(MOST/Number(size.value)),fits=Math.max(a.width,a.height)<=most;
    what.textContent=(area?"The marked part":"The whole room")+", "+a.width+" by "+a.height+" tiles. "+
      (fits?"The picture will be "+a.width*size.value+" by "+a.height*size.value+" pixels."
        :"Too big at this size: "+most+" tiles each way at most. Mark a smaller part, or pick a smaller size.");
    make.disabled=!fits||busy;whole.hidden=!area;
  }
  function load(){
    var o=pick.selectedOptions[0];area=null;ready=false;done.hidden=true;say.textContent="";
    guarded.hidden=!o.dataset.guarded;what.textContent="Reading the map...";
    map.setRoom(o.value,o.dataset.path);tell();
    map.load(function(ok){
      ready=ok;map.size(260,620);draw();
      if(ok)size.value=Math.max(map.room.cols,map.room.rows)*64>MOST?32:64;
      if(ok)tell();else what.textContent="This room's map could not be read.";
    });
  }
  cv.addEventListener("pointerdown",function(e){
    if(!ready)return;from=tile(e);cv.setPointerCapture(e.pointerId);e.preventDefault();
  });
  cv.addEventListener("pointermove",function(e){
    if(!from)return;var to=tile(e);
    area={x:Math.min(from.x,to.x),y:Math.min(from.y,to.y),
      width:Math.abs(from.x-to.x)+1,height:Math.abs(from.y-to.y)+1};
    draw();tell();
  });
  ["pointerup","pointercancel"].forEach(function(n){cv.addEventListener(n,function(){from=null;});});
  whole.addEventListener("click",function(){area=null;draw();tell();});
  pick.addEventListener("change",load);size.addEventListener("change",tell);
  window.addEventListener("resize",function(){if(ready){map.size(260,620);draw();}});
  form.addEventListener("submit",function(e){
    e.preventDefault();if(make.disabled)return;
    busy=true;tell();done.hidden=true;say.textContent="Making the picture...";
    var asked=pick.value;
    fetch("/manager/map-pictures",{method:"POST",credentials:"same-origin",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({room:asked,tileSize:Number(size.value),area:area})})
      .then(function(r){return r.json().catch(function(){return {};}).then(function(b){
        if(!r.ok||!b.url)throw new Error(b.error||b.message||"The picture could not be made. Try again.");
        return b;});})
      .then(function(b){
        if(pick.value!==asked)return;
        say.textContent=b.missing?b.missing+(b.missing===1?" thing":" things")+
          " placed here could not be drawn, so the picture leaves "+(b.missing===1?"it":"them")+" out.":"";
        at("pic-url").value=b.url;at("pic-img").src=b.url;at("pic-copy").textContent="Copy the link";
        done.hidden=false;done.scrollIntoView({block:"nearest"});
      })
      .catch(function(x){say.textContent=x instanceof TypeError?"No answer from the game. Try again.":x.message;})
      .finally(function(){busy=false;tell();});
  });
  at("pic-copy").addEventListener("click",function(){
    var b=this,u=at("pic-url");u.select();
    navigator.clipboard.writeText(u.value).then(function(){b.textContent="Copied";},
      function(){b.textContent="Press Ctrl+C";});
  });
  load();
})();
</script>`;

export function renderMapPicturesPage(rooms: readonly PictureRoom[], wanted?: string): string {
  const intro = `<p class="dim">Turn a room into a picture for your tabletop. Copy its link, and paste it there as the map.</p>`;
  if (rooms.length === 0) return `${intro}<p class="notes">There are no rooms yet.</p>`;
  const options = [...rooms]
    .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
    .map((room) => {
      const twins = rooms.filter(({ name }) => name === room.name).length > 1;
      const guarded = room.visibility !== "public" || room.behindDoor;
      return `<option value="${esc(room.id)}" data-path="${esc(room.path)}"${guarded ? ' data-guarded="1"' : ""}${room.id === wanted ? " selected" : ""}>${esc(twins ? `${room.name} (${room.path})` : room.name)}</option>`;
    })
    .join("");
  const sizes = PICTURE_TILE_SIZES.map(
    (size) =>
      `<option value="${size}"${size === 64 ? " selected" : ""}>${SIZE_NAMES[size]} (${size} pixels a tile)</option>`,
  ).join("");
  return `${STYLE}${intro}
  <form id="pic-form" class="pic-grid">
    <div class="pic-map"><canvas id="pic-map" aria-label="The room. Drag to mark a part of it."></canvas></div>
    <div class="pic-side">
      <label class="field"><span class="flabel">Room</span><select id="pic-room">${options}</select></label>
      <p id="pic-guarded" class="notes" hidden>Not every player can get into this room. Anyone with the link can see the picture.</p>
      <label class="field"><span class="flabel">Size</span><select id="pic-size">${sizes}</select></label>
      <p class="dim">Drag over the map to use only a part of it.</p>
      <p id="pic-what" role="status"></p>
      <div class="actions"><button id="pic-make" class="btn btn-primary" type="submit" disabled>Make the picture</button>
      <button id="pic-whole" class="mini-btn" type="button" hidden>Use the whole room</button></div>
      <p id="pic-say" role="status"></p>
    </div>
  </form>
  <section id="pic-done" class="panel pic-done" hidden>
    <h2>Your picture</h2>
    <div class="pic-link field"><input id="pic-url" type="text" readonly aria-label="Link to the picture"><button id="pic-copy" class="btn" type="button">Copy the link</button></div>
    <p class="dim">The picture stays as it is now, even when the room changes, so nothing on the tabletop moves.</p>
    <img id="pic-img" alt="The picture">
  </section>
  ${ROOM_MAP_CANVAS_SCRIPT}${SCRIPT}`;
}
