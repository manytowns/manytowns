/**
 * The page behind the staff's stage button: who may speak from the stage in the room
 * they stand in. Like the light page it holds no data: the setting is a game
 * shared variable, and the game's server refuses a write from anyone but staff.
 *
 * Like the rest of /chat, both paths are listed in the forward-auth skip_path_regex.
 */
import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import type { ApiConfig } from "../config.ts";
import { gameScreenHtml } from "./game-screen.ts";

export function registerStageRoutes(app: FastifyInstance, config: ApiConfig): void {
  const icon = readFileSync(new URL("../assets/stage/stage.png", import.meta.url));
  const page = gameScreenHtml(config.playUrl, {
    title: "The stage",
    module: "rp-stage",
    css: STAGE_CSS,
    body: STAGE_BODY,
  });
  app.get("/chat/stage", async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(page),
  );
  app.get("/chat/stage/stage.png", async (_request, reply) =>
    reply.type("image/png").header("cache-control", "public, max-age=3600").send(icon),
  );
}

const STAGE_CSS = `  #stage{height:100%;display:flex;flex-direction:column}
  body:not([data-state=ok]) :is(main,#problem){display:none}
  main{flex:1;min-height:0;overflow-y:auto;padding:16px 14px;display:grid;gap:16px;align-content:start}
  fieldset{border:0;padding:0;display:grid;gap:4px}
  label{display:flex;align-items:center;gap:10px;min-height:44px;cursor:pointer}
  input:is([type=radio],[type=checkbox]){width:20px;height:20px;flex:none;accent-color:var(--amber)}
  #find{width:100%;min-height:44px;padding:6px 10px;background:var(--well);border:1px solid var(--line-2);border-radius:4px}
  #people label{border-top:1px solid var(--line)}
  .name{flex:1;overflow-wrap:anywhere}
  #quiet{justify-self:start;background:var(--panel-2);border:1px solid var(--line-2);border-radius:4px;
    color:var(--amber);min-height:44px;padding:6px 14px}
  #quiet:hover{border-color:var(--amber)}
  #nobody{padding-top:10px}
  .dim{color:var(--dim)}
  #problem{padding:8px 14px;color:var(--low)}
  #problem:empty{display:none}
`;

const STAGE_BODY = `<div id="stage">
  <header><h1>The stage</h1></header>
  <div id="problem" role="alert"></div>
  <main>
    <fieldset aria-label="Who can speak">
      <label><input type="radio" name="who" id="anybody">Anybody can speak</label>
      <label><input type="radio" name="who" id="called">Only who we call up</label>
    </fieldset>
    <p id="note" class="dim" role="status"></p>
    <div id="who">
      <input id="find" type="search" aria-label="Find somebody" placeholder="Find somebody">
      <div id="people"></div>
      <p id="nobody" class="dim" hidden>Nobody by that name is close enough to see.</p>
    </div>
    <button id="quiet" type="button">Quiet the stage</button>
  </main>
  <div id="message" role="status"></div>
</div>`;
