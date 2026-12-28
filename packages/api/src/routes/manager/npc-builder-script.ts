/**
 * The builder page's own script. String.raw, so a backslash in it reaches the
 * browser as written.
 *
 * It works on cards rather than the studio's steps: a walk and the wait after it
 * are one card, so the numbers on the map are the numbers in the list.
 */
export const NPC_BUILDER_SCRIPT = String.raw`<script>
(function(){
"use strict";
var $=function(id){return document.getElementById(id);};
var data=JSON.parse($("nb-data").textContent),form=$("nb-form"),field=form.elements.stepsJson;
var canvas=$("nb-canvas"),wrap=$("nb-map"),banner=$("nb-banner"),list=$("nb-steps"),problem=$("nb-problem");
var cards=toCards(JSON.parse(field.value)),picking=null,chosen=-1,ground=null,ready=false,unread=false,dirty=false;
var view={scale:0,x:0,y:0},props=[],playing=null,routes={};
// The spot picked on the Maps page: where the first step goes.
var asked=cards.length?null:data.at||null;
var map=window.ManytownsRoomMap.create({canvas:canvas,label:null,labelPrefix:"",roomId:"",roomPath:"",
  onBackdrop:function(){draw();}});

// ---- cards and steps ----
function toCards(steps){
  var out=[];
  steps.forEach(function(step){
    var last=out[out.length-1];
    if(step.type==="wait"&&last&&last.type==="walk"&&!last.stay){last.stay=step.seconds;return;}
    var card=Object.assign({},step);if(card.type==="walk")card.stay=0;out.push(card);
  });
  return out;
}
function toSteps(){
  var out=[];
  cards.forEach(function(card){
    if(card.type!=="walk"){out.push(card);return;}
    out.push({type:"walk",x:card.x,y:card.y});
    if(card.stay)out.push({type:"wait",seconds:card.stay});
  });
  return out;
}
function placed(card){return typeof card.x==="number";}
function hasLamps(){return cards.some(function(card){return card.type==="look-after-lamps";});}
function add(card){
  var at=hasLamps()?cards.length-1:cards.length;
  cards.splice(at,0,card);return at;
}
function fresh(type){
  if(type==="walk")return {type:"walk",x:null,y:null,stay:10};
  if(type==="say")return {type:"say",message:"",radius:"normal"};
  if(type==="wait")return {type:"wait",seconds:60};
  if(type==="look-after-lamps")return {type:"look-after-lamps",lighting:"",dousing:""};
  var near=lastSpot();
  return near?zone(near.x,near.y,5,5):{type:"wait-for-passerby",x:null,y:null,w:5,h:5};
}
function lastSpot(){
  for(var i=cards.length-1;i>=0;i--)if(cards[i].type==="walk"&&placed(cards[i]))return cards[i];
  return null;
}
function zone(x,y,w,h){
  return {type:"wait-for-passerby",x:Math.max(0,x-Math.floor(w/2)),y:Math.max(0,y-Math.floor(h/2)),w:w,h:h};
}

// ---- the list ----
function el(tag,props,kids){
  var node=document.createElement(tag);
  Object.keys(props||{}).forEach(function(key){
    if(key==="on")Object.keys(props.on).forEach(function(name){node.addEventListener(name,props.on[name]);});
    else if(key in node)node[key]=props[key];else node.setAttribute(key,props[key]);
  });
  (kids||[]).forEach(function(kid){node.append(kid);});
  return node;
}
function choice(label,value,options,change){
  if(!options.some(function(o){return o[0]===value;}))options=options.concat([[value,String(value)]]);
  var select=el("select",{"aria-label":label,on:{change:function(){change(select.value);changed();}}},
    options.map(function(o){return el("option",{value:o[0],textContent:o[1]});}));
  select.value=value;return select;
}
var TITLES={walk:"Go to a spot",say:"Say something",wait:"Wait a while",
  "wait-for-someone":"Wait until somebody is near","wait-for-passerby":"Wait for somebody to come by",
  "look-after-lamps":"Look after the lamps"};
var HEARD=[["near","only people right beside them hear"],["normal","people a few steps away hear"],
  ["far","people ten steps away hear"]];
function minutes(card,key,none){
  var secs=card[key],unit=secs&&secs%60===0?60:1;
  var number=el("input",{type:"number",min:none?0:1,step:1,value:secs/unit,"aria-label":"How long",inputMode:"numeric"});
  var units=el("select",{"aria-label":"Seconds or minutes"},[el("option",{value:1,textContent:"seconds"}),
    el("option",{value:60,textContent:"minutes"})]);
  units.value=unit;
  function set(){card[key]=Math.min(data.maxWait,Math.max(none?0:1,Math.round(number.value*units.value)||0));changed(true);}
  number.addEventListener("input",set);units.addEventListener("change",set);
  return [number,units];
}
function body(card,i){
  if(card.type==="walk"){
    return [el("button",{type:"button",className:"mini-btn"+(placed(card)?"":" mini-btn-primary"),
      textContent:picking&&picking.card===card?"Tap the map…":placed(card)?"Move the spot":"Pick the spot on the map",
      on:{click:function(){pick({card:card});}}}),"and stay"].concat(minutes(card,"stay",true));
  }
  if(card.type==="say"){
    return [el("textarea",{value:card.message,maxLength:data.maxLine,placeholder:"What do they say?","aria-label":"What they say",
      on:{input:function(e){card.message=e.target.value;changed(true);}}}),
      choice("Who hears it",card.radius,HEARD,function(v){card.radius=v;})];
  }
  if(card.type==="wait")return minutes(card,"seconds");
  if(card.type==="wait-for-someone"){
    return [choice("How near",card.radius,[["near","right beside them"],["normal","a few steps away"],
      ["far","ten steps away"]],function(v){card.radius=v;}),el("span",{className:"dim",
      textContent:"Goes on after 5 minutes if nobody comes."})];
  }
  if(card.type==="wait-for-passerby"){
    var sizes=[["3","very close (3 tiles)"],["5","close (5 tiles)"],["9","across the street (9 tiles)"],
      ["15","a wide area (15 tiles)"]];
    var size=card.w===card.h?String(card.w):card.w+" by "+card.h+" tiles";
    return [choice("How big the area is",size,sizes,function(v){
      var n=+v;if(!n)return;
      if(placed(card))Object.assign(card,zone(card.x+Math.floor(card.w/2),card.y+Math.floor(card.h/2),n,n));
      else{card.w=n;card.h=n;}
    }),el("button",{type:"button",className:"mini-btn"+(placed(card)?"":" mini-btn-primary"),
      textContent:picking&&picking.card===card?"Tap the map…":placed(card)?"Move the area":"Pick the area on the map",
      on:{click:function(){pick({card:card});}}}),
      el("span",{className:"dim",textContent:"The blue square on the map. Goes on after 15 minutes if nobody comes."})];
  }
  return [["lighting","What they say setting out at dusk (or leave it empty)"],
    ["dousing","What they say setting out at dawn (or leave it empty)"]].map(function(part){
      return el("textarea",{value:card[part[0]],maxLength:data.maxLine,placeholder:part[1],"aria-label":part[1],
        on:{input:function(e){card[part[0]]=e.target.value;changed(true);}}});
    }).concat(el("span",{className:"dim",textContent:(ground?ground.lamps.length+" lamps in this place. ":"")+
      "They go to each by themselves, and never finish, so this comes last."}));
}
function icon(text,label,off,act){
  return el("button",{type:"button",className:"mini-btn",textContent:text,"aria-label":label,title:label,disabled:off,
    on:{click:act}});
}
function render(){
  list.replaceChildren.apply(list,cards.map(function(card,i){
    var last=cards.length-1,lamps=card.type==="look-after-lamps";
    var swap=function(by){return function(){var t=cards[i];cards[i]=cards[i+by];cards[i+by]=t;changed();};};
    return el("li",{className:chosen===i?"on":""},[
      el("div",{className:"nb-head"},[el("span",{className:"num",textContent:i+1}),
        el("b",{textContent:TITLES[card.type]}),
        icon("↑","Do this earlier",i===0||lamps,swap(-1)),
        icon("↓","Do this later",i===last||cards[i+1].type==="look-after-lamps",swap(1)),
        icon("✕","Remove this step",false,function(){
          cards.splice(i,1);if(picking&&picking.card===card)pick(null);chosen=-1;changed();})]),
      el("div",{className:"nb-body"},body(card,i))]);
  }));
  $("nb-starters").hidden=cards.length>0;$("nb-add").hidden=cards.length===0;
  $("nb-add").querySelector("[data-add=look-after-lamps]").hidden=hasLamps();
  $("nb-again").textContent=!cards.length?"":hasLamps()?"":
    "Then they start again from 1, for as long as they are about.";
  $("nb-play").hidden=!cards.some(placed);
}
function changed(keepList){
  dirty=true;stop();problem.hidden=true;field.value=JSON.stringify(toSteps());
  if(!keepList)render();draw();
}

// ---- picking spots ----
function say(text,bad,done){
  banner.classList.toggle("bad",!!bad);banner.firstElementChild.textContent=text;
  banner.lastElementChild.hidden=!done;
}
function hint(){
  if(unread){say("The map of this place can't be read right now. Try again in a minute.",true);return;}
  if(!ready){say("Loading the map…");return;}
  if(picking&&picking.many){
    say(cards.some(placed)?"Tap the next spot, or press Done.":"Tap the first spot on the map.",false,cards.some(placed));
  }else if(picking)say(picking.card.type==="walk"?"Tap the map where they should go.":"Tap the middle of the area.");
  else if(!cards.length&&asked)say("Pick what they do. They start at the ring.");
  else if(!cards.length)say("Drag to look around, pinch or scroll to zoom.");
  else say("Drag a number to move it.");
}
function pick(next){
  picking=next;wrap.classList.toggle("picking",!!next);
  if(next&&next.card)chosen=cards.indexOf(next.card);
  if(next&&wrap.getBoundingClientRect().top<-20)wrap.scrollIntoView({behavior:"smooth",block:"start"});
  hint();render();draw();
}
function walkable(x,y){
  if(x<0||y<0||x>=map.room.cols||y>=map.room.rows)return false;
  return !ground||ground.walk[y*ground.cols+x]==="1";
}
function put(card,x,y){
  if(card.type==="wait-for-passerby"){Object.assign(card,zone(x,y,card.w,card.h));return true;}
  if(!walkable(x,y)){
    say("They can't get there. Pick a spot that isn't shaded.",true,picking&&picking.many&&cards.some(placed));return false;
  }
  card.x=x;card.y=y;
  // The area a greeter watches starts out around the spot they stand on.
  cards.forEach(function(other){
    if(other.type==="wait-for-passerby"&&!placed(other))Object.assign(other,zone(x,y,other.w,other.h));
  });
  return true;
}
function tapped(tile,px){
  if(!ready)return;
  if(!picking){
    var hit=markerAt(px);
    if(hit<0){if(cards.length)say("To add a spot here, press “+ Go to a spot” first.");return;}
    chosen=hit;render();draw();list.children[hit].scrollIntoView({behavior:"smooth",block:"nearest"});return;
  }
  if(picking.many){
    var card=fresh("walk");
    if(put(card,tile.x,tile.y)){chosen=add(card);changed();hint();}
    return;
  }
  if(put(picking.card,tile.x,tile.y)){changed();pick(null);}
}
/** Taps the spot they were asked for, once there is a step and a map to put it on. */
function useAsked(){
  if(!asked||!ready||!picking)return;
  var spot=asked;asked=null;tapped(spot);draw();
}
var STARTS={
  stand:function(){cards=[Object.assign(fresh("walk"),{stay:3600})];pick({card:cards[0]});},
  round:function(){cards=[];pick({many:true});},
  greet:function(){
    cards=[Object.assign(fresh("walk"),{stay:0}),fresh("wait-for-passerby"),fresh("say")];pick({card:cards[0]});},
  lamps:function(){
    cards=[Object.assign(fresh("walk"),{stay:0}),fresh("look-after-lamps")];pick({card:cards[0]});
    say("Tap where they wait between rounds.");}
};
document.querySelectorAll("[data-start]").forEach(function(button){
  button.addEventListener("click",function(){STARTS[button.dataset.start]();dirty=true;useAsked();});
});
document.querySelectorAll("[data-add]").forEach(function(button){
  button.addEventListener("click",function(){
    if(cards.length>=data.maxSteps)return;
    var card=fresh(button.dataset.add);chosen=add(card);changed();
    if("x" in card&&!placed(card))pick({card:card});
    else{pick(null);chosen=cards.indexOf(card);render();
      var first=list.children[chosen].querySelector("textarea,input");if(first)first.focus();}
  });
});
banner.lastElementChild.addEventListener("click",function(){pick(null);});

// ---- the way they walk ----
function route(a,b){
  var key=[a.x,a.y,b.x,b.y].join();if(key in routes)return routes[key];
  if(!ground)return routes[key]=[a,b];
  var cols=ground.cols,goal=b.y*cols+b.x,cost={},from={},queue=[a.y*cols+a.x];cost[queue[0]]=0;
  for(var n=0;n<queue.length;n++){
    var cell=queue[n],x=cell%cols,y=(cell-x)/cols;
    for(var dy=-1;dy<=1;dy++)for(var dx=-1;dx<=1;dx++){
      if(!dx&&!dy||!walkable(x+dx,y+dy))continue;
      if(dx&&dy&&(!walkable(x+dx,y)||!walkable(x,y+dy)))continue;
      var next=(y+dy)*cols+x+dx,total=cost[cell]+(dx&&dy?1.4:1);
      if(next in cost&&cost[next]<=total+1e-9)continue;
      if(goal in cost&&total>=cost[goal])continue;
      cost[next]=total;from[next]=cell;queue.push(next);
    }
  }
  if(!(goal in cost))return routes[key]=[a,b];
  var path=[];for(var at=goal;at!==undefined;at=from[at])path.unshift({x:at%cols,y:Math.floor(at/cols)});
  return routes[key]=path;
}
function legs(){
  var spots=cards.filter(function(card){return card.type==="walk"&&placed(card);}),out=[];
  if(ground&&spots.length)out.push({path:route(ground.start,spots[0]),faint:true});
  for(var i=1;i<spots.length;i++)out.push({path:route(spots[i-1],spots[i])});
  if(spots.length>1&&!hasLamps())out.push({path:route(spots[spots.length-1],spots[0])});
  return out;
}

// ---- drawing ----
function toPx(x,y){return {x:view.x+x*view.scale,y:view.y+y*view.scale};}
function fit(){return Math.min(canvas.clientWidth/map.room.cols,canvas.clientHeight/map.room.rows);}
function hold(){
  var w=map.room.cols*view.scale,h=map.room.rows*view.scale,cw=canvas.clientWidth,ch=canvas.clientHeight;
  view.x=w<=cw?(cw-w)/2:Math.min(0,Math.max(cw-w,view.x));
  view.y=h<=ch?(ch-h)/2:Math.min(0,Math.max(ch-h,view.y));
}
function zoom(to,px,py){
  to=Math.min(64,Math.max(fit(),to));
  view.x=px-(px-view.x)*to/view.scale;view.y=py-(py-view.y)*to/view.scale;view.scale=to;hold();draw();
}
function look(x,y,scale){
  view.scale=Math.max(fit(),scale);view.x=canvas.clientWidth/2-(x+.5)*view.scale;
  view.y=canvas.clientHeight/2-(y+.5)*view.scale;hold();draw();
}
function line(ctx,path){
  ctx.beginPath();
  path.forEach(function(p,i){var at=toPx(p.x+.5,p.y+.5);if(i)ctx.lineTo(at.x,at.y);else ctx.moveTo(at.x,at.y);});
}
function disc(ctx,at,r,fill,text){
  ctx.beginPath();ctx.arc(at.x,at.y,r,0,7);ctx.fillStyle=fill;ctx.fill();
  ctx.lineWidth=2;ctx.strokeStyle="#0d0b09";ctx.stroke();
  if(!text)return;
  ctx.fillStyle="#1a1208";ctx.font="700 "+Math.round(r*1.15)+"px sans-serif";
  ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(text,at.x,at.y+.5);
}
/** Cards that share a tile sit side by side, so every number can be read and grabbed. */
function markers(){
  var seen={};
  return cards.map(function(card){
    if(card.type!=="walk"||!placed(card))return null;
    var key=card.x+","+card.y,n=seen[key]=(seen[key]||0)+1,at=toPx(card.x+.5,card.y+.5);
    return {x:at.x+(n-1)*20,y:at.y};
  });
}
function markerAt(px){
  var found=-1,best=22;
  markers().forEach(function(at,i){
    if(!at)return;var d=Math.hypot(at.x-px.x,at.y-px.y);if(d<best){best=d;found=i;}
  });
  return found;
}
function draw(){
  var dpr=Math.min(2,window.devicePixelRatio||1),w=canvas.clientWidth,h=canvas.clientHeight,ctx=canvas.getContext("2d");
  if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
    canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);}
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
  if(!ready)return;
  var s=view.scale,cols=map.room.cols,rows=map.room.rows,o=toPx(0,0);
  ctx.imageSmoothingEnabled=s<32;
  if(map.room.backdrop)ctx.drawImage(map.room.backdrop,o.x,o.y,cols*s,rows*s);
  else{ctx.fillStyle="#262017";ctx.fillRect(o.x,o.y,cols*s,rows*s);}
  var px=ground?s/ground.tileWidth:1;
  props.forEach(function(p){
    if(p.img.naturalWidth)ctx.drawImage(p.img,o.x+p.x*px,o.y+p.y*px,p.img.naturalWidth*px,p.img.naturalHeight*px);
  });
  if(ground&&(!map.room.backdrop||picking&&(picking.many||picking.card.type==="walk"))){
    ctx.fillStyle="rgba(10,6,4,.62)";
    for(var r=Math.max(0,Math.floor(-o.y/s));r<Math.min(rows,(h-o.y)/s);r++){
      for(var c=0,from=-1;c<=cols;c++){
        var shut=c<cols&&ground.walk[r*cols+c]!=="1";
        if(shut&&from<0)from=c;
        if(!shut&&from>=0){ctx.fillRect(o.x+from*s,o.y+r*s,(c-from)*s,s+.5);from=-1;}
      }
    }
  }
  if(ground&&hasLamps())ground.lamps.forEach(function(lamp){
    var at=toPx(lamp.x+.5,lamp.y+.5),glow=ctx.createRadialGradient(at.x,at.y,0,at.x,at.y,Math.max(12,s*1.4));
    glow.addColorStop(0,"rgba(255,214,120,.95)");glow.addColorStop(.35,"rgba(255,190,80,.5)");glow.addColorStop(1,"rgba(255,180,60,0)");
    ctx.fillStyle=glow;ctx.fillRect(at.x-s*1.5-12,at.y-s*1.5-12,s*3+24,s*3+24);
  });
  cards.forEach(function(card){
    if(card.type!=="wait-for-passerby"||!placed(card))return;
    var at=toPx(card.x,card.y);ctx.fillStyle="rgba(120,180,230,.25)";ctx.fillRect(at.x,at.y,card.w*s,card.h*s);
    ctx.lineWidth=2;ctx.strokeStyle="rgba(150,200,240,.95)";ctx.strokeRect(at.x,at.y,card.w*s,card.h*s);
  });
  ctx.lineJoin="round";ctx.lineCap="round";
  legs().forEach(function(leg){
    line(ctx,leg.path);ctx.setLineDash([]);ctx.lineWidth=6;ctx.strokeStyle="rgba(13,11,9,.6)";ctx.stroke();
    line(ctx,leg.path);ctx.setLineDash(leg.faint?[2,8]:[9,7]);ctx.lineWidth=3;
    ctx.strokeStyle=leg.faint?"rgba(216,207,192,.85)":"#e6ad55";ctx.stroke();ctx.setLineDash([]);
  });
  if(ground&&cards.some(placed)){
    var gate=toPx(ground.start.x+.5,ground.start.y+.5);disc(ctx,gate,6,"#d8cfc0");
    ctx.font="600 12px sans-serif";ctx.textAlign="center";ctx.textBaseline="bottom";ctx.lineWidth=3;
    ctx.strokeStyle="rgba(13,11,9,.85)";ctx.strokeText("comes in here",gate.x,gate.y-9);
    ctx.fillStyle="#d8cfc0";ctx.fillText("comes in here",gate.x,gate.y-9);
  }
  markers().forEach(function(at,i){if(at)disc(ctx,at,chosen===i?15:12,chosen===i?"#ffd08a":"#e6ad55",String(i+1));});
  if(asked){
    var ring=toPx(asked.x+.5,asked.y+.5);ctx.beginPath();ctx.arc(ring.x,ring.y,Math.max(9,s*.6),0,7);
    ctx.lineWidth=6;ctx.strokeStyle="rgba(13,11,9,.7)";ctx.stroke();ctx.lineWidth=3;ctx.strokeStyle="#e6ad55";ctx.stroke();
  }
  if(playing)drawPlayer(ctx);
}

// ---- watching it ----
function drawPlayer(ctx){
  var at=toPx(playing.x+.5,playing.y+.5),r=Math.max(7,Math.min(14,view.scale*.45));
  ctx.beginPath();ctx.arc(at.x,at.y-r*1.5,r*.75,0,7);ctx.fillStyle="#f2e3c8";ctx.fill();ctx.lineWidth=2;ctx.strokeStyle="#0d0b09";ctx.stroke();
  ctx.beginPath();ctx.roundRect(at.x-r*.8,at.y-r*.75,r*1.6,r*1.5,r*.5);ctx.fillStyle="#7da46a";ctx.fill();ctx.stroke();
  if(!playing.text)return;
  ctx.font="13px sans-serif";var words=playing.text.split(/\s+/),rows=[""];
  words.forEach(function(word){
    var next=rows[rows.length-1]+(rows[rows.length-1]?" ":"")+word;
    if(ctx.measureText(next).width>200&&rows[rows.length-1])rows.push(word);else rows[rows.length-1]=next;
  });
  if(rows.length>4)rows=rows.slice(0,4).concat("…");
  var w=Math.max.apply(null,rows.map(function(row){return ctx.measureText(row).width;}))+16,h=rows.length*17+10;
  var x=Math.min(canvas.clientWidth-w-4,Math.max(4,at.x-w/2)),y=Math.max(4,at.y-r*2.6-h);
  ctx.beginPath();ctx.roundRect(x,y,w,h,6);ctx.fillStyle=playing.aloud?"#f4ead6":"rgba(13,11,9,.85)";ctx.fill();
  ctx.fillStyle=playing.aloud?"#1a1208":"#d8cfc0";ctx.textAlign="left";ctx.textBaseline="top";
  rows.forEach(function(row,i){ctx.fillText(row,x+8,y+6+i*17);});
}
function stop(){
  if(!playing)return;cancelAnimationFrame(playing.frame);playing=null;$("nb-play").textContent="▶ Watch it";hint();draw();
}
function span(secs){return secs%60||!secs?secs+" seconds":secs/60+(secs===60?" minute":" minutes");}
function script(){
  var at=null,acts=[];
  function go(to){if(at)acts.push({path:route(at,to)});else if(ground)acts.push({path:route(ground.start,to)});at=to;}
  cards.forEach(function(card){
    if(card.type==="walk"){if(!placed(card))return;go(card);if(card.stay)acts.push({text:"stays "+span(card.stay)});}
    else if(card.type==="say"){if(card.message.trim())acts.push({text:card.message.trim(),aloud:true});}
    else if(card.type==="wait")acts.push({text:"waits "+span(card.seconds)});
    else if(card.type==="look-after-lamps"&&ground&&at){
      acts.push({text:"waits for dusk"});if(card.lighting.trim())acts.push({text:card.lighting.trim(),aloud:true});
      var left=ground.lamps.slice(),home=at;
      while(left.length){
        left.sort(function(a,b){return Math.hypot(a.x-at.x,a.y-at.y)-Math.hypot(b.x-at.x,b.y-at.y);});
        var lamp=left.shift(),spot=beside(lamp);if(spot)go(spot);
      }
      go(home);acts.push({text:"waits for dawn, then puts them out"});
    }else if(card.type!=="look-after-lamps")acts.push({text:"waits for somebody"});
  });
  return acts;
}
function beside(lamp){
  for(var d=0;d<5;d++)for(var dy=d;dy>=-d;dy--)for(var dx=-d;dx<=d;dx++){
    if(walkable(lamp.x+dx,lamp.y+1+dy))return {x:lamp.x+dx,y:lamp.y+1+dy};
  }
  return null;
}
$("nb-play").addEventListener("click",function(){
  if(playing){stop();return;}
  var acts=script();if(!acts.length)return;
  pick(null);say("This is a quick run-through. Waits are cut short.");$("nb-play").textContent="■ Stop";
  var start=acts[0].path?acts[0].path[0]:lastSpot();playing={x:start.x,y:start.y,text:"",aloud:false};
  var i=0,t0=null;
  (function tick(now){
    if(!playing)return;
    if(now!==undefined){
      if(t0===null)t0=now;
      var act=acts[i],spent=(now-t0)/1000;
      if(act.path){
        var far=Math.min(act.path.length-1,spent*14),n=Math.floor(far),a=act.path[n],b=act.path[Math.min(n+1,act.path.length-1)];
        playing.x=a.x+(b.x-a.x)*(far-n);playing.y=a.y+(b.y-a.y)*(far-n);playing.text="";
        var px=toPx(playing.x,playing.y),m=60;
        if(px.x<m||px.y<m||px.x>canvas.clientWidth-m||px.y>canvas.clientHeight-m){
          view.x+=(canvas.clientWidth/2-px.x)*.12;view.y+=(canvas.clientHeight/2-px.y)*.12;hold();}
        if(far>=act.path.length-1){i++;t0=null;}
      }else{playing.text=act.text;playing.aloud=!!act.aloud;if(spent>(act.aloud?2.6:1.4)){i++;t0=null;playing.text="";}}
      draw();if(i>=acts.length){stop();return;}
    }
    playing.frame=requestAnimationFrame(tick);
  })();
});

// ---- moving about the map ----
var fingers={},drag=null;
function local(e){var r=canvas.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};}
function tileAt(p){return {x:Math.floor((p.x-view.x)/view.scale),y:Math.floor((p.y-view.y)/view.scale)};}
canvas.addEventListener("pointerdown",function(e){
  canvas.setPointerCapture(e.pointerId);var p=local(e);fingers[e.pointerId]=p;
  var held=ready&&!picking&&!playing?markerAt(p):-1;
  drag=Object.keys(fingers).length===1?{from:p,at:p,card:held<0?null:cards[held],moved:false}:{pinch:true,moved:true};
});
canvas.addEventListener("pointermove",function(e){
  if(!fingers[e.pointerId]||!ready)return;
  var p=local(e),ids=Object.keys(fingers);
  if(ids.length===2){
    var other=fingers[ids[0]==e.pointerId?ids[1]:ids[0]],old=fingers[e.pointerId];
    var before=Math.hypot(old.x-other.x,old.y-other.y),after=Math.hypot(p.x-other.x,p.y-other.y);
    fingers[e.pointerId]=p;if(before>0)zoom(view.scale*after/before,(p.x+other.x)/2,(p.y+other.y)/2);return;
  }
  fingers[e.pointerId]=p;if(!drag||drag.pinch)return;
  if(!drag.moved&&Math.hypot(p.x-drag.from.x,p.y-drag.from.y)<7)return;
  drag.moved=true;
  if(drag.card){
    var tile=tileAt(p);
    if(walkable(tile.x,tile.y)&&(tile.x!==drag.card.x||tile.y!==drag.card.y)){
      drag.card.x=tile.x;drag.card.y=tile.y;chosen=cards.indexOf(drag.card);changed(true);}
  }else{view.x+=p.x-drag.at.x;view.y+=p.y-drag.at.y;hold();draw();}
  drag.at=p;
});
function lift(e){
  if(!fingers[e.pointerId])return;
  var p=fingers[e.pointerId];delete fingers[e.pointerId];
  if(drag&&!drag.moved&&e.type==="pointerup")tapped(tileAt(p),p);
  else if(drag&&drag.card)render();
  if(!Object.keys(fingers).length)drag=null;
}
canvas.addEventListener("pointerup",lift);canvas.addEventListener("pointercancel",lift);
canvas.addEventListener("wheel",function(e){
  if(!ready)return;e.preventDefault();var p=local(e);zoom(view.scale*Math.exp(-e.deltaY*.0015),p.x,p.y);
},{passive:false});
document.querySelectorAll("[data-zoom]").forEach(function(button){
  button.addEventListener("click",function(){
    var how=button.dataset.zoom,cx=canvas.clientWidth/2,cy=canvas.clientHeight/2;
    zoom(how==="all"?0:view.scale*(how==="in"?1.5:1/1.5),cx,cy);
  });
});
window.addEventListener("resize",function(){if(ready)zoom(view.scale,canvas.clientWidth/2,canvas.clientHeight/2);});

// ---- the place ----
var turn=0;
function open(path){
  var room=data.rooms.find(function(r){return r.path===path;}),mine=++turn;
  ready=false;unread=false;ground=null;props=[];routes={};hint();draw();if(!room)return;
  map.setRoom(room.id,room.path);
  var answer=fetch("/manager/npc-builder/ground.json?room="+encodeURIComponent(room.id),{credentials:"same-origin"})
    .then(function(res){return res.ok?res.json():null;}).catch(function(){return null;});
  map.load(function(found){
    answer.then(function(body){
      if(mine!==turn)return;
      ground=body&&body.available?body:null;
      if(!found&&!ground){unread=true;hint();return;}
      if(ground){map.room.cols=ground.cols;map.room.rows=ground.rows;}
      ready=true;
      props=(ground?ground.props:[]).map(function(p){
        var img=new Image();img.onload=draw;img.src=p.src;return {img:img,x:p.x,y:p.y};});
      var spot=lastSpot()||asked||{x:map.room.cols/2,y:map.room.rows/2};
      look(spot.x,spot.y,16);hint();render();useAsked();
    });
  });
}
if(form.elements.name){
  form.elements.roomPath.addEventListener("change",function(e){
    var lost=cards.some(placed);asked=null;
    cards.forEach(function(card){if("x" in card){card.x=null;card.y=null;}});
    if(!cards.some(function(card){return card.type!=="walk";})&&lost&&cards.length>1)cards=[];
    pick(null);changed();open(e.target.value);
  });
}
form.querySelectorAll("[name=when]").forEach(function(radio){radio.addEventListener("change",hours);});
function hours(){$("nb-hours").hidden=form.elements.when.value!=="daily";}
form.addEventListener("input",function(){dirty=true;});

// ---- saving ----
function fault(){
  if(form.elements.name&&!form.elements.name.value.trim())return ["Give them a name.",form.elements.name];
  if(!cards.length)return ["Pick what they do first.",$("nb-starters")];
  for(var i=0;i<cards.length;i++){
    var card=cards[i],at="Step "+(i+1)+": ";
    if("x" in card&&!placed(card))return [at+"pick the spot on the map.",list.children[i]];
    if(card.type==="say"&&!card.message.trim())return [at+"write what they say.",list.children[i]];
  }
  if(!cards.some(function(card){return card.type==="walk";}))return ["Give them a spot to go to first.",$("nb-add")];
  var spots={};cards.forEach(function(card){if(card.type==="walk")spots[card.x+","+card.y]=1;});
  if(Object.keys(spots).length<2&&cards.every(function(card){return card.type==="say"||card.type==="walk"&&!card.stay;}))
    return ["They would never stop to breathe. Let them stay a while at their spot, or add a wait.",list.children[0]];
  if(form.elements.when.value==="daily"&&!(form.elements.startTime.value&&form.elements.endTime.value))
    return ["Say from when until when they are about.",$("nb-hours")];
  return null;
}
form.addEventListener("submit",function(e){
  var wrong=fault();
  if(!wrong){dirty=false;field.value=JSON.stringify(toSteps());return;}
  e.preventDefault();problem.textContent=wrong[0];problem.hidden=false;
  if(wrong[1].tagName==="LI")wrong[1].classList.add("missing");
  wrong[1].scrollIntoView({behavior:"smooth",block:"center"});if(wrong[1].focus)wrong[1].focus({preventScroll:true});
});
window.addEventListener("beforeunload",function(e){if(dirty)e.preventDefault();});
hours();render();open(form.elements.roomPath.value);
})();
</script>`;
