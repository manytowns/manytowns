/**
 * Shared client-side room-map canvas used by manager placement workflows.
 *
 * The server-owned Buildings endpoints remain the single source for room
 * dimensions, tile layers, and proxied tileset art. Consumers draw their own
 * overlays on top of drawBase(); they do not duplicate the backdrop renderer
 * or its pointer-to-tile conversion.
 */
export const ROOM_MAP_CANVAS_SCRIPT = `<script>
(function(){
  "use strict";
  var TONE_COLORS=["#14110d","#1d1811","#262017","#2f2317"];
  var FLIP_H=0x80000000,FLIP_V=0x40000000,FLIP_D=0x20000000,GID_MASK=0x1fffffff;

  function fitCanvas(cv){
    var ctx=cv.getContext("2d"),dpr=Math.min(2,window.devicePixelRatio||1);
    var w=cv.clientWidth||360,h=cv.clientHeight||200;
    cv.width=w*dpr;cv.height=h*dpr;ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,w,h);return {ctx:ctx,w:w,h:h};
  }
  function hash(x,y){
    var h=x*374761393+y*668265263;h=(h^(h>>13))*1274126177;
    return ((h^(h>>16))>>>0)/4294967295;
  }
  function buildBackdrop(body,images){
    var off=document.createElement("canvas");
    off.width=body.cols*body.tileWidth;off.height=body.rows*body.tileWidth;
    var ctx=off.getContext("2d");ctx.imageSmoothingEnabled=false;
    var sets=body.tilesets.slice().sort(function(a,b){return a.firstgid-b.firstgid;});
    function setFor(gid){
      var found=null;
      for(var i=0;i<sets.length;i++){if(sets[i].firstgid<=gid)found=sets[i];else break;}
      return found;
    }
    body.layers.forEach(function(layer){
      for(var i=0;i<layer.data.length;i++){
        var raw=layer.data[i];if(!raw)continue;
        var gid=raw&GID_MASK,ts=setFor(gid);if(!ts)continue;
        var img=images[ts.imageIndex];if(!img)continue;
        var local=gid-ts.firstgid,cols=ts.columns,m=ts.margin||0,sp=ts.spacing||0;
        var sx=m+(local%cols)*(ts.tileWidth+sp);
        var sy=m+Math.floor(local/cols)*(ts.tileHeight+sp);
        var dx=(i%body.cols)*body.tileWidth;
        var dy=Math.floor(i/body.cols)*body.tileWidth;
        var flipH=!!(raw&FLIP_H),flipV=!!(raw&FLIP_V);
        if(flipH||flipV||(raw&FLIP_D)){
          ctx.save();ctx.translate(dx+body.tileWidth/2,dy+body.tileWidth/2);
          ctx.scale(flipH?-1:1,flipV?-1:1);
          ctx.drawImage(img,sx,sy,ts.tileWidth,ts.tileHeight,
            -body.tileWidth/2,-body.tileWidth/2,body.tileWidth,body.tileWidth);
          ctx.restore();
        }else{
          ctx.drawImage(img,sx,sy,ts.tileWidth,ts.tileHeight,
            dx,dy,body.tileWidth,body.tileWidth);
        }
      }
    });
    return off;
  }
  function loadTilesetImages(roomId,body,done){
    var images=new Array(body.tilesets.length),pending=body.tilesets.length,failed=false;
    if(!pending){done(null);return;}
    body.tilesets.forEach(function(ts){
      var img=new Image();
      img.onload=function(){images[ts.imageIndex]=img;if(--pending===0)done(failed?null:images);};
      img.onerror=function(){failed=true;if(--pending===0)done(null);};
      img.src="/manager/buildings/room-tileset.png?room="+
        encodeURIComponent(roomId)+"&i="+ts.imageIndex;
    });
  }
  function create(options){
    var cv=options.canvas,label=options.label;
    var roomId=options.roomId,roomPath=options.roomPath,generation=0;
    var room={
      cols:options.fallbackCols||30,rows:options.fallbackRows||18,
      tones:null,backdrop:null,available:false
    };
    function geometry(){
      var pad=8;
      var cell=Math.min((cv.clientWidth-pad*2)/room.cols,(cv.clientHeight-pad*2)/room.rows);
      return {cell:cell,ox:(cv.clientWidth-cell*room.cols)/2,
        oy:(cv.clientHeight-cell*room.rows)/2};
    }
    function size(minHeight,maxHeight){
      cv.style.height=Math.max(minHeight,Math.min(maxHeight,
        (cv.clientWidth/room.cols)*room.rows))+"px";
    }
    function drawBase(){
      var f=fitCanvas(cv),ctx=f.ctx,g=geometry();
      var cell=g.cell,ox=g.ox,oy=g.oy,gw=cell*room.cols,gh=cell*room.rows;
      if(room.backdrop){
        ctx.imageSmoothingEnabled=false;ctx.drawImage(room.backdrop,ox,oy,gw,gh);
        ctx.fillStyle="rgba(8,6,4,.38)";ctx.fillRect(ox,oy,gw,gh);
      }else{
        for(var r=0;r<room.rows;r++)for(var c=0;c<room.cols;c++){
          var tone;
          if(room.tones){tone=TONE_COLORS[+room.tones[r*room.cols+c]||0];}
          else{var n=hash(c,r);tone=n>.9?"#241d14":n>.7?"#1f1a12":"#1b160f";}
          ctx.fillStyle=tone;ctx.fillRect(ox+c*cell,oy+r*cell,cell+.5,cell+.5);
        }
      }
      ctx.strokeStyle="rgba(217,154,61,.09)";ctx.lineWidth=1;
      for(var gc=0;gc<=room.cols;gc++){
        ctx.beginPath();ctx.moveTo(ox+gc*cell,oy);ctx.lineTo(ox+gc*cell,oy+gh);ctx.stroke();
      }
      for(var gr=0;gr<=room.rows;gr++){
        ctx.beginPath();ctx.moveTo(ox,oy+gr*cell);ctx.lineTo(ox+gw,oy+gr*cell);ctx.stroke();
      }
      ctx.strokeStyle="rgba(120,100,70,.9)";ctx.lineWidth=1.5;
      ctx.strokeRect(ox,oy,gw,gh);
      return {ctx:ctx,cell:cell,ox:ox,oy:oy,gw:gw,gh:gh};
    }
    function tileFromPointer(e,width,depth){
      var r=cv.getBoundingClientRect(),g=geometry();
      return {
        x:Math.round((e.clientX-r.left-g.ox)/g.cell-(width||1)/2),
        y:Math.round((e.clientY-r.top-g.oy)/g.cell-(depth||1)/2)
      };
    }
    function unavailable(){
      room.available=false;
      if(label)label.textContent=options.labelPrefix+" · layout unavailable · "+roomPath;
    }
    function setRoom(nextRoomId,nextRoomPath){
      generation++;roomId=nextRoomId;roomPath=nextRoomPath;
      room.cols=options.fallbackCols||30;room.rows=options.fallbackRows||18;
      room.tones=null;room.backdrop=null;room.available=false;
    }
    function load(done){
      var loadGeneration=generation,loadRoomId=roomId,loadRoomPath=roomPath;
      fetch("/manager/buildings/room-map.json?room="+encodeURIComponent(loadRoomId),
        {credentials:"same-origin"})
        .then(function(res){return res.ok?res.json():null;})
        .then(function(body){
          if(loadGeneration!==generation)return;
          var shaped=body&&body.available&&Number.isInteger(body.cols)&&
            Number.isInteger(body.rows)&&typeof body.tones==="string"&&
            body.tones.length===body.cols*body.rows;
          if(!shaped){unavailable();done(false);return;}
          room.cols=body.cols;room.rows=body.rows;room.tones=body.tones;
          room.backdrop=null;room.available=true;
          if(label)label.textContent=options.labelPrefix+" · "+body.cols+"×"+
            body.rows+" · "+loadRoomPath;
          done(true);
          if(Array.isArray(body.layers)&&Array.isArray(body.tilesets)&&
            body.tilesets.length&&Number.isInteger(body.tileWidth)){
            loadTilesetImages(loadRoomId,body,function(images){
              if(!images||loadGeneration!==generation)return;
              try{room.backdrop=buildBackdrop(body,images);}catch(e){return;}
              if(options.onBackdrop)options.onBackdrop();
            });
          }
        })
        .catch(function(){
          if(loadGeneration!==generation)return;
          unavailable();done(false);
        });
    }
    return {room:room,geometry:geometry,size:size,drawBase:drawBase,
      tileFromPointer:tileFromPointer,setRoom:setRoom,load:load};
  }
  window.ManytownsRoomMap={create:create};
})();
</script>`;
