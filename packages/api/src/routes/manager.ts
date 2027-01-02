import { registerManagerScopeGuards } from "./manager/guards.ts";
export {
  registerManagerScopeGuards,
  parseManagerForm,
  type StaffPlayer,
} from "./manager/guards.ts";
import type { FastifyInstance } from "fastify";
import type { Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import type { GameParts } from "../game/game.ts";
import type { ConfiguredPropBrowserMetadata } from "../asset-registry/prop-browser-metadata.ts";
import type { WorldPropManifest } from "../asset-registry/prop-manifest.ts";
import type { PropPresentationTaxonomy } from "../asset-registry/prop-taxonomy.ts";
import { managerLayout, renderStaffToolsHome } from "./manager/pages.ts";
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
