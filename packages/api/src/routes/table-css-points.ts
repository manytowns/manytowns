/** How hearts and dominoes look at the game table (chat/rp-hearts.ts, chat/rp-dominoes.ts). */
export const POINTS_CSS = `
  .rounds #others{flex-wrap:nowrap}
  .rounds .seat{flex:0 1 190px;padding:4px 4px 8px}
  .rounds .face{width:64px;height:60px;background-size:288px 384px;background-position:-112px -14px}
  .rounds .points small{font:13px var(--mono);color:var(--ink)}
  .rounds #pot{flex:none;display:block;min-height:0;padding:6px 12px}
  .rounds #pot strong{display:block}
  .rounds #pot:not(:has(strong:not(:empty))){display:none}
  .rounds #me{margin-top:auto}
  .rounds #me .who{align-items:center;justify-content:center;gap:2px 12px;margin-bottom:0}
  .rounds #me .who .bar{width:90px}
  .rounds #me>p:not(.who){padding:4px 0 8px;min-height:34px;font-size:15px}
  .rounds #mine{flex-wrap:wrap;min-height:0;max-width:860px;margin:0 auto;padding:12px 0 6px}
  .trick{flex:1;display:flex;align-items:center;justify-content:center;gap:14px;min-height:130px;padding:8px}
  .trick:empty{min-height:0}
  .trick>div{flex:0 1 76px;display:grid;justify-items:center;gap:6px;text-align:center}
  .trick .card,.trick .gap{width:100%;height:auto;aspect-ratio:5/7;padding:0;font-size:22px}
  .trick .gap{border:2px dashed color-mix(in srgb,var(--ink) 22%,transparent);border-radius:5px}
  .trick .card>span{position:absolute;left:8%;top:8%;text-align:center}
  .trick .card em{position:absolute;right:9%;bottom:4%;font-size:1.4em}
  .trick .takes{outline:4px solid var(--table-picked);outline-offset:1px}
  .trick small{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .hearts #mine{gap:6px}
  .hearts #mine .card{width:min(58px,calc((100% - 36px)/7));font-size:20px;touch-action:manipulation}
  .hearts #mine .got::after{content:"";position:absolute;left:20%;right:20%;top:-7px;height:4px;border-radius:2px;background:var(--table-picked)}
  .dominoes .table{flex:1;display:grid;place-items:center;min-height:190px;margin:4px 10px;container-type:size}
  .line{position:relative;width:min(100cqw,100cqh*var(--w)/var(--h),var(--w)*40px);aspect-ratio:var(--w)/var(--h)}
  .tile{flex:none;display:flex;aspect-ratio:2;padding:0;border:1px solid var(--card-edge);border-radius:4px;overflow:hidden;
    background:linear-gradient(150deg,var(--die),var(--die-shade));box-shadow:0 2px 0 var(--die-edge),0 3px 5px rgba(0,0,0,.4);touch-action:manipulation}
  .tile.upright{flex-direction:column;aspect-ratio:1/2}
  .half{display:block;flex:1;min-width:0;min-height:0;aspect-ratio:1}
  .half svg{display:block;width:100%;height:100%;fill:var(--die-ink)}
  .half.painted{background-size:100% 100%}
  .tile:not(.upright) .half+.half{border-left:1px solid var(--die-edge)}
  .tile.upright .half+.half{border-top:1px solid var(--die-edge)}
  .line .tile{position:absolute;transform:translate(-50%,-50%)}
  .line .last{outline:3px solid var(--table-picked)}
  .line .ghost{opacity:.55;outline:3px dashed var(--table-focus);outline-offset:1px}
  .line .ghost:hover{opacity:.85}
  .dominoes #mine{gap:8px}
  .dominoes #mine .tile{width:44px}
  .dominoes #mine .old{opacity:.45}
  .dominoes #mine button:hover{transform:translateY(-4px)}
  .dominoes #mine .tile[aria-pressed=true]{transform:translateY(-10px);outline:4px solid var(--table-picked);outline-offset:1px}
  .tile:focus-visible{outline:3px solid var(--table-focus);outline-offset:3px}
  .tiles{display:flex;flex-wrap:wrap;justify-content:center;gap:3px;min-height:32px;margin-top:2px}
  .tiles .tile{width:16px;border-radius:3px;box-shadow:0 1px 0 var(--die-edge)}
  .tiles .back{background:repeating-linear-gradient(45deg,var(--card-back) 0 3px,color-mix(in srgb,var(--card-back) 86%,#000) 3px 6px)}
  .tiles .back.painted{background:center/100% 100% no-repeat}
  @media(max-width:760px){
    .rounds #others{gap:2px;padding:6px 4px 0}
    .rounds .seat{flex:1 1 0;padding:2px 2px 6px}
    .rounds .face{width:56px;height:46px;background-size:240px 320px;background-position:-92px -12px}
    .rounds #others:has(.seat:nth-child(4)) .face{display:none}
    .rounds #me>p:not(.who){min-height:44px;display:grid;align-content:center}
    .trick{gap:8px}
    .trick>div{flex-basis:62px}
    .hearts #mine{gap:6px 5px}
    .hearts #mine .card{width:min(52px,calc((100% - 30px)/7));font-size:18px}
    .dominoes .table{display:block;container-type:inline-size;min-height:0;padding:10px 0}
    .line{width:100cqw}
    .dominoes #mine{gap:7px}
    .dominoes #mine .tile{width:min(42px,calc((100% - 42px)/7))}
  }
  /* A low laptop screen: what is in the hand comes before the faces. */
  @media(max-height:700px) and (min-width:761px){
    .rounds .face{display:none}
    .dominoes .table{min-height:140px}
    .dominoes #mine .tile{width:38px}
  }
  @media(max-height:560px){
    .rounds .face,.rounds .seat .bar{display:none}
    .rounds #others{padding-top:4px}
    .rounds .seat{padding:2px 4px}
    .rounds #pot{padding:0 12px}
    .rounds #pot strong{display:inline;font-size:19px;margin-right:8px}
    .rounds #me{padding-top:4px}
    .rounds #me>p:not(.who){padding:2px 0 4px;font-size:14px}
    .rounds #mine{padding-top:10px}
    .trick{min-height:90px;padding:4px}
    .trick>div{flex-basis:50px}
    .rounds #me>p:not(.who){min-height:0}
    .hearts #mine{gap:6px 4px}
    .hearts #mine .card{width:min(44px,calc((100% - 48px)/13));font-size:15px}
    .dominoes .table{min-height:84px;margin:2px 10px}
    .dominoes #mine .tile{width:32px}
  }
  @media(prefers-reduced-motion:no-preference){
    .line .new{animation:put .25s ease-out}
  }
  @keyframes put{from{scale:1.5;opacity:0}}
`;
