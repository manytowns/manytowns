/** The plain pages of our own that stand outside the game: on the way to another world, and the host's login. */
const SIGNS: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};
export const esc = (text: string) => text.replace(/[&<>"]/gu, (sign) => SIGNS[sign]!);

/** Nothing on them runs, and nobody may show them inside a page of theirs. */
export const PAGE_RULES =
  "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'";

/**
 * The marks round the body are for Cloudflare, where a town is behind it. It hides mail addresses and has a
 * script show them again, which PAGE_RULES don't let run.
 *
 * `own`: what a game's own style sheet holds on to, and where that is when the game has one.
 */
export const page = (
  siteName: string,
  title: string,
  body: string,
  own?: { name: string; css?: string },
) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title === siteName ? title : `${title} · ${siteName}`)}</title>
<link rel="stylesheet" href="/theme/map.css">
<style>
  body { margin: 0; min-height: 100dvh; display: grid; place-content: center; padding: 24px;
    box-sizing: border-box; background: var(--ground); color: var(--ink);
    font: var(--weight-body) 1.0625rem/1.5 var(--font-body); }
  main { max-width: 32rem; }
  h1 { font: var(--weight-heading) 1.75rem/1.2 var(--font-heading); margin: 0 0 12px;
    overflow-wrap: anywhere; }
  p, li { overflow-wrap: anywhere; }
  ul { padding-left: 1.2em; }
  .ways { display: grid; gap: 12px; margin-top: 24px; }
  .ways form { display: contents; }
  .ways :is(a, button) { display: block; box-sizing: border-box; width: 100%; min-height: 48px;
    padding: 12px 16px; text-align: center; font: inherit; border-radius: var(--radius, 6px);
    text-decoration: none; cursor: pointer; border: 1px solid var(--edge); background: none;
    color: var(--ink); overflow-wrap: anywhere; }
  .ask label { display: block; margin-top: 16px; }
  .ask input:not([type="hidden"]) { display: block; box-sizing: border-box; width: 100%; min-height: 48px;
    margin-top: 6px; padding: 10px 12px; font: inherit; color: var(--ink); background: var(--panel, var(--ground));
    border: 1px solid var(--edge); border-radius: var(--radius, 6px); }
  .ask fieldset { border: 0; margin: 20px 0 0; padding: 0; min-width: 0; display: grid; gap: 8px; }
  .ask legend { padding: 0 0 8px; }
  .ask .choice { display: flex; gap: 12px; align-items: flex-start; margin: 0; min-height: 48px;
    box-sizing: border-box; padding: 11px 14px; border: 1px solid var(--edge);
    border-radius: var(--radius, 6px); cursor: pointer; }
  .ask .choice:has(:checked) { outline: 2px solid var(--action); outline-offset: -1px; }
  .ask .choice input[type="radio"] { width: 20px; min-height: 20px; height: 20px; flex: none;
    margin: 2px 0 0; padding: 0; accent-color: var(--action); }
  .ask .choice img { flex: none; max-width: 64px; max-height: 64px; image-rendering: pixelated; }
  .ask .choice span { min-width: 0; overflow-wrap: anywhere; }
  .ways .main { background: var(--action); color: var(--on-action); border-color: var(--action); }
  :focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
</style>${
  own?.css
    ? `
<link rel="stylesheet" href="${esc(own.css)}">`
    : ""
}</head>
<body${own ? ` class="${esc(own.name)}"` : ""}><main><h1>${esc(title)}</h1><!--email_off-->${body}<!--/email_off--></main></body></html>`;
