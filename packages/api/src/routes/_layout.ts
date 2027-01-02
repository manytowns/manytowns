import { stack } from "../../../theme/src/index.ts";
import type { ApiConfig } from "../config.ts";
import { theme, THEME_URL } from "../theme.ts";

/**
 * Shared server-rendered page chrome for the app's staff/player HTML pages (the
 * character hub/creator in viewer.ts and the map manager in manager.ts). Extracted
 * verbatim from viewer.ts so both share ONE design system rather than forking the
 * CSS. Viewer-specific structure and manager table/form controls share the same
 * collision-free tokens, navigation, and responsive shell.
 */

export function esc(value: string | number | null | undefined): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const { colors, fonts, shape } = theme.values("pages");
const bodyFont = stack(fonts.body!);
const headerFont = stack(fonts.heading!);

export type LayoutWidth = "reading" | "roster" | "sheet" | "creator" | "admin" | "login";

export type PageConfig = Pick<ApiConfig, "brandName" | "playUrl" | "showPoweredBy"> & {
  /** A directory with no playable town or character pages. */
  coordinationOnly?: boolean;
};

export interface LayoutOptions {
  width?: LayoutWidth;
  showHeader?: boolean;
  showTitle?: boolean;
  showStaffTools?: boolean;
  staffToolsCurrent?: boolean;
  /** The links in the bar at the top, before the staff's own and "Log out". */
  links?: readonly PageLink[];
  /** More for the head of the page. HTML. */
  head?: string;
}

export interface PageLink {
  href: string;
  label: string;
}

const CHARACTERS: PageLink = { href: "/characters", label: "Characters" };
let links = [CHARACTERS];
let footNote = "";

/** Called as the server starts. A server runs one game, so its pages have one bar at the top. */
export function setAccountLink(account: PageLink | undefined): void {
  links = account ? [CHARACTERS, account] : [CHARACTERS];
}

/** The same for the game's own line at the foot of its pages. A plain game has none. */
export function setFootNote(note: string | undefined): void {
  footNote = note ? `${esc(note)} ` : "";
}

/** The game's own logo, on the pages where people log in. */
export function loginLogo(config: PageConfig): string {
  const poweredBy = config.showPoweredBy ? `<p class="powered-by">Powered by Manytowns</p>` : "";
  return `<div><img class="login-logo" src="${THEME_URL}/logo.webp" alt="${esc(config.brandName)}" width="264">${poweredBy}</div>`;
}

export function layout(
  config: PageConfig,
  title: string,
  body: string,
  options: LayoutOptions = {},
): string {
  const width = options.width ?? "reading";
  // The game keeps its own note of who is signed in: it drops that, then ends the sign-in itself.
  const logOutUrl = new URL(
    config.coordinationOnly ? "/outpost.goauthentik.io/sign_out" : "/log-out",
    config.playUrl,
  ).href;
  const staffToolsLink = options.showStaffTools
    ? `<a href="/manager/"${options.staffToolsCurrent ? ' aria-current="page"' : ""}>Manage</a>`
    : "";
  const pageLinks = (
    options.links ??
    (config.coordinationOnly
      ? [
          { href: "/settings", label: "Settings" },
          { href: "/worlds", label: "Towns" },
        ]
      : links)
  )
    .map(({ href, label }) => `<a href="${esc(href)}">${esc(label)}</a>`)
    .join("");
  const header =
    options.showHeader === false
      ? ""
      : `<header>
  <a class="brand" href="${config.coordinationOnly ? "/settings" : "/characters"}"><img src="${THEME_URL}/icon.png" alt="" width="22" height="22"><span>${esc(config.brandName)}</span></a>
  <nav class="primary-nav" aria-label="Primary">${pageLinks}${staffToolsLink}<a class="logout-link" href="${esc(logOutUrl)}">Log out</a></nav>
</header>`;
  const heading = options.showTitle === false ? "" : `<h1>${esc(title)}</h1>`;
  return `<!doctype html>
	<html lang="en"><head><meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<title>${esc(title)} — ${esc(config.brandName)}</title>
	<link rel="icon" type="image/png" href="${THEME_URL}/icon.png">${options.head ?? ""}
	<style>
	  ${theme.faces("pages", THEME_URL)}
	  :root {
	    --do-black:${colors.well}; --do-black-2:${colors.wellSmall}; --do-bg:${colors.ground};
	    --do-strip:${colors.strip}; --do-panel:${colors.panel}; --do-panel-2:${colors.raised};
	    --do-line:${colors.line}; --do-line-2:${colors.edge};
	    --do-ink:${colors.ink}; --do-dim:${colors.quiet}; --do-dim-strong:${colors.quietStrong};
	    --do-dim-panel:${colors.quietPanel}; /* the one to read on a panel: 4.5:1 there */
	    --do-amber:${colors.accent}; --do-amber-hover:${colors.accentHover};
	    --do-amber-dim:${colors.accentDim}; --do-on-amber:${colors.onAccent};
	    --do-action:${colors.action}; --do-action-hover:${colors.actionHover};
	    --do-on-action:${colors.onAction}; --do-action-lip:${shape.actionLip};
	    --do-ok:${colors.good}; --do-low:${colors.bad}; --do-moss:${colors.gate};
	    --do-slate:${colors.locked};
	    --do-ok-border:color-mix(in srgb,var(--do-ok) 45%,transparent);
	    --do-low-border:color-mix(in srgb,var(--do-low) 45%,transparent);
	    --do-low-wash:color-mix(in srgb,var(--do-low) 14%,transparent);
	    --do-amber-border:color-mix(in srgb,var(--do-amber) 55%,transparent);
	    --do-amber-wash:color-mix(in srgb,var(--do-amber) 7%,transparent);
	    --do-disabled-border:color-mix(in srgb,${colors.edgeOff} 55%,transparent);
	    --surface-page:var(--do-bg); --surface-card:var(--do-panel);
	    --surface-raised:var(--do-panel-2); --surface-inset:var(--do-black);
	    --surface-strip:var(--do-strip); --border:var(--do-line); --border-strong:var(--do-line-2);
	    --color-text-body:var(--do-ink); --color-text-dim:var(--do-dim);
	    --color-text-heading:var(--do-amber); --primary:var(--do-amber);
	    --primary-hover:var(--do-amber-hover); --primary-dim:var(--do-amber-dim);
	    --on-primary:var(--do-on-amber); --success:var(--do-ok); --danger:var(--do-low);
	    --gate:var(--do-moss); --locked:var(--do-slate);
	    --brand-header-font:${headerFont}; --brand-body-font:${bodyFont};
	    --font-display:var(--brand-header-font); --font-body:var(--brand-body-font);
	    --font-mono:var(--font-body); --text-size-root:${shape.pageText}; --text-size-xs:.66rem;
	    --text-size-sm:.72rem; --text-size-eyebrow:.68rem; --text-size-base:.78rem;
	    --text-size-body:1rem; --text-size-h2:${shape.pageHeading}; --text-size-h1:${shape.pageTitle};
	    --leading-tight:1.15; --leading-normal:1.5; --weight-normal:400;
	    --weight-semibold:600; --weight-bold:700; --tracking-display:0;
	    --tracking-label:.08em; --tracking-eyebrow:.1em;
	    --space-0:0; --space-1:.12rem; --space-2:.22rem; --space-3:.35rem;
	    --space-4:.5rem; --space-5:.7rem; --space-6:.75rem; --space-7:1rem;
	    --space-8:1.4rem; --space-9:1.5rem;
	    --radius-xs:2px; --radius-sm:3px; --radius-md:4px; --radius-lg:5px; --radius-xl:6px;
	    --border-width:1px; --border-hairline:1px solid var(--do-line);
	    --border-control:1px solid var(--do-line-2); --glow-amber:0 0 5px var(--do-amber);
	    --focus-ring:2px solid ${colors.focus}; --width-reading:720px; --width-roster:980px;
	    --width-sheet:960px; --width-creator:1120px; --width-admin:1120px; --width-login:1180px;
	  }
	  * { box-sizing:border-box; margin:0; }
	  html { background:var(--do-bg); font-size:${shape.pageScale}; }
	  body { background:var(--do-bg); color:var(--do-ink); font:var(--text-size-root)/var(--leading-normal) var(--font-body);
	         max-width:var(--width-reading); margin:0 auto; padding:var(--space-9) 1rem 3rem; }
	  body.page-roster { max-width:var(--width-roster); }
	  body.page-sheet { max-width:var(--width-sheet); }
	  body.page-creator { max-width:var(--width-creator); }
	  body.page-admin { max-width:var(--width-admin); }
	  body.page-login { display:grid; align-items:center; max-width:var(--width-login); min-height:100vh; padding:0; }
	  .login-shell { display:grid; grid-template-columns:minmax(320px,440px) minmax(0,1fr); width:100%; min-height:560px; overflow:hidden; }
	  .login-panel { position:relative; z-index:1; display:flex; flex-direction:column; justify-content:center; gap:20px;
	                 background:var(--do-black); padding:40px 36px; }
	  .login-logo { display:block; width:min(264px,100%); height:auto; image-rendering:pixelated; }
	  .powered-by { margin-top:8px; color:var(--do-dim); font-size:.7rem; }
	  .login-panel h1 { margin:0; font-size:var(--text-size-h2); text-transform:uppercase; }
	  .login-copy { color:var(--do-dim); font-size:.82rem; }
	  .login-cta { display:block; width:100%; padding:.6rem; text-align:center; }
	  .login-help { color:var(--do-dim); font-size:.7rem; }
	  .login-art { background-image:linear-gradient(90deg,var(--do-black) 0%,transparent 35%),url("${THEME_URL}/sign-in.webp");
	               background-position:right; background-size:cover; }
	  header { border-bottom:1px solid var(--do-line); padding-bottom:.6rem; margin-bottom:1.2rem;
	           display:flex; align-items:center; gap:1rem; flex-wrap:wrap; }
	  header .brand { display:inline-flex; align-items:center; gap:.45rem; color:var(--do-amber); font-family:var(--font-display); letter-spacing:0; text-transform:uppercase; font-size:1rem; }
	  header .brand:hover { text-decoration:none; color:var(--do-amber-hover); }
	  header .brand img { display:block; image-rendering:pixelated; }
	  .primary-nav { display:flex; flex-wrap:wrap; align-items:center; gap:1rem; margin-left:auto; font-size:var(--text-size-base); }
	  .logout-link { color:var(--do-dim); font-size:.78rem; }
  h1 { font-family:var(--brand-header-font); font-size:var(--text-size-h1); font-weight:${fonts.heading!.weight}; color:var(--do-amber); margin-bottom:.75rem; }
  h2 { font-family:var(--brand-header-font); font-size:var(--text-size-h2); font-weight:400; margin:1.4rem 0 .5rem; color:var(--do-ink);
       border-bottom:1px dashed var(--do-line); padding-bottom:.25rem; }
	  h3 { font-family:${stack(fonts.small!)}; font-size:.8rem; font-weight:${fonts.small!.weight}; color:var(--do-dim-strong); text-transform:uppercase; letter-spacing:.06em; margin:.8rem 0 .3rem; }
	  a { color:var(--do-amber); text-decoration:none; } a:hover { text-decoration:underline; }
	  a:focus-visible, button:focus-visible { outline:var(--focus-ring); outline-offset:1px; }
		  .dim { color:var(--do-dim); }
		  .fan-note { margin-top:2.5rem; color:var(--do-dim-strong); font-size:.78rem; }
		  .sr-only { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden;
		             clip:rect(0,0,0,0); white-space:nowrap; border:0; }
	  .notes { border-left:3px solid var(--do-line); padding-left:.75rem; margin:.75rem 0; color:var(--do-dim); font-style:italic; }
		  .account-strip { display:flex; flex-wrap:wrap; justify-content:space-between; gap:.45rem .85rem;
	                    border:var(--border-hairline); background:var(--do-strip); border-radius:var(--radius-lg);
		                    padding:.5rem .7rem; margin:-.25rem 0 .75rem; color:var(--do-dim); font-size:.78rem; }
			  .account-strip span { display:flex; gap:.4rem; align-items:center; }
			  .account-strip b { color:var(--do-ink); font-weight:600; }
			  /* Current-section state: links are amber by default, so "current" flips to ink + an
			     amber underline rail — shape + hue, and visible where aria-current alone was not. */
			  .account-strip a[aria-current="page"], .primary-nav a[aria-current="page"] {
			    color:var(--do-ink); border-bottom:2px solid var(--do-amber); padding-bottom:.05rem; }
			  .manage-strip { flex-direction:column; justify-content:flex-start; }
			  .manage-group { display:grid; grid-template-columns:8.5rem minmax(0,1fr); gap:.1rem .85rem; }
			  .manage-group ul { display:flex; flex-wrap:wrap; gap:.3rem 1.1rem; margin:0; padding:0; list-style:none; }
			  @media(max-width:760px){ .manage-group { grid-template-columns:1fr; } }
			  .page-tools { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:.5rem; margin:0 0 .75rem; }
			  /* A disclosure (e.g. the roster's create-identity form) can live inline in the
			     action cluster as a compact button; when opened it breaks to its own full
			     width row so the form fields aren't squeezed into the right-aligned gutter. */
			  .page-tools > details { margin:0; }
			  .page-tools > details[open] { flex-basis:100%; }
			  .page-tools > details[open] > .fields { margin-top:.5rem; }
			  .roster-footer { display:flex; justify-content:flex-start; margin:1rem 0 0; }
			  .roster-footer .btn { display:inline-block; width:auto; text-align:center; }
		  .identity-panel { display:grid; grid-template-columns:auto minmax(0,1fr) auto; gap:1rem; align-items:center;
	                    border:var(--border-hairline); background:linear-gradient(180deg,var(--do-panel),var(--do-strip));
	                    border-radius:var(--radius-xl); padding:1rem; margin:.35rem 0 1.4rem; }
	  .empty-identity { grid-template-columns:1fr; }
	  .identity-copy h2 { border:0; padding:0; margin:.05rem 0 .15rem; font-size:1.2rem; color:var(--do-amber); }
	  .eyebrow { color:var(--do-dim); text-transform:uppercase; letter-spacing:.1em; font-size:.68rem; }
	  .section-head { display:flex; flex-direction:column; gap:.1rem; align-items:flex-start;
	                  margin:1.25rem 0 .5rem; }
	  .section-head h2 { border:0; margin:0; padding:0; }
	  .section-head p { font-size:.78rem; text-align:left; max-width:32rem; }
	  .cards { display:flex; flex-direction:column; gap:.6rem; }
	  .card { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:.7rem 1rem; align-items:center;
	          background:var(--do-panel); border:var(--border-hairline); padding:.7rem .85rem; border-radius:var(--radius-xl);
	          transition:border-color .12s ease; }
	  .card.selected-card { border-color:var(--do-amber); }
	  .card-main { display:flex; gap:.85rem; align-items:center; min-width:0; color:inherit; }
	  .card-main:hover { text-decoration:none; }
	  .card-copy { display:flex; flex-direction:column; min-width:0; gap:.12rem; }
	  .card .name { color:var(--do-ink); font-size:.95rem; font-weight:700; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
	  .card:hover { border-color:var(--do-amber); }
	  .card .dim, .identity-panel .dim { color:var(--do-dim-strong); }
	  .card .statline { font-size:var(--text-size-sm); }
	  .badges { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:.22rem; max-width:18rem; }
	  .identity-badges { align-self:start; flex-direction:column; align-items:flex-end; }
	  .freeze-banner { border:2px solid var(--do-low); background:var(--do-low-wash);
	                   color:var(--do-ink); padding:.6rem .8rem; margin:0 0 1rem; border-radius:4px; }
	  .status { font-size:.68rem; text-transform:uppercase; letter-spacing:.08em; border:var(--border-hairline);
	            border-radius:var(--radius-sm); padding:.04rem .32rem; color:var(--do-dim-strong); white-space:nowrap; }
	  .status-active, .status-ready { color:var(--do-ok); border-color:var(--do-ok-border); }
	  .status-inactive, .status-retired, .status-source, .status-local { color:var(--do-dim-strong); }
	  .status-dead, .status-warn { color:var(--do-ink); border-color:var(--do-low-border); }
	  .status-selected { color:var(--do-amber); border-color:var(--do-amber-border); }
	  .status-new { color:var(--do-amber); border-color:var(--do-amber-border); }
	  .status-triaged { color:var(--do-ink); border-color:var(--do-slate); }
	  .status-linked { color:var(--do-amber-hover); border-color:var(--do-amber-border); }
	  .status-shipped { color:var(--do-ok); border-color:var(--do-ok-border); }
	  .status-declined { color:var(--do-ink); border-color:var(--do-low-border); background:var(--do-low-wash); }
	  .status-duplicate { color:var(--do-dim-strong); border-color:var(--do-line-2); }
  /* Neutral category pill (report type etc.) — a tag, not a state, so it stays
     hue-neutral and never competes with the semantic status pill beside it. */
  .status-type { color:var(--do-dim-strong); border-color:var(--do-line-2); }
  th.col-center, td.col-center { text-align:center; }
  /* Availability toggle (P3): the published Live⇄Disabled state as one segmented
     control — the current state is the filled segment, the other is the transition
     submit. Reads its own state and is far harder to misfire than a bare danger
     button; the Live→Disabled direction carries a data-confirm. */
  .seg-toggle { display:inline-flex; margin:0; border:var(--border-control); border-radius:var(--radius-md);
                overflow:hidden; vertical-align:middle; }
  .seg-toggle .seg-on, .seg-toggle .seg-act { font:inherit; font-size:.66rem; text-transform:uppercase;
                letter-spacing:.06em; padding:.2rem .5rem; border:0; border-radius:0; line-height:1.5; }
  .seg-toggle .seg-on { font-weight:700; }
  .seg-toggle .seg-on.seg-live { background:var(--do-amber); color:var(--do-on-amber); }
  .seg-toggle .seg-on.seg-off { background:var(--do-panel-2); color:var(--do-dim-strong); }
  .seg-toggle .seg-act { background:var(--do-bg); color:var(--do-dim); cursor:pointer; }
  .seg-toggle .seg-act:hover { background:var(--do-panel-2); color:var(--do-amber); }
  .seg-toggle .seg-act.seg-to-off:hover { color:var(--do-ink); background:var(--do-low-border); }
  .seg-toggle .seg-on + .seg-act, .seg-toggle .seg-act + .seg-on { border-left:var(--border-control); }
	  .statline, .facts { display:flex; flex-wrap:wrap; gap:.35rem .65rem; color:var(--do-dim); font-size:.78rem; }
	  .statline b, .facts b { color:var(--do-ink); font-weight:600; }
	  .card-actions { grid-column:1 / -1; display:flex; justify-content:flex-end; align-items:center; gap:.5rem;
	                  padding-top:.1rem; }
	  .actions { display:flex; flex-wrap:wrap; gap:.5rem; align-items:center; margin-top:.75rem; }
	  .detail-stack .actions > details[open] { flex-basis:100%; }
	  .detail-stack .actions > details[open] > .fields { display:flex; margin-top:.75rem; }
	  .publish-new { margin:0 0 1rem; }
	  .actions form, .card-actions form { display:inline; }
	  /* Keeps the two halves of a segmented toggle on one line inside an actions row. */
	  .actions form.seg-toggle, .card-actions form.seg-toggle { display:inline-flex; }
	  .selected-note { color:var(--do-amber); text-transform:uppercase; font-size:.75rem; letter-spacing:.08em; }
	  .avatar-box { width:52px; height:68px; flex:0 0 auto; display:grid; place-items:center; border:var(--border-hairline);
	                border-radius:var(--radius-md); background:var(--do-black); overflow:hidden; }
	  .identity-avatar { width:72px; height:92px; }
	  .sheet-avatar { width:84px; height:108px; }
	  .avatar-card { width:100%; height:100%; object-fit:contain; image-rendering:pixelated; display:block; }
	  .hero { display:flex; gap:1rem; align-items:flex-start; margin:.35rem 0 1rem; }
	  .hero-copy { min-width:0; flex:1; }
	  .sheet-hero { border:var(--border-hairline); background:var(--do-panel); border-radius:var(--radius-xl); padding:1rem; }
	  .sheet-copy h1 { margin:.05rem 0 .2rem; }
	  .sheet-copy .dim { color:var(--do-dim-strong); }
	  .sheet-copy .facts { color:var(--do-dim-strong); }
	  .sheet-copy .notes { border-left:2px solid var(--do-moss); padding:.28rem .55rem; }
	  .sheet-topline { display:flex; gap:.5rem; align-items:center; margin-bottom:.2rem; }
	  .back-link { margin:0 0 .8rem; }
	  .sheet-grid { display:grid; grid-template-columns:260px minmax(0,1fr); gap:1rem; align-items:start; }
	  .panel { border:var(--border-hairline); background:var(--do-panel); border-radius:var(--radius-lg); padding:.75rem; }
	  .panel h2 { margin:0 0 .65rem; }
	  .panel .dim { color:var(--do-dim-panel); }
	  .panel-full { grid-column:1 / -1; overflow-x:auto; }
	  .pools { display:grid; gap:.7rem; }
	  .pool { display:grid; gap:var(--space-2); }
	  .pool-head { display:flex; justify-content:space-between; align-items:baseline; gap:var(--space-4); font-size:var(--text-size-sm); }
	  .pool-label { color:var(--do-dim-strong); text-transform:uppercase; letter-spacing:.06em; }
	  .pool-num { color:var(--do-ink); text-align:right; }
	  .bar { background:var(--do-panel); border:var(--border-hairline); border-radius:var(--radius-sm); height:.75rem; overflow:hidden; }
	  .fill { height:100%; transition:width .18s ease; } .fill.amber { background:var(--do-amber); } .fill.low { background:var(--do-low); }
	  .skill-group + .skill-group { margin-top:.7rem; }
	  ul.skills { list-style:none; padding:0; display:flex; flex-wrap:wrap; gap:.4rem; }
	  ul.skills li { background:var(--do-panel); border:var(--border-hairline); border-radius:var(--radius-sm); padding:.15rem .55rem; }
	  .lvl { color:var(--do-amber); font-size:.8rem; }
	  table { width:100%; border-collapse:collapse; font-size:.82rem; }
	  th, td { text-align:left; padding:.4rem .5rem; border-bottom:1px solid var(--do-line); vertical-align:top; }
	  th { color:var(--do-dim-strong); font-weight:400; text-transform:uppercase; font-size:.66rem; letter-spacing:.06em; }
	  td:first-child { color:var(--do-ink); }
	  td:not(:first-child) { color:var(--do-dim-strong); }
	  .table-wrap { overflow-x:auto; }
	  .prop-assets-table .tick-cell { width:2.5rem; padding:0; }
	  .prop-assets-table thead th { vertical-align:middle; }
	  .prop-assets-table .thumb-cell { width:72px; padding:.3rem; }
	  .prop-assets-review .thumb-cell { width:136px; }
	  /* The whole cell ticks the box: a 13px target in a 60-row list is slow to hit. */
	  .tick { display:grid; place-items:center; min-width:2.5rem; min-height:2.75rem; cursor:pointer; user-select:none; }
	  .tick input { accent-color:var(--do-amber); }
	  /* A floor so the name column is never squeezed to a few letters, and a long
	     unbroken name wraps instead of pushing the status and switch off the screen. */
	  .prop-assets-table .row-name { display:inline-block; min-width:9rem; overflow-wrap:break-word;
	                                 text-decoration:underline; text-decoration-color:var(--do-line);
	                                 text-underline-offset:.2em; }
	  .prop-assets-table .actions { flex-wrap:nowrap; white-space:nowrap; margin-top:0; }
	  .prop-thumb { width:64px; height:64px; display:grid; place-items:center; overflow:hidden;
	                border:var(--border-hairline); border-radius:var(--radius-md); background:var(--do-black); }
	  .prop-thumb:hover { border-color:var(--do-amber); }
	  .prop-thumb-lg { width:128px; height:128px; }
	  .prop-thumb img { display:block; max-width:100%; max-height:100%; object-fit:contain; image-rendering:pixelated; }
	  .prop-thumb-missing { color:var(--do-dim); font-size:.75rem; text-align:center; text-decoration:none; }
	  .prop-detail-preview { min-height:180px; display:grid; place-items:center; overflow:auto;
	                         border:var(--border-hairline); border-radius:var(--radius-md); background:var(--do-black); }
	  .prop-detail-preview img { display:block; max-width:100%; max-height:320px; object-fit:contain; image-rendering:pixelated; }
		  .btn { display:inline-block; background:var(--do-panel); color:var(--do-amber); border:var(--border-control);
		         padding:.45rem .8rem; border-radius:var(--radius-md); font-weight:700; }
		  .btn:hover { border-color:var(--do-amber); text-decoration:none; }
	  .mini-link { color:var(--do-dim-strong); font-size:.75rem; }
	  /* Primary row identifier (P1): the human name must out-rank the machine key
	     beside it — names were dimmer AND smaller than their own manifest key, with
	     no link affordance. Ink + semibold + a size above the .82rem admin code, and
	     an amber hover so it reads as the row's drill-in. Secondary links stay .mini-link. */
	  .row-name { color:var(--do-ink); font-size:.86rem; font-weight:600; }
	  .row-name:hover { color:var(--do-amber); text-decoration:underline; }
		  .mini-btn { background:var(--do-panel); color:var(--do-amber); border:var(--border-control);
		              border-radius:var(--radius-md); font:inherit; font-size:.75rem; font-weight:700; padding:.35rem .65rem; cursor:pointer; }
		  .mini-btn:hover { border-color:var(--do-amber); filter:none; }
		  /* Danger = shape + hue (DS shape+hue rule): 2px border and a rest-state rust tint,
		     not hue alone. Padding compensates so danger buttons keep the mini-btn footprint. */
		  .mini-btn-danger { color:var(--do-ink); border:2px solid var(--do-low); background:color-mix(in srgb,var(--do-low) 10%,transparent);
		                     padding:calc(.35rem - 1px) calc(.65rem - 1px); }
		  .mini-btn-danger:hover { color:var(--do-ink); border-color:var(--do-low); background:var(--do-low-border); }
		  summary.mini-btn { display:inline-block; list-style:none; }
		  summary.mini-btn::-webkit-details-marker { display:none; }
		  summary:focus-visible { outline:var(--focus-ring); outline-offset:1px; }
		  .mini-btn-primary { background:var(--do-action); border-color:var(--do-action); color:var(--do-on-action); box-shadow:var(--do-action-lip); }
		  .mini-btn-primary:hover { background:var(--do-action-hover); border-color:var(--do-action-hover); color:var(--do-on-action); }
		  .mini-btn-disabled, .btn-disabled, button:disabled { color:var(--do-dim); border-color:var(--do-disabled-border); opacity:.58; cursor:not-allowed; pointer-events:none; }
		  .mini-btn-disabled:hover, .btn-disabled:hover, button:disabled:hover { border-color:var(--do-disabled-border); background:var(--do-panel); color:var(--do-dim); }
		  .mini-btn-primary.mini-btn-disabled { background:var(--do-action); border-color:var(--do-action); color:var(--do-on-action); filter:grayscale(.3); opacity:.45; }
		  .mini-btn-primary.mini-btn-disabled:hover { background:var(--do-action); border-color:var(--do-action); color:var(--do-on-action); }
		  .ok-note { color:var(--do-ok); border-left:3px solid var(--do-ok); padding-left:.75rem; margin:.75rem 0; }
			  .err-note { color:var(--do-ink); border-left:3px solid var(--do-low); padding-left:.75rem; margin:.75rem 0; }
		  .fields { flex:1 1 18rem; display:flex; flex-direction:column; gap:.7rem; }
		  ::placeholder { color:var(--do-dim-panel); opacity:1; }
		  .field { display:block; }
		  .field[hidden] { display:none; }
		  .flabel { display:block; margin-bottom:.3rem; color:var(--do-dim-panel); font-size:.7rem;
		            letter-spacing:var(--tracking-label); text-transform:uppercase; }
		  .field input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]),
		  .field textarea, .field select { width:100%; min-width:0; background:var(--do-bg); color:var(--do-ink);
		                          border:var(--border-control); border-radius:var(--radius-md); padding:.4rem .55rem; font:inherit; }
		  .field input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):focus,
		  .field textarea:focus, .field select:focus { outline:none; border-color:var(--do-amber); }
		  .field input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):focus-visible,
		  .field textarea:focus-visible, .field select:focus-visible {
		    outline:var(--focus-ring); outline-offset:1px; }
		  .field input[type="checkbox"], .field input[type="radio"] { width:auto; margin-right:.2rem; accent-color:var(--do-amber); }
		  .field > label.dim { display:inline-flex; align-items:center; margin-right:.75rem; }
		  .field textarea { min-height:5rem; resize:vertical; }
		  .local-character-form { max-width:34rem; margin-top:1rem; }
  select { flex:1; background:var(--do-bg); color:var(--do-ink); border:var(--border-control);
	           border-radius:var(--radius-md); padding:.35rem .5rem; font:inherit; }
  select:focus { outline:none; border-color:var(--do-amber); }
			  button { background:var(--do-panel); color:var(--do-amber); border:var(--border-control); border-radius:var(--radius-md); font:inherit;
			           font-weight:700; padding:.5rem 1.1rem; cursor:pointer; }
			  button:hover { border-color:var(--do-amber); filter:none; }
			  .btn-primary { background:var(--do-action); color:var(--do-on-action); border-color:var(--do-action); box-shadow:var(--do-action-lip); }
			  .btn-primary:hover { background:var(--do-action-hover); color:var(--do-on-action); border-color:var(--do-action-hover); }
			  /* ── Staff/admin surface vocabulary — scoped to body.page-admin ── */
			  body.page-admin code { background:var(--do-black-2); border:1px solid var(--do-line); border-radius:var(--radius-xs);
			                         padding:0 .25rem; overflow-wrap:break-word; }
			  body.page-admin pre { background:var(--do-black-2); border:1px solid var(--do-line); border-radius:var(--radius-sm);
			                        padding:.5rem .6rem; overflow-x:auto; }
			  body.page-admin table { font-variant-numeric:tabular-nums; }
			  body.page-admin tbody tr:hover td { background:var(--do-strip); }
			  body.page-admin tr:target td { background:var(--do-amber-wash); }
			  /* Bounded scroll region: sticky headers only work when the wrap itself scrolls vertically. */
			  body.page-admin .table-wrap { max-height:75vh; overflow:auto; }
			  /* 5-6 column data tables squeeze into mid-word wraps when the viewport drops
			     below their natural width. Floor the table so the wrap scrolls it as a unit
			     instead — a no-op on desktop (the table already exceeds this), engaging only
			     when the container is narrower. The a11y enhancer labels the wrap scrollable. */
			  body.page-admin .table-wrap table { min-width:40rem; }
			  body.page-admin .table-wrap:focus-visible { outline:var(--focus-ring); outline-offset:1px; }
			  body.page-admin thead th { position:sticky; top:0; background:var(--do-bg); z-index:2; }
			  body.page-admin .panel thead th { background:var(--do-panel); }
			  body.page-admin .toolbar { display:flex; flex-wrap:wrap; align-items:flex-end; gap:.5rem .7rem;
			                             border:var(--border-hairline); background:var(--do-strip); border-radius:var(--radius-lg);
			                             padding:.5rem .7rem; margin:0 0 .75rem; }
			  body.page-admin .toolbar .field { flex:0 1 auto; min-width:8.5rem; }
			  body.page-admin .toolbar .actions { margin:0; align-self:flex-end; }
			  /* Bulk bar: stays at the bottom of the window while a long table scrolls, and a
			     field the chosen action does not use is hidden by the bulk-select script. */
			  body.page-admin .bulk-bar { position:sticky; bottom:0; z-index:3; background:var(--do-panel);
			                              box-shadow:0 -8px 14px -10px var(--do-black); }
			  body.page-admin .toolbar .field[hidden] { display:none; }
			  body.page-admin .bulk-bar .bulk-note { flex:1 1 16rem; }
			  body.page-admin .bulk-count { margin:0; align-self:center; color:var(--do-ink); font-size:.8rem; font-weight:600; }
			  /* Tone rails — semantic colored borders, 1:1 with the status hues (never decorative). */
			  body.page-admin .rail-ok { border-left:3px solid var(--do-ok); }
			  body.page-admin .rail-warn { border-left:3px solid var(--do-amber); }
			  body.page-admin .rail-danger { border-left:3px solid var(--do-low); }
			  body.page-admin .rail-neutral { border-left:3px solid var(--do-line-2); }
			  body.page-admin tr.rail-ok td:first-child { border-left:3px solid var(--do-ok); }
			  body.page-admin tr.rail-warn td:first-child { border-left:3px solid var(--do-amber); }
			  body.page-admin tr.rail-danger td:first-child { border-left:3px solid var(--do-low); }
			  body.page-admin tr.rail-neutral td:first-child { border-left:3px solid var(--do-line-2); }
			  /* Corner actions — the ItemTile overlay grammar generalized to admin wells/cards. */
			  body.page-admin .corner-host { position:relative; }
			  body.page-admin .corner-act { position:absolute; display:inline-grid; place-items:center; width:20px; height:20px;
			                                top:3px; right:3px; background:var(--do-black-2); border:1px solid var(--do-line-2);
			                                border-radius:var(--radius-md); color:var(--do-dim); font-size:11px; line-height:1;
			                                text-decoration:none; }
			  body.page-admin .corner-act:hover { color:var(--do-amber); border-color:var(--do-amber); text-decoration:none; }
			  body.page-admin .corner-act-tl { right:auto; left:3px; }
			  body.page-admin .corner-act-br { top:auto; bottom:3px; }
			  body.page-admin .corner-act-bl { top:auto; right:auto; bottom:3px; left:3px; }
			  /* Staff home: each group's cards as a responsive grid. */
			  body.page-admin .home-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:.6rem; }
			  /* Detail grid: preview rail + form panels with EXPLICIT placement — form panels must
			     never auto-place into the 260px rail (the sheet-grid misuse this replaces). */
			  body.page-admin .detail-grid { display:grid; grid-template-columns:260px minmax(0,1fr); gap:1rem; align-items:start; }
			  body.page-admin .detail-grid .panel-side { grid-column:1; }
			  body.page-admin .detail-grid .panel-main { grid-column:2; }
			  body.page-admin .detail-grid .panel-full { grid-column:1 / -1; }
			  /* Detail columns: for detail pages that stack SEVERAL panels per side (the
			     player console), pack each side as its own flex column instead of the
			     single-rail .detail-grid. An auto-row grid strands the short column with
			     dead vertical space next to a tall panel (e.g. Identity); independent
			     flex stacks pack contiguously. .detail-stack holds the full-width panels. */
			  body.page-admin .detail-cols { display:grid; grid-template-columns:260px minmax(0,1fr);
			                                 gap:1rem; align-items:start; }
			  body.page-admin .detail-col { display:flex; flex-direction:column; gap:1rem; min-width:0; }
			  body.page-admin .detail-stack { display:flex; flex-direction:column; gap:1rem; margin-top:1rem; }
			  .field-stacked { display:block; }
			  @media(max-width:900px){
			    body.page-admin .detail-grid { grid-template-columns:1fr; }
			    body.page-admin .detail-grid .panel-side, body.page-admin .detail-grid .panel-main { grid-column:1; }
			    body.page-admin .detail-cols { grid-template-columns:1fr; }
			    body.page-admin .toolbar .field { flex:1 1 100%; }
			    /* Stacked fields make the bar too tall to pin on a small screen. */
			    body.page-admin .bulk-bar { position:static; }
			  }
			  @media(max-width:760px){
		    body.page-login { display:block; }
		    .login-shell { grid-template-columns:1fr; min-height:100vh; }
		    .login-panel { min-height:70vh; padding:32px 24px; }
		    .login-art { min-height:30vh; background-image:linear-gradient(180deg,var(--do-black) 0%,color-mix(in srgb,var(--do-black) 25%,transparent) 45%),url("${THEME_URL}/sign-in.webp"); background-position:80% center; }
		    .identity-panel, .card, .sheet-grid { grid-template-columns:1fr; }
	    .sheet-hero { flex-direction:column; }
	    .identity-badges, .badges, .card-actions, .page-tools { justify-content:flex-start; max-width:none; }
	    .identity-badges { align-items:flex-start; }
	    .section-head { align-items:flex-start; flex-direction:column; gap:.2rem; }
	    .section-head p { text-align:left; }
	    header, .primary-nav { align-items:flex-start; flex-direction:column; justify-content:flex-start; gap:.2rem; }
	    .primary-nav { margin-left:0; }
		  }
		  @media(prefers-reduced-motion:reduce){ .fill { transition:none; } }
</style></head>
	<body class="page-${width}">
	${header}
	${heading}
${body}
${
  options.showHeader === false || width === "admin"
    ? ""
    : `<footer class="fan-note">${footNote}<a href="/chat/credits">Credits</a></footer>`
}
${
  width === "admin"
    ? ROW_SWAP_SCRIPT +
      BULK_SELECT_SCRIPT +
      CONFIRM_SUBMIT_SCRIPT +
      PENDING_SUBMIT_SCRIPT +
      A11Y_ENHANCE_SCRIPT
    : ""
}</body></html>`;
}

/**
 * SSR partial row swaps: a form marked data-swap-row POSTs via fetch with
 * Accept: text/vnd.mt.row-fragment+html; a route that supports the contract
 * performs the mutation and responds with the replacement <tr> under that
 * content-type, which swaps in place — no scroll/filter loss. Any other
 * response with this content type swaps even when its HTTP status represents a
 * validation/conflict error, so an error-bearing replacement row remains visible.
 * Redirects and responses without fragment support fall back to a full reload;
 * without JS the form submits normally (PRG remains the source of truth).
 * Registered before the pending-submit script so preventDefault suppresses it.
 */
const ROW_SWAP_SCRIPT = `<script>
  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute("data-swap-row")) return;
    const row = form.closest("tr");
    if (!row || !window.fetch) return;
    event.preventDefault();
    const confirmMessage = form.getAttribute("data-confirm");
    if (confirmMessage && !window.confirm(confirmMessage)) return;
    for (const button of form.querySelectorAll("button")) button.disabled = true;
    fetch(form.action, {
      method: "POST",
      body: new URLSearchParams(new FormData(form)),
      headers: { Accept: "text/vnd.mt.row-fragment+html" },
      credentials: "same-origin",
    })
      .then((response) => {
        const type = response.headers.get("content-type") || "";
        if (type.startsWith("text/vnd.mt.row-fragment+html")) return response.text();
        // A redirect is the route's own answer (a conflict, an expired form): go
        // where it points, as a plain submit would, so its notice is shown.
        if (response.redirected && response.url.startsWith(window.location.origin + "/")) {
          window.location.assign(response.url);
          return null;
        }
        throw new Error("no fragment");
      })
      .then((html) => {
        if (html === null) return;
        // The fresh row keeps the old one's ticks (a bulk selection in progress).
        const ticked = [...row.querySelectorAll('input[type="checkbox"]:checked')].map((box) => box.value);
        const parent = row.parentNode;
        const before = row.previousElementSibling;
        row.outerHTML = html;
        const fresh = before ? before.nextElementSibling : parent && parent.firstElementChild;
        if (fresh) {
          for (const box of fresh.querySelectorAll('input[type="checkbox"]')) {
            if (ticked.includes(box.value)) box.checked = true;
          }
        }
        document.dispatchEvent(new Event("mt:rows-changed"));
      })
      .catch(() => { window.location.reload(); });
  });
</script>
`;

/**
 * Bulk selection for a table whose row checkboxes belong to a form marked
 * data-bulk-form (the checkboxes are named "ids" and point at it with form=).
 * Everything here is an enhancement: the form submits the same without it.
 *  - a header checkbox marked data-select-all="<form id>" ticks or clears the
 *    whole page (it ships hidden, since it does nothing without this script);
 *  - shift-click ticks or clears the run of rows since the last click;
 *  - [data-selected-count] and the button's data-selected-label show how many
 *    are ticked, and the button rests while none are;
 *  - a field marked data-bulk-for="<action>" shows only while that action is
 *    chosen, and is required then, so a missing value is caught before the
 *    round trip that would lose the ticks;
 *  - the chosen option's data-confirm-template becomes the form's data-confirm
 *    (asked by the confirm script below), with {n} as "this prop"/"these 12 props".
 */
const BULK_SELECT_SCRIPT = `<script>
  for (const form of document.querySelectorAll("form[data-bulk-form]")) {
    const boxes = () =>
      [...document.querySelectorAll('input[type="checkbox"][name="ids"]')].filter((box) => box.form === form);
    const all = form.id ? document.querySelector('input[data-select-all="' + form.id + '"]') : null;
    const count = form.querySelector("[data-selected-count]");
    const button = form.querySelector("button[data-selected-label]");
    const idleLabel = button ? button.textContent : "";
    const action = form.elements.namedItem("action");
    const noun = form.getAttribute("data-bulk-noun") || "prop";
    let lastBox = null;
    let shiftHeld = false;
    const refresh = () => {
      const list = boxes();
      const ticked = list.filter((box) => box.checked).length;
      if (all) {
        all.hidden = false;
        all.checked = ticked > 0 && ticked === list.length;
        all.indeterminate = ticked > 0 && ticked < list.length;
      }
      if (count) {
        count.hidden = false;
        count.textContent = ticked + " of " + list.length + " ticked";
      }
      if (button && !button.dataset.pendingLabel) {
        button.textContent = ticked ? button.dataset.selectedLabel.replace("{n}", String(ticked)) : idleLabel;
        button.disabled = ticked === 0;
      }
      const chosen = action && "value" in action ? action.value : "";
      for (const field of form.querySelectorAll("[data-bulk-for]")) {
        const on = field.getAttribute("data-bulk-for") === chosen;
        field.hidden = !on;
        for (const input of field.querySelectorAll("input, select, textarea")) {
          input.disabled = !on;
          input.required = on;
        }
      }
      const option = action && action.selectedOptions ? action.selectedOptions[0] : null;
      const template = option ? option.getAttribute("data-confirm-template") : null;
      if (template && ticked) {
        form.setAttribute(
          "data-confirm",
          template.replace("{n}", ticked === 1 ? "this " + noun : "these " + ticked + " " + noun + "s"),
        );
      } else {
        form.removeAttribute("data-confirm");
      }
    };
    document.addEventListener("mousedown", (event) => { shiftHeld = event.shiftKey; }, true);
    document.addEventListener("keydown", (event) => { shiftHeld = event.shiftKey; }, true);
    document.addEventListener("change", (event) => {
      const target = event.target;
      if (target === all) {
        for (const box of boxes()) box.checked = all.checked;
        lastBox = null;
      } else if (target instanceof HTMLInputElement && target.name === "ids" && target.form === form) {
        const list = boxes();
        const from = lastBox ? list.indexOf(lastBox) : -1;
        const to = list.indexOf(target);
        if (shiftHeld && from >= 0 && to >= 0) {
          for (const box of list.slice(Math.min(from, to), Math.max(from, to) + 1)) box.checked = target.checked;
        }
        lastBox = target;
      }
      refresh();
    });
    document.addEventListener("mt:rows-changed", refresh);
    window.addEventListener("pageshow", refresh);
    refresh();
  }
</script>
`;

/**
 * Admin-page-only guard (P3): a plain (non row-swap) destructive form carrying
 * data-confirm gets a native confirm() before it submits — the row-swap path
 * handles its own data-confirm inline, so this covers full-reload forms (e.g. the
 * Buildings placement remove). Registered BEFORE the pending-submit script and
 * stopping immediate propagation on decline, so a cancelled submit never trips
 * the button-disable and strand a dead control.
 */
const CONFIRM_SUBMIT_SCRIPT = `<script>
  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.hasAttribute("data-swap-row")) return;
    const message = form.getAttribute("data-confirm");
    if (message && !window.confirm(message)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  });
</script>
`;

/**
 * Admin-page-only: on submit, disable the form's buttons and show a pending
 * label on the pressed one, so mutations (including destructive ones) cannot be double-POSTed into
 * a spurious 409, and the full-page round trip has visible feedback. Disabling
 * is deferred a tick so the button's name/value still serializes, and pageshow
 * restores buttons when a page returns from the back/forward cache.
 */
const PENDING_SUBMIT_SCRIPT = `<script>
  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || event.defaultPrevented) return;
    const buttons = [...form.querySelectorAll('button[type="submit"], button:not([type])')];
    const pressed = event.submitter || buttons[0];
    if (!pressed || pressed.disabled) return;
    setTimeout(() => {
      for (const button of buttons) {
        button.dataset.pendingLabel = button.textContent || "";
        button.disabled = true;
      }
      pressed.textContent = "working…";
    }, 0);
  });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    for (const button of document.querySelectorAll("button[disabled][data-pending-label]")) {
      button.textContent = button.dataset.pendingLabel || button.textContent;
      button.disabled = false;
      delete button.dataset.pendingLabel;
    }
  });
</script>
`;

/**
 * Admin-page-only a11y enhancer. Two shipped-but-dead affordances, fixed once for
 * every manager page:
 *  - .table-wrap is a bounded scroll region with an authored :focus-visible ring,
 *    but no tabindex, so keyboard/switch users can't scroll it to reach lower rows
 *    or off-screen columns. Make each focusable + a named region (label from an
 *    explicit data-scroll-label, else the nearest heading/caption, else generic).
 *  - Success notices (.ok-note) carry no role while errors use role="alert", so a
 *    screen reader hears the page title after a PRG mutation, not "Saved."/"Removed."
 *    Promote them to a polite live region (errors already announce).
 */
const A11Y_ENHANCE_SCRIPT = `<script>
  for (const wrap of document.querySelectorAll(".table-wrap")) {
    if (!wrap.hasAttribute("tabindex")) wrap.tabIndex = 0;
    wrap.setAttribute("role", "region");
    if (!wrap.hasAttribute("aria-label")) {
      let label = wrap.getAttribute("data-scroll-label");
      if (!label) {
        const scope = wrap.closest("details, section, .panel") || document.body;
        const heading = scope.querySelector("caption, h1, h2, h3");
        label = heading ? heading.textContent.trim() : "Data";
      }
      wrap.setAttribute("aria-label", label + " table, scrollable");
    }
  }
  for (const note of document.querySelectorAll(".ok-note:not([role])")) {
    note.setAttribute("role", "status");
  }
</script>
`;
