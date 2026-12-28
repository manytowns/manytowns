/**
 * The form players fill in after a game (game-feedback.ts): the same page in two places. In the
 * game it opens from a button in every room; `/feedback` is for whoever has gone home already.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiConfig } from "../config.ts";
import { FEEDBACK_PATH, type GameFeedbacks } from "../game-feedback.ts";
import { RunError, type Body } from "../run-error.ts";
import { gameScreenHtml } from "./game-screen.ts";

const CSS = `  .page{height:100%;display:flex;flex-direction:column}
  header{align-items:center}
  h1{overflow-wrap:anywhere}
  form{flex:1;min-height:0;overflow-y:auto;padding:14px;display:grid;gap:26px;align-content:start;
    grid-template-columns:minmax(0,640px);justify-content:center;scrollbar-color:var(--line-2) transparent}
  body:not([data-state=ok]) form{display:none}
  .dim{color:var(--dim)}
  fieldset{border:0;padding:0}
  legend{padding:0;margin-bottom:8px;font:400 18px/1.3 var(--heading);color:var(--amber)}
  fieldset>.dim{margin:-6px 0 8px}
  .scale{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
  .scale+.scale{margin-top:14px}
  .scale p{grid-column:1/-1;font-size:15px;overflow-wrap:anywhere}
  .chips{display:flex;flex-wrap:wrap;gap:6px}
  .pick{position:relative;display:grid;place-content:center;text-align:center;min-height:44px;padding:4px 10px;
    border:1px solid var(--line-2);border-radius:4px;background:var(--bg);line-height:1.2;cursor:pointer}
  .pick:hover{border-color:var(--amber)}
  .pick input{position:absolute;opacity:0}
  .pick:has(:checked){border-color:var(--amber);background:var(--amber);color:var(--on-amber);font-weight:700}
  .pick:has(:disabled){opacity:.45;cursor:default}
  .pick:has(:focus-visible){outline:2px solid var(--ink);outline-offset:2px}
  textarea{display:block;width:100%;min-height:84px;max-height:340px;field-sizing:content;resize:vertical;padding:8px 10px;
    font:16px/1.45 var(--mono);color:var(--ink);background:var(--well);border:1px solid var(--line-2);border-radius:4px}
  .tick{display:flex;gap:12px;align-items:center;min-height:44px;cursor:pointer;font-size:15px}
  .tick input{width:22px;height:22px;flex:none;accent-color:var(--amber)}
  .acts{display:flex;flex-wrap:wrap;gap:10px}
  .acts button{min-height:44px;padding:8px 18px;border:1px solid var(--line-2);border-radius:4px;background:var(--panel);
    color:var(--amber)}
  .acts .go{border-color:var(--amber);background:var(--amber);color:var(--on-amber);font-weight:700}
  #wrong{color:var(--low)}
  #wrong:empty{display:none}
`;

const BODY = `<div class="page"><header><h1 id="title">How was the game?</h1></header>
<form id="feedback"></form><div id="message" role="status"></div></div>`;

export interface Asker {
  id: string;
  isStaff: boolean;
  isGm: boolean;
}

export function registerGameFeedbackRoutes(
  app: FastifyInstance,
  config: Pick<ApiConfig, "playUrl">,
  deps: {
    resolvePlayer: (request: FastifyRequest) => Promise<Asker | null>;
    feedback: GameFeedbacks;
    /** Outside the game, for whoever is signed in on the site. */
    isOutside?: boolean;
  },
): void {
  const { feedback, isOutside = false } = deps;
  const path = isOutside ? FEEDBACK_PATH : "/chat/game/feedback";
  const page = gameScreenHtml(config.playUrl, {
    title: "How was the game?",
    module: "rp-game-feedback",
    css: CSS,
    body: BODY,
    isOutside,
  });
  app.get(path, async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(page),
  );

  async function asker(request: FastifyRequest, reply: FastifyReply): Promise<Asker | null> {
    reply.header("cache-control", "private, no-store");
    const player = await deps.resolvePlayer(request);
    if (!player) await reply.code(401).send({ error: "unauthenticated" });
    return player;
  }

  app.get(`${path}.json`, async (request, reply) => {
    const player = await asker(request, reply);
    return player ? reply.send(await feedback.view(player)) : reply;
  });

  app.post<{ Body: Body | null }>(path, async (request, reply) => {
    const player = await asker(request, reply);
    if (!player) return reply;
    try {
      await feedback.answer(player, request.body ?? {});
      return await reply.send({ ok: true });
    } catch (error) {
      if (!(error instanceof RunError)) throw error;
      return reply.code(400).send({ message: error.message });
    }
  });
}
