/**
 * The page shell for screens that open over the game in a frame:
 * palette, header, footer and the full-page message. The matching browser
 * helpers are in chat/rp-screen.ts.
 */

import { kebab, stack } from "../../../theme/src/index.ts";
import { theme, THEME_URL } from "../theme.ts";

const { colors, fonts, shape } = theme.values("screens");

/** Those of letters, papers and keys keep the names they have in theme.json: `--desk-ink`. */
const deskLook = [
  ...Object.entries(colors)
    .filter(([name]) => /^(?:desk|onDesk|paper|onPaper)(?![a-z])/u.test(name))
    .map(([name, color]) => `--${kebab(name)}:${color}`),
  `--desk-font:${stack(fonts.desk!)}`,
  `--desk-heading-font:${stack(fonts.deskHeading ?? fonts.heading!)}`,
  `--desk-size:${shape.deskSize}`,
].join(";");

/** The colors and fonts of the game's look, under the names these screens have for them. */
export const SCREEN_LOOK = `  ${theme.faces("screens", THEME_URL)}
  :root{color-scheme:dark;--well:${colors.well};--bg:${colors.ground};--strip:${colors.strip};
    --panel:${colors.panel};--panel-2:${colors.raised};--note:${colors.note};
    --line:${colors.line};--line-2:${colors.edge};--ink:${colors.ink};--dim:${colors.quiet};
    --amber:${colors.accent};--amber-hover:${colors.accentHover};--on-amber:${colors.onAccent};
    --felt:${colors.felt};--felt-edge:${colors.feltEdge};--card:${colors.card};--card-ink:${colors.cardInk};
    --card-red:${colors.cardRed};--board-light:${colors.boardLight};--board-dark:${colors.boardDark};
    --board-edge:${colors.boardEdge};--ok:${colors.good};--low:${colors.bad};--mono:${stack(fonts.body!)};--heading:${stack(fonts.heading!)};
    ${deskLook}}
`;

const SCREEN_CSS = `${SCREEN_LOOK}  *{box-sizing:border-box;min-width:0;margin:0}
  html,body{height:100%}
  body{background:var(--panel);color:var(--ink);font:14px/1.45 var(--mono);overflow:hidden}
  button,input,select{font:inherit;color:inherit}
  ::placeholder{color:var(--dim);opacity:1}
  button{cursor:pointer}
  button:disabled{opacity:.6;cursor:default}
  :focus-visible{outline:2px solid var(--amber);outline-offset:1px}
  [hidden]{display:none!important}
  h1,h2{font-family:var(--heading);font-weight:400;line-height:1.15}
  header{display:flex;align-items:baseline;gap:12px;padding:10px 12px;border-bottom:1px solid var(--line)}
  h1{font-size:21px}
  footer{padding:7px 12px;border-top:1px solid var(--line);color:var(--dim);font-size:12px;background:var(--strip)}
  footer a{color:inherit}
  #message{flex:1;display:none;place-content:center;justify-items:center;text-align:center;gap:10px;padding:24px}
  #message h2{font-size:21px}
  #message p{max-width:46ch;color:var(--dim)}
  #message button{background:var(--panel);border:1px solid var(--line-2);border-radius:4px;color:var(--amber);
    font-weight:700;padding:8px 16px;min-height:44px}
  body:not([data-state=ok]) #message{display:grid}
  /* On small screens the game lays its close button over the top right corner. */
  @media(max-width:767px){
    header{min-height:76px;padding-right:84px;align-items:center}
  }
`;

/**
 * `body` needs an element with id "message"; the module sets `data-state` on the page.
 * `isOutside`: a page of its own, which has no game around it to talk to.
 */
export function gameScreenHtml(
  playUrl: string,
  screen: { title: string; module: string; css: string; body: string; isOutside?: boolean },
): string {
  const api = `${playUrl.replace(/\/$/, "")}/iframe_api.js`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${screen.title}</title>
${theme.formerNames}
<style>
${SCREEN_CSS}${screen.css}</style></head><body data-state="message">
${screen.body}
${
  screen.isOutside
    ? ""
    : `<script src="${api}"></script>
`
}<script type="module" src="/chat/mod/${screen.module}.js"></script>
</body></html>`;
}
