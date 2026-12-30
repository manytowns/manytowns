import type { ApiConfig } from "../../config.ts";
import { esc, layout } from "../_layout.ts";

export interface CreatorPageModel {
  characterId: string;
  characterName: string;
  /** The game's word for who they are, when it has one. */
  label?: string;
  characterWokaUrl: string;
  physrepNotes?: string | null;
  created?: string;
  saved?: string;
  showStaffTools?: boolean;
  staffEdit?: { returnHref: string };
  /** Where saving leads, when it is not the character's own page. */
  returnHref?: string;
}

export function renderCreatorPage(config: ApiConfig, model: CreatorPageModel): string {
  const physrep = model.physrepNotes
    ? `<p class="notes">Phys-rep: ${esc(model.physrepNotes)}</p>`
    : "";
  const createdNote = model.created
    ? `<p class="ok-note">Local character created. Build their appearance before entering ${esc(config.worldName)}.</p>`
    : "";
  const savedNote =
    model.saved === "pending"
      ? `<p class="ok-note">Saved. Your avatar will update shortly.</p>`
      : model.saved
        ? `<p class="ok-note">Saved.</p>`
        : "";
  const staffEditNotice = model.staffEdit
    ? `<section class="err-note" role="status" aria-label="Staff appearance edit">
      <p><b>Staff appearance edit.</b> The player will see the reason below on this character's sheet.</p>
      <label class="field"><span class="flabel">Player-visible reason</span><textarea id="staff-reason" maxlength="2000" required></textarea></label>
    </section>`
    : "";
  const returnHref =
    model.staffEdit?.returnHref ?? model.returnHref ?? `/characters/${model.characterId}`;
  const shell = `
      <p class="dim">${esc(model.characterName)}${model.label ? ` · ${esc(model.label)}` : ""}</p>
      ${createdNote}
      ${savedNote}
      ${staffEditNotice}
      <style>
        #cx{display:grid;grid-template-columns:158px minmax(0,1fr) 262px;gap:1px;background:var(--do-line);
            border:var(--border-hairline);border-radius:var(--radius-xl);overflow:hidden;margin-top:.5rem;min-height:27rem}
        #cx .pane{background:var(--do-bg);min-width:0}
        #cx .cx-btn{background:var(--do-panel);color:var(--do-ink);border:var(--border-control);border-radius:var(--radius-md);
            font:inherit;padding:.3rem .5rem;cursor:pointer;text-align:left}
        #cx .cx-btn:not(:disabled):hover{border-color:var(--do-amber)}
        #cx .cx-btn:disabled{cursor:not-allowed}
        #cx :focus-visible{outline:var(--focus-ring);outline-offset:1px}
        /* rail */
        #cx .rail{padding:.5rem .45rem;display:flex;flex-direction:column;gap:.12rem}
        #cx .rb{display:flex;align-items:center;gap:.5rem;padding:.36rem .5rem;color:var(--do-dim);
            border:1px solid transparent;background:none;width:100%;border-radius:var(--radius-lg)}
        #cx .rb:not(:disabled):hover{background:var(--do-panel);color:var(--do-ink);border-color:transparent}
        #cx .rb.on{background:var(--do-panel-2);color:var(--do-amber);border-color:var(--do-line-2)}
        #cx .rb .g{width:20px;height:20px;display:grid;place-items:center;border:var(--border-control);
            border-radius:var(--radius-md);font-size:12px;background:var(--do-black-2);flex:0 0 auto}
        #cx .rb .t{font-size:.78rem;flex:1}
        #cx .rb .n{font-size:10px;color:var(--do-dim)}
        #cx .rb.on .n{color:var(--do-amber-dim)}
        #cx .rb .w{width:6px;height:6px;border-radius:50%;background:var(--do-amber);
            box-shadow:var(--glow-amber);margin-left:auto}
        #cx .rb.utility .g{color:var(--do-amber)}
        #cx .rb:disabled{opacity:.45}
        #cx .rail hr{border:0;border-top:1px solid var(--do-line);margin:.35rem .2rem;width:100%}
        /* browse */
        #cx .browse{padding:.6rem .7rem;display:flex;flex-direction:column;min-height:0}
        #cx .crumb{font-size:.7rem;color:var(--do-dim);text-transform:uppercase;letter-spacing:.08em;margin-bottom:.45rem}
        #cx .crumb b{color:var(--do-ink)}
        #cx .tl{font-size:.7rem;text-transform:uppercase;letter-spacing:.08em;color:var(--do-dim);margin:.4rem 0 .3rem}
        #cx .chips{display:flex;flex-wrap:wrap;gap:.3rem;margin-bottom:.35rem}
        #cx .chip{font-size:.74rem;padding:.24rem .5rem;color:var(--do-dim)}
        #cx .chip.on{color:var(--do-amber);border-color:var(--do-amber)}
        #cx .q{width:100%;background:var(--do-bg);border:var(--border-control);color:var(--do-ink);border-radius:var(--radius-md);
            padding:.4rem .55rem;font:inherit;font-size:.78rem;margin-bottom:.5rem}
        #cx .q:focus{outline:none;border-color:var(--do-amber)}
        #cx .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:.35rem;overflow:auto;
            max-height:21rem;padding-right:.2rem;align-content:start}
        #cx .it{position:relative;display:flex;flex-direction:column;align-items:center;gap:.32rem;
            padding:.45rem .3rem .35rem;color:var(--do-dim);min-height:86px}
        #cx .it .sq{width:44px;height:44px;border-radius:var(--radius-md);border:var(--border-control);background:var(--do-black-2);
            image-rendering:pixelated;display:grid;place-items:center;color:var(--do-dim);font-size:.9rem;flex:0 0 auto}
        #cx .it .sq img{width:100%;height:100%;object-fit:contain;display:block;image-rendering:pixelated}
        #cx .it.none .sq{border-style:dashed}
        #cx .it .nm{font-size:.66rem;line-height:1.15;text-align:center;max-width:100%;overflow:hidden;
            display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
        #cx .it.on{color:var(--do-amber)}
        #cx .it.on .sq{outline:2px solid var(--do-amber);outline-offset:1px}
        #cx .it.on::after{content:'✓';position:absolute;top:3px;right:6px;color:var(--do-amber);font-size:.72rem}
        #cx .it.na{opacity:.4;cursor:not-allowed}
        #cx .it .color-dot{position:absolute;top:5px;right:6px;width:8px;height:8px;border:1px solid var(--do-black);
            border-radius:var(--radius-xs)}
        #cx .it.on .color-dot{right:18px}
        #cx .it .badge{position:absolute;top:3px;left:5px;font-size:8.5px;color:var(--do-ink);background:var(--do-black);
            border-left:2px solid var(--do-moss);padding:0 2px;letter-spacing:.02em}
        #cx .it .sa{position:absolute;bottom:2px;right:5px;font-size:7.5px;color:var(--do-ink);
            border:1px solid var(--do-low);border-radius:var(--radius-xs);padding:0 2px;line-height:1.3}
        /* color tray */
        #cx .tray{margin-top:.5rem;border-top:1px solid var(--do-line);padding-top:.5rem;min-height:2.6rem}
        #cx .tray .grid{max-height:none;overflow:visible;margin-top:.35rem}
        #cx .subsec{margin-top:.7rem;padding-top:.55rem;border-top:1px dashed var(--do-line)}
        #cx .subhead{font-size:.68rem;color:var(--do-dim);text-transform:uppercase;letter-spacing:.08em;margin-bottom:.28rem}
        #cx .sw{display:flex;flex-wrap:wrap;gap:.28rem;align-items:center}
        #cx .swatch{width:22px;height:22px;border-radius:var(--radius-md);border:var(--border-control);padding:0}
        #cx .swatch.on{outline:2px solid var(--do-amber);outline-offset:1px}
        #cx .swatch.txt{width:auto;height:auto;padding:.16rem .4rem;font-size:.66rem;color:var(--do-dim);background:var(--do-panel)}
        #cx .swatch.txt.on{color:var(--do-amber);border-color:var(--do-amber);outline:none}
        #cx .locked{font-size:.72rem;color:var(--do-ink);background:var(--do-panel);border:1px solid var(--do-slate);
            border-radius:var(--radius-md);padding:.32rem .5rem}
        #cx .note{font-size:.72rem;color:var(--do-dim);font-style:italic;display:block}
        #cx .fav{font-size:.66rem;color:var(--do-dim);margin-bottom:.35rem}
        #cx .fav.on{color:var(--do-amber);border-color:var(--do-amber)}
        #cx .mklabel{display:flex;gap:.4rem;align-items:center;font-size:.74rem;color:var(--do-dim);margin-top:.55rem}
        /* preview */
        #cx .prev{padding:.7rem;display:flex;flex-direction:column;gap:.5rem;position:sticky;top:.5rem;align-self:start}
        #cx .stage{background:radial-gradient(120% 90% at 50% 12%,var(--do-amber-wash),transparent 60%),var(--do-black);
            border:var(--border-hairline);border-radius:var(--radius-lg);display:grid;place-items:center;padding:.7rem;
            overflow:hidden;min-height:8.5rem}
        #cx .wk{width:192px;height:192px;image-rendering:pixelated;background-repeat:no-repeat;
            background-color:var(--do-black);border-radius:var(--radius-xs);background-size:576px 768px;background-position:-192px 0}
        #cx .ctl{display:flex;flex-wrap:wrap;gap:.25rem}
        #cx .mini{font-size:.68rem;padding:.2rem .44rem}
        #cx .mini.on{color:var(--do-amber);border-color:var(--do-amber)}
        #cx .cxstatus{font-size:.68rem;display:flex;align-items:center;gap:.35rem;flex-wrap:wrap}
        #cx .cxstatus .live{color:var(--do-amber)} #cx .cxstatus .saved{color:var(--do-ok)}
        #cx .cxstatus .err{color:var(--do-ink);border-left:2px solid var(--do-low);padding-left:.35rem}
        #cx .cxstatus .retry{font-size:.62rem;padding:.14rem .34rem}
        #cx .act{display:flex;gap:.55rem;align-items:center;margin-top:.15rem}
        #cx .save{background:var(--do-amber);color:var(--do-on-amber);border:1px solid var(--do-amber);font-weight:700;
            padding:.44rem .85rem;border-radius:var(--radius-md);transition:background .12s ease,border-color .12s ease}
        #cx .save:not(:disabled):hover{background:var(--do-amber-hover);border-color:var(--do-amber-hover);filter:none}
        #cx .save:disabled{opacity:.65;cursor:wait}
        #cx .ghost{color:var(--do-dim);font-size:.75rem}
        #cx .notes{border-left:2px solid var(--do-moss);padding:.28rem .55rem;margin:.1rem 0;color:var(--do-dim);
            font-size:.68rem;font-style:italic}
        #cx .fine{font-size:.62rem;color:var(--do-dim);margin:.1rem 0 0}
        @media(max-width:820px){body.page-creator{max-width:none}
          #cx{grid-template-columns:158px minmax(0,1fr)}
          #cx .prev{grid-column:1/3;flex-direction:row;flex-wrap:wrap;position:static;align-items:flex-start}
          #cx .prev .stage{flex:0 0 auto}}
        @media(max-width:560px){#cx{grid-template-columns:1fr}
          #cx .rail{flex-direction:row;flex-wrap:wrap}
          #cx .rb{width:auto;min-height:44px}#cx .rb .g,#cx .rb .n{display:none}
          #cx .prev{grid-column:1}}
      </style>
      <div id="cx" class="cx">
        <nav class="pane rail" id="rail" aria-label="Appearance sections and actions"></nav>
        <section class="pane browse" id="main" aria-label="Appearance options"></section>
        <aside class="pane prev" aria-label="Live appearance preview">
          <div class="stage"><div class="wk" id="pv" data-initial-woka="${esc(model.characterWokaUrl)}" role="img" aria-label="Live character appearance preview"></div></div>
          <div class="ctl" id="facing" role="group" aria-label="Facing direction"></div>
          <div class="ctl" id="zoomrow" role="group" aria-label="Animation and zoom"></div>
          <div class="cxstatus" id="status" role="status" aria-live="polite" aria-atomic="true" tabindex="-1"><span class="live">● live</span></div>
          ${physrep}
          <div class="act">
            <button id="save" class="cx-btn save" type="button">Save appearance</button>
            <a class="ghost" href="${esc(returnHref)}">Cancel</a>
          </div>
        </aside>
      </div>
      <script>${creatorScript(model.characterId, Boolean(model.staffEdit), returnHref)}</script>`;
  return layout(config, "Customize appearance", shell, {
    width: "creator",
    showStaffTools: model.showStaffTools,
  });
}

/** The character creator: a 3-pane data-driven creator
 * over the full 664-item ULPC catalog. Left rail = the 10 semantic regions (derived
 * in build-catalog.py); center = category chips -> gated item grid -> a 3-branch
 * color tray (skin-locked / single / real swatches sampled from the PNGs); right =
 * the sticky live preview (server-composited via POST /preview) with facing, integer
 * zoom, and a client-side walk cycle. `cid` is a uuid (safe to inline). Preserves the
 * server contract: previewBody() {bodyType,skinTint,show_markers,layers}, the alias
 * remap on load, the 150ms debounce + seq guard, and redirect:'manual' on save. */
function creatorScript(cid: string, staffEdit: boolean, returnHref: string): string {
  return `(async function(){
  var CID=${JSON.stringify(cid)};
  var STAFF_EDIT=${JSON.stringify(staffEdit)},RETURN_HREF=${JSON.stringify(returnHref)};
  var THUMB_URL='/creator/item-preview', RETRIES=3;
  var FRAME=64, ROWS={down:0,left:1,right:2,up:3}, ANIM=[1,0,1,2];
  var REGS=['body','face','hair','headwear','accessories','torso','outerwear','legs','feet','gear'];
  var GLYPH={base:'≡',search:'⌕',faves:'★',body:'⬢',face:'◑',hair:'≋',headwear:'⌂',accessories:'✦',torso:'▤',outerwear:'⬓',legs:'⌇',feet:'◍',gear:'⚔'};
  var BODIES=['male','female','muscular','teen'];
  var FRAME_LABEL={male:'Classic frame',female:'Curved frame',muscular:'Power frame',teen:'Slim frame'};
  var VARIANT_SWATCH={ash:'#eddf95',amber:'#b07a46',black:'#2a3034',blonde:'#fccf56',blue:'#466ac9',bluegray:'#557e85',
    brass:'#fdd082',bright_green:'#5ec94a',bronze:'#b7996a',brown:'#744b30',carrot:'#f68764',ceramic:'#ba9069',
    charcoal:'#4a5057',chestnut:'#b6550e',copper:'#ec855c',dark_brown:'#5f1f04',dark_gray:'#7c7c7c',dark_green:'#22551b',
    forest:'#134507',fur_black:'#31313e',fur_brown:'#8a4b33',fur_copper:'#c56d3a',fur_gold:'#ddb04c',fur_grey:'#9a9a93',
    fur_tan:'#c79f6b',fur_white:'#e9e7d1',ginger:'#faa301',gold:'#ffc95a',gray:'#797580',green:'#2f8136',
    lavender:'#a966dd',leather:'#75502d',light:'#d8b18a',light_brown:'#ae682a',maroon:'#832121',navy:'#3c49ad',
    olive:'#8a9150',orange:'#ef7e19',pale_green:'#96aa79',pink:'#c36072',platinum:'#eddf95',purple:'#621e78',
    raven:'#0d384d',red:'#ab1e1e',redhead:'#c7341b',rose:'#8a3d28',sandy:'#eddc7e',silver:'#d6e1d3',sky:'#c6eefd',
    slate:'#b3afa1',strawberry:'#faf080',steel:'#c4b59f',tan:'#b7996a',taupe:'#8f745d',teal:'#0098b2',violet:'#5662f3',
    walnut:'#8a4b33',white:'#e5e6c7',yellow:'#f3c03f',zombie:'#8ea06e',zombie_green:'#82a55f'};
  var RM=window.matchMedia&&window.matchMedia('(prefers-reduced-motion:reduce)').matches;
  var catalog=null,state=null,init=null,seq=0,debTimer=null,lastBlob=null,hist=[],renderedView=null,saving=false,expectedAppearanceUpdatedAt=null;
  var FAV=(function(){try{return new Set(JSON.parse(localStorage.getItem('cx_fav')||'[]'));}catch(e){return new Set();}})();
  function saveFav(){try{localStorage.setItem('cx_fav',JSON.stringify(Array.from(FAV)));}catch(e){}}
  function $(id){return document.getElementById(id);}
  function el(tag,cls,txt){var e=document.createElement(tag);if(cls)e.className=cls;
    if(tag==='button'){e.type='button';e.classList.add('cx-btn');}if(txt!=null)e.textContent=txt;return e;}
  function keyControl(e,key){e.setAttribute('data-control-key',key);return e;}
  function pressed(e,on){e.setAttribute('aria-pressed',on?'true':'false');return e;}
  function focusedControlKey(root){var a=document.activeElement;return a&&root.contains(a)?a.getAttribute('data-control-key'):null;}
  function restoreControlFocus(root,key){if(!key)return;setTimeout(function(){
    var all=root.querySelectorAll('[data-control-key]');for(var i=0;i<all.length;i++)if(all[i].getAttribute('data-control-key')===key){
      try{all[i].focus({preventScroll:true});}catch(e){all[i].focus();}break;}},0);}
  function colorDot(hx){var d=el('span','color-dot');d.style.background=hx;d.setAttribute('aria-hidden','true');return d;}
  function swatchButton(value,hx,on,key,label,action){var b=el('button','swatch'+(hx?'':' txt')+(on?' on':''),hx?null:value);
    if(hx)b.style.background=hx;b.title=value;b.setAttribute('aria-label',label+' '+value);pressed(b,on);keyControl(b,key);b.onclick=action;return b;}
  function cap(s){return s?s.charAt(0).toUpperCase()+s.slice(1):s;}
  function clone(o){return JSON.parse(JSON.stringify(o));}
  function variantKey(v){return String(v||'').toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'');}
  // ---- catalog helpers ----
  function catsIn(r){return (catalog.regions[r]||[]).filter(function(t){return !catalog.categories[t].isSubPart;});}
  function firstCat(r){var c=catsIn(r);for(var i=0;i<c.length;i++){var s=state.layers[c[i]],it=s&&catalog.items[s.stem];if(it&&it.region===r)return c[i];}return c.length?c[0]:null;}
  function frameLabel(t){return FRAME_LABEL[t]||FRAME_LABEL.male;}
  function baseTags(){var s=new Set();if(state.bodyBase)s.add(state.bodyBase);if(state.bodyBase==='human')s.add('human');s.add('adult');return s;}
  function tagUnion(){var s=baseTags();for(var k in state.layers){var it=catalog.items[state.layers[k].stem];if(it)(it.tags||[]).forEach(function(x){s.add(x);});}return s;}
  function available(it){
    if(it.policy&&!it.policy.selectable)return {ok:false,why:it.policy.reasonLabel||it.policy.reason||'unavailable'};
    if(it.supportedBodyTypes.indexOf(state.bodyType)<0)return {ok:false,why:'no '+frameLabel(state.bodyType)};
    if(it.requiredTags.length){var u=tagUnion();for(var i=0;i<it.requiredTags.length;i++)if(!u.has(it.requiredTags[i]))return {ok:false,why:'needs '+it.requiredTags[i]};}
    return {ok:true};}
  function namedHex(v){return VARIANT_SWATCH[variantKey(v)]||null;}
  // The game's own part may mean another color by the same word.
  function hexOf(stem,v){var m=catalog.swatches[stem],own=catalog.items[stem]&&catalog.items[stem].isOwn;
    return (own&&m&&m[v])||namedHex(v)||(m&&m[v])||null;}
  function skinName(t){return (catalog.skins&&catalog.skins[t])||t;}
  function isNeeded(cat){return (catalog.needed||[]).indexOf(cat)>=0;}
  function emptyCell(cat,cur){var none=el('button','it none'+(cur?'':' on')),nsq=el('span','sq'),label=catalog.categories[cat].label;
    nsq.textContent='∅';none.appendChild(nsq);none.appendChild(el('span','nm','None'));
    none.setAttribute('aria-label','No '+label);pressed(none,!cur);keyControl(none,'item:'+cat+':none');none.onclick=function(){pickNone(cat);};return none;}
  function skinHex(){return hexOf('body',state.skinTint)||'#b07a46';}
  function itemHex(cat,st,it){
    if(it.matchBodyColor)return skinHex();
    var cur=state.layers[cat];
    return hexOf(st,(cur&&cur.stem===st)?cur.color:(it.variants[0]||''));}
  function thumbUrl(stem,it,color){
    var q=new URLSearchParams({stem:stem,bodyType:state.bodyType,size:'44',characterId:CID});
    if(it.matchBodyColor)q.set('skinTint',state.skinTint); else if(color)q.set('color',color);
    return THUMB_URL+'?'+q.toString();
  }
  // While the drawing service starts again it has no answer. Asked a little later, it has.
  function fillSq(sq, stem, it, color){
    // It has no picture of what they can't have or their body can't wear.
    if((it.policy&&!it.policy.selectable)||it.supportedBodyTypes.indexOf(state.bodyType)<0)return;
    var url=thumbUrl(stem,it,color), tries=0;
    var img=new Image(); img.loading='lazy'; img.decoding='async'; img.alt=''; img.src=url;
    img.onerror=function(){if(++tries>RETRIES)return img.remove();
      setTimeout(function(){if(img.isConnected)img.src=url;},tries*1500);}; sq.appendChild(img);
  }
  function wornInRegion(r){return catsIn(r).some(function(c){var s=state.layers[c],it=s&&catalog.items[s.stem];return !!it&&it.region===r;});}
  function subpartCatsFor(tags){
    var out=[], provider=Array.from(tags||[]);
    Object.keys(catalog.categories).forEach(function(cat){
      var meta=catalog.categories[cat]; if(!meta||!meta.isSubPart)return;
      var stems=meta.stems.filter(function(st){
        var it=catalog.items[st];
        return !!it && available(it).ok && it.requiredTags.some(function(t){return provider.indexOf(t)>=0;});
      });
      if(stems.length)out.push({cat:cat, stems:stems});
    });
    out.sort(function(a,b){return catalog.categories[a.cat].label.localeCompare(catalog.categories[b.cat].label);});
    return out;
  }
  function renderSubpartSections(box, defs){
    defs.forEach(function(def){
      var meta=catalog.categories[def.cat], cur=state.layers[def.cat];
      var sec=el('div','subsec'); sec.appendChild(el('div','subhead',meta.label));
      var grid=el('div','grid');
      if(!isNeeded(def.cat))grid.appendChild(emptyCell(def.cat,cur));
      def.stems.forEach(function(st){grid.appendChild(itemCell(def.cat,st,available(catalog.items[st])));});
      sec.appendChild(grid);
      if(cur){
        var it=catalog.items[cur.stem];
        if(it){
          if(it.matchBodyColor){
            sec.appendChild(el('div','locked','\u{1f512} matches skin — set tint in Base'));
          } else if(it.variants.length > 1){
            var sw=el('div','sw');
            it.variants.forEach(function(v){
              var hx=hexOf(cur.stem,v);
              sw.appendChild(swatchButton(v,hx,v===cur.color,'swatch:'+def.cat+':'+v,meta.label+' color',function(){pushHist();cur.color=v;afterEdit();}));
            });
            sec.appendChild(sw);
          }
        }
      }
      box.appendChild(sec);
    });
  }
  // ---- preview + walk ----
  function previewBody(){return {bodyType:state.bodyType,skinTint:state.skinTint,show_markers:state.showMarkers?'on':'',layers:state.layers};}
  function setStatus(txt,cls){var s=$('status');if(!s)return;s.innerHTML='';s.appendChild(el('span',cls||'live',txt));}
  function previewStalled(refocus){
    var s=$('status');if(!s)return;s.innerHTML='';
    s.appendChild(el('span','err','preview stalled'));
    var b=el('button','mini retry','Retry');b.onclick=function(){setStatus('◌ retrying preview...','live');s.focus();doPreview(true);};
    s.appendChild(b);if(refocus)setTimeout(function(){b.focus();},0);
  }
  function schedule(){clearTimeout(debTimer);debTimer=setTimeout(doPreview,150);if(!saving)setStatus('● live · unsaved','live');}
  function doPreview(refocus,tries){var my=++seq;tries=tries||0;
    fetch('/characters/'+CID+'/preview',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(previewBody())})
      .then(function(r){if(!r.ok)throw 0;return r.blob();})
      .then(function(bl){if(my!==seq||saving)return;var o=URL.createObjectURL(bl);var w=$('pv');w.style.backgroundImage="url('"+o+"')";applyWoka();if(lastBlob)URL.revokeObjectURL(lastBlob);lastBlob=o;setStatus('● live · unsaved','live');})
      .catch(function(){if(my!==seq||saving)return;if(tries>=RETRIES)return previewStalled(!!refocus);
        setTimeout(function(){if(my===seq&&!saving)doPreview(refocus,tries+1);},(tries+1)*1500);});}
  function applyWoka(){var w=$('pv');if(!w||!state)return;var px=FRAME*state.zoom;
    // As large as they are in the town, or as the pane has room for.
    var worn=state.layers.build,own=(worn&&catalog.builds&&catalog.builds[worn.stem])||{};
    var wide=px*(own.width||100)/100,high=px*(own.height||100)/100,room=w.parentNode.clientWidth-24;
    if(room>0&&wide>room){high*=room/wide;wide=room;}
    w.style.width=wide+'px';w.style.height=high+'px';w.style.backgroundSize=(3*wide)+'px '+(4*high)+'px';
    w.style.backgroundPosition=(-(ANIM[state.animI]*wide))+'px '+(-(ROWS[state.facing]*high))+'px';}
  function tick(){if(!state||!state.walk||RM)return;state.animI=(state.animI+1)%ANIM.length;applyWoka();}
  // ---- edits (with undo history over layers + identity) ----
  function snap(){return {layers:clone(state.layers),bodyType:state.bodyType,skinTint:state.skinTint,showMarkers:state.showMarkers};}
  function pushHist(){hist.push(snap());if(hist.length>60)hist.shift();}
  function restore(s){state.layers=clone(s.layers);state.bodyType=s.bodyType;state.skinTint=s.skinTint;state.showMarkers=s.showMarkers;}
  function afterEdit(){schedule();renderRail();renderMain();}
  function pickItem(cat,st){var it=catalog.items[st];if(!available(it).ok)return;pushHist();var cur=state.layers[cat];
    state.layers[cat]={stem:st,color:it.matchBodyColor?'':((cur&&cur.stem===st)?cur.color:(it.variants[0]||''))};afterEdit();}
  function pickNone(cat){if(!state.layers[cat])return;pushHist();delete state.layers[cat];afterEdit();}
  function pickColor(v){var cur=state.layers[state.cat];if(!cur)return;pushHist();cur.color=v;afterEdit();}
  function equipJump(st){var it=catalog.items[st];if(!it||!available(it).ok)return;pushHist();
    state.layers[it.typeName]={stem:st,color:it.matchBodyColor?'':(it.variants[0]||'')};
    state.view='group';state.region=it.region;state.cat=it.typeName;afterEdit();}
  function setBody(t){if(t===state.bodyType)return;pushHist();state.bodyType=t;afterEdit();}
  function setTint(t){if(t===state.skinTint)return;pushHist();state.skinTint=t;afterEdit();}
  function toggleMarker(){pushHist();state.showMarkers=!state.showMarkers;afterEdit();}
  function toggleFav(st){if(FAV.has(st))FAV.delete(st);else FAV.add(st);saveFav();renderRail();renderMain();}
  function undo(){if(!hist.length)return;restore(hist.pop());schedule();renderRail();renderMain();}
  function reset(){pushHist();restore(init);schedule();renderRail();renderMain();}
  function randomize(){pushHist();(catalog.needed||[]).concat(['hair','clothes','legs','shoes','hat']).forEach(function(c){
    var cat=catalog.categories[c];if(!cat)return;var pool=cat.stems.filter(function(s){return available(catalog.items[s]).ok;});
    if(!pool.length)return;var st=pool[Math.floor(Math.random()*pool.length)];var it=catalog.items[st];
    state.layers[c]={stem:st,color:it.matchBodyColor?'':(it.variants[Math.floor(Math.random()*it.variants.length)]||it.variants[0]||'')};});
    afterEdit();}
  // ---- non-preview view controls ----
  function setFacing(d){state.facing=d;applyWoka();renderPrev();}
  function setZoom(z){state.zoom=z;applyWoka();renderPrev();}
  function toggleWalk(){state.walk=!state.walk;if(!state.walk){state.animI=0;applyWoka();}renderPrev();}
  // ---- rail ----
  function railBtn(id,glyph,label,cnt,worn,on,action){var b=el('button','rb'+(on?' on':'')+(action?' utility':''));
    keyControl(b,'rail:'+id);b.setAttribute('aria-label',label+(worn?', worn':(!action&&cnt!=null?', '+cnt:'')));
    if(!action){pressed(b,on);if(on)b.setAttribute('aria-current','page');}
    b.appendChild(el('span','g',glyph));b.appendChild(el('span','t',label));
    if(worn){var w=el('span','w');w.title='worn';w.setAttribute('aria-label','Worn');b.appendChild(w);}else if(cnt!=null)b.appendChild(el('span','n',String(cnt)));
    b.onclick=action||function(){nav(id);};return b;}
  function renderRail(){var r=$('rail'),focusKey=focusedControlKey(r);r.innerHTML='';
    r.appendChild(railBtn('base',GLYPH.base,'Base',null,false,state.view==='base'));
    r.appendChild(railBtn('search',GLYPH.search,'Search',null,false,state.view==='search'));
    r.appendChild(document.createElement('hr'));
    REGS.filter(function(rg){return catsIn(rg).length;}).forEach(function(rg){r.appendChild(railBtn(rg,GLYPH[rg]||'▩',cap(rg),catsIn(rg).length,wornInRegion(rg),state.view==='group'&&state.region===rg));});
    r.appendChild(document.createElement('hr'));
    var fav=railBtn('faves',GLYPH.faves,'Favorites',FAV.size,false,state.view==='faves');fav.classList.add('utility');r.appendChild(fav);
    r.appendChild(railBtn('random','⚄','Randomize',null,false,false,randomize));
    r.appendChild(railBtn('reset','↺','Reset',null,false,false,reset));
    var undoButton=railBtn('undo','⤺','Undo',hist.length,null,false,undo);undoButton.disabled=!hist.length;r.appendChild(undoButton);
    if(focusKey==='rail:undo'&&!hist.length)focusKey='rail:reset';
    restoreControlFocus(r,focusKey);}
  function nav(id){
    if(id==='base'||id==='search'||id==='faves'){state.view=id;}
    else{state.view='group';state.region=id;state.cat=firstCat(id);}
    renderRail();renderMain();}
  // ---- browse pane (dispatch) ----
  function renderMain(){var m=$('main'),focusKey=focusedControlKey(m),entering=renderedView!==state.view;m.innerHTML='';
    if(state.view==='base')renderBase(m);
    else if(state.view==='search')renderSearch(m,entering);
    else if(state.view==='faves')renderFaves(m);
    else renderGroup(m);
    renderedView=state.view;
    restoreControlFocus(m,focusKey);}
  function renderGroup(m){var reg=state.region,cat=state.cat;
    var cr=el('div','crumb');cr.appendChild(document.createTextNode(cap(reg)+' / '));cr.appendChild(el('b',null,cat?catalog.categories[cat].label:'—'));m.appendChild(cr);
    var cats=catsIn(reg);if(cat&&cats.indexOf(cat)<0&&catalog.categories[cat])cats=[cat].concat(cats);
    var chips=el('div','chips');cats.forEach(function(c){var ch=el('button','chip'+(c===cat?' on':''),catalog.categories[c].label);
      pressed(ch,c===cat);keyControl(ch,'chip:'+c);ch.onclick=function(){state.cat=c;renderMain();};chips.appendChild(ch);});m.appendChild(chips);
    var grid=el('div','grid');grid.id='grid';m.appendChild(grid);
    var tray=el('div','tray');tray.id='tray';m.appendChild(tray);
    renderGrid();renderTray();}
  function itemCell(cat,st,gate){var it=catalog.items[st];var cur=state.layers[cat];
    var na=gate&&!gate.ok;var on=cur&&cur.stem===st&&!na;var b=el('button','it'+(on?' on':'')+(na?' na':''));
    var clr=(cur&&cur.stem===st)?cur.color:(it.matchBodyColor?state.skinTint:(it.variants[0]||''));
    b.setAttribute('aria-label',it.name+(clr?', '+skinName(clr):'')+(na?', unavailable: '+gate.why:''));pressed(b,!!on);keyControl(b,'item:'+cat+':'+st);
    if(na){b.appendChild(el('span','badge',gate.why));b.disabled=true;}
    var sq=el('span','sq');var hx=itemHex(cat,st,it);if(hx)b.appendChild(colorDot(hx));fillSq(sq,st,it,clr);b.appendChild(sq);
    b.appendChild(el('span','nm',it.name));
    if(it.forcesShareAlike)b.appendChild(el('span','sa','SA'));
    b.title=it.name+((gate&&!gate.ok)?(' — '+gate.why):'');
    if(!gate||gate.ok)b.onclick=function(){pickItem(cat,st);};return b;}
  function jumpItemCell(st){var it=catalog.items[st],b=itemCell(it.typeName,st,available(it));
    b.title=it.name+' · '+cap(it.region);if(!b.disabled)b.onclick=function(){equipJump(st);};return b;}
  function renderGrid(){var box=$('grid');if(!box)return;box.innerHTML='';var cat=state.cat;if(!cat)return;var cur=state.layers[cat];
    if(!isNeeded(cat))box.appendChild(emptyCell(cat,cur));
    (catalog.categories[cat]?catalog.categories[cat].stems:[]).forEach(function(st){var it=catalog.items[st];if(it&&it.region===state.region)box.appendChild(itemCell(cat,st,available(it)));});}
  function renderTray(){var box=$('tray');if(!box)return;box.innerHTML='';var cat=state.cat;var cur=cat&&state.layers[cat];
    if(!cur){if(cat!=='build')box.appendChild(el('span','note','Pick an item to set its color.'));return;}
    var it=catalog.items[cur.stem];
    if(!it){box.appendChild(el('span','note','Item not in catalog.'));return;}
    var subparts=subpartCatsFor(new Set((it.tags||[]).concat(it.requiredTags||[])));
    var isFav=FAV.has(cur.stem);var fb=el('button','fav'+(isFav?' on':''),isFav?'★ saved':'☆ save to favorites');
    pressed(fb,isFav);keyControl(fb,'favorite:'+cur.stem);fb.setAttribute('aria-label',(isFav?'Remove ':'Add ')+it.name+(isFav?' from favorites':' to favorites'));
    fb.onclick=function(){toggleFav(cur.stem);};box.appendChild(fb);
    if(it.typeName==='build')return;
    box.appendChild(el('div','tl',it.variants.length<2?'Color':('Color · '+it.variants.length)));
    if(it.matchBodyColor){
      box.appendChild(el('div','locked','\u{1f512} matches skin — set tint in Base'));
    } else if(it.variants.length<2){
      box.appendChild(el('span','note','Single finish — no color options.'));
    } else {
      var sw=el('div','sw');it.variants.forEach(function(v){var hx=hexOf(cur.stem,v);
        sw.appendChild(swatchButton(v,hx,v===cur.color,'swatch:'+cat+':'+v,it.name+' color',function(){pickColor(v);}));});box.appendChild(sw);
    }
    if(subparts.length)renderSubpartSections(box,subparts);}
  function renderBase(m){
    m.appendChild(el('div','crumb','Base — frame & skin'));
    m.appendChild(el('div','tl','Frame'));
    var b1=el('div','chips');BODIES.forEach(function(t){var c=el('button','chip'+(t===state.bodyType?' on':''),frameLabel(t));
      pressed(c,t===state.bodyType);keyControl(c,'frame:'+t);c.onclick=function(){setBody(t);};b1.appendChild(c);});m.appendChild(b1);
    m.appendChild(el('div','tl','Skin tint'));
    var sw=el('div','sw');state.tints.forEach(function(t){sw.appendChild(swatchButton(skinName(t),hexOf('body',t)||'#b07a46',t===state.skinTint,'tint:'+t,'Skin tint',function(){setTint(t);}));});m.appendChild(sw);
    if(state.lookGuide&&state.lookGuide.markerBody){var lab=el('label','mklabel');var ck=document.createElement('input');ck.type='checkbox';ck.checked=state.showMarkers;
      keyControl(ck,'markers');ck.onchange=function(){toggleMarker();};lab.appendChild(ck);lab.appendChild(document.createTextNode(' show markers ('+state.lookGuide.markerBody+')'));m.appendChild(lab);}
    var baseSubs=subpartCatsFor(baseTags()); if(baseSubs.length){m.appendChild(el('div','tl','Base-driven details')); renderSubpartSections(m,baseSubs);}
    m.appendChild(el('p','note','Skin tint recolors the body and every skin-matched part (ears, nose, head). Clothing and gear colors are set per item inside each region.'));}
  function renderSearch(m,autoFocus){
    m.appendChild(el('div','crumb','Search all '+catalog.counts.items+' items'));
    var inp=el('input','q');inp.id='q';inp.type='search';inp.placeholder='name or tag…';inp.value=state.search;
    inp.setAttribute('aria-label','Search appearance items');keyControl(inp,'search-input');
    inp.oninput=function(){state.search=inp.value;fillResults();};m.appendChild(inp);
    var grid=el('div','grid');grid.id='sgrid';m.appendChild(grid);fillResults();
    if(autoFocus)setTimeout(function(){try{inp.focus();}catch(e){}},0);}
  function fillResults(){var g=$('sgrid');if(!g)return;g.innerHTML='';var term=state.search.trim().toLowerCase();
    var keys=Object.keys(catalog.items),out=[];
    for(var i=0;i<keys.length&&out.length<80;i++){var st=keys[i],it=catalog.items[st];
      var c=catalog.categories[it.typeName];if(c&&c.isSubPart)continue;
      if(!term||it.name.toLowerCase().indexOf(term)>=0||it.typeName.indexOf(term)>=0||(it.tags||[]).concat(it.presentationTags||[]).join(' ').toLowerCase().indexOf(term)>=0)out.push(st);}
    if(!out.length){g.appendChild(el('span','note','No items match “'+state.search+'”.'));return;}
    out.forEach(function(st){g.appendChild(jumpItemCell(st));});}
  function renderFaves(m){
    m.appendChild(el('div','crumb','Favorites'));
    if(!FAV.size){m.appendChild(el('span','note','Star an item in its color tray to pin it here.'));return;}
    var g=el('div','grid');Array.from(FAV).forEach(function(st){var it=catalog.items[st];if(!it)return;
      g.appendChild(jumpItemCell(st));});m.appendChild(g);}
  // ---- preview controls ----
  function renderPrev(){
    var f=$('facing'),z=$('zoomrow'),focusKey=focusedControlKey(f)||focusedControlKey(z);f.innerHTML='';
    ['down','left','right','up'].forEach(function(d){var b=el('button','mini'+(d===state.facing?' on':''),d);pressed(b,d===state.facing);
      keyControl(b,'facing:'+d);b.setAttribute('aria-label','Face '+d);b.onclick=function(){setFacing(d);};f.appendChild(b);});
    z.innerHTML='';var wk=el('button','mini'+(state.walk?' on':''),'walk');pressed(wk,state.walk);keyControl(wk,'walk');wk.setAttribute('aria-label','Animate walk cycle');wk.onclick=toggleWalk;z.appendChild(wk);
    [1,2,3].forEach(function(n){var b=el('button','mini'+(n===state.zoom?' on':''),n+'×');pressed(b,n===state.zoom);
      keyControl(b,'zoom:'+n);b.setAttribute('aria-label',n+'× preview zoom');b.onclick=function(){setZoom(n);};z.appendChild(b);});
    restoreControlFocus(f,focusKey);restoreControlFocus(z,focusKey);}
  // ---- boot ----
  var sv=$('save');if(sv)sv.onclick=function(){if(!state)return;
    var payload=previewBody();if(STAFF_EDIT){var reasonControl=$('staff-reason'),reason=reasonControl&&reasonControl.value.trim();
      if(!reason){setStatus('Player-visible reason is required.','err');if(reasonControl)reasonControl.focus();return;}
      payload.reason=reason;payload.expectedAppearanceUpdatedAt=expectedAppearanceUpdatedAt;}
    setStatus('◌ compositing…','saved');
    clearTimeout(debTimer);seq++;saving=true;sv.disabled=true;
    function failed(){clearTimeout(debTimer);seq++;saving=false;sv.disabled=false;setStatus('Save failed. Try again.','err');sv.focus();}
    fetch('/characters/'+CID+'/appearance',{method:'POST',redirect:'manual',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})
      .then(function(r){if(r.ok||r.type==='opaqueredirect')location.href=RETURN_HREF;else failed();},failed);};
  try{
    var preview=$('pv'),initialWoka=preview&&preview.getAttribute('data-initial-woka');if(initialWoka)preview.style.backgroundImage='url('+JSON.stringify(initialWoka)+')';
    var rs=await Promise.all([fetch('/creator/catalog.json?characterId='+encodeURIComponent(CID)),fetch('/characters/'+CID+'/appearance.json')]);
    catalog=await rs[0].json();var a=await rs[1].json();expectedAppearanceUpdatedAt=a.appearanceUpdatedAt==null?null:a.appearanceUpdatedAt;
    var AL={torso:'clothes',feet:'shoes',headwear:'hat'},rl=a.layers||{},nl={};for(var k in rl){if(rl[k])nl[AL[k]||k]=rl[k];}
    state={view:'group',region:'body',cat:null,search:'',bodyType:a.bodyType,bodyBase:a.bodyBase||'human',skinTint:a.skinTint,layers:nl,showMarkers:!!a.markerBody,lookGuide:a.lookGuide,tints:a.tints,facing:'down',zoom:3,walk:true,animI:0};
    var startReg='body';for(var i=0;i<REGS.length;i++){if(wornInRegion(REGS[i])){startReg=REGS[i];break;}}
    state.region=startReg;state.cat=firstCat(startReg);
    init=snap();
    renderRail();renderMain();renderPrev();applyWoka();setInterval(tick,190);doPreview();
  }catch(e){var mm=$('main');if(mm){mm.innerHTML='';mm.appendChild(el('span','note','Failed to load the creator. Reload to retry.'));}}
})();`;
}
