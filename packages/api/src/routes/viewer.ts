import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import type { Db } from "@manytowns/db";
import { CONNECTING_OVER, connectingTo, registerAccountPage } from "../accounts/account-page.ts";
import { registerPlainCharacterRoutes } from "../accounts/plain-characters.ts";
import { signedOutPage } from "../accounts/signed-out-page.ts";
import type { AuthentikAdminClient } from "../authentik/admin-client.ts";
import { canonicalBrowserOrigin, isTrustedBrowserRequest } from "../browser-origin.ts";
import type { ApiConfig } from "../config.ts";
import type { PeopleRules } from "../game/people.ts";
import { findOrCreatePlayer, identityFromHeaders } from "../identity.ts";
import { theme, THEME_URL } from "../theme.ts";
import { esc, layout, loginLogo } from "./_layout.ts";
import type { GameParts } from "../game/game.ts";
import { createGameFeedback } from "../game-feedback.ts";
import { registerGameFeedbackRoutes } from "./game-feedback.ts";
import { registerCharacterCreatorRoutes } from "./viewer/creator-routes.ts";

/**
 * Player-facing character/inventory viewer — server-rendered so
 * it works as a game cowebsite iframe with zero build tooling. Auth arrives via
 * Traefik forward-auth headers, same as the /me JSON routes.
 */
export function registerViewerRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  {
    signIn,
    accountDeleted,
    characters,
    disguises,
    openSite,
  }: PeopleRules & Pick<GameParts, "openSite"> = {},
  signIns?: AuthentikAdminClient,
) {
  const {
    heading = `Enter ${config.worldName}`,
    text = `Sign in to reach your characters and enter ${config.worldName}.`,
    button = "Sign in",
    note = "",
  } = signIn ?? {};
  const expectedOrigin = canonicalBrowserOrigin(config.appExternalUrl);

  // The fonts and pictures of the look. They keep their names when a game's look changes.
  app.get<{ Params: { "*": string } }>(`${THEME_URL}/*`, async (request, reply) => {
    const file = theme.file(request.params["*"]);
    if (!file) return reply.code(404).send({ error: "not found" });
    return reply
      .header("Cache-Control", "public, max-age=3600")
      .type(file.type)
      .send(await readFile(file.path));
  });

  // The viewer embeds as a game cowebsite iframe. play and app are same-SITE but
  // different-ORIGIN, so X-Frame-Options SAMEORIGIN would break the embed —
  // frame-ancestors is the correct control.
  app.addHook("onSend", async (_request, reply) => {
    reply.header("Content-Security-Policy", `frame-ancestors 'self' ${config.playUrl}`);
  });

  app.addHook("preHandler", async (request, reply) => {
    if (request.routeOptions.url === `${THEME_URL}/*`) return;
    const identity = identityFromHeaders(request, config.proxyAssertionToken);
    if (!identity && config.emailAccounts) {
      return reply
        .code(401)
        .header("Cache-Control", "no-store")
        .type("text/html")
        .send(signedOutPage(config));
    }
    if (!identity) {
      const signInUrl = config.appExternalUrl.replace(/\/+$/, "");
      return reply
        .code(401)
        .header("Cache-Control", "no-store")
        .type("text/html")
        .send(
          layout(
            config,
            "Sign in",
            `<section class="login-shell" aria-labelledby="login-heading">
  <div class="login-panel">
    ${loginLogo(config)}
    <h1 id="login-heading">${esc(heading)}</h1>
    <p class="login-copy">${esc(text)}</p>
    <a class="btn btn-primary login-cta" href="${esc(signInUrl)}">${esc(button)}</a>
    <p class="login-help">${esc(note)} <a href="/chat/credits">Credits</a></p>
  </div>
  <div class="login-art" aria-hidden="true"></div>
</section>`,
            { width: "login", showHeader: false, showTitle: false },
          ),
        );
    }
    request.identity = identity;
    if (!isTrustedBrowserRequest(request.method, request.headers, expectedOrigin)) {
      return reply
        .code(403)
        .header("Cache-Control", "no-store")
        .type("text/plain")
        .send("Forbidden");
    }
  });

  // Parse shared viewer HTML form posts without a formbody dependency.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => {
      try {
        done(null, Object.fromEntries(new URLSearchParams(body as string)));
      } catch (error) {
        done(error as Error, undefined);
      }
    },
  );

  app.get("/", async (request, reply) => {
    const service = connectingTo(request.headers.cookie);
    if (!service) return reply.redirect("/characters");
    return reply.header("Set-Cookie", CONNECTING_OVER).redirect(`/account?connected=${service}`);
  });

  const feedback = createGameFeedback(db, config, openSite !== undefined);
  registerGameFeedbackRoutes(app, config, {
    resolvePlayer: (request) => findOrCreatePlayer(db, request.identity!, config),
    feedback,
    isOutside: true,
  });
  const { routes } = characters ?? {};
  if (routes) routes(app, { feedback });
  else registerPlainCharacterRoutes(app, config, db);
  if (config.emailAccounts) registerAccountPage(app, config, db, signIns, { accountDeleted });
  registerCharacterCreatorRoutes(
    app,
    config,
    db,
    { characters, disguises },
    // Without sheets, the button to play is on the list.
    routes ? undefined : "/characters",
  );
}
