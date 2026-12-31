import type { FastifyInstance, FastifyReply } from "fastify";
import { and, eq, isNotNull, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import type { GameParts } from "../../game/game.ts";
import type { ConfiguredPropBrowserMetadata } from "../../asset-registry/prop-browser-metadata.ts";
import { mapAnswers } from "../../game/maps.ts";
import { createAuthentikAdminClient } from "../../authentik/admin-client.ts";
import { npcAccounts } from "../../authentik/npc-accounts.ts";
import { invalidateAvatarPolicyCache } from "../../asset-registry/cache-invalidation.ts";
import { createAvatarAssetAdminService } from "../../asset-registry/repository.ts";
import type { WorldPropManifest } from "../../asset-registry/prop-manifest.ts";
import type { PropPresentationTaxonomy } from "../../asset-registry/prop-taxonomy.ts";
import { createWorldPropAssetAdminService } from "../../asset-registry/prop-repository.ts";
import { getCatalog } from "../../lpc-catalog.ts";
import { GameLivePresence } from "../../player-management/live-presence.ts";
import { createPlayerManagementService } from "../../player-management/service.ts";
import { createPlayerBan, liftPlayerBan } from "../../player-management/moderation.ts";
import type { PlotClaimLifecycleService } from "../../plot-claim-lifecycle.ts";
import { PlotAuthoringError, type PlotAuthoringService } from "../../plot-authoring.ts";
import { GameAdminClient } from "../../player-management/game-admin.ts";
import {
  activateRoomManifest,
  ManifestActivationError,
  parseRoomManifest,
  type ManifestActivationResult,
} from "../../registry/manifest-activation.ts";
import { registerAvatarAssetAdminRoutes } from "./avatar-assets-routes.ts";
import { registerPropAssetAdminRoutes } from "./prop-assets-routes.ts";
import { registerArtIntakeRoutes } from "./art-intake-routes.ts";
import { createMaterialsAdminService } from "./materials.ts";
import { registerMaterialsRoutes } from "./materials-routes.ts";
import { createBuildingsAdminService } from "./buildings.ts";
import { registerBuildingsRoutes } from "./buildings-routes.ts";
import { listKeptBy } from "../../crossing/listed.ts";
import { listOtherWorlds } from "../../crossing/other-worlds.ts";
import { registerOtherWorldsRoutes } from "./other-worlds-routes.ts";
import { registerWorldListManagerRoutes } from "./world-list-routes.ts";
import { registerSettingInquiryManagerRoutes } from "./setting-inquiries-routes.ts";
import { registerDoorAdminRoutes } from "./doors-routes.ts";
import { registerBuildingShapesRoutes } from "./building-shapes.ts";
import { createMapPlansService } from "./map-plans.ts";
import { registerMapNpcsRoutes } from "./map-npcs-routes.ts";
import { registerMapPicturesRoutes } from "./map-pictures.ts";
import { loadMapMakerChoices } from "./map-maker-choices.ts";
import { registerMapPlansRoutes } from "./map-plans-routes.ts";
import { registerRadioAdminRoutes } from "./radio-routes.ts";
import { registerTablesRoutes } from "./tables-routes.ts";
import { registerHousingRoutes } from "./housing-routes.ts";
import { registerWhisperEvidenceRoutes } from "./whispers-routes.ts";
import { registerConductRoutes } from "./conduct-routes.ts";
import { createWhisperEscrowService } from "../../chat/whisper-escrow.ts";
import { createModerationAuditService } from "../../moderation-audit.ts";
import { createConductReportService } from "../../reports/conduct-service.ts";
import { registerReleasesRoutes } from "./releases-routes.ts";
import type { LiveReleaseVersionResolver } from "../../live-release-version.ts";
import { registerPlayerManagementRoutes } from "./players-routes.ts";
import { createNpcRuntimeAdminService } from "./npc-runtimes.ts";
import { registerNpcBuilderRoutes } from "./npc-builder-routes.ts";
import { managerActor, registerNpcRuntimeRoutes } from "./npc-runtimes-routes.ts";
import { createNpcScenarioAdminService } from "./npc-scenarios.ts";
import { registerNpcScenarioRoutes } from "./npc-scenarios-routes.ts";
import { createNpcAdminService } from "./npcs.ts";
import { registerNpcRoutes } from "./npcs-routes.ts";
import { registerReportAdminRoutes } from "../reports-admin.ts";
import { createFeedbackMediaService } from "../../reports/feedback-media.ts";
import {
  ReleaseFreezeActiveError,
  ReleaseMutationAuthorityError,
  withReleaseStaffMutation,
} from "../../release-freeze.ts";
import {
  filterInventory,
  reconcile,
  type DriftStatus,
  type RoomsInventoryFilter,
  arrivalRegistryPath,
  parseRoomsBulkForm,
} from "./inventory.ts";
import { renderInventory, type InventoryNoticeQuery } from "./inventory-page.ts";
import { fetchServableMaps, fetchServedWorldPropCatalog } from "./map-storage.ts";
import {
  managerLayout,
  managerPageMessage,
  renderEditRoomForm,
  renderManifestForm,
  renderManifestReport,
  renderNewHubPage,
  renderNewRoomPage,
  type EditRoomFormOptions,
  type EditRoomPrefill,
  type NewRoomPageOptions,
  type NewRoomPrefill,
  renderRoomAuditPanel,
} from "./pages.ts";
import {
  loadRoomAudit,
  roomAuditState,
  writeRoomAudit,
  bulkRetireRooms,
  bulkSetRoomListed,
  bulkSetRoomVisibility,
  createStaffHub,
  createStaffRoom,
  loadHubs,
  loadRoomById,
  loadRooms,
  loadWorlds,
  formValue,
  normalizeRoomForm,
  retireRoom,
  updateRoom,
  type HubForm,
  type ManagerRoom,
  type RoomForm,
} from "./registry.ts";
import { isUniqueViolation, releaseFreezeWriteError } from "./write-errors.ts";

const ROOM_RETIRE_REASON_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

function normalizeRoomRetireReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const reason = value.trim();
  return reason && reason.length <= 1_000 && !ROOM_RETIRE_REASON_CONTROL.test(reason)
    ? reason
    : null;
}

const DRIFT_STATUSES: readonly DriftStatus[] = [
  "ok",
  "registered-not-served",
  "built-not-registered",
  "retired",
];

interface RoomsInventoryQuery extends InventoryNoticeQuery {
  q?: string;
  status?: string;
  world?: string;
  visibility?: string;
  source?: string;
  policy?: string;
  reach?: string;
}

function normalizeRoomsInventoryFilter(query: RoomsInventoryQuery): RoomsInventoryFilter {
  return {
    q: typeof query.q === "string" ? query.q.trim() : "",
    visibility:
      query.visibility === "public" || query.visibility === "staff" ? query.visibility : "",
    source:
      query.source === "compiler" ||
      query.source === "staff" ||
      query.source === "module" ||
      query.source === "claimed"
        ? query.source
        : "",
    policy:
      query.policy === "merge" || query.policy === "regenerate" || query.policy === "frozen"
        ? query.policy
        : "",
    reach: query.reach === "reachable" || query.reach === "blocked" ? query.reach : "",
    status: (DRIFT_STATUSES as readonly string[]).includes(query.status ?? "")
      ? (query.status as DriftStatus)
      : "",
    world: typeof query.world === "string" ? query.world.trim() : "",
  };
}

// Manifest ingestion is Post/Redirect/Get: the activation result parks here just
// long enough for the redirect target to render it, so a refresh can never
// re-POST a multi-thousand-row activation. Bounded by a TTL sweep on access.
const MANIFEST_REPORT_TTL_MS = 10 * 60 * 1_000;
const manifestReports = new Map<string, { result: ManifestActivationResult; expiresAt: number }>();

function sweepManifestReports(now: number): void {
  for (const [id, entry] of manifestReports) {
    if (entry.expiresAt <= now) manifestReports.delete(id);
  }
}

/** Register directly on the parent manager scope after its parser and staff gate. */
export function registerManagerFeatureRoutes(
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
): void {
  const maps = mapAnswers(game.maps, game.places);
  const authentikAdmin = config.authentikAdmin
    ? createAuthentikAdminClient({
        apiUrl: config.authentikAdmin.apiUrl,
        apiToken: config.authentikAdmin.token,
      })
    : undefined;
  registerAvatarAssetAdminRoutes(app, config, createAvatarAssetAdminService(db, getCatalog()), () =>
    invalidateAvatarPolicyCache(config),
  );
  registerPropAssetAdminRoutes(
    app,
    config,
    createWorldPropAssetAdminService(
      db,
      worldPropManifest,
      config.publicMapStorageUrl,
      () => fetchServedWorldPropCatalog(config, worldPropManifest, game.formerPropCollection),
      worldPropTaxonomy,
      propBrowserMetadata?.metadata ?? { props: game.maps?.inEveryRoom?.props },
    ),
    worldPropTaxonomy.categories,
  );
  registerArtIntakeRoutes(app, config, db, propBrowserMetadata?.preparations);
  registerMaterialsRoutes(app, config, createMaterialsAdminService(db));
  registerBuildingsRoutes(app, config, createBuildingsAdminService(db));
  const mapPlansService = createMapPlansService(db, config.startRoomUrl, game);
  registerMapPlansRoutes(
    app,
    config,
    mapPlansService,
    worldPropTaxonomy,
    maps,
    () => listOtherWorlds(db),
    () => loadMapMakerChoices(db, worldPropManifest),
    undefined,
    game.soundscape,
  );
  registerBuildingShapesRoutes(app, db);
  registerOtherWorldsRoutes(app, config, db);
  const worldList = listKeptBy(db, config);
  if (worldList) registerWorldListManagerRoutes(app, config, db, worldList);
  if (worldList && !config.setting) registerSettingInquiryManagerRoutes(app, config, db);
  registerMapPicturesRoutes(app, config, () => loadRooms(db));
  registerHousingRoutes(app, config, plotAuthoring);
  registerDoorAdminRoutes(app, config, db, game);
  registerTablesRoutes(app, config, db, Boolean(game.tables?.purse?.pay));
  registerRadioAdminRoutes(app, config, db);
  if (game.houseRules) game.houseRules.managerRoutes(app);
  else {
    app.get("/town-rules", async (_request, reply) =>
      reply.type("text/html").send(
        managerLayout(config, "House rules", `<p class="dim">This game has none to switch.</p>`, {
          current: "town-rules",
        }),
      ),
    );
  }
  const moderationAudit = createModerationAuditService(db);
  registerWhisperEvidenceRoutes(
    app,
    config,
    db,
    createWhisperEscrowService(db, config.whisperKeyring),
    moderationAudit,
  );
  registerConductRoutes(
    app,
    config,
    db,
    createConductReportService(db),
    moderationAudit,
    {
      createBan: (input) => createPlayerBan(db, input, plotClaims.prepareWorldBanRelease),
      liftBan: (banId, actorPlayerId, reason, now, correlationId) =>
        liftPlayerBan(db, banId, actorPlayerId, reason, now, correlationId),
    },
    game.disguises,
  );
  registerReleasesRoutes(app, config, db, liveReleaseVersion);
  registerNpcRoutes(app, config, createNpcAdminService(db));
  // Constructed before the NPC runtime routes because possession depends on it:
  // handing a stage over, or back, turns on whether the NPC's chair in the room
  // is observably empty, and this socket is the only thing that can see that.
  const livePresence = config.gameAdmin
    ? new GameLivePresence(new GameAdminClient(config.gameAdmin))
    : undefined;
  if (livePresence) {
    app.addHook("onClose", async () => {
      livePresence.close();
    });
  }
  const npcScenarioService = createNpcScenarioAdminService(db);
  const npcRuntimeService = createNpcRuntimeAdminService(db, npcAccounts(config, db), {
    ...(livePresence ? { livePresence } : {}),
    onAppearanceGenerationOmission: (event) => {
      app.log.warn(
        { event: "generated-appearance-slot-omitted", ...event },
        "Generated NPC appearance omitted an empty slot.",
      );
    },
  });
  registerNpcRuntimeRoutes(app, config, npcRuntimeService, {
    scenarioService: npcScenarioService,
  });
  registerNpcBuilderRoutes(app, config, db, npcRuntimeService, npcScenarioService, managerActor);
  registerMapNpcsRoutes(app, mapPlansService, npcRuntimeService, npcScenarioService, managerActor);
  registerNpcScenarioRoutes(app, config, db, npcScenarioService, managerActor);
  // Player-report triage inbox. Lives under the manager scope so it inherits
  // the staff gate, anti-framing headers, and duplicate-key-preserving form
  // parser (it previously rode the chat scope and re-implemented all three).
  // The media service is file/config-backed, so this instance and the intake
  // side's (routes/reports.ts) read the same store.
  app.register(
    async (scope) => {
      registerReportAdminRoutes(scope, config, db, {
        feedbackMedia: config.feedbackMedia
          ? createFeedbackMediaService(db, config.feedbackMedia)
          : null,
      });
    },
    { prefix: "/reports" },
  );
  registerPlayerManagementRoutes(
    app,
    config,
    createPlayerManagementService({
      db,
      ...(authentikAdmin ? { authentik: authentikAdmin } : {}),
      outsideAccount: game.outsideAccount,
      lookGuide: game.characters?.lookGuide,
      accountDeleted: game.accountDeleted,
      platformAdminEmails: config.platformAdminEmails,
      emailAccounts: config.emailAccounts !== undefined,
      warn: (error, message) => app.log.error({ err: error }, message),
      ...(livePresence ? { livePresence } : {}),
      prepareWorldPlotClaims: plotClaims.prepareWorldBanRelease,
    }),
    plotClaims,
    moderationAudit,
    game.outsideAccount,
  );

  const sendInventory = async (
    reply: FastifyReply,
    query: RoomsInventoryQuery,
    error?: string,
  ): Promise<FastifyReply> => {
    const [dbRooms, servable] = await Promise.all([loadRooms(db), fetchServableMaps(config)]);
    const allRows = reconcile(
      dbRooms,
      servable.maps ? new Map(Object.entries(servable.maps.maps)) : null,
    );
    const filter = normalizeRoomsInventoryFilter(query);
    // Scope by q/world for the status breakdown, then apply the status filter to
    // the rows. The statline stays a stable per-status overview instead of
    // collapsing to the selected status (which read as "0 served" under a filter).
    const scoped = filterInventory(allRows, { ...filter, status: "" });
    const statusCounts = scoped.reduce<Record<string, number>>(
      (acc, r) => ((acc[r.status] = (acc[r.status] ?? 0) + 1), acc),
      {},
    );
    const rows = filter.status ? scoped.filter((row) => row.status === filter.status) : scoped;
    const worldOptions = [
      ...new Set(
        allRows.map((row) => row.room?.worldSlug).filter((slug): slug is string => Boolean(slug)),
      ),
    ].sort();
    return reply.type("text/html").send(
      managerLayout(
        config,
        "Rooms",
        renderInventory(rows, servable, query, {
          arrivalPath: arrivalRegistryPath(config.startRoomUrl),
          ...(error ? { error } : {}),
          filter,
          statusCounts,
          worldOptions,
        }),
        { current: "rooms" },
      ),
    );
  };

  const sendNewRoomPage = async (
    reply: FastifyReply,
    options: NewRoomPageOptions,
  ): Promise<FastifyReply> => {
    const [worlds, hubs] = await Promise.all([loadWorlds(db), loadHubs(db)]);
    return reply.type("text/html").send(
      managerLayout(config, "New room", renderNewRoomPage(worlds, hubs, options), {
        current: "rooms",
      }),
    );
  };

  const sendEditRoomPage = async (
    reply: FastifyReply,
    room: ManagerRoom,
    options: EditRoomFormOptions,
  ): Promise<FastifyReply> => {
    const [worlds, hubs, audit] = await Promise.all([
      loadWorlds(db),
      loadHubs(db),
      loadRoomAudit(db, room.id),
    ]);
    return reply
      .type("text/html")
      .send(
        managerLayout(
          config,
          "Edit room",
          `${renderEditRoomForm(room, worlds, hubs, options)}${renderRoomAuditPanel(audit)}`,
          { current: "rooms" },
        ),
      );
  };

  // A hub select spanning worlds invites cross-world assignment; the server
  // verifies membership so a mismatch is a form error, not a raw FK 500 (B5).
  const hubWorldMismatch = async (
    hubId: string | null,
    worldId: string,
  ): Promise<string | undefined> => {
    if (!hubId) return undefined;
    const hubs = await loadHubs(db);
    const hub = hubs.find((candidate) => candidate.id === hubId);
    if (!hub) return "That hub no longer exists.";
    return hub.worldId === worldId ? undefined : "That hub belongs to a different world.";
  };

  app.get<{ Querystring: RoomsInventoryQuery }>("/rooms", async (request, reply) =>
    sendInventory(reply, request.query),
  );

  // Dedicated "new room" / "new hub" pages — keep the inventory uncluttered. The
  // room form can pre-fill a path (used by "register" on an unregistered map).
  app.get<{ Querystring: { path?: string } }>("/rooms/new", async (request, reply) =>
    sendNewRoomPage(reply, request.query.path ? { prefill: { path: request.query.path } } : {}),
  );
  app.get("/hubs/new", async (_request, reply) => {
    const worlds = await loadWorlds(db);
    return reply
      .type("text/html")
      .send(managerLayout(config, "New hub", renderNewHubPage(worlds), { current: "rooms" }));
  });

  app.get("/rooms.json", async (_request, reply) => {
    const [dbRooms, servable] = await Promise.all([loadRooms(db), fetchServableMaps(config)]);
    const rows = reconcile(
      dbRooms,
      servable.maps ? new Map(Object.entries(servable.maps.maps)) : null,
    );
    return reply.send({
      version: servable.maps?.version ?? null,
      mapStorageError: servable.error ?? null,
      rows,
    });
  });

  // Create a room (staff-authored).
  app.post<{ Body: RoomForm }>("/rooms", async (request, reply) => {
    const form = normalizeRoomForm(request.body);
    const prefill: NewRoomPrefill = {
      worldId: form.worldId,
      hubId: form.hubId,
      path: form.path,
      name: form.name,
      description: form.description,
      visibility: form.visibility,
      isEntry: form.isEntry,
      isListed: form.isListed,
      editorVisible: form.editorVisible,
      sortOrder: form.sortOrder,
      overlayPolicy: form.overlayPolicy,
    };
    if (!form.worldId || !form.path || !form.name) {
      return sendNewRoomPage(reply.code(400), {
        prefill,
        error: "World, path and name are required.",
      });
    }
    const hubError = await hubWorldMismatch(form.hubId, form.worldId);
    if (hubError) {
      return sendNewRoomPage(reply.code(400), { prefill, error: hubError });
    }
    let roomId: string;
    try {
      roomId = await withReleaseStaffMutation(config.releaseFreeze, async () => {
        if (form.overlayPolicy !== "merge") {
          await plotAuthoring.assertOverlayPolicyChangeAllowed({
            actorPlayerId: staffActorId(request) ?? "",
            roomPath: form.path,
            nextOverlayPolicy: form.overlayPolicy,
          });
        }
        return createStaffRoom(db, form);
      });
    } catch (error) {
      if (error instanceof PlotAuthoringError) {
        return sendNewRoomPage(reply.code(error.statusCode), {
          prefill,
          error:
            error.code === "overlay_policy_not_merge"
              ? "Compiler-designated property rooms must be registered with merge overlays so live plots survive releases."
              : "Property classification could not be verified. Nothing was created; try again after map-storage is healthy.",
        });
      }
      if (isUniqueViolation(error)) {
        return sendNewRoomPage(reply.code(400), {
          prefill,
          error: "That path is already registered.",
        });
      }
      const blocked = releaseFreezeWriteError(error);
      return sendNewRoomPage(reply.code(blocked.statusCode), {
        prefill,
        error: blocked.message,
      });
    }
    return reply.redirect(`/manager/rooms?created=1#room-${encodeURIComponent(roomId)}`);
  });

  // Edit a room. Guarded by expectedUpdatedAt optimistic concurrency: a stale
  // form 409s against fresh state instead of silently overwriting a newer edit.
  app.post<{ Params: { id: string }; Body: RoomForm }>("/rooms/:id", async (request, reply) => {
    const form = normalizeRoomForm(request.body);
    const room = await loadRoomById(db, request.params.id);
    if (!room) {
      return reply
        .code(404)
        .type("text/html")
        .send(managerPageMessage(config, "Not found", "No such room.", "rooms"));
    }
    const prefill: EditRoomPrefill = {
      hubId: form.hubId,
      name: form.name,
      description: form.description,
      visibility: form.visibility,
      isEntry: form.isEntry,
      isListed: form.isListed,
      editorVisible: form.editorVisible,
      sortOrder: form.sortOrder,
      overlayPolicy: form.overlayPolicy,
    };
    if (room.path === arrivalRegistryPath(config.startRoomUrl) && form.visibility !== "public") {
      return sendEditRoomPage(reply.code(409), room, {
        prefill,
        error:
          "This is the arrival room (START_ROOM_URL points at it) — staff-gating it would refuse every player at the door. Repoint the arrival first.",
      });
    }
    if (!form.name) {
      return sendEditRoomPage(reply.code(400), room, { prefill, error: "Name is required." });
    }
    const hubError = await hubWorldMismatch(form.hubId, room.worldId);
    if (hubError) {
      return sendEditRoomPage(reply.code(400), room, { prefill, error: hubError });
    }
    const expectedUpdatedAt = formValue(request.body?.expectedUpdatedAt) ?? "";
    const validExpectedUpdatedAt =
      Boolean(expectedUpdatedAt) && !Number.isNaN(Date.parse(expectedUpdatedAt));
    let saved = false;
    if (validExpectedUpdatedAt) {
      try {
        saved = await withReleaseStaffMutation(config.releaseFreeze, async () => {
          if (form.overlayPolicy !== room.overlayPolicy && form.overlayPolicy !== "merge") {
            await plotAuthoring.assertOverlayPolicyChangeAllowed({
              actorPlayerId: staffActorId(request) ?? "",
              roomPath: room.path,
              nextOverlayPolicy: form.overlayPolicy,
            });
          }
          return updateRoom(db, request.params.id, form, expectedUpdatedAt);
        });
      } catch (error) {
        if (error instanceof PlotAuthoringError) {
          return sendEditRoomPage(reply.code(error.statusCode), room, {
            prefill,
            error:
              error.code === "overlay_policy_not_merge"
                ? "Compiler-designated property rooms must keep merge overlays so live plots cannot be lost during a release."
                : "Property classification could not be verified. Nothing was saved; try again after map-storage is healthy.",
          });
        }
        const blocked = releaseFreezeWriteError(error);
        return sendEditRoomPage(reply.code(blocked.statusCode), room, {
          prefill,
          error: blocked.message,
        });
      }
    }
    if (saved) {
      await auditRoom({
        roomId: request.params.id,
        actorKind: "staff",
        actorPlayerId: staffActorId(request),
        action: "update",
        fromState: roomAuditState(room),
        toState: roomAuditState({ ...room, ...form }),
      });
    }
    if (!saved) {
      const fresh = (await loadRoomById(db, request.params.id)) ?? room;
      return sendEditRoomPage(reply.code(409), fresh, {
        error:
          "Another edit landed after this form loaded. Nothing was saved — review the current values below and re-apply your changes.",
      });
    }
    return reply.redirect(`/manager/rooms?saved=1#room-${encodeURIComponent(request.params.id)}`);
  });

  // Append-only registry history (3C). Audit failures are logged, never
  // allowed to fail the user's write (the ledger tolerates gaps better than
  // staff tolerate rolled-back saves).
  const auditRoom = async (entry: Parameters<typeof writeRoomAudit>[1]): Promise<void> => {
    try {
      await writeRoomAudit(db, entry);
    } catch (error) {
      app.log.error({ error, roomId: entry.roomId }, "room audit write failed");
    }
  };
  const staffActorId = (request: unknown): string | null =>
    (request as { staffPlayer?: { id: string } }).staffPlayer?.id ?? null;

  // Bulk room actions (2G — the prop-assets bulk idiom): visibility, listing,
  // and retire-with-shared-reason over the inventory checkboxes. The arrival
  // room is excluded from staff-flip/retire (counted as skipped), matching the
  // single-row guardrails.
  app.post<{ Body: { ids?: unknown; action?: unknown; reason?: unknown } }>(
    "/rooms/bulk",
    async (request, reply) => {
      const parsed = parseRoomsBulkForm(request.body ?? {});
      if (!parsed.ok) {
        return reply
          .code(400)
          .type("text/html")
          .send(managerPageMessage(config, "Bulk action", parsed.error, "rooms"));
      }
      const { ids, action, reason } = parsed.value;
      const arrivalPath = arrivalRegistryPath(config.startRoomUrl);
      let targetIds = ids;
      let skipped = 0;
      if (arrivalPath && (action === "retire" || action === "set-visibility-staff")) {
        const rows = await loadRooms(db);
        const arrivalId = rows.find((room) => room.path === arrivalPath)?.id;
        if (arrivalId && ids.includes(arrivalId)) {
          targetIds = ids.filter((id) => id !== arrivalId);
          skipped += 1;
        }
      }
      let updated = 0;
      try {
        updated = await withReleaseStaffMutation(config.releaseFreeze, async () => {
          if (action === "retire") {
            const activeRooms = await loadRooms(db);
            const targetIdSet = new Set(targetIds);
            await plotAuthoring.assertRoomRetirementAllowed({
              actorPlayerId: staffActorId(request) ?? "",
              roomPaths: activeRooms
                .filter((room) => targetIdSet.has(room.id) && room.retiredAt === null)
                .map((room) => room.path),
            });
            return bulkRetireRooms(db, targetIds, reason ?? "");
          }
          if (action === "set-visibility-public")
            return bulkSetRoomVisibility(db, targetIds, "public");
          if (action === "set-visibility-staff")
            return bulkSetRoomVisibility(db, targetIds, "staff");
          if (action === "set-listed") return bulkSetRoomListed(db, targetIds, true);
          return bulkSetRoomListed(db, targetIds, false);
        });
      } catch (error) {
        if (error instanceof PlotAuthoringError) {
          const message =
            error.code === "home_room_retirement_requires_spec"
              ? "Compiler-designated property rooms cannot be retired live. Remove the plot designation through the reviewed world spec first."
              : "Property classification could not be verified. Nothing was retired; try again after map-storage is healthy.";
          return reply
            .code(error.statusCode)
            .type("text/html")
            .send(managerPageMessage(config, "Bulk action", message, "rooms"));
        }
        const blocked = releaseFreezeWriteError(error);
        return reply
          .code(blocked.statusCode)
          .type("text/html")
          .send(managerPageMessage(config, "Bulk action", blocked.message, "rooms"));
      }
      for (const id of targetIds) {
        await auditRoom({
          roomId: id,
          actorKind: "staff",
          actorPlayerId: staffActorId(request),
          action: `bulk:${action}`,
          toState: { action },
          reason: reason ?? null,
        });
      }
      skipped += targetIds.length - updated;
      const params = new URLSearchParams({ bulkUpdated: String(updated) });
      if (skipped) params.set("bulkSkipped", String(skipped));
      return reply.redirect(`/manager/rooms?${params.toString()}`);
    },
  );

  // Retire a room (soft delete). Failures re-render the edit page's lifecycle
  // panel so the typed reason survives the round trip.
  app.post<{ Params: { id: string }; Body: { reason?: unknown } }>(
    "/rooms/:id/retire",
    async (request, reply) => {
      const room = await loadRoomById(db, request.params.id);
      if (!room) {
        return reply
          .code(404)
          .type("text/html")
          .send(managerPageMessage(config, "Not found", "No such room.", "rooms"));
      }
      // The arrival room is the one row whose retirement locks every player
      // out of the platform (the gate fail-closes on the registry). Repoint
      // START_ROOM_URL first; then this room retires like any other.
      if (room.path === arrivalRegistryPath(config.startRoomUrl)) {
        return sendEditRoomPage(reply.code(409), room, {
          lifecycle: {
            error:
              "This is the arrival room (START_ROOM_URL points at it) — retiring it would lock every player out. Repoint the arrival first.",
            reason: formValue(request.body?.reason) ?? "",
          },
        });
      }
      const reason = normalizeRoomRetireReason(formValue(request.body?.reason));
      if (!reason) {
        return sendEditRoomPage(reply.code(400), room, {
          lifecycle: {
            error: "A retirement reason is required and must be 1000 characters or fewer.",
            reason: formValue(request.body?.reason) ?? "",
          },
        });
      }
      let retired: boolean;
      try {
        retired = await withReleaseStaffMutation(config.releaseFreeze, async () => {
          await plotAuthoring.assertRoomRetirementAllowed({
            actorPlayerId: staffActorId(request) ?? "",
            roomPaths: [room.path],
          });
          return retireRoom(db, request.params.id, reason);
        });
      } catch (error) {
        if (error instanceof PlotAuthoringError) {
          return sendEditRoomPage(reply.code(error.statusCode), room, {
            lifecycle: {
              error:
                error.code === "home_room_retirement_requires_spec"
                  ? "Compiler-designated property rooms cannot be retired live. Remove the plot designation through the reviewed world spec first."
                  : "Property classification could not be verified. Nothing was retired; try again after map-storage is healthy.",
              reason,
            },
          });
        }
        const blocked = releaseFreezeWriteError(error);
        return sendEditRoomPage(reply.code(blocked.statusCode), room, {
          lifecycle: { error: blocked.message, reason },
        });
      }
      if (!retired) {
        const fresh = (await loadRoomById(db, request.params.id)) ?? room;
        return sendEditRoomPage(reply.code(409), fresh, {
          lifecycle: { error: "That room is already retired or no longer exists." },
        });
      }
      await auditRoom({
        roomId: request.params.id,
        actorKind: "staff",
        actorPlayerId: staffActorId(request),
        action: "retire",
        fromState: roomAuditState(room),
        reason,
      });
      return reply.redirect(
        `/manager/rooms?retired=1#room-${encodeURIComponent(request.params.id)}`,
      );
    },
  );

  // Restore a retired room to its prior registry settings. Retirement does not
  // rewrite room metadata, so clearing the soft-delete timestamp is sufficient.
  app.post<{ Params: { id: string } }>("/rooms/:id/restore", async (request, reply) => {
    const room = await loadRoomById(db, request.params.id);
    if (!room?.retiredAt) {
      return sendInventory(reply.code(409), {}, "That room is already active or no longer exists.");
    }
    let restored: Array<{ id: string }>;
    try {
      restored = await withReleaseStaffMutation(config.releaseFreeze, async () => {
        const current = await loadRoomById(db, request.params.id);
        if (!current?.retiredAt) return [];
        if (current.overlayPolicy !== "merge") {
          await plotAuthoring.assertOverlayPolicyChangeAllowed({
            actorPlayerId: staffActorId(request) ?? "",
            roomPath: current.path,
            nextOverlayPolicy: current.overlayPolicy,
          });
        }
        return db
          .update(schema.rooms)
          .set({ retiredAt: null, retiredReason: null, updatedAt: new Date() })
          .where(
            and(
              eq(schema.rooms.id, request.params.id),
              isNotNull(schema.rooms.retiredAt),
              eq(schema.rooms.overlayPolicy, current.overlayPolicy),
            ),
          )
          .returning({ id: schema.rooms.id });
      });
    } catch (error) {
      if (error instanceof PlotAuthoringError) {
        const message =
          error.code === "overlay_policy_not_merge"
            ? "Compiler-designated property rooms cannot be restored with a non-merge overlay. Edit the retired room to use merge first."
            : "Property classification could not be verified. Nothing was restored; try again after map-storage is healthy.";
        return sendInventory(reply.code(error.statusCode), {}, message);
      }
      const blocked = releaseFreezeWriteError(error);
      return sendInventory(reply.code(blocked.statusCode), {}, blocked.message);
    }
    if (restored.length) {
      await auditRoom({
        roomId: request.params.id,
        actorKind: "staff",
        actorPlayerId: staffActorId(request),
        action: "restore",
      });
    }
    if (!restored.length) {
      return sendInventory(reply.code(409), {}, "That room is already active or no longer exists.");
    }
    return reply.redirect(
      `/manager/rooms?restored=1#room-${encodeURIComponent(request.params.id)}`,
    );
  });

  // Create a hub.
  app.post<{ Body: HubForm }>("/hubs", async (request, reply) => {
    const worldId = formValue(request.body?.worldId);
    const slug = formValue(request.body?.slug);
    const name = formValue(request.body?.name);
    const visibility =
      formValue(request.body?.visibility) === "staff" ? ("staff" as const) : ("public" as const);
    if (!worldId || !slug || !name) {
      const worlds = await loadWorlds(db);
      return reply
        .code(400)
        .type("text/html")
        .send(
          managerLayout(
            config,
            "New hub",
            renderNewHubPage(worlds, {
              prefill: { worldId: worldId ?? "", slug: slug ?? "", name: name ?? "", visibility },
              error: "World, slug and name are required.",
            }),
            { current: "rooms" },
          ),
        );
    }
    try {
      await withReleaseStaffMutation(config.releaseFreeze, () =>
        createStaffHub(db, { worldId, slug, name, visibility }),
      );
    } catch (error) {
      const blocked = releaseFreezeWriteError(error);
      const worlds = await loadWorlds(db);
      return reply
        .code(blocked.statusCode)
        .type("text/html")
        .send(
          managerLayout(
            config,
            "New hub",
            renderNewHubPage(worlds, {
              prefill: { worldId, slug, name, visibility },
              error: blocked.message,
            }),
            { current: "rooms" },
          ),
        );
    }
    return reply.redirect("/manager/rooms?saved=1");
  });

  // ── Compiler manifest ingest (step 5) ──────────────────────────────────────────
  // The compiler is the source of truth for which rooms exist; staff paste its
  // emitted manifest here to reconcile it into the registry WITHOUT touching the
  // frozen world-registry.ts. New rooms become staff-only compiler drafts.
  app.get<{ Querystring: { report?: string } }>("/manifest", async (request, reply) => {
    sweepManifestReports(Date.now());
    if (request.query.report) {
      const stored = manifestReports.get(request.query.report);
      if (stored) {
        return reply.type("text/html").send(
          managerLayout(config, "Manifest ingested", renderManifestReport(stored.result), {
            current: "rooms",
          }),
        );
      }
      return reply.type("text/html").send(
        managerLayout(config, "Ingest manifest", renderManifestForm({ expired: true }), {
          current: "rooms",
        }),
      );
    }
    return reply
      .type("text/html")
      .send(managerLayout(config, "Ingest manifest", renderManifestForm(), { current: "rooms" }));
  });

  app.post<{ Body: { manifest?: string } }>("/manifest", async (request, reply) => {
    const raw = formValue(request.body?.manifest) ?? "";
    const parsed = parseRoomManifest(raw);
    if (!parsed.ok) {
      return reply
        .code(400)
        .type("text/html")
        .send(
          managerLayout(
            config,
            "Ingest manifest",
            renderManifestForm({ manifest: raw, error: parsed.error }),
            { current: "rooms" },
          ),
        );
    }
    try {
      const result = await withReleaseStaffMutation(config.releaseFreeze, () =>
        activateRoomManifest(db, parsed.manifest),
      );
      sweepManifestReports(Date.now());
      const reportId = crypto.randomUUID();
      manifestReports.set(reportId, { result, expiresAt: Date.now() + MANIFEST_REPORT_TTL_MS });
      return reply.redirect(`/manager/manifest?report=${reportId}`);
    } catch (error) {
      if (
        error instanceof ReleaseFreezeActiveError ||
        error instanceof ReleaseMutationAuthorityError
      ) {
        const blocked = releaseFreezeWriteError(error);
        return reply
          .code(blocked.statusCode)
          .type("text/html")
          .send(
            managerPageMessage(config, "Manifest activation blocked", blocked.message, "rooms"),
          );
      }
      if (!(error instanceof ManifestActivationError)) throw error;
      const statusCode =
        error.code === "missing-active-room" ? 500 : error.code === "retired-collision" ? 409 : 400;
      return reply
        .code(statusCode)
        .type("text/html")
        .send(managerPageMessage(config, "Manifest activation blocked", error.message, "rooms"));
    }
  });

  // Edit form for one room (pre-filled). World + path are identity; not editable.
  app.get<{ Params: { id: string } }>("/rooms/:id/edit", async (request, reply) => {
    const room = await loadRoomById(db, request.params.id);
    if (!room) {
      return reply
        .code(404)
        .type("text/html")
        .send(managerPageMessage(config, "Not found", "No such room.", "rooms"));
    }
    return sendEditRoomPage(reply, room, {});
  });
}
