import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { eq, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import { reviewsArt } from "../../player-art.ts";
import { registerPlayerArtRoutes } from "../player-art.ts";
import { renderArtIntakePage } from "./art-intake-page.ts";
import { managerLayout } from "./pages.ts";

export const ART_INTAKE_PATH = "/assets/add";

/** Registered only inside the existing manager staff/GM and browser-origin guards. */
export function registerArtIntakeRoutes(app: FastifyInstance, config: ApiConfig, db: Db): void {
  app.get(ART_INTAKE_PATH, async (_request, reply) =>
    reply
      .header("cache-control", "private, no-store")
      .type("text/html")
      .send(managerLayout(config, "Add art", renderArtIntakePage(), { current: "props" })),
  );
  registerPlayerArtRoutes(
    app,
    config,
    db,
    {
      resolveSession: async (request: FastifyRequest) => {
        const staff = (request as FastifyRequest & { staffPlayer?: { id: string } }).staffPlayer;
        if (!staff?.id) return null;
        const [player] = await db
          .select()
          .from(schema.players)
          .where(eq(schema.players.id, staff.id))
          .limit(1);
        return player && reviewsArt(player) ? { player } : null;
      },
    },
    { context: "manager" },
  );

  app.get(`${ART_INTAKE_PATH}/pack`, async (_request, reply) => {
    const html = readFileSync(new URL("./art-sheet-review.html", import.meta.url), "utf8");
    const script = /<script>([\s\S]*?)<\/script>/u.exec(html)?.[1];
    if (!script) throw new Error("The sheet review page has no script");
    const hash = createHash("sha256").update(script).digest("base64");
    return reply
      .header("cache-control", "private, no-store")
      .header(
        "content-security-policy",
        `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src blob: data:; connect-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
      )
      .type("text/html")
      .send(html);
  });
}
