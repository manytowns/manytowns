/**
 * How the backgammon board looks at the game table (chat/rp-backgammon.ts). A narrow screen turns
 * it a quarter: columns become rows, and the bottom half comes to the left.
 */
const TURNED = `
    #board.backgammon{--w:12;--h:14;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:repeat(14,minmax(0,1fr))}
    .backgammon>.top{grid-area:var(--c)/2}
    .backgammon>.bottom{grid-area:var(--c)/1}
    .backgammon .cloth{inset:auto;left:50%;top:50%;width:calc(100%*14/12);height:calc(100%*12/14);transform:translate(-50%,-50%) rotate(90deg)}
    .backgammon .stack{inset:0 auto 0 0;width:auto;height:100%}
    .backgammon .top .stack{inset:0 0 0 auto}
    .backgammon .disc{translate:calc(var(--i)*var(--gap)*100%) 0}
    .backgammon .top .disc{translate:calc(var(--i)*var(--gap)*-100%) 0}
    .backgammon .wedge{clip-path:polygon(0 4%,0 96%,86% 50%)}
    .backgammon .top .wedge{clip-path:polygon(100% 4%,100% 96%,14% 50%)}
    .backgammon .dice{grid-area:7/1/8/3;flex-direction:row}
    .backgammon .dice .die{width:auto;height:88%}`;

export const BACKGAMMON_CSS = `
  #board.backgammon{--w:14;--h:12;grid-template-columns:repeat(14,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr));background:var(--board-light)}
  .backgammon>*{position:relative;padding:0;border:0;background:none;color:var(--ink);font:inherit;touch-action:manipulation;cursor:default}
  .backgammon>.top{grid-area:1/var(--c)}
  .backgammon>.bottom{grid-area:2/var(--c)}
  .backgammon>.cloth{position:absolute;inset:0;background-size:100% 100%;pointer-events:none}
  .backgammon>:is(.middle,.off){background:var(--board-edge)}
  .backgammon.own>:is(.middle,.off),#board.own .wedge{background:none}
  .backgammon .wedge{position:absolute;inset:0;background:color-mix(in srgb,var(--board-light) 60%,#fff);clip-path:polygon(4% 100%,96% 100%,50% 14%)}
  .backgammon .top .wedge{clip-path:polygon(4% 0,96% 0,50% 86%)}
  .backgammon .dark .wedge{background:var(--board-dark)}
  .backgammon .stack{position:absolute;inset:auto 0 0 0;aspect-ratio:1}
  .backgammon .top .stack{inset:0 0 auto 0}
  .backgammon .disc{position:absolute;inset:4%;translate:0 calc(var(--i)*var(--gap)*-100%)}
  .backgammon .top .disc{translate:0 calc(var(--i)*var(--gap)*100%)}
  .disc{border-radius:50%;border:1.5px solid var(--on-piece-light)}
  .disc.white{background:radial-gradient(circle,var(--piece-light) 38%,var(--on-piece-light) 40% 46%,var(--piece-light) 48%)}
  .disc.red{background:conic-gradient(var(--on-piece-red) 0 0) center/58% 14% no-repeat,conic-gradient(var(--on-piece-red) 0 0) center/14% 58% no-repeat,color-mix(in srgb,var(--piece-red) 90%,#ff8f5c)}
  .disc.painted{border:0;background:center/contain no-repeat}
  .player .disc{flex:none;width:20px;height:20px}
  .backgammon .stack b{position:absolute;z-index:2;left:50%;top:50%;transform:translate(-50%,-50%);min-width:22px;padding:1px 4px;border-radius:10px;background:#1d120b;color:var(--table-focus);font-size:13px;line-height:1.3;text-align:center}
  .backgammon .can{cursor:pointer}
  .backgammon .was{box-shadow:inset 0 0 0 100px color-mix(in srgb,var(--table-picked) 24%,transparent)}
  .backgammon .can .disc:last-of-type{outline:3px solid var(--table-picked)}
  .backgammon .sel .disc:last-of-type{outline:4px solid var(--table-focus);filter:brightness(1.15)}
  .backgammon .to{cursor:pointer;box-shadow:inset 0 0 0 4px var(--table-focus);background-color:color-mix(in srgb,var(--table-focus) 20%,transparent)}
  .backgammon>:focus-visible{z-index:3;outline:3px solid var(--table-focus);outline-offset:-3px}
  .backgammon .dice{grid-area:1/7/3/8;z-index:2;place-self:center;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;width:100%;height:100%;pointer-events:none}
  .backgammon .dice .die{--d:86%;border-radius:18%;box-shadow:0 2px 0 var(--die-edge)}
  .backgammon .dice .no{opacity:.4}
  @media(max-width:760px) and (orientation:portrait){${TURNED}
  }
`;
