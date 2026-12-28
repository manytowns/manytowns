/**
 * The page behind the staff's lamp button: the town's hour, its weather and which
 * lights are lit. It holds no data and needs none from here. The settings are
 * shared variables that the map declares, and the game's own server refuses
 * a write from anyone without LIGHT_KEEPER_TAG, which admin-api.ts gives to staff
 * and GMs.
 *
 * Like the rest of /chat, both paths are listed in the forward-auth
 * skip_path_regex.
 */
import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import type { ApiConfig } from "../config.ts";
import { gameScreenHtml } from "./game-screen.ts";

export function registerLightRoutes(app: FastifyInstance, config: ApiConfig): void {
  const lamp = readFileSync(new URL("../assets/light/lamp.png", import.meta.url));
  const page = gameScreenHtml(config.playUrl, {
    title: "Time and lights",
    module: "rp-light",
    css: LIGHT_CSS,
    body: LIGHT_BODY,
  });
  app.get("/chat/light", async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(page),
  );
  app.get("/chat/light/lamp.png", async (_request, reply) =>
    reply.type("image/png").header("cache-control", "public, max-age=3600").send(lamp),
  );
}

const LIGHT_CSS = `  #light{height:100%;display:flex;flex-direction:column}
  body:not([data-state=ok]) :is(main,#problem){display:none}
  main{flex:1;overflow-y:auto;padding:16px 14px;display:grid;gap:26px;align-content:start}
  section{display:grid;gap:12px}
  h2{font-size:17px;color:var(--amber)}
  #hour{font:400 32px/1.1 var(--heading)}
  #following{color:var(--dim)}
  #slider{width:100%;min-height:44px;accent-color:var(--amber)}
  .ends{display:flex;justify-content:space-between;color:var(--dim);font-size:13px;margin-top:-10px}
  #real{justify-self:start;background:var(--panel-2);border:1px solid var(--line-2);border-radius:4px;
    min-height:44px;padding:6px 14px}
  #real:hover:not(:disabled){border-color:var(--amber)}
  .kind{border:0;padding:0;display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
  .kind legend{float:left;width:5.5em}
  .kind div{display:flex;border:1px solid var(--line-2);border-radius:4px;overflow:hidden}
  .kind label{cursor:pointer}
  .kind input{position:absolute;opacity:0}
  .kind span{display:grid;place-content:center;min-height:44px;min-width:64px;background:var(--bg);color:var(--dim)}
  .kind label+label span{border-left:1px solid var(--line-2)}
  .kind label:hover :not(:checked)+span{color:var(--ink)}
  .kind :checked+span{background:var(--amber);color:var(--on-amber);font-weight:700}
  .kind :focus-visible+span{outline:2px solid var(--amber);outline-offset:-4px;outline-color:currentColor}
  .dim{color:var(--dim)}
  #pitch{display:flex;align-items:center;gap:10px;min-height:44px;cursor:pointer;justify-self:start}
  #pitch input{width:22px;height:22px;accent-color:var(--amber)}
  #sky{font:400 26px/1.1 var(--heading)}
  #sky-from{color:var(--dim)}
  #skies{border:1px solid var(--line-2);border-radius:4px;overflow:hidden;padding:0;
    display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:1px;background:var(--bg)}
  #skies label{cursor:pointer;position:relative;box-shadow:0 0 0 1px var(--line-2)}
  #skies label:first-child{grid-column:1/-1}
  #skies input{position:absolute;opacity:0}
  #skies span{display:grid;place-content:center;text-align:center;min-height:44px;height:100%;padding:4px 6px;
    background:var(--bg);color:var(--dim)}
  #skies label:hover :not(:checked)+span{color:var(--ink)}
  #skies :checked+span{background:var(--amber);color:var(--on-amber);font-weight:700}
  #skies :focus-visible+span{outline:2px solid currentColor;outline-offset:-4px}
  #problem{padding:8px 14px;color:var(--low)}
  #problem:empty{display:none}
`;

const LIGHT_BODY = `<div id="light">
  <header><h1 id="title">Time and lights</h1></header>
  <div id="problem" role="alert"></div>
  <main>
    <section id="clock" hidden>
      <h2>Time of day</h2>
      <div><div id="hour"></div><div id="following"></div></div>
      <input id="slider" type="range" min="0" max="1425" step="15" aria-label="Hour in town">
      <div class="ends" aria-hidden="true"><span>Midnight</span><span>Noon</span><span>Midnight</span></div>
      <button id="real" type="button">Follow the real time</button>
    </section>
    <section id="weather" hidden>
      <h2>Weather</h2>
      <div><div id="sky"></div><div id="sky-from"></div></div>
      <div id="skies" role="radiogroup" aria-label="Weather in town"></div>
      <p class="dim">Never changes a roll.</p>
    </section>
    <section id="darkness" hidden>
      <h2>Darkness</h2>
      <label id="pitch"><input id="pitch-dark" type="checkbox"> Pitch dark</label>
      <p class="dim">Players see only what lamps and lanterns light.</p>
    </section>
    <section id="lamps">
      <h2>Lights</h2>
      <div id="kinds"></div>
      <p class="dim">On auto, windows light up after dark.</p>
    </section>
  </main>
  <div id="message" role="status"></div>
</div>`;
