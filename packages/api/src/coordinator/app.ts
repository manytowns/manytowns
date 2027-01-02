import { readFile } from "node:fs/promises";
import Fastify from "fastify";
import type { Db } from "@manytowns/db";
import { createWorldList } from "../crossing/listed.ts";
import { theme, THEME_URL } from "../theme.ts";
import { registerVersionRoute } from "../routes/version.ts";
import { registerWorldListRoutes } from "../routes/world-lists.ts";
import { registerManagerScopeGuards } from "../routes/manager/guards.ts";
import { registerWorldListManagerRoutes } from "../routes/manager/world-list-routes.ts";
import { registerSettingInquiryManagerRoutes } from "../routes/manager/setting-inquiries-routes.ts";
import { registerSettingInquiryRoutes } from "../routes/setting-inquiries.ts";
import { settingInquiryPage, settingInquiryReceivedPage } from "../routes/setting-inquiry-page.ts";
import { layout } from "../routes/_layout.ts";
import type { CoordinatorConfig } from "./config.ts";

/** A directory only. Never opens a Game, creates a world key or advertises a town. */
export function buildCoordinator({ config, db }: { config: CoordinatorConfig; db: Db }) {
  const app = Fastify({
    logger: {
      redact: ["req.headers.authorization", "req.headers.x-manytowns-proxy-assertion"],
      // Request paths may carry a private inquiry or a staff search. Keep logs
      // useful without persisting their query strings or identities.
      serializers: { req: (req) => ({ method: req.method, url: req.url?.split("?")[0] }) },
    },
  });
  const keeper = createWorldList(db, { own: config.playUrl, setting: null });
  app.get("/healthz", async () => ({ ok: true, role: "coordinator" }));
  app.get("/", (_request, reply) => reply.code(303).redirect("/settings"));
  registerVersionRoute(app, { versionFilePath: "/run/manytowns-flags/version.json" });
  for (const prefix of ["/theme", THEME_URL]) {
    app.get<{ Params: { "*": string } }>(`${prefix}/*`, async (request, reply) => {
      const file = theme.file(request.params["*"]);
      if (!file) return reply.code(404).send();
      return reply
        .header("cache-control", "public, max-age=3600")
        .type(file.type)
        .send(await readFile(file.path));
    });
  }
  app.get("/chat/credits", (_request, reply) =>
    reply
      .type("text/html")
      .send(
        layout(
          config,
          "Credits",
          '<p><a href="/notices/art">Art credits</a> · <a href="/notices/software">Software notices</a></p><p>Each setting lists its own credits.</p>',
          { showHeader: false },
        ),
      ),
  );
  for (const [path, file] of [
    ["art", "ART-CREDITS.md"],
    ["software", "THIRD-PARTY-NOTICES.txt"],
  ]) {
    app.get(`/notices/${path}`, async (_request, reply) =>
      reply
        .type("text/plain; charset=utf-8")
        .send(await readFile(new URL(`../../../../${file}`, import.meta.url), "utf8")),
    );
  }
  registerWorldListRoutes(app, config, db, keeper);
  app.register(async (scope) => {
    registerSettingInquiryRoutes(scope, config, db, {
      renderForm: settingInquiryPage,
      renderReceived: settingInquiryReceivedPage,
    });
  });
  app.register(
    async (scope) => {
      registerManagerScopeGuards(scope, config, db);
      scope.get("/", (_request, reply) => reply.code(303).redirect("/manager/world-list"));
      registerWorldListManagerRoutes(scope, config, db, keeper);
      registerSettingInquiryManagerRoutes(scope, config, db);
    },
    { prefix: "/manager" },
  );
  let sweep: ReturnType<typeof setInterval> | undefined;
  app.addHook("onListen", async () => {
    sweep = setInterval(() => {
      keeper.sweep().catch((err: unknown) => app.log.warn({ err }, "Directory sweep failed"));
    }, 2 * 60_000).unref();
  });
  app.addHook("onClose", async () => clearInterval(sweep));
  return app;
}
