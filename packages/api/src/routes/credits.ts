/**
 * Credits, for anybody. The game opens this from its settings, where the app
 * session cookie doesn't reach, so the path is in the forward-auth skip_path_regex.
 */
import type { FastifyInstance } from "fastify";
import type { Db } from "@manytowns/db";
import { creditsHtml, softwareNotices, songCredits } from "../credits.ts";
import type { EventRules } from "../game/events.ts";
import { loadProgramme } from "../radio.ts";
import { SCREEN_LOOK } from "./game-screen.ts";

export function registerCreditsRoutes(
  app: FastifyInstance,
  playUrl: string,
  db: Db,
  game?: EventRules["credits"],
): void {
  app.get("/chat/credits", async (_request, reply) =>
    reply
      .type("text/html")
      .header("cache-control", "no-store")
      .send(
        creditsPage(
          creditsHtml(songCredits(await loadProgramme(db)), game) + softwareNotices(playUrl),
        ),
      ),
  );
}

const creditsPage = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Credits</title>
<style>
${SCREEN_LOOK}  body{max-width:720px;margin:0 auto;padding:24px 16px 48px;background:var(--panel);color:var(--ink);font:16px/1.6 var(--mono)}
  h1,h2{font-family:var(--heading);font-weight:400;line-height:1.15;color:var(--amber)}
  h2{margin:32px 0 8px}
  ul{padding-left:20px}
  li{margin:4px 0}
  a{color:var(--amber)}
</style></head><body><main><h1>Credits</h1>${body}</main></body></html>`;
