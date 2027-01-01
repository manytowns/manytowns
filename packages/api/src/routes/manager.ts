import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import { canonicalBrowserOrigin, isTrustedBrowserRequest } from "../browser-origin.ts";
import type { ApiConfig } from "../config.ts";
import type { GameParts } from "../game/game.ts";
import type { ConfiguredPropBrowserMetadata } from "../asset-registry/prop-browser-metadata.ts";
import type { WorldPropManifest } from "../asset-registry/prop-manifest.ts";
import type { PropPresentationTaxonomy } from "../asset-registry/prop-taxonomy.ts";
import { findOrCreatePlayer, identityFromHeaders } from "../identity.ts";
import { managerLayout, pageMessage, renderStaffToolsHome } from "./manager/pages.ts";
import { registerManagerFeatureRoutes } from "./manager/routes.ts";
import type { LiveReleaseVersionResolver } from "../live-release-version.ts";
import type { PlotClaimLifecycleService } from "../plot-claim-lifecycle.ts";
import type { PlotAuthoringService } from "../plot-authoring.ts";

export {
  filterInventory,
  groupInventory,
  reconcile,
  type DbRoomInv,
  type DriftStatus,
  type InventoryRow,
  type ServableMapMeta,
  playerReachability,
} from "./manager/inventory.ts";
export {
  fetchServableMaps,
  fetchServedWorldPropCatalog,
  type ServableMaps,
} from "./manager/map-storage.ts";

/**
 * Map Manager — a staff-gated surface that unifies the three
 * disjoint room sources: the DB registry (worlds/hubs/rooms), what map-storage is
 * actually serving (GET /maps), and the compiler manifest. It shows drift and
 * lets staff create/edit/retire rooms WITHOUT a recompile/redeploy. Server-
 * rendered HTML uses the app's shared chrome from _layout.ts.
 */

/**
 * The manager scope's urlencoded form parser. Repeated keys become arrays (in
 * submission order): N checked `ids` checkboxes must all survive —
 * Object.fromEntries kept only the last one, which silently reduced every bulk
 * action to a single row. Scalar consumers read through formValue()/formText(),
 * which take the last value, preserving the hidden-false + checkbox-true idiom.
 * Exported so route-level test harnesses register the exact same parser.
 */
export function parseManagerForm(body: string): Record<string, string | string[]> {
  const params = new URLSearchParams(body);
  const parsed: Record<string, string | string[]> = {};
  for (const key of params.keys()) {
    if (key in parsed) continue;
    const values = params.getAll(key);
    parsed[key] = values.length > 1 ? values : (values[0] ?? "");
  }
  return parsed;
}

export interface StaffPlayer {
  id: string;
  authentikSub: string;
  isStaff: boolean;
  isGm: boolean;
}

type StaffRequest = FastifyRequest & { staffPlayer: StaffPlayer };

/**
 * The manager scope's shared protections: anti-framing headers on every
 * response, the duplicate-key-preserving form parser, and the staff gate that
 * decorates `request.staffPlayer`. One definition serves the production scope
 * and route-level test harnesses, so a section registered under these guards
 * is tested against the exact gate it ships behind.
 */
export function registerManagerScopeGuards(app: FastifyInstance, config: ApiConfig, db: Db): void {
  const expectedOrigin = canonicalBrowserOrigin(config.appExternalUrl);
  // Manager pages expose privileged form actions. Keep every response in this
  // scope (including gate failures and the scoped 404) out of frames so a
  // same-site page cannot trick staff into clicking those actions. Routes that
  // set their own stricter CSP (e.g. inert evidence-media responses) keep it —
  // this hook only appends the anti-framing directive when it is missing.
  app.addHook("onSend", async (_request, reply, payload) => {
    const existing = reply.getHeader("Content-Security-Policy");
    if (typeof existing === "string" && existing.length > 0) {
      if (!existing.includes("frame-ancestors")) {
        reply.header("Content-Security-Policy", `${existing}; frame-ancestors 'none'`);
      }
    } else {
      reply.header("Content-Security-Policy", "frame-ancestors 'none'");
    }
    reply.header("X-Frame-Options", "DENY");
    return payload;
  });

  // Parse HTML form posts (room/hub CRUD) without a formbody dependency — content
  // type parsers are per-scope, so the manager registers its own.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => {
      try {
        done(null, parseManagerForm(body as string));
      } catch (error) {
        done(error as Error, undefined);
      }
    },
  );

  // Staff gate: logged in AND isStaff||isGm. Its own scope, so it never leaks
  // onto the viewer/creator routes.
  app.addHook("preHandler", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const identity = identityFromHeaders(request, config.proxyAssertionToken);
    if (!identity) {
      reply
        .code(401)
        .type("text/html")
        .send(
          pageMessage(config, "Sign in required", "This page needs a signed-in staff account."),
        );
      return reply;
    }
    if (!isTrustedBrowserRequest(request.method, request.headers, expectedOrigin)) {
      return reply
        .code(403)
        .header("Cache-Control", "no-store")
        .type("text/plain")
        .send("Forbidden");
    }
    const player = await findOrCreatePlayer(db, identity, config);
    if (!player.isStaff && !player.isGm) {
      reply
        .code(403)
        .type("text/html")
        .send(pageMessage(config, "Staff only", "Management tools are limited to staff and GMs."));
      return reply;
    }
    (request as StaffRequest).staffPlayer = {
      id: player.id,
      authentikSub: player.authentikSub,
      isStaff: player.isStaff,
      isGm: player.isGm,
    };
  });
}

export function registerManagerRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  worldPropManifest: WorldPropManifest,
  worldPropTaxonomy: PropPresentationTaxonomy,
  liveReleaseVersion: LiveReleaseVersionResolver,
  plotClaims: PlotClaimLifecycleService,
  plotAuthoring: PlotAuthoringService,
  game: GameParts = {},
  propBrowserMetadata?: ConfiguredPropBrowserMetadata,
) {
  registerManagerScopeGuards(app, config, db);

  app.get("/", async (_request, reply) =>
    reply
      .type("text/html")
      .send(
        managerLayout(
          config,
          "Manage",
          renderStaffToolsHome(!config.setting && config.worldLists?.keepsList === true),
          { sectionNav: false },
        ),
      ),
  );
  // Scoped 404: a mistyped /manager URL or stale bookmark gets the staff chrome
  // and a way back, not Fastify's bare JSON. The staff gate above still runs first.
  app.setNotFoundHandler(async (_request, reply) =>
    reply
      .code(404)
      .type("text/html")
      .send(
        managerLayout(
          config,
          "Not found",
          `<p class="err-note" role="alert">No such management page. Use the sections above, or check the address.</p>`,
        ),
      ),
  );
  registerManagerFeatureRoutes(
    app,
    config,
    db,
    worldPropManifest,
    worldPropTaxonomy,
    liveReleaseVersion,
    plotClaims,
    plotAuthoring,
    game,
    propBrowserMetadata,
  );
}

declare module "fastify" {
  interface FastifyRequest {
    /** Present only inside the authenticated, origin-checked `/manager` scope. */
    staffPlayer?: StaffPlayer;
  }
}
