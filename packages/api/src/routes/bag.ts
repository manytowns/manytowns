import type { FastifyInstance } from "fastify";
import type { ApiConfig } from "../config.ts";
import { bagTabs } from "./bag-tabs.ts";
import { gameScreenHtml } from "./game-screen.ts";
import { DESK_CSS } from "./papers-page.ts";

/** An empty Items tab when the game has no item inventory of its own. */
export function registerBagRoutes(app: FastifyInstance, config: ApiConfig): void {
  // A game's routes may be in a plugin that hasn't loaded yet. Let those finish
  // before filling this gap, without replacing their pages or their refusals.
  app.after((error) => {
    if (error) throw error;
    if (app.hasRoute({ method: "GET", url: "/chat/inventory" })) return;

    const page = gameScreenHtml(config.playUrl, {
      title: "Items",
      module: "rp-bag",
      css: `${DESK_CSS}  .empty-bag main{flex:1;display:grid;place-content:center;padding:24px;text-align:center}
`,
      body: `<div class="desk empty-bag">
  <header><h1>Items</h1></header>
  ${bagTabs("items")}
  <main><p role="status">You carry no items.</p></main>
  <div id="message" role="status"></div>
</div>`,
    });
    app.get("/chat/inventory", async (_request, reply) =>
      reply.type("text/html").header("cache-control", "no-store").send(page),
    );
  });
}
