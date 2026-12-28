/** Staff's "Who's here" screen (whos-here.ts). */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import type { EventRules } from "../game/events.ts";
import { loadHostedGame } from "../game-host.ts";
import type { WhosHere } from "../whos-here.ts";
import { gameScreenHtml } from "./game-screen.ts";

/** For a game that says no more on anybody. */
const PLAIN = {
  browserModule: "rp-who",
  css: `  .page{height:100%;display:flex;flex-direction:column}
  header a{margin-left:auto;color:var(--amber)}
  main{flex:1;min-height:0;overflow-y:auto;padding:14px}
  body:not([data-state=ok]) main{display:none}
  ul{list-style:none;padding:0;max-width:600px}
  li{display:flex;justify-content:space-between;gap:14px;padding:10px 0;border-top:1px solid var(--line);overflow-wrap:anywhere}
  .dim{color:var(--dim)}
`,
  body: `<div class="page">
<header><h1>Who's here</h1><a href="/chat/game/run">Run the game</a></header>
<main id="who"></main>
<div id="message" role="status"></div></div>`,
};

export function registerWhosHereRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  deps: {
    resolveSession: (
      request: FastifyRequest,
    ) => Promise<{ player: { isStaff: boolean; isGm: boolean } } | null>;
    here: WhosHere;
    page?: NonNullable<EventRules["whosHere"]>["page"];
  },
): void {
  const { browserModule, css, body } = deps.page ?? PLAIN;
  const page = gameScreenHtml(config.playUrl, {
    ...{ title: "Who's here", module: browserModule, css, body },
  });
  app.get("/chat/game/here", async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(page),
  );

  app.get("/chat/game/here.json", async (request, reply: FastifyReply) => {
    reply.header("cache-control", "private, no-store");
    const session = await deps.resolveSession(request);
    if (!session) return reply.code(401).send({ error: "unauthenticated" });
    if (!session.player.isStaff && !session.player.isGm) {
      return reply.code(403).send({ error: "staff_only" });
    }
    const now = new Date();
    return reply.send(await deps.here.view(await loadHostedGame(db, now), now));
  });
}
