import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { eq, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import {
  preparationHref,
  PROP_PREPARATION_SHEET_KEY_DOMAIN,
  type PropPreparationResolver,
} from "../../asset-registry/prop-preparation.ts";
import { reviewsArt } from "../../player-art.ts";
import { esc } from "../_layout.ts";
import { registerPlayerArtRoutes } from "../player-art.ts";
import { renderArtIntakePage } from "./art-intake-page.ts";
import { managerLayout } from "./pages.ts";

export const ART_INTAKE_PATH = "/assets/add";

/** Registered only inside the existing manager staff/GM and browser-origin guards. */
export function registerArtIntakeRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  preparation?: PropPreparationResolver,
): void {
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

  app.get(`${ART_INTAKE_PATH}/pack`, async (request, reply) => {
    let html = readFileSync(new URL("./art-sheet-review.html", import.meta.url), "utf8");
    if (Object.keys((request.query ?? {}) as object).length) {
      const result = preparation?.resolve(request.query);
      if (!result?.ok) {
        return reply
          .code(result?.statusCode ?? 404)
          .header("cache-control", "private, no-store")
          .type("text/html")
          .send(
            managerLayout(
              config,
              "Pack unavailable",
              '<p>Return to Props and start again.</p><p><a href="/manager/assets/props">Props</a></p>',
              { current: "props" },
            ),
          );
      }
      const context = result.context;
      const pack = context.packs.find((one) => one.id === context.selectedPackId);
      if (!pack) {
        const choices = context.packs
          .map(
            (one) =>
              `<li><a href="${esc(preparationHref({ collection: context.collection.id, pack: one.id, revision: one.sourceRevision }))}">${esc(one.label)}</a></li>`,
          )
          .join("");
        return reply
          .header("cache-control", "private, no-store")
          .type("text/html")
          .send(
            managerLayout(
              config,
              context.collection.label,
              `<p>Choose a pack to review.</p><ul>${choices}</ul><p><a href="/manager/assets/props">Back to Props</a></p>`,
              { current: "props" },
            ),
          );
      }
      html = html
        .replace(
          "<body>",
          `<body data-preparation="${esc(JSON.stringify({ collection: context.collection, pack, sheetKeyDomain: PROP_PREPARATION_SHEET_KEY_DOMAIN }))}">`,
        )
        .replace("<h1>Review a sheet or pack</h1>", `<h1>Review ${esc(pack.label)}</h1>`)
        .replace(
          /<div id="start">[\s\S]*?<\/div>/u,
          '<div id="start"><p>Open this pack’s prepared folder to compare the art. Files stay on your computer.</p></div>',
        );
    }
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
