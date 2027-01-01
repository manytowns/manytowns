import Fastify, { type FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import { allPieces } from "@manytowns/wa-maps/src/game-pieces.ts";
import { NO_GAME_ROOMS, useGameRooms } from "@manytowns/wa-maps/src/game-rooms.ts";
import { invalidateAvatarPolicyCache } from "./asset-registry/cache-invalidation.ts";
import { createAuthentikAdminClient, type AuthentikAdminClient } from "./authentik/admin-client.ts";
import { movingProps } from "./asset-registry/moving-props.ts";
import { seatList } from "./asset-registry/seats.ts";
import { withPropsOf, type PropLists } from "./asset-registry/game-props.ts";
import { loadWorldPropManifest, type WorldPropManifest } from "./asset-registry/prop-manifest.ts";
import { loadConfiguredPropBrowserMetadata } from "./asset-registry/prop-browser-metadata.ts";
import {
  loadPropPresentationTaxonomy,
  type PropPresentationTaxonomy,
} from "./asset-registry/prop-taxonomy.ts";
import { activateWorldPropManifest } from "./asset-registry/prop-repository.ts";
import { activateAvatarManifest } from "./asset-registry/repository.ts";
import type { ApiConfig } from "./config.ts";
import { assertEngineDatabase, assertOnlySignIn } from "./accounts/email-accounts.ts";
import { createFinder } from "./crossing/finder.ts";
import { readGate } from "./crossing/gate.ts";
import { listKeptBy } from "./crossing/listed.ts";
import { worldKey } from "./crossing/other-worlds.ts";
import { publicHalf } from "./crossing/pass.ts";
import { registerPrivacyNotice } from "./accounts/privacy-notice.ts";
import { setAccountLink, setFootNote } from "./routes/_layout.ts";
import { NO_GAME, type Engine, type Game, type GameParts } from "./game/game.ts";
import { mapAnswers } from "./game/maps.ts";
import { assertStartHour } from "./game/town.ts";
import { resolveInteractionPromptLayout } from "./interaction-prompt.ts";
import { getCatalog, useGameCharacters } from "./lpc-catalog.ts";
import { registerAdminApiRoutes } from "./routes/admin-api.ts";
import { registerAvatarInternalRoutes } from "./routes/avatar-internal.ts";
import { registerMeRoutes } from "./routes/me.ts";
import { registerViewerRoutes } from "./routes/viewer.ts";
import { registerManagerRoutes } from "./routes/manager.ts";
import { chatPlayer, chatRoomTokenSession, registerChatRoutes } from "./routes/chat.ts";
import { sweepChat } from "./chat/ooc-chat.ts";
import { sharedRoom } from "./visitors/copies.ts";
import { assertVisitors, createVisitors } from "./visitors/visitors.ts";
import { sweepStaffMessages } from "./staff-messages.ts";
import { registerChatRetentionScheduler } from "./chat/chat-retention-scheduler.ts";
import {
  createLiveReleaseVersionResolver,
  type LiveReleaseVersionResolver,
} from "./live-release-version.ts";
import { registerRegistryActivationRoutes } from "./routes/registry-activation.ts";
import { registerPlotClaimReconciliationRoutes } from "./routes/plot-claim-reconciliation.ts";
import { registerPlotAuthoringRoutes } from "./routes/plot-authoring.ts";
import { registerReleaseAuthorityRoutes } from "./routes/release-authority.ts";
import { registerVersionRoute } from "./routes/version.ts";
import { registerAboutRoute } from "./routes/about.ts";
import { registerWorldRoute } from "./routes/world.ts";
import { listSettings, registerWorldListRoutes } from "./routes/world-lists.ts";
import { registerSettingInquiryRoutes } from "./routes/setting-inquiries.ts";
import { settingInquiryPage, settingInquiryReceivedPage } from "./routes/setting-inquiry-page.ts";
import { registerPlayerArtEditorRoutes } from "./routes/player-art.ts";
import { registerCreditsRoutes } from "./routes/credits.ts";
import { registerRadioRoutes } from "./routes/radio.ts";
import { registerWorldPropPolicyRoutes } from "./routes/prop-policy.ts";
import { registerRoomPropsRoutes } from "./routes/room-props.ts";
import { registerBuildingMaterialsRoutes } from "./routes/building-materials.ts";
import { registerBuildingPlacementRoutes } from "./routes/building-placement.ts";
import { registerGitHubWebhookRoutes } from "./routes/github-webhooks.ts";
import { registerKioskRoutes } from "./routes/kiosk.ts";
import { registerNpcRuntimeSupervisorRoutes } from "./routes/npc-runtimes.ts";
import { createNpcStageService } from "./npc-stage.ts";
import { registerNpcStageRoutes } from "./routes/npc-stage.ts";
import { createGitHubSyncService } from "./reports/github-sync-service.ts";
import {
  createPlotClaimLifecycleService,
  type PlotClaimLifecycleService,
} from "./plot-claim-lifecycle.ts";
import { setOutsideIdentity } from "./outside-identity.ts";
import { createFigures } from "./figures.ts";
import { setUnseenBy } from "./unseen-people.ts";
import { setWornLooks } from "./worn-looks.ts";
import { createPlotOccupancyService, type PlotOccupancyService } from "./plot-occupancy.ts";
import { createPlotAuthoringService, type PlotAuthoringService } from "./plot-authoring.ts";

export interface AppDeps {
  config: ApiConfig;
  db: Db;
  /** The rules, the sheets and the setting. Without one it is a town for plain roleplay. */
  game?: Game;
  /** Test seam; production always loads the producer-owned generated manifest. */
  worldPropManifest?: WorldPropManifest;
  /** Test seam; production loads the generated taxonomy bound to the manifest. */
  worldPropTaxonomy?: PropPresentationTaxonomy;
  /** Test seam; production reads the deploy-written version projection file. */
  liveReleaseVersion?: LiveReleaseVersionResolver;
  /** Test seam for authoritative WAM-first housing lifecycle operations. */
  plotClaims?: PlotClaimLifecycleService;
  /** Test seam for the single served-WAM occupancy reader and its privacy projections. */
  plotOccupancy?: PlotOccupancyService;
  /** Test seam; production talks to the sign-in server the config names. */
  signIns?: AuthentikAdminClient;
  /** Test seam for audited, live staff plot authoring. */
  plotAuthoring?: PlotAuthoringService;
}

/** The engine's props, and those the game and its setting bring. */
function propListsOf(deps: AppDeps, { props }: Game): PropLists {
  const manifest = deps.worldPropManifest ?? loadWorldPropManifest();
  const taxonomy = deps.worldPropTaxonomy ?? loadPropPresentationTaxonomy(manifest);
  return props ? withPropsOf(props, { manifest, taxonomy }) : { manifest, taxonomy };
}

/** The game says once which props it brings, and its maps have them too. */
function withItsProps({ name, props }: Game, parts: GameParts): GameParts {
  const { offered = [], inEveryRoom = NO_GAME_ROOMS, ...others } = parts.maps ?? {};
  if (inEveryRoom.props && inEveryRoom.props !== props) {
    throw new Error(`The game "${name}" has props in its rooms that are not its Game.props.`);
  }
  return props
    ? { ...parts, maps: { ...others, offered, inEveryRoom: { ...inEveryRoom, props } } }
    : parts;
}

/** Visitors' copies of a room are drawn from its map, or from the one the game draws it from. */
function withVisitorsCopies(parts: GameParts): GameParts {
  if (!parts.visitors?.haveTownAlone) return parts;
  const mapOf = parts.rooms?.mapOf ?? ((roomPath: string) => roomPath);
  return {
    ...parts,
    rooms: { ...parts.rooms, mapOf: (roomPath) => mapOf(sharedRoom(roomPath)) },
  };
}

export function buildApp(deps: AppDeps) {
  const { config, db, game = NO_GAME } = deps;
  useGameCharacters(game.characterParts);
  const { manifest: worldPropManifest, taxonomy: worldPropTaxonomy } = propListsOf(deps, game);
  const propBrowserMetadata = loadConfiguredPropBrowserMetadata({
    game: game.name,
    props: game.props,
    manifest: worldPropManifest,
  });
  const metadataProblems = propBrowserMetadata.diagnostics.filter((code) => code !== "missing");
  // ONE resolver for the whole app so the staff Releases page and the player
  // News feed share a single cache — and therefore a single outbound call per
  // TTL — and can never disagree about what is live.
  const liveReleaseVersion =
    deps.liveReleaseVersion ??
    createLiveReleaseVersionResolver({ versionFilePath: config.releaseFlags.versionFilePath });
  const plotOccupancy = deps.plotOccupancy ?? createPlotOccupancyService(db, config);
  const plotClaims = deps.plotClaims ?? createPlotClaimLifecycleService(db, config);
  const plotAuthoring = deps.plotAuthoring ?? createPlotAuthoringService(db, config, plotOccupancy);
  const app = Fastify({
    logger: {
      // Defense-in-depth: even though Fastify's default serializers never log the
      // request body, scrub any credential that a future log line might include.
      redact: [
        "req.body.mt_password",
        "req.body.mt_username",
        "req.body.groupName",
        "req.body.role",
        "req.body.replyEmail",
        "req.body.message",
        "req.body.nonce",
        "req.body.website",
        "req.headers.authorization",
        "req.headers.x-manytowns-proxy-assertion",
        "req.headers.x-room-token",
        "*.password",
        "*.token",
      ],
      serializers: {
        req: ({ method, url, host, ip, socket }: FastifyRequest) => ({
          ...{ method, url: game.hideInLog?.(url) ?? url, host },
          ...{ remoteAddress: ip, remotePort: socket?.remotePort },
        }),
      },
    },
  });

  if (metadataProblems.length)
    app.log.warn({ codes: metadataProblems }, "Some prop browser metadata was ignored.");
  app.get("/healthz", async () => ({ ok: true }));

  // Public live-version projection (Traefik routes it on the play origin) and
  // the internal freeze/mutation authority the patched map-storage image and
  // this api's own release-freeze client consume. Registered at the root so
  // no scoped auth hook applies; both carry their own admission checks.
  registerVersionRoute(app, { versionFilePath: config.releaseFlags.versionFilePath });
  let peopleHere = () => 0;
  const said = registerWorldRoute(app, config, async () => {
    const [key, { isListed, lock, welcomesOfficial }] = await Promise.all([
      worldKey(db),
      readGate(db),
    ]);
    return { key: publicHalf(key), isListed, lock, welcomesOfficial, people: peopleHere() };
  });
  const worldList = listKeptBy(db, config);
  if (worldList) registerWorldListRoutes(app, config, db, worldList);
  if (worldList && !config.setting) {
    app.register(async (scope) => {
      registerSettingInquiryRoutes(scope, config, db, {
        renderForm: settingInquiryPage,
        renderReceived: settingInquiryReceivedPage,
      });
    });
  }
  const finder = createFinder(db, config, {
    said: async () => ({ ...(await said()) }),
    keeper: worldList,
    warn: (err, message) => app.log.warn({ err }, message),
  });
  app.decorate("lookForWorlds", () => finder.lookNow());
  let stopLooking = () => {};
  app.addHook("onListen", async () => void (stopLooking = finder.start()));
  app.addHook("onClose", async () => stopLooking());
  registerReleaseAuthorityRoutes(app, {
    statusToken: config.releaseFreeze.statusToken,
    mutationToken: config.releaseFreeze.mutationToken,
    freezeFlagPath: config.releaseFlags.freezeFlagPath,
  });

  // The only unauthenticated mutation on the app origin authenticates the raw
  // bytes with the GitHub App webhook secret and immutable repository identity.
  const webhook = config.githubApp?.webhook;
  if (config.githubApp && webhook) {
    registerGitHubWebhookRoutes(app, {
      secret: webhook.secret,
      expected: {
        installationId: config.githubApp.installationId,
        repositoryId: webhook.repositoryId,
        repositoryFullName: `${config.githubApp.owner}/${config.githubApp.repo}`,
      },
      sync: createGitHubSyncService(db, {
        repositoryFullName: `${config.githubApp.owner}/${config.githubApp.repo}`,
      }),
    });
  }

  const warn: Engine["warn"] = (err, message) => app.log.warn({ err }, message);
  const { unseenBy, ...figures } = createFigures(config, db);
  setUnseenBy(unseenBy, warn);
  const opened = game.open({
    app,
    config,
    db,
    sessionOf: (request) => chatRoomTokenSession(request, db, config),
    playerOf: (request) => chatPlayer(request, db, config),
    figures,
    propTaxonomy: worldPropTaxonomy,
    warn,
  });
  const parts = withVisitorsCopies(withItsProps(game, opened));
  assertVisitors(parts);
  if (config.hasAboutPage) {
    registerAboutRoute(app, config, {
      canTry: parts.visitors !== undefined,
      settings: () => listSettings(db),
    });
  }
  let isHere = (_playerId: string) => false;
  const visitors = createVisitors(db, config, parts, { warn, isHere: (id) => isHere(id) });
  assertStartHour(parts);
  resolveInteractionPromptLayout(config, parts);
  useGameRooms(mapAnswers(parts.maps).inEveryRoom);
  const { emailAccounts } = config;
  if (emailAccounts) {
    assertOnlySignIn(parts);
    registerPrivacyNotice(app, config, emailAccounts);
  }
  if (config.hasOnlyHost) assertOnlySignIn(parts, "HOST_LOGIN");
  setAccountLink(emailAccounts ? { href: "/account", label: "Account" } : parts.accountLink);
  setFootNote(parts.signIn?.note);
  setOutsideIdentity(parts.outsideIdentity);
  setWornLooks(parts.disguises);
  const signIns =
    deps.signIns ??
    (config.authentikAdmin &&
      createAuthentikAdminClient({
        apiUrl: config.authentikAdmin.apiUrl,
        apiToken: config.authentikAdmin.token,
      }));

  // Reconcile the runtime avatar policy before accepting traffic. The migration
  // bootstraps today's catalog live; later catalog additions enter as drafts and
  // missing/drifted identities are retained for staff review.
  app.addHook("onReady", async () => {
    if (emailAccounts) await assertEngineDatabase(db);
    await parts.beforeReady?.();
    await activateAvatarManifest(getCatalog(), db);
    await activateWorldPropManifest(worldPropManifest, db, worldPropTaxonomy);
    await parts.onReady?.();
    if (!(await invalidateAvatarPolicyCache(config))) {
      app.log.warn("avatar policy cache invalidation is pending after startup activation");
    }
  });

  // The game's Admin API backend (server-to-server, raw-token auth).
  // Mounted at the ROOT: the game's back service resolves admin paths absolutely
  // against the ADMIN_API_URL origin (new URL("/api/map", base)), so any path
  // prefix in ADMIN_API_URL silently breaks joinRoom while the pusher (string
  // concatenation) keeps working. ADMIN_API_URL must be origin-only.
  app.register(async (scope) => {
    registerAdminApiRoutes(scope, config, db, plotClaims.prepareWorldBanRelease, parts, visitors);
  });

  // Avatar cache self-heal uses its own least-privilege token, never the game's master
  // Admin API credential.
  app.register(async (scope) => {
    registerAvatarInternalRoutes(scope, config, db);
  });

  // Map-storage activates the candidate WAM set before mutating its persistent
  // volume. This authority is intentionally separate from both the game's master
  // Admin API token and player-facing proxy identity.
  app.register(async (scope) => {
    registerRegistryActivationRoutes(scope, config, db);
  });

  // Map-storage calls this only while holding its process-global world mutation
  // mutex, after persistence and before acknowledging publication. The API
  // independently verifies the exact live WAM digests and classification bytes
  // before it commits retained plot-claim history.
  app.register(async (scope) => {
    registerPlotClaimReconciliationRoutes(scope, config, db);
  });

  // Full-edit game area commands obtain an audited plot-specific
  // permit here before mutating map storage, then settle that intent after the
  // durable command. The same dedicated registry token authenticates both
  // halves of this private API/map-storage boundary.
  app.register(async (scope) => {
    registerPlotAuthoringRoutes(scope, config, plotAuthoring);
  });

  // Player-specific editor palette and the map-storage placement boundary share
  // one predicate but use separate room-token and dedicated-token authorities.
  app.register(async (scope) => {
    registerWorldPropPolicyRoutes(
      scope,
      config,
      db,
      worldPropManifest,
      worldPropTaxonomy,
      parts.formerPropCollection,
    );
    registerRoomPropsRoutes(scope, config, db, worldPropManifest);
  });

  // Art people added themselves: the collection the game draws it from, and what
  // each person may place.
  app.register(async (scope) => {
    registerPlayerArtEditorRoutes(scope, config, db, parts.openSite !== undefined);
  });

  // What people can sit on, for the town's own server.
  const seats = seatList(worldPropManifest, game.props);
  app.get("/editor-assets/seats.json", () => seats);

  // Which props of the game's own move, for the browser.
  const { pieces } = mapAnswers(parts.maps).inEveryRoom;
  const moving = movingProps(worldPropManifest, allPieces(game.props, pieces));
  app.get("/editor-assets/moving-props.json", () => moving);

  registerCreditsRoutes(app, config.playUrl, db, parts.credits);

  // What the radios in the rooms play, for the game client.
  app.register(async (scope) => {
    registerRadioRoutes(scope, config, db);
  });

  // Per-world building-material availability for the in-game editor — the same
  // room-token authority as the prop policy, resolved to a world via the
  // token's server-captured room path.
  app.register(async (scope) => {
    registerBuildingMaterialsRoutes(scope, config, db);
  });

  // The in-game constructor's Confirm write — room-token authed, staff/GM only,
  // validated against the world's enabled families before storing a record.
  app.register(async (scope) => {
    registerBuildingPlacementRoutes(scope, config, db);
  });

  // The isolated NPC supervisor reads its roster and persists liveness
  // through a dedicated bearer authority. It never receives database access.
  app.register(async (scope) => {
    registerNpcRuntimeSupervisorRoutes(scope, config, db);
  });
  app.register(async (scope) => {
    registerNpcStageRoutes(
      scope,
      config,
      createNpcStageService(db, config, {
        onWarning: (err, message) => scope.log.warn({ err }, message),
      }),
    );
  });

  // Player-facing viewer API + HTML pages (behind Authentik forward-auth).
  app.register(async (scope) => {
    registerMeRoutes(scope, config, db, parts);
  });
  app.register(async (scope) => {
    registerViewerRoutes(scope, config, db, parts, signIns);
  });

  // Public, token-authenticated co-website shell for placed News Board objects.
  // Authentik exempts only these exact GET paths; /chat/news.json remains the
  // authority for player identity and release-note visibility.
  app.register(async (scope) => {
    registerKioskRoutes(scope, config);
  });

  // Staff-gated map/room manager (Map Manager). Mounted at /manager;
  // behind the same Authentik forward-auth as the rest of the app origin.
  app.register(
    async (scope) => {
      registerManagerRoutes(
        scope,
        config,
        db,
        worldPropManifest,
        worldPropTaxonomy,
        liveReleaseVersion,
        plotClaims,
        plotAuthoring,
        parts,
        propBrowserMetadata,
      );
    },
    { prefix: "/manager" },
  );

  // Roleplay chat panel co-website (Lane-A). Its own scope: the shell + engine
  // modules are public; only /chat/persona.json reads player identity.
  app.register(async (scope) => {
    const chat = registerChatRoutes(scope, config, db, liveReleaseVersion, {
      plotClaims,
      plotOccupancy,
      game: parts,
    });
    peopleHere = () => chat.whosHere.everybody(new Date());
    isHere = (playerId) => chat.whosHere.isHere(playerId, new Date());
    // The retention sweep ships WITH the disclosure that promises it: the
    // panel tells players whispers are kept 30 days, which is only true while
    // something deletes them.
    registerChatRetentionScheduler(app, {
      whispers: () => chat.whisperEscrow.sweepExpired(),
      "chat messages": () => sweepChat(db),
      "staff messages": () => sweepStaffMessages(db),
      ...(visitors.isOn && { visitors: () => visitors.sweep() }),
    });
  });

  return app;
}
