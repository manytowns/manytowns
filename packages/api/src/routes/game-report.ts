/** Staff's report on a game (game-report.ts). */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiConfig } from "../config.ts";
import { LINE_ICON_CSS } from "../chat/rp-icons.ts";
import { ReportConflict, type GameReports } from "../game-report.ts";
import { RunError, type Body } from "../run-error.ts";
import { gameScreenHtml } from "./game-screen.ts";

const CSS = `  .page{height:100%;display:flex;flex-direction:column}
  header{align-items:center}
  h1{overflow-wrap:anywhere;flex:1}
  h1:focus{outline:none}
  .sq{width:44px;height:44px;flex:none;display:grid;place-content:center;padding:0;border:1px solid var(--line-2);
    border-radius:4px;background:none;color:var(--amber);font-size:18px}
  .sq:hover{border-color:var(--amber)}
${LINE_ICON_CSS}  main{flex:1;min-height:0;overflow-y:auto;padding:14px;display:grid;gap:18px;align-content:start;
    grid-template-columns:minmax(0,760px);justify-content:center}
  body:not([data-state=ok]) main,body:not([data-state=ok]) #foot{display:none}
  h2{font-size:17px;color:var(--amber);margin-bottom:6px}
  .dim{color:var(--dim)}
  .ok{color:var(--ok)}
  .low{color:var(--low)}
  .small{font-size:13px}
  select,textarea{color:var(--ink);background:var(--well);border:1px solid var(--line-2);border-radius:4px;padding:8px 10px;
    min-height:44px;width:100%;font:16px/1.45 var(--mono)}
  textarea{resize:vertical;min-height:110px;max-height:340px;field-sizing:content}
  .row{display:flex;gap:10px;align-items:center;justify-content:space-between;width:100%;text-align:left;background:none;
    border:0;border-top:1px solid var(--line);padding:8px 4px;min-height:52px;overflow-wrap:anywhere}
  button.row:hover{background:var(--panel-2)}
  .row b{display:block;font:400 17px/1.25 var(--heading)}
  .row span span{display:block;color:var(--dim)}
  .row>:last-child:not(:first-child){text-align:right;flex:none}
  .todo{background:var(--note);border:1px solid var(--line-2);border-radius:4px;padding:10px 12px 4px}
  .nums{display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:1px;background:var(--line);border:1px solid var(--line)}
  .nums div{background:var(--bg);padding:8px 10px;color:var(--dim)}
  .nums b{display:block;font:400 25px/1.2 var(--heading);color:var(--ink)}
  .chips{display:grid;gap:6px}
  .chip{border:1px solid var(--line-2);border-radius:4px;background:var(--bg);padding:6px 10px;min-height:44px;text-align:left}
  .chip:hover,.chip[aria-pressed=true]{border-color:var(--amber)}
  .chip[aria-pressed=true]{color:var(--amber);background:var(--panel-2)}
  .f{display:grid;gap:6px}
  .f>span{font:400 17px var(--heading);color:var(--amber)}
  .clash{border:1px solid var(--low);border-radius:4px;padding:8px 10px;margin-top:6px;display:grid;gap:6px}
  .clash p,.said{white-space:pre-wrap;overflow-wrap:anywhere}
  .pick{display:flex;flex-wrap:wrap;gap:6px}
  .pick button{border:1px solid var(--line-2);background:var(--panel-2);border-radius:4px;min-height:44px;padding:4px 12px}
  .pick button:hover{border-color:var(--amber)}
  details{border-top:1px solid var(--line)}
  summary{cursor:pointer;min-height:48px;padding:12px 4px}
  summary:hover{background:var(--panel-2)}
  summary b{font-weight:400;color:var(--amber);float:right}
  details ul{list-style:none;padding:0 4px 12px;display:grid;gap:4px}
  details li{display:flex;justify-content:space-between;gap:12px;overflow-wrap:anywhere}
  details li span:last-child:not(:first-child){color:var(--dim);text-align:right}
  blockquote{border-left:3px solid var(--amber);background:var(--bg);padding:8px 12px;font-size:15px}
  blockquote+blockquote{margin-top:8px}
  blockquote small{display:block;margin-top:4px}
  .counts{list-style:none;padding:0}
  .counts li{display:flex;justify-content:space-between;gap:12px;padding:6px 4px;border-top:1px solid var(--line)}
  table{width:100%;border-collapse:collapse;table-layout:fixed}
  table :is(td,th){padding:8px 4px;border-top:1px solid var(--line);font-weight:400;text-align:center;overflow-wrap:anywhere}
  table tr:first-child :is(td,th){border:0;color:var(--dim);font-size:13px;vertical-align:bottom}
  table tr>:first-child{width:46%;text-align:left}
  @media(max-width:767px){table tr>:first-child{width:34%}}
  .link{margin-top:6px;color:var(--amber);user-select:all;overflow-wrap:anywhere}
  #foot{min-height:36px;font-size:13px;color:var(--ok)}
  #foot[data-bad]{color:var(--low)}
  #clip{position:fixed;left:-9999px;top:0;white-space:pre-wrap;user-select:text}
`;

const BODY = `<div class="page">
<header><button type="button" id="back" class="sq">&larr;</button><h1 id="title" tabindex="-1">Game report</h1><span id="tools"></span></header>
<main id="report"></main>
<footer id="foot" role="status"></footer>
<div id="message" role="status"></div></div>`;

export function registerGameReportRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  deps: {
    resolveSession: (
      request: FastifyRequest,
    ) => Promise<{ player: { id: string; isStaff: boolean; isGm: boolean } } | null>;
    reports: GameReports;
  },
): void {
  const page = gameScreenHtml(config.playUrl, {
    title: "Game report",
    module: "rp-game-report",
    css: CSS,
    body: BODY,
  });
  app.get("/chat/game/report", async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(page),
  );

  /** The staff member asking, or null once the refusal has been sent. */
  async function staffer(request: FastifyRequest, reply: FastifyReply) {
    reply.header("cache-control", "private, no-store");
    const session = await deps.resolveSession(request);
    if (!session) {
      await reply.code(401).send({ error: "unauthenticated" });
      return null;
    }
    if (session.player.isStaff || session.player.isGm) return session.player;
    await reply.code(403).send({ error: "staff_only" });
    return null;
  }

  app.get<{ Querystring: { game?: string } }>("/chat/game/report.json", async (request, reply) => {
    if (!(await staffer(request, reply))) return reply;
    return reply.send(await deps.reports.screen(new Date(), request.query.game));
  });

  app.post<{ Body: Body | null }>("/chat/game/report", async (request, reply) => {
    const player = await staffer(request, reply);
    if (!player) return reply;
    const body = request.body ?? {};
    const { game, module, field } = body;
    const now = new Date();
    const screen = () => deps.reports.screen(now, String(game));
    try {
      await deps.reports.change(body, now);
      request.log.info({ playerId: player.id, game, module, field }, "game report changed");
      return await reply.send({ screen: await screen() });
    } catch (error) {
      if (!(error instanceof RunError)) throw error;
      const { message } = error;
      const clash = error instanceof ReportConflict ? { theirs: error.theirs } : {};
      return reply
        .code("theirs" in clash ? 409 : 400)
        .send({ message, screen: await screen(), ...clash });
    }
  });
}
