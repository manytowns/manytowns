/** The shared map screen. Its private, player-filtered data arrives separately. */
import { gameScreenHtml } from "./game-screen.ts";

export const NAVIGATION_CSS = `  #map-page{height:100%;display:flex;flex-direction:column}
  header{align-items:center}
  header h1{flex:1;overflow-wrap:anywhere}
  #map-page button{min-height:44px;padding:8px 12px;border:1px solid var(--line-2);border-radius:4px;
    background:var(--bg);text-align:left;overflow-wrap:anywhere}
  #map-page button:hover:not(:disabled){border-color:var(--amber)}
  #map-close{flex:none;text-align:center!important}
  body:not([data-state=ok]) :is(#map-context,#map-tabs,#map-main,#map-problem){display:none}
  #map-context{display:grid;gap:6px;padding:10px 12px;border-bottom:1px solid var(--line)}
  #map-location{color:var(--dim)}
  #map-objective{color:var(--amber);justify-self:start}
  #map-tabs{display:flex;gap:6px;overflow-x:auto;flex:none;padding:8px 12px;border-bottom:1px solid var(--line)}
  #map-tabs button{flex:none;max-width:240px}
  #map-tabs [aria-selected=true]{background:var(--amber);color:var(--on-amber);font-weight:700}
  #map-main{flex:1;min-height:0;overflow-y:auto;padding:14px 12px;display:grid;
    grid-template-columns:minmax(0,1.6fr) minmax(230px,1fr);gap:18px;align-content:start}
  #map-region{display:grid;gap:10px;align-content:start}
  #map-region h2,#map-places h2{font-size:21px}
  #map-figure{display:grid;gap:8px}
  #map-picture{display:block;width:100%;height:auto;aspect-ratio:8/5;border:1px solid var(--line-2);
    border-radius:5px;background:var(--bg)}
  .map-backdrop{image-rendering:pixelated;pointer-events:none}
  .map-path{fill:none;stroke:var(--line-2);stroke-width:10;stroke-linecap:round;stroke-linejoin:round}
  .map-join{stroke:var(--dim);stroke-width:1.5}
  .map-anchor{fill:var(--ink)}
  .map-marker{cursor:pointer}
  .map-pin{fill:var(--panel);stroke:var(--ink);stroke-width:2}
  .map-marker text{fill:var(--ink);font:700 18px var(--mono);text-anchor:middle;dominant-baseline:central}
  .map-marker[data-selected=true] .map-pin{fill:var(--amber);stroke:var(--amber)}
  .map-marker[data-selected=true] text{fill:var(--on-amber)}
  .map-goal{fill:none;stroke:var(--amber);stroke-width:3;stroke-dasharray:4 3}
  .map-here{fill:var(--ok);stroke:var(--bg);stroke-width:3}
  #map-caption{color:var(--dim);font-size:13px}
  #map-picture-problem{color:var(--dim);font-size:13px}
  #map-picture-problem:empty{display:none}
  #map-legend{display:flex;flex-wrap:wrap;gap:6px 16px;color:var(--dim);font-size:13px}
  #map-legend span{display:flex;align-items:center;gap:6px}
  .map-key{display:inline-block;width:13px;height:13px;flex:none;border:2px solid var(--ink);border-radius:50%}
  .map-key.here{background:var(--ok);border-color:var(--ok);border-radius:0;transform:rotate(45deg);width:10px;height:10px}
  .map-key.goal{border:2px dashed var(--amber)}
  #map-selection{display:grid;gap:8px;padding:12px;border:1px solid var(--line-2);border-radius:5px;
    background:var(--bg);overflow-wrap:anywhere}
  #map-selection h2{font:700 17px/1.35 var(--mono)}
  #map-selection .dim{color:var(--dim)}
  #map-arrow{display:flex;gap:10px;align-items:center;min-height:44px;cursor:pointer;justify-self:start}
  #map-arrow input{width:22px;height:22px;accent-color:var(--amber);flex:none}
  #map-arrow-note{color:var(--dim);font-size:13px}
  #map-places{display:grid;gap:10px;align-content:start}
  #map-list{list-style:none;padding:0;display:grid;gap:6px}
  #map-list button{display:flex;align-items:flex-start;gap:10px;width:100%}
  #map-list [aria-pressed=true]{border-color:var(--amber);box-shadow:inset 3px 0 var(--amber)}
  .map-number{width:26px;height:26px;flex:none;display:grid;place-content:center;border:1px solid var(--line-2);
    border-radius:50%;font-weight:700}
  .map-words{display:grid;gap:3px}
  .map-words b{font-weight:700}
  .map-words small{font-size:13px;color:var(--dim)}
  .map-badges{display:flex;flex-wrap:wrap;gap:6px;color:var(--amber);font-size:12px}
  #map-problem{flex:none;color:var(--low);padding:8px 12px;border-top:1px solid var(--line)}
  #map-problem:empty{display:none}
  @media(max-width:680px){
    #map-main{grid-template-columns:minmax(0,1fr);gap:20px;padding:12px 10px}
    #map-tabs{padding:8px 10px}
    #map-picture{min-height:190px}
    .map-pin{r:28px}
    .map-goal{r:35px}
    .map-marker text{font-size:30px}
  }
`;

export const NAVIGATION_BODY = `<div id="map-page">
  <header><h1 id="map-title">Map</h1><button id="map-close" type="button">Close</button></header>
  <div id="map-context">
    <p id="map-location"></p>
    <button id="map-objective" type="button" hidden></button>
  </div>
  <nav id="map-tabs" role="tablist" aria-label="Map areas" hidden></nav>
  <main id="map-main">
    <section id="map-region" aria-labelledby="map-region-title">
      <h2 id="map-region-title"></h2>
      <figure id="map-figure">
        <svg id="map-picture" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" aria-hidden="true" focusable="false"></svg>
        <figcaption id="map-caption">Numbers match the place list. Pick a place to show its entrance.</figcaption>
      </figure>
      <p id="map-picture-problem" role="status"></p>
      <div id="map-legend" aria-label="Map key"></div>
      <section id="map-selection" aria-live="polite" aria-label="Selected place" hidden></section>
    </section>
    <section id="map-places" aria-labelledby="map-places-title">
      <h2 id="map-places-title">Places</h2>
      <ul id="map-list"></ul>
      <p id="map-empty" hidden>No places are marked here yet.</p>
    </section>
  </main>
  <p id="map-problem" role="alert"></p>
  <div id="message" role="status"><h2>Opening the map…</h2></div>
</div>`;

export function navigationPage(playUrl: string): string {
  return gameScreenHtml(playUrl, {
    title: "Map",
    module: "rp-map",
    css: NAVIGATION_CSS,
    body: NAVIGATION_BODY,
  });
}
