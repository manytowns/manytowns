/** Styles local to the prop browser; the manager's shared table stays as it is. */
export const PROP_BROWSER_STYLE = `<style>
  .prop-browser { min-width:0; }
  .prop-browser [hidden] { display:none !important; }
  .prop-browser-head { display:flex; justify-content:space-between; align-items:flex-start; gap:1rem; }
  .prop-browser-head h2 { margin-top:0; }
  .prop-browser-head p { max-width:65ch; }
  .prop-browser-head .mini-btn { flex-shrink:0; margin-top:.15rem; }
  .prop-browser-views { display:flex; flex-wrap:wrap; gap:.35rem; margin:.75rem 0; }
  .prop-browser-views a { display:inline-flex; align-items:center; justify-content:center;
    min-height:44px; padding:.45rem .85rem; border:var(--border-hairline); border-radius:var(--radius-md);
    color:var(--do-ink); text-decoration:none; }
  .prop-browser-views a[aria-current="page"] { background:var(--do-amber-wash); border-color:var(--do-amber);
    color:var(--do-amber); font-weight:600; }
  .prop-browser-views a:hover { border-color:var(--do-amber); }
  .prop-browser-summary { display:flex; flex-wrap:wrap; align-items:baseline; gap:.35rem 1rem; margin:.5rem 0 .8rem; }
  .prop-browser-summary p { margin:0; }
  .prop-browser-summary .dim { font-size:.8rem; }
  body.page-admin .prop-browser-toolbar { gap:.65rem .75rem; padding:.8rem; }
  body.page-admin .prop-browser-toolbar .field { min-width:9rem; flex:1 1 10rem; }
  body.page-admin .prop-browser-toolbar .prop-browser-search { flex:2 1 16rem; }
  .prop-browser-toolbar input, .prop-browser-toolbar select { width:100%; min-height:44px; }
  .prop-browser-toolbar .actions { align-items:center; }
  .prop-browser-more { flex:1 0 100%; padding-top:.2rem; }
  .prop-browser-more summary { width:fit-content; min-height:36px; color:var(--do-amber); cursor:pointer; }
  .prop-browser-extra { display:flex; flex-wrap:wrap; gap:.65rem .75rem; padding:.55rem 0 .15rem; }
  .prop-browser-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,17rem),1fr));
    gap:1rem; margin:1rem 0; }
  .prop-card { min-width:0; display:flex; flex-direction:column; border:var(--border-hairline);
    border-radius:var(--radius-lg); background:var(--do-panel); overflow:hidden; }
  .prop-card-head { padding:.85rem .9rem .65rem; border-bottom:var(--border-hairline); }
  .prop-card-head h3 { margin:0; font-size:1rem; line-height:1.35; overflow-wrap:anywhere; color:var(--do-ink); }
  .prop-card-count { margin:.2rem 0 0; color:var(--do-dim-panel); font-size:.78rem; }
  .prop-card .dim { color:var(--do-dim-panel); }
  .prop-card-picture { min-height:160px; display:grid; place-items:center; padding:.7rem;
    background:var(--do-black); border-bottom:var(--border-hairline); text-decoration:none; }
  .prop-card-picture:hover { box-shadow:inset 0 0 0 1px var(--do-amber); }
  .prop-card-picture > * { grid-area:1 / 1; }
  .prop-card-picture img { display:block; max-width:100%; max-height:160px; object-fit:contain; image-rendering:pixelated; }
  .prop-card-picture .prop-preview-missing, .prop-card-picture .prop-preview-loading {
    color:var(--do-dim-strong); text-align:center; font-size:.8rem; }
  .prop-card-choice { display:block; padding:.7rem .9rem 0; }
  .prop-card-choice .flabel { display:block; margin:0 0 .25rem; }
  .prop-card-choice select { width:100%; min-width:0; min-height:44px; font:inherit; }
  .prop-card-body { padding:.75rem .9rem .9rem; min-width:0; }
  .prop-card-name { display:inline-block; color:var(--do-ink); font-weight:600; line-height:1.4;
    overflow-wrap:anywhere; text-decoration:underline; text-decoration-color:var(--do-line-2); text-underline-offset:.2em; }
  .prop-card-meta { margin:.3rem 0; font-size:.78rem; color:var(--do-dim-panel); overflow-wrap:anywhere; }
  .prop-card-origin { margin:.6rem 0 .35rem; font-size:.75rem; line-height:1.5; color:var(--do-dim-panel); }
  .prop-card-origin b { color:var(--do-ink); font-weight:500; }
  .prop-card-state { display:flex; flex-wrap:wrap; align-items:center; gap:.35rem; margin:.45rem 0; font-size:.75rem; }
  .prop-card-state .status { white-space:normal; }
  .prop-card-note { margin:.4rem 0; font-size:.78rem; line-height:1.5; color:var(--do-dim-panel); }
  .prop-card-tags { margin:.45rem 0; display:flex; flex-wrap:wrap; gap:.3rem; }
  .prop-card-tags code { font-size:.7rem; overflow-wrap:anywhere; }
  .prop-card-access { border-top:var(--border-hairline); padding-top:.5rem; margin-top:.6rem; }
  .prop-card-access summary { min-height:36px; display:list-item; cursor:pointer; color:var(--do-amber); font-size:.78rem; }
  .prop-card-access dl { margin:.25rem 0 0; font-size:.75rem; }
  .prop-card-access dt { color:var(--do-ink); font-weight:600; margin:.35rem 0 .1rem; }
  .prop-card-access dd { color:var(--do-dim-panel); margin:0; line-height:1.45; }
  .prop-card-variants { margin-top:auto; border-top:var(--border-hairline); padding:.5rem .9rem; }
  .prop-card-variants summary { cursor:pointer; min-height:36px; color:var(--do-amber); font-size:.78rem; }
  .prop-card-variants ul { padding:0; margin:.3rem 0; list-style:none; max-height:22rem; overflow-y:auto; }
  .prop-card-variants a { display:flex; align-items:center; min-height:44px; padding:.35rem .2rem;
    color:var(--do-ink); font-size:.78rem; line-height:1.4; overflow-wrap:anywhere; border-bottom:var(--border-hairline); }
  .prop-card-variants li:last-child a { border-bottom:0; }
  .prop-card-variants a[aria-current="true"] { color:var(--do-amber); }
  .prop-browser-empty { padding:1.4rem; margin:1rem 0; border:var(--border-hairline);
    border-radius:var(--radius-lg); background:var(--do-panel); }
  .prop-browser-empty h3 { margin:0 0 .4rem; color:var(--do-ink); }
  .prop-browser-empty p { max-width:60ch; margin:.4rem 0; color:var(--do-dim-panel); }
  .prop-browser-pages { margin:1rem 0; }
  .prop-browser-pages a { min-height:44px; display:inline-flex; align-items:center; }
  .prop-browser-legend { margin:.8rem 0 1rem; color:var(--do-dim-strong); font-size:.78rem; line-height:1.55; max-width:90ch; }
  .prop-preparation { margin-top:1.5rem; }
  .prop-preparation > h3 { margin-bottom:.35rem; }
  .prop-browser-fixture { border-left:3px solid var(--do-amber); padding:.65rem .9rem; background:var(--do-amber-wash); }
  @media(max-width:600px) {
    .prop-browser-head { flex-direction:column; gap:.3rem; }
    .prop-browser-head .mini-btn { margin:0 0 .5rem; }
    .prop-browser-grid { grid-template-columns:1fr; }
    body.page-admin .prop-browser-toolbar .field { min-width:0; flex:1 1 100%; }
    .prop-browser-toolbar .actions { width:100%; }
    .prop-browser-more summary { min-height:44px; }
    .prop-card-picture { min-height:144px; }
    .prop-card-picture img { max-height:144px; }
    .prop-browser-views { width:100%; }
    .prop-browser-views a { flex:1 1 auto; }
  }
</style>`;
