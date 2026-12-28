/** Markup and styles of the "Add your art" screen; chat/rp-art.ts fills it in. */
export const ART_CSS = `  h2{font-size:19px;margin-bottom:4px}
  p,b,small,figcaption{overflow-wrap:anywhere}
  .dim,small{color:var(--dim)}
  small{font-size:13px;display:block}
  #add-art{height:100%;display:flex;flex-direction:column}
  body:not([data-state=ok]) :is(#tabs,#steps,#problem,#body,#foot){display:none}
  #tabs,#steps{display:flex;gap:5px;padding:9px 12px;border-bottom:1px solid var(--line);background:var(--strip);flex:none}
  #tabs button,.b{background:var(--panel-2);border:1px solid var(--line-2);border-radius:4px;min-height:38px;padding:5px 11px}
  #tabs button{flex:1 1 auto;color:var(--dim);font-size:13px}
  #tabs button:hover,.b:hover:enabled,.card:hover{border-color:var(--amber)}
  #tabs [aria-current]{color:var(--amber);border-color:var(--amber)}
  #steps{gap:0;list-style:none;padding-block:0}
  #steps li{flex:1}
  #steps button{width:100%;min-height:40px;padding:2px;background:none;border:0;border-bottom:3px solid transparent;
    color:var(--dim);font-size:13px}
  #steps [aria-current]{color:var(--ink);border-color:var(--amber)}
  #problem{padding:8px 12px;color:var(--low);border-bottom:1px solid var(--line)}
  #problem:empty{display:none}
  #body{flex:1;overflow-y:auto;padding:12px;display:grid;gap:12px;align-content:start;scrollbar-color:var(--line-2) transparent}
  #foot{display:flex;gap:9px}
  .main{background:var(--amber);border-color:var(--amber);color:var(--on-amber);font-weight:700}
  .main:hover:enabled{background:var(--amber-hover)}
  #foot .main{flex:1;min-height:44px}
  .row{display:flex;flex-wrap:wrap;gap:7px}
  .two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
  .drop{display:grid;gap:3px;justify-items:center;text-align:center;border:2px dashed var(--line-2);border-radius:6px;
    padding:34px 14px;background:var(--bg);cursor:pointer}
  .drop b{font:400 18px/1.2 var(--heading)}
  .drop:hover,.drop.on,.drop:focus-within{border-color:var(--amber)}
  .drop input{position:absolute;opacity:0;width:1px;height:1px}
  .note{background:var(--note);border:1px solid var(--line-2);border-radius:4px;padding:8px 10px}
  canvas{display:block;width:100%;image-rendering:pixelated;border-radius:3px}
  figure canvas,figure img{width:100%;aspect-ratio:1;object-fit:contain;border-radius:3px;display:block;
    background:repeating-conic-gradient(#55504a 0 25%,#6a645c 0 50%) 0 0/16px 16px}
  figure canvas{image-rendering:auto}
  figure canvas.game{image-rendering:pixelated;background:none}
  figcaption{color:var(--dim);font-size:13px;margin-top:4px}
  .tap{cursor:crosshair}
  .card{background:var(--bg);border:2px solid var(--line);border-radius:5px;padding:7px;text-align:center}
  .card[aria-pressed=true]{border-color:var(--amber);background:var(--panel-2)}
  .card canvas{margin-bottom:6px}
  label.field{display:grid;gap:4px}
  input[type=text]{width:100%;background:var(--well);border:1px solid var(--line-2);border-radius:4px;padding:8px 10px;min-height:40px}
  input[type=range]{width:100%;accent-color:var(--amber);height:30px}
  label.tick{display:flex;gap:9px;align-items:center;min-height:38px;cursor:pointer}
  input[type=checkbox]{accent-color:var(--amber);width:18px;height:18px;flex:none}
  .art{display:grid;grid-template-columns:64px 1fr;gap:12px;align-items:start;background:var(--bg);
    border:1px solid var(--line);border-radius:4px;padding:10px}
  .art img{width:64px;height:64px;object-fit:contain;image-rendering:pixelated}
  .art>div{display:grid;gap:4px;justify-items:start}
  .art b,.sent b{font:400 17px/1.2 var(--heading)}
  .art .row{margin-top:5px}
  .off img{opacity:.45}
  .tag{border:1px solid;border-radius:3px;padding:1px 7px;font-size:12px}
  .approved{color:var(--ok)}
  .waiting{color:var(--amber)}
  .turned_down{color:var(--low)}
  .sent{display:grid;gap:9px;background:var(--bg);border:1px solid var(--line);border-radius:4px;padding:11px}
  @media(min-device-width:768px){header{min-height:55px;padding:9px 12px}}
  @media(max-device-width:767px),(pointer:coarse){
    #tabs button,.b,#steps button,input[type=text]{min-height:44px}
    input[type=text]{font-size:16px}
    input[type=checkbox]{width:24px;height:24px}
  }
`;

export const ART_BODY = `<div id="add-art">
  <header><h1>Add your art</h1></header>
  <nav id="tabs" aria-label="Pages"></nav>
  <ol id="steps" aria-label="Steps"></ol>
  <div id="problem" role="alert"></div>
  <main id="body"></main>
  <div id="message" role="status"></div>
  <footer id="foot"></footer>
</div>`;
