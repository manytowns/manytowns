/** How darts and arm wrestling look at the game table (game-table.ts). */
export const BAR_GAMES_CSS = `
  :is(.darts,.arms) #pot span{display:block;min-height:20px;color:var(--dim)}
  #felt.darts{display:grid;grid-template:auto minmax(0,1fr) auto/132px minmax(0,1fr)}
  .darts #others{grid-row:1/3;grid-auto-flow:row;align-content:center;gap:4px;padding:8px 0 8px 10px}
  .darts #others:has(.seat:nth-child(3)) .face,.darts #others:has(.seat:nth-child(4)) .bar{display:none}
  .darts #pot{padding:8px 12px 0}
  .darts #me{grid-column:1/-1}
  .range{flex:1;display:grid;grid-template-columns:auto auto;justify-content:center;align-items:center;gap:14px;min-height:0;padding:6px 12px}
  #target{width:min(460px,100%,max(200px,calc(100dvh - 350px)));aspect-ratio:1}
  #target.can{cursor:crosshair}
  #target svg{display:block;width:100%;height:100%;overflow:visible}
  #target .rim{fill:#17120f;stroke:#000;stroke-width:1}
  #target path:is(.dark,.light,.red,.green),#target circle:is(.red,.green){stroke:#8d8577;stroke-width:.7}
  #target .dark{fill:#1f1a17}
  #target .light{fill:#e6d7b4}
  #target .red{fill:#a93a26}
  #target .green{fill:#2f6b46}
  #target text{fill:#f0e6d2;font:13px/1 var(--heading);text-anchor:middle;dominant-baseline:central}
  .dart .shaft{fill:none;stroke:#f4efe4;stroke-width:3;stroke-linecap:round}
  .dart .edge{fill:none;stroke:#111;stroke-width:5.6;stroke-linecap:round}
  .dart .flight{fill:#4fb3d9;stroke:#0d1a20;stroke-width:1.4;stroke-linejoin:round}
  .dart circle{fill:#fff;stroke:#111;stroke-width:1}
  #target .old{opacity:.5}
  #target :is(.under,.over,.goal){fill:none}
  #target .under{stroke:#1b1310;stroke-width:4.4}
  #target .over{stroke:#ffe38a;stroke-width:2}
  #target .goal{stroke:#ffe38a;stroke-width:1.4;stroke-dasharray:2 3;opacity:.7}
  .gauge{display:grid;justify-items:center;gap:4px;justify-self:start;color:var(--dim)}
  #power{position:relative;width:26px;height:min(300px,max(140px,calc(100dvh - 420px)));border:1px solid var(--line-2);border-radius:6px;background:rgba(0,0,0,.45);overflow:hidden}
  #power i{position:absolute;inset:0;background:var(--amber);transform:scaleY(0);transform-origin:bottom}
  #power i.near{background:#8fd18a}
  #power u{position:absolute;left:0;right:0;height:14px;margin-bottom:-7px;border:solid #fff3d2;border-width:3px 0}
  :is(#throw,#push){min-width:min(280px,64vw);min-height:56px;font-size:16px;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
  #aiming{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px;margin-top:8px}
  #aiming button{min-width:44px;min-height:44px;padding:4px 10px;border:1px solid var(--line-2);border-radius:4px;background:var(--panel-2)}
  #aiming button[aria-pressed=true]{border-color:var(--amber);color:var(--amber-hover)}
  #aiming b{min-width:104px;overflow-wrap:anywhere;text-align:center;font:400 18px/1.2 var(--heading);color:var(--amber-hover)}
  .bout{flex:1;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,420px) minmax(0,1fr);align-items:center;gap:8px;padding:8px 12px}
  .side{display:grid;justify-items:center;text-align:center;gap:3px;min-width:0}
  .side.out{opacity:.55}
  .side b{max-width:100%;overflow-wrap:anywhere}
  .arms .side .face{width:128px;height:120px;background-size:576px 768px;background-position:-224px -28px}
  .side .face{transition:translate .15s}
  #side-0.pushes .face{translate:12px 0}
  #side-1.pushes .face{translate:-12px 0}
  .side.pushes b{color:var(--amber-hover)}
  .side small{min-height:20px;font-size:14px}
  .side .might{color:var(--dim);font-size:13px}
  .side[data-strain="2"] small:not(.might){color:var(--amber-hover)}
  .side[data-strain="3"] small:not(.might){color:var(--low)}
  .pins{display:flex;gap:6px;padding:3px 0}
  .pins i{width:12px;height:12px;border:2px solid var(--amber);border-radius:50%}
  .pins .won{background:var(--amber)}
  .arms #pot{padding-top:16px}
  #arms svg{display:block;width:100%;height:auto;overflow:visible}
  #arms .top{fill:var(--board-dark)}
  #arms .pad{fill:var(--board-edge);stroke:var(--board-light);stroke-width:1.5}
  .sleeve{fill:none;stroke-width:27;stroke-linecap:round;stroke-linejoin:round}
  .sleeve.one{stroke:#c98f3c}
  .sleeve.two{stroke:#557d8c}
  .fist{stroke:#1d130d;stroke-width:2}
  .fist.one{fill:#dba550}
  .fist.two{fill:#6c97a7}
  .knuckle{fill:none;stroke:#1d130d;stroke-width:1.6;stroke-linecap:round}
  .own{display:flex;align-items:center;justify-content:center;gap:12px;max-width:560px;margin:0 auto}
  .breath{flex:1;max-width:320px;height:18px;border:1px solid var(--line-2);border-radius:9px;background:rgba(0,0,0,.45);overflow:hidden}
  .breath i{display:block;height:100%;background:#8fd18a;transform-origin:left}
  .breath i.spent{background:var(--low)}
  #push.held{background:var(--amber-hover);box-shadow:inset 0 0 0 3px var(--on-amber)}
  @media(max-width:760px){
    #felt.darts{display:flex}
    .darts #others{grid-auto-flow:column;padding:2px 4px 0}
    .darts #others :is(.face,.bar){display:none}
    .darts .seat{padding:2px 4px}
    .darts .seat small{min-height:17px;font-size:12px}
    .darts #pot{padding:2px 8px 0}
    .darts #pot strong{font-size:22px;min-height:24px}
    .range{gap:10px;padding:4px 8px}
    #target{width:min(calc(100vw - 72px),max(220px,calc(100dvh - 416px)))}
    #power{height:min(240px,calc(100vw - 150px),max(150px,calc(100dvh - 450px)))}
    :is(.darts,.arms) #me{padding:6px 8px 10px}
    :is(.darts,.arms) #me>p:not(.who){min-height:26px;padding:2px 0 4px}
    #aiming{flex-wrap:nowrap;gap:4px;margin-top:4px}
    #aiming button{flex:none;padding:4px}
    #aiming b{flex:1;min-width:0;max-width:110px;font-size:15px}
    .bout{grid-template-columns:repeat(2,minmax(0,1fr));padding:0 8px 4px}
    .arms #pot{padding-block:4px}
    #arms{grid-row:1;grid-column:1/-1;width:min(100%,360px,calc((100dvh - 440px)*1.6));min-width:220px;margin:0 auto}
    .arms .side .face{width:96px;height:80px;background-size:432px 576px;background-position:-168px -22px}
  }
  /* A phone on its side: the game on the left, what to press on the right. */
  @media(max-height:480px) and (min-width:560px){
    body:has(#felt:is(.darts,.arms)) header{padding-block:4px}
    #felt.darts,#felt.arms{display:grid;grid-template:auto auto 1fr/minmax(0,1fr) minmax(0,1fr);min-height:0}
    #felt:is(.darts,.arms) #me{grid-column:2;grid-row:2/4;align-self:start;border:0;background:none;padding:2px 8px 8px}
    #felt :is(.range,.bout){grid-column:1;grid-row:1/4;padding:4px 8px}
    .darts #others{grid-column:2;grid-row:1;grid-auto-flow:column;align-content:start;padding:2px 4px 0}
    .darts #others :is(.face,.bar){display:none}
    .darts #pot{display:none}
    .arms #pot{grid-column:2;grid-row:1;padding:6px 8px 0}
    #target{width:min(calc(50vw - 70px),calc(100dvh - 84px))}
    #power{height:calc(100dvh - 130px);min-height:120px}
    .bout{grid-template-columns:repeat(2,minmax(0,1fr));align-content:center}
    #arms{grid-row:1;grid-column:1/-1;width:min(100%,calc((100dvh - 230px)*1.6));min-width:180px;margin:0 auto}
    .arms .side .face{display:none}
    :is(#throw,#push){min-width:min(200px,30vw)}
    #aiming{flex-wrap:wrap;margin-top:0}
    #aiming b{order:-1;flex:1 0 100%;max-width:none}
    .own{flex-wrap:wrap;gap:4px 12px}
  }
  @media(prefers-reduced-motion:no-preference){
    .lands{animation:lands .16s ease-in}
    .side[data-strain="2"] .face{animation:strain .22s linear infinite}
    .side[data-strain="3"] .face{animation:strain .11s linear infinite}
  }
  @keyframes lands{from{transform:translate(26px,44px) scale(2.2);opacity:0}}
  @keyframes strain{25%{transform:translate(1.500px,-1px)}75%{transform:translate(-1.500px,1px)}}
`;
