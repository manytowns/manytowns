/** Styles local to the prop browser; the manager's shared table stays as it is. */
export const PROP_BROWSER_STYLE = `<style>
  .prop-browser { min-width:0; }
  .prop-browser [hidden] { display:none !important; }
  .prop-browser-head { display:flex; flex-direction:row; justify-content:space-between; align-items:center; gap:1rem; }
  .prop-browser-head h2 { margin:0; }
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
  .prop-browser-review { font-size:.8rem; }
  body.page-admin .prop-browser-toolbar { gap:.65rem .75rem; padding:.8rem; }
  body.page-admin .prop-browser-toolbar .field { min-width:9rem; flex:1 1 10rem; }
  body.page-admin .prop-browser-toolbar .prop-browser-search { flex:2 1 16rem; }
  .prop-browser-toolbar input, .prop-browser-toolbar select { width:100%; min-height:44px; }
  .prop-browser-toolbar .actions { align-items:center; align-self:flex-end; }
  .prop-browser-more { flex:0 0 auto; align-self:flex-end; }
  .prop-browser-more[open] { flex:1 0 100%; }
  .prop-browser-more summary { width:fit-content; min-height:44px; padding:.6rem 0; color:var(--do-amber); cursor:pointer; }
  .prop-browser-extra { display:flex; flex-wrap:wrap; gap:.65rem .75rem; padding:.55rem 0 .15rem; }
  .prop-browser-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,17rem),1fr));
    gap:1rem; margin:1rem 0; }
  .prop-card { min-width:0; display:flex; flex-direction:column; border:var(--border-hairline);
    border-radius:var(--radius-lg); background:var(--do-panel); overflow:hidden; }
  .prop-card-head { display:flex; justify-content:space-between; gap:.5rem; padding:.85rem .9rem .65rem; border-bottom:var(--border-hairline); }
  .prop-card-head h3 { margin:0; font-size:1rem; line-height:1.35; text-transform:none; letter-spacing:normal; overflow-wrap:anywhere; color:var(--do-ink); }
  .prop-card-count { margin:.2rem 0 0; color:var(--do-dim-panel); font-size:.78rem; }
  .prop-card-count [data-prop-bulk-link] { display:inline-flex; align-items:center; min-height:44px; margin-left:.35rem; }
  .prop-card .dim { color:var(--do-dim-panel); }
  .prop-card-picture { min-height:160px; display:grid; place-items:center; padding:.7rem;
    background:var(--do-black); border-bottom:var(--border-hairline); text-decoration:none; }
  .prop-card-picture:hover { box-shadow:inset 0 0 0 1px var(--do-amber); }
  .prop-card-picture > * { grid-area:1 / 1; }
  .prop-card-picture img { display:block; max-width:100%; max-height:160px; object-fit:contain; image-rendering:pixelated; }
  .prop-card-picture .prop-preview-missing, .prop-card-picture .prop-preview-loading {
    color:var(--do-dim-strong); text-align:center; font-size:.8rem; }
  .prop-card-tick { min-width:44px; min-height:44px; display:flex; align-items:center; justify-content:center; }
  .prop-variant-list { list-style:none; margin:0; padding:.4rem .7rem; border-top:var(--border-hairline); max-height:18rem; overflow:auto; }
  .prop-variant-list li { display:flex; align-items:center; gap:.4rem; border-bottom:var(--border-hairline); }
  .prop-variant-list li:last-child { border:0; }
  .prop-variant-list label { min-height:64px; display:flex; align-items:center; gap:.45rem; flex:1; min-width:0; cursor:pointer; font-size:.78rem; }
  .prop-variant-list img { object-fit:contain; image-rendering:pixelated; flex-shrink:0; }
  .prop-variant-list span { overflow-wrap:anywhere; }
  .prop-variant-list a { display:inline-flex; align-items:center; min-height:44px; padding:.3rem; font-size:.78rem; }
  .prop-variant-list a[aria-current] { color:var(--do-ink); font-weight:600; }
  .prop-card[data-selection-state=partial], .prop-card[data-selection-state=all] { border-color:var(--do-amber); }
  body.page-admin .prop-browser-bulk { top:0; bottom:auto; }
  .prop-browser-bulk .bulk-scope, .prop-browser-bulk .bulk-page-select, .prop-browser-bulk [data-prop-limit] { flex:1 0 100%; margin:0; font-size:.78rem; }
  .prop-browser-bulk [data-prop-limit] { color:var(--do-amber); }
  .bulk-page-select { display:flex; align-items:center; gap:.5rem; min-height:44px; }
  .publish-new { display:flex; flex-wrap:wrap; align-items:center; gap:.5rem; }
  .publish-new .dim { font-size:.75rem; }
  .prop-card-body { padding:.3rem .9rem .65rem; min-width:0; }
  .prop-card-facts { display:flex; align-items:center; justify-content:space-between; gap:.5rem; }
  .prop-card-size { color:var(--do-dim-panel); font-size:.78rem; }
  .prop-card-detail { display:inline-flex; align-items:center; min-height:44px; }
  .prop-card-restriction { margin:0; color:var(--do-amber); font-size:.78rem; line-height:1.4; }
  .prop-card-state { display:flex; flex-wrap:wrap; align-items:center; gap:.35rem; margin:.45rem 0; font-size:.75rem; }
  .prop-card-state .status { white-space:normal; }
  .prop-card-note { margin:.4rem 0; font-size:.78rem; line-height:1.5; color:var(--do-dim-panel); }
  .prop-card-access { border-top:var(--border-hairline); padding-top:.5rem; margin-top:.6rem; }
  .prop-card-access summary { min-height:36px; display:list-item; cursor:pointer; color:var(--do-amber); font-size:.78rem; }
  .prop-card-access dl { margin:.25rem 0 0; font-size:.75rem; }
  .prop-card-access dt { color:var(--do-ink); font-weight:600; margin:.35rem 0 .1rem; }
  .prop-card-access dd { color:var(--do-dim-panel); margin:0; line-height:1.45; }
  .prop-browser-empty { padding:1.4rem; margin:1rem 0; border:var(--border-hairline);
    border-radius:var(--radius-lg); background:var(--do-panel); }
  .prop-browser-empty h3 { margin:0 0 .4rem; color:var(--do-ink); }
  .prop-browser-empty p { max-width:60ch; margin:.4rem 0; color:var(--do-dim-panel); }
  .prop-browser-pages { margin:1rem 0; }
  .prop-browser-pages a { min-height:44px; display:inline-flex; align-items:center; }
  .prop-browser-legend { margin:.8rem 0 1rem; color:var(--do-dim-strong); font-size:.78rem; line-height:1.55; max-width:90ch; }
  .prop-preparation { margin:1rem 0; border:var(--border-hairline); border-radius:var(--radius-md); padding:.65rem .9rem; }
  .prop-preparation > summary { min-height:44px; padding:.5rem 0; cursor:pointer; color:var(--do-amber); }
  .prop-preparation-list { list-style:none; margin:0; padding:0; }
  .prop-preparation-list > li { display:flex; align-items:center; justify-content:space-between; gap:1rem; border-top:var(--border-hairline); padding:.75rem 0; }
  .prop-preparation-list h3 { margin:0; font-size:.9rem; text-transform:none; letter-spacing:normal; }
  .prop-preparation-list p { margin:.3rem 0 0; font-size:.78rem; color:var(--do-dim-strong); }
  .prop-preparation-list a { flex-shrink:0; min-height:44px; display:inline-flex; align-items:center; }
  .prop-browser-fixture { border-left:3px solid var(--do-amber); padding:.65rem .9rem; background:var(--do-amber-wash); }
  @media(max-width:600px) {
    body.page-admin .prop-browser-bulk { position:static; }
    .prop-browser-head .mini-btn { margin:0; }
    .prop-browser-grid { grid-template-columns:1fr; }
    body.page-admin .prop-browser-toolbar .field { min-width:0; flex:1 1 100%; }
    .prop-preparation-list > li { flex-direction:column; align-items:flex-start; gap:.5rem; }
    .prop-card-picture { min-height:144px; }
    .prop-card-picture img { max-height:144px; }
    .prop-browser-views { width:100%; }
    .prop-browser-views a { flex:1 1 auto; }
  }
</style>`;
