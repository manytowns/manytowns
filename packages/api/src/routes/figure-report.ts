/** A report opened by pressing a placed figure in the town. */
import type { FastifyInstance } from "fastify";
import { gameScreenHtml } from "./game-screen.ts";

export function registerFigureReportPage(app: FastifyInstance, playUrl: string): void {
  const page = gameScreenHtml(playUrl, {
    title: "Report figure",
    module: "rp-figure-report",
    css: `main{padding:16px;overflow:auto}form{display:grid;gap:12px}
      label{display:grid;gap:5px}input,select,textarea,button{min-height:44px;padding:10px;font:inherit;
      color:var(--ink);background:var(--well);border:1px solid var(--line-2);border-radius:4px;width:100%}
      textarea{resize:vertical}p{overflow-wrap:anywhere;margin:0 0 14px}
      button{background:var(--amber);color:var(--on-amber);font-weight:700}
      :focus-visible{outline:2px solid var(--amber);outline-offset:3px}`,
    body: `<header><h1>Report figure</h1></header><main>
      <p id="figure-name"></p><p>Staff will read who placed and moved this figure. They can follow up with you.</p>
      <form id="figure-report"><label>What was wrong?<select id="category">
        <option value="other">Something else</option><option value="harassment">Harassment</option>
        <option value="impersonation">Impersonation</option><option value="cheating">Cheating</option>
      </select></label><label>What happened?<textarea id="reason" rows="5" maxlength="4000" required></textarea></label>
      <button id="send-report">Send to staff</button></form><p id="report-state" role="status"></p></main>`,
  });
  app.get("/chat/npc/report", async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(page),
  );
}
