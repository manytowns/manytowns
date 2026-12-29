/** The look of everything written: wood, envelopes and paper. The browser half is chat/rp-papers.ts. */
import { HANDS, type PapersLook } from "../chat/rp-paper-types.ts";
import { theme, THEME_URL } from "../theme.ts";
import { BAG_TABS_CSS } from "./bag-tabs.ts";

const { letters } = theme;

/** A game's own handwriting goes by the name of the one it replaces, so old letters are in it too. */
const FONTS = Object.entries(HANDS)
  .map(([name, [, font]]) => {
    const own = letters.hands[name];
    const from = own ? `${THEME_URL}/${own.file}` : `/chat/papers/${name}.woff2`;
    const size = own?.sizeAdjust ? `size-adjust:${own.sizeAdjust};` : "";
    return `  @font-face{font-family:"${font}";src:url("${from}");${size}font-display:swap}\n`;
  })
  .join("");

/** What the page's script has to know of the look. */
const LOOK = JSON.stringify({ names: letters.names } satisfies PapersLook).replaceAll(
  "<",
  "\\u003c",
);

const WOOD = letters.isPlainDesk ? "" : ` url("/chat/papers/desk.png") 0 0/var(--desk-size)`;
export const PIXELS = letters.isPixelArt ? "pixelated" : "auto";
const lit = (percent: number) => `color-mix(in srgb,var(--amber),#fff ${percent}%)`;
const dark = (percent: number) => `color-mix(in srgb,var(--amber),#000 ${percent}%)`;
/** The dark that lies over the desk, or whatever a game has for it. */
const shade = (percent: number) => `color-mix(in srgb,var(--desk-shadow) ${percent}%,transparent)`;

/** The wooden desk everything lies on, and its buttons. Keys hang here too. */
export const DESK_CSS = `${BAG_TABS_CSS}  :root{--ink:var(--desk-ink);--dim:var(--desk-quiet);--line-2:var(--desk-line);
    --amber:var(--desk-accent);--on-amber:var(--on-desk-accent);--low:var(--desk-bad);
    --heading:var(--desk-heading-font);--panel:var(--desk-button);--strip:var(--desk-button)}
  body{font:16px/1.4 var(--desk-font)}
  body[data-busy]{cursor:progress}
  .desk{height:100%;display:flex;flex-direction:column;background:var(--desk)${WOOD};
    image-rendering:${PIXELS};text-shadow:0 1px 0 ${shade(60)}}
  .desk header{border:0;align-items:center;min-height:60px;padding:8px;text-shadow:0 2px 0 var(--desk-shadow)}
  .desk h1{font-size:23px;outline:0;color:var(--desk-heading)}
  .desk h2{font-size:19px;color:var(--desk-heading)}
  body:not([data-state=ok]) .desk>:is(#scroll,main,footer){display:none}
  .desk button{min-height:44px;padding:4px 14px;border:1px solid var(--line-2);border-radius:4px;background:var(--desk-button)}
  .desk button:hover{border-color:var(--amber)}
  .desk button.go{background:linear-gradient(${lit(6)},${dark(12)});border-color:${lit(40)} ${dark(40)} ${dark(50)} ${lit(40)};
    color:var(--on-amber);font-weight:600;text-shadow:none}
  .desk button.go:hover{background:${lit(20)}}
  .desk button.quiet{border-color:transparent;background:none;color:var(--dim);text-decoration:underline;padding:4px 6px}
  .dim{color:var(--dim);font-size:15px}
  .acts{display:flex;flex-wrap:wrap;gap:6px}
`;

export const PAPERS_CSS = `${FONTS}${DESK_CSS}  #back{width:44px;padding:0;font-size:20px;flex:none}
  #scroll{flex:1;overflow:hidden auto;padding:14px 14px 20px;scrollbar-color:var(--desk-picked-edge) transparent}
  #paper-page{max-width:600px;margin:0 auto;display:grid;gap:14px;align-content:start}
  #paper-page:has(.shelf):not(:has(.tabs)){max-width:none}
  #paper-page:has(>.sealed){text-align:center}
  #paper-page:has(>.sealed) .acts{justify-content:center}
  #problem{flex:none;padding:10px 14px;background:color-mix(in srgb,var(--low) 18%,#000);border-top:1px solid var(--low);
    color:color-mix(in srgb,var(--low) 30%,#fff);text-shadow:none;text-align:center}
  .news{padding:10px 12px;background:${shade(47)};border-left:4px solid var(--amber)}
  .tabs{display:flex;gap:2px;border-bottom:3px solid var(--desk-edge)}
  .tabs button{flex:1;border-radius:6px 6px 0 0;border-bottom:0;font-family:var(--heading);font-size:17px}
  .tabs [aria-selected=true]{background:var(--desk-picked);color:var(--on-desk-picked);border-color:var(--desk-picked-edge)}
  section{border-top:3px solid var(--desk-edge);padding-top:12px;display:grid;gap:10px}
  form{display:grid;gap:10px}

  .listed{display:grid;gap:14px}
  .shelf{display:grid;grid-template-columns:repeat(auto-fill,minmax(178px,1fr));gap:18px 14px}
  .desk .paper{display:grid;gap:6px;padding:0;border:0;background:none;text-align:left;align-content:start;
    position:relative;font-size:17px}
  .about{font-size:14px;color:var(--ink);line-height:1.3;overflow-wrap:anywhere;text-shadow:0 1px 0 var(--desk-shadow)}
  .paper:hover :is(.envelope,.page){filter:drop-shadow(0 6px 0 #0008) brightness(1.06);translate:0 -3px}
  .new{position:absolute;top:-6px;right:0;z-index:1;border-radius:10px;padding:0 7px;background:var(--low);color:var(--on-desk-accent);
    font-weight:700;font-size:13px;line-height:20px;text-shadow:none}
  mark{background:var(--amber);color:var(--on-amber);padding:0 2px;text-shadow:none}
  .envelope,.page{position:relative;display:grid;place-items:center;aspect-ratio:64/42;width:100%;
    background-size:100% 100%;image-rendering:${PIXELS};color:var(--paper-ink);font:calc(var(--size)*1.05em)/1.15 var(--hand),cursive;
    text-align:center;padding:12% 13% 10%;filter:drop-shadow(0 4px 0 #0007);text-shadow:none}
  .envelope>b,.page>b{font-weight:400;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;
    overflow-wrap:anywhere}
  .wax{display:block;flex:none;width:44px;height:44px;image-rendering:${PIXELS};
    background:url("/chat/papers/wax.png") calc(var(--mark)*-44px) calc(var(--wax-row)*-44px)/704px 352px}
  .envelope .wax{position:absolute;right:4%;bottom:-6%}
  .sealed{display:grid;gap:10px;width:min(100%,420px);margin:0 auto}
  .envelope.back{padding:0}
  .envelope.back .wax{right:auto;bottom:auto;left:50%;top:51%;translate:-50% -50%;zoom:2}
  .outside{font:calc(var(--size)*22px)/1.4 var(--hand),cursive;text-align:center;overflow-wrap:anywhere}
  .postmark{position:absolute;right:5%;top:6%;width:30%;color:color-mix(in srgb,var(--paper-ink) 60%,#a05a90);rotate:-14deg;opacity:.8}

  .sheet{position:relative;border:27px solid transparent;border-image:none 9.375% fill/27px;image-rendering:${PIXELS};color:var(--paper-ink);
    padding:4px 6px 10px;display:grid;gap:12px;filter:drop-shadow(0 6px 0 #0008);text-shadow:none}
  .words{white-space:pre-wrap;overflow-wrap:anywhere;font:calc(var(--size)*20px)/28px var(--hand),cursive}
  .pictures{display:grid;gap:10px}
  .desk button.picture{padding:0;border:0;background:none;min-height:0;cursor:zoom-in}
  /* White paper takes on the colour of the sheet it lies on. */
  .pictures img{display:block;width:100%;height:auto;mix-blend-mode:multiply;image-rendering:auto}
  .closer{margin:0;text-align:center;font:14px system-ui,sans-serif;color:var(--paper-quiet)}
  .closeup{width:100vw;height:100dvh;max-width:none;max-height:none;border:0;padding:0;background:#0b0907;overflow:auto;
    overscroll-behavior:contain}
  .closeup .pages{display:grid;gap:12px;width:1000px;margin:auto}
  .closeup .pages{background:#f3ead2}
  .closeup img{mix-blend-mode:multiply}
  /* As large as it would print. */
  @media(max-width:999px){.closeup .pages{width:816px}}
  .closeup img{display:block;width:100%;height:auto}
  .closeup>button{position:fixed;top:8px;right:20px;z-index:1;min-height:44px;padding:4px 18px;border:0;border-radius:4px;
    background:var(--amber);color:var(--on-amber);font-weight:600}
  .picked{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:10px}
  .picked li{display:grid;gap:4px;justify-items:center}
  .picked img{width:100%;height:120px;object-fit:contain;background:${shade(40)}}
  .signed{display:block;margin-top:28px}
  .sheet.lined .words{background:repeating-linear-gradient(#0000 0 26px,#5b7fa366 26px 28px)}
  .easy p.words{font:18px/28px system-ui}
  .outside-line{color:var(--paper-quiet);font-size:14px;overflow-wrap:anywhere;padding-right:74px}
  .sheet .postmark{width:92px;right:-10px;top:-12px}
  .sheet.torn{padding-bottom:34px}
  .sheet.burnt{border-width:42px;border-image-slice:14.5834% fill;border-image-width:42px;padding:0 0 4px}
  .more{border-top:2px dashed color-mix(in srgb,var(--paper-quiet) 60%,transparent);padding-top:10px;display:grid;gap:8px}
  .more b{color:var(--paper-accent)}
  .sheet .more button{justify-self:start;background:var(--paper-accent);border-color:var(--paper-accent);color:var(--on-paper-accent)}
  .crack{position:absolute;right:-4px;bottom:-16px;width:52px;height:44px}
  .crack .wax{position:absolute;left:0;top:0;clip-path:polygon(0 0,58% 0,40% 40%,60% 65%,44% 100%,0 100%)}
  .crack .wax+.wax{left:7px;top:3px;rotate:9deg;clip-path:polygon(58% 0,100% 0,100% 100%,44% 100%,60% 65%,40% 40%)}

  .field{display:grid;gap:4px}
  .field>span,.swatches>span{font-size:15px}
  :is(input:not([type=checkbox]),textarea,select){width:100%;min-height:44px;padding:8px 10px;border:1px solid var(--line-2);
    border-radius:4px;background:var(--desk-well);font-size:16px}
  .sheet textarea{display:block;min-height:196px;resize:vertical;border:0;background-color:transparent;color:var(--paper-ink);padding:0;
    border-radius:0}
  .sheet textarea::placeholder{color:var(--paper-quiet)}
  textarea.short{min-height:90px}
  .check{display:flex;gap:10px;align-items:center;min-height:44px}
  input[type=checkbox]{width:22px;height:22px;accent-color:var(--amber);flex:none}
  .hand{display:flex;gap:6px;align-items:center}
  .hand span{flex:0 0 54px}
  .hand select{font:calc(var(--size)*20px)/1.4 var(--hand),cursive}
  .hand option{font-size:20px}
  .swatches{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
  .papers>span{flex:0 0 54px}
  .desk .swatches button{padding:0;width:48px;height:48px;display:grid;place-items:center;border:2px solid transparent;background:${shade(33)}}
  .desk .swatches [aria-pressed=true]{border-color:var(--amber);background:${shade(53)}}
  .swatch{display:block;width:36px;height:36px;background-size:100% 100%;image-rendering:${PIXELS}}
  .seal{display:grid;gap:8px}
  .seals{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:3px}
  .seals>span{grid-column:1/-1}
  .desk .seals button{width:auto;min-width:0}
  .seals .wax{margin:0 -6px}
  .mark{display:block;width:24px;height:24px;image-rendering:${PIXELS};background:currentColor;
    mask:url("/chat/papers/mark.png") calc(var(--mark)*-24px) 0/384px 24px}

  .finder{display:grid;grid-template-columns:1fr 150px;gap:6px}
  .chips{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:4px}
  .chips button{font-size:15px;padding:2px 12px}
  .chips [aria-pressed=true]{color:var(--amber);border-color:var(--amber)}
  .boxes{height:80px;background:url("/chat/papers/boxes.png") 0 0/96px 80px;image-rendering:${PIXELS};
    border:3px solid var(--desk-edge);display:grid;place-items:center}
  .boxes b{font:400 17px var(--heading);background:var(--desk-tag);color:var(--on-desk-tag);padding:6px 12px;
    border:3px solid var(--desk-tag-edge);
    text-shadow:none}
  .rows{display:grid;gap:8px}
  .desk .rows button{display:grid;grid-template-columns:64px 1fr;gap:2px 12px;align-items:center;text-align:left;padding:8px 10px}
  .rows b{font:400 17px/1.25 var(--heading);overflow-wrap:anywhere}
  .rows small{grid-column:2;color:var(--dim);font-size:14px}
  .rows :is(.envelope,.page){grid-row:span 2;padding:0}
  .rows .wax{zoom:.6}
  @media(max-width:640px){
    #scroll{padding:12px 10px 18px}
    .shelf{grid-template-columns:1fr 1fr;gap:16px 10px}
    .desk .paper{font-size:15px}
    .finder{grid-template-columns:1fr 118px}
    .papers>span{flex:1 1 100%}
  }
`;

export const papersBody = (title: string, tabs: string): string => `<div class="desk">
  <header><button id="back" type="button" aria-label="Back" hidden>&larr;</button><h1 id="title" tabindex="-1">${title}</h1></header>
  ${tabs}
  <div id="scroll"><main id="paper-page"></main></div>
  <p id="problem" role="alert" hidden></p>
  <div id="message" role="status"></div>
</div>
<script id="papers-look" type="application/json">${LOOK}</script>`;
