/** The player's inbox (inbox.ts), and staff's page for writing to it (staff-messages.ts). */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiConfig } from "../config.ts";
import type { Session as GameSession } from "../game/game.ts";
import type { HostedGame } from "../game-host.ts";
import type { Inbox } from "../inbox.ts";
import { RunError, type Body } from "../run-error.ts";
import type { StaffMessages } from "../staff-messages.ts";
import { gameScreenHtml } from "./game-screen.ts";

const CSS = `  .page{height:100%;display:flex;flex-direction:column}
  header a{margin-left:auto;color:var(--amber)}
  main{flex:1;min-height:0;overflow-y:auto;padding:14px;display:grid;gap:14px;align-content:start}
  body:not([data-state=ok]) main{display:none}
  .dim{color:var(--dim)}
  h2{font-size:18px}
  section,label{display:grid;gap:4px}
  section{gap:12px;max-width:600px}
  input,select,textarea{font:inherit;font-size:16px;color:var(--ink);background:var(--well);border:1px solid var(--line-2);
    border-radius:4px;padding:8px 10px;min-height:44px;width:100%}
  textarea{resize:vertical}
  .acts{display:flex;flex-wrap:wrap;gap:8px}
  main button{min-height:44px;padding:8px 14px;background:var(--panel-2);color:var(--ink);border:1px solid var(--line-2);border-radius:4px}
  main .go{background:var(--amber);color:var(--on-amber);border-color:var(--amber);font-weight:700}
  main .sure{background:var(--low);color:var(--well);border-color:var(--low)}
  main button:disabled{opacity:.6}
  .note{color:var(--ok)}
  .bad{color:var(--low)}
  ul{list-style:none;padding:0;max-width:600px}
  li{display:grid;gap:4px;padding:12px 0;border-top:1px solid var(--line)}
  .said{white-space:pre-wrap;overflow-wrap:anywhere}
  li .acts{margin-top:4px}
`;
const BODY = `<div class="page">
<header><h1>Message players</h1><a href="/chat/game/run">Run the game</a></header>
<main id="messages"></main>
<div id="message" role="status"></div></div>`;

interface Session {
  player: GameSession["player"];
}

export function registerInboxRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  deps: {
    resolveSession: (request: FastifyRequest) => Promise<Session | null>;
    inbox: Inbox;
    messages: StaffMessages;
    game: (now: Date) => Promise<HostedGame | null>;
  },
): void {
  async function signedIn(request: FastifyRequest, reply: FastifyReply) {
    reply.header("cache-control", "private, no-store");
    const session = await deps.resolveSession(request);
    if (!session) await reply.code(401).send({ error: "unauthenticated" });
    return session?.player;
  }
  async function staffer(request: FastifyRequest, reply: FastifyReply) {
    const player = await signedIn(request, reply);
    if (!player || player.isStaff || player.isGm) return player;
    await reply.code(403).send({ error: "staff_only" });
    return undefined;
  }

  app.get("/chat/inbox.json", async (request, reply) => {
    const player = await signedIn(request, reply);
    return player ? reply.send(await deps.inbox.read(player)) : reply;
  });

  app.post<{ Body: Body | null }>("/chat/inbox/seen", async (request, reply) => {
    const player = await signedIn(request, reply);
    if (!player) return reply;
    const { until } = request.body ?? {};
    const at = new Date(typeof until === "string" ? until : "");
    if (Number.isNaN(at.getTime())) return reply.code(400).send({ message: "Say up to when." });
    await deps.inbox.see(player.id, at);
    return reply.send({});
  });

  const page = gameScreenHtml(config.playUrl, {
    ...{ title: "Message players", module: "rp-messages", css: CSS, body: BODY },
  });
  app.get("/chat/game/messages", async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(page),
  );
  app.get("/chat/game/messages.json", async (request, reply) => {
    const player = await staffer(request, reply);
    if (!player) return reply;
    const now = new Date();
    return reply.send(await deps.messages.view(player.id, await deps.game(now), now));
  });
  app.post<{ Body: Body | null }>("/chat/game/messages", async (request, reply) => {
    const player = await staffer(request, reply);
    if (!player) return reply;
    const now = new Date();
    const body = request.body ?? {};
    const game = await deps.game(now);
    try {
      const message = await deps.messages.change(player.id, game, body, now);
      request.log.info({ playerId: player.id, change: body.do }, "message to players");
      return await reply.send({ message, view: await deps.messages.view(player.id, game) });
    } catch (error) {
      if (!(error instanceof RunError)) throw error;
      return reply.code(400).send({ message: error.message });
    }
  });
}
