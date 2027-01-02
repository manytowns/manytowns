import type { FastifyInstance, FastifyReply } from "fastify";
import { FIGURE_DIRECTOR_TAG } from "../../../../rpgjs/src/shared/placed-figures.ts";
import { eq, schema, type Db } from "@manytowns/db";
import {
  avatarAuthorityTier,
  avatarEffectiveCacheComponent,
  avatarPolicyCacheComponent,
} from "../asset-registry/index.ts";
import { loadAvatarRegistryRecords } from "../asset-registry/repository.ts";
import type { ApiConfig } from "../config.ts";
import type { GameParts } from "../game/game.ts";
import { resolveInteractionPromptLayout } from "../interaction-prompt.ts";
import type { Entry } from "../game/rooms.ts";
import { copyFor, readCopy, sharedRoom } from "../visitors/copies.ts";
import type { Visitors } from "../visitors/visitors.ts";
import { characterWokaTexture, figureMarks, type WokaUrls } from "../woka.ts";
import { createCrossing } from "../crossing/crossing.ts";
import { busyIn } from "../busy.ts";
import { loadPlayedCharacter, loadShownCharacter } from "../character-selection.ts";
import { createDoorService, hasDoorPass, PRIVATE_ROOM_TAG } from "../doors.ts";
import { takesOpenWay } from "../hidden-doors.ts";
import { askModuleDoor, type DoorAnswer } from "../game-host.ts";
import {
  findOrCreatePlayer,
  findOrCreatePlayerByIdentifier,
  findPlayerByIdentifier,
  idForOthers,
  IdentityReconciliationError,
  homeOf,
  isVisitor,
} from "../identity.ts";
import { getCatalog } from "../lpc-catalog.ts";
import { signRoomToken } from "../room-token.ts";
import {
  roomAccessDecisionByPath,
  roomNameByPath,
  roomsFromSameWorldDb,
  roomTags,
} from "../registry/db-registry.ts";
import { classifyMapStorageRoomPathname } from "../registry/room-path.ts";
import { createTownWeather } from "../town-weather.ts";
import { CloudflareTurnService, stunOnlyIceServers } from "../cloudflare-turn.ts";
import { resolveServedRoom } from "../reports/served-room-context.ts";
import { canonicalBrowserOrigin } from "../browser-origin.ts";
import {
  PlotClaimLifecycleError,
  type PrepareWorldPlotClaimRelease,
} from "../plot-claim-lifecycle.ts";
import {
  activeBanForPlayer,
  banResponseMessage,
  canonicalRoomUrl,
  createPlayerBan,
  findPlayerForModeration,
  findPlayerForGameModeration,
  recordPlayerReport,
  recordRoomAccess,
  type PlayerBan,
} from "../player-management/moderation.ts";

/**
 * What the game's own server (rpgjs/) asks before it lets somebody into a room: which map it is,
 * who they are there, and what they may do. Browsers never call these. Every call carries
 * `Authorization: <raw token>`, without "Bearer".
 */

/**
 * Tells the game's server not to send this player's own chat account to the people
 * around them. It takes the tag off again (patch step hidden-chat-accounts).
 */
const HIDDEN_CHAT_TAG = "hidden-chat-account";

/** Who may switch the lights of a room, and make it dark. Maps name this tag. */
const LIGHT_KEEPER_TAG = "lightkeeper";

export function registerAdminApiRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  prepareWorldPlotClaims: PrepareWorldPlotClaimRelease,
  game: Pick<
    GameParts,
    | "places"
    | "rooms"
    | "fallen"
    | "crossings"
    | "openSite"
    | "openers"
    | "doorWork"
    | "contests"
    | "startHour"
    | "ui"
  > = {},
  visitors?: Visitors,
) {
  const interactionPromptLayout = resolveInteractionPromptLayout(config, game);
  const mapOf = game.rooms?.mapOf ?? ((roomPath: string) => roomPath);
  const doorService = createDoorService(db, game);
  const crossing = createCrossing(db, config, game);
  const cloudflareTurnService = config.cloudflareTurn
    ? new CloudflareTurnService(config.cloudflareTurn)
    : undefined;
  const wokaUrls: WokaUrls = {
    playUrl: config.playUrl,
    publicMapStorageUrl: config.publicMapStorageUrl,
    avatarPublicUrl: config.avatarPublicUrl,
    avatarCacheSigningKey: config.avatarInternalToken,
  };
  // ── Everything below requires the shared token ─────────────────────────────
  app.register(async (authed) => {
    authed.addHook("preHandler", async (request, reply) => {
      if (request.headers.authorization !== config.adminApiToken) {
        return reply.code(403).send({ error: "forbidden" });
      }
    });

    authed.get<{ Querystring: { playUri?: string } }>("/api/map", async (request, reply) => {
      const { playUri } = request.query;
      if (!playUri) return mapError(reply, "MISSING_PLAY_URI", "Missing playUri parameter");
      let roomUrl: URL;
      try {
        roomUrl = new URL(playUri);
      } catch {
        return mapError(reply, "INVALID_PLAY_URI", `Not a URL: ${playUri}`);
      }

      // Root -> redirect into the configured start room (mirrors LocalAdmin)
      if (roomUrl.pathname === "/") {
        roomUrl.pathname = config.startRoomUrl;
        return { redirectUrl: roomUrl.toString() };
      }

      let mapUrl: string | undefined;
      let wamUrl: string | undefined;
      let editable = false;
      let roomName = config.brandName;

      const localRoom = classifyMapStorageRoomPathname(roomUrl.pathname);
      if (localRoom.kind === "local") {
        // Map-storage rooms: .tmj URLs redirect to their .wam form
        if (localRoom.format === "tmj") {
          roomUrl.pathname = `/~/${localRoom.roomPath}`;
          return { redirectUrl: roomUrl.toString() };
        }
        wamUrl = `${config.publicMapStorageUrl}/${mapOf(localRoom.roomPath)}`;
        editable = true;
        roomName = (await roomNameByPath(db, mapOf(localRoom.roomPath))) ?? roomName;
      } else {
        const globalMatch = /^\/_\/[^/]+\/(.+)$/.exec(roomUrl.pathname);
        if (localRoom.kind === "invalid-local" || !globalMatch) {
          return mapError(reply, "UNSUPPORTED_URL_FORMAT", `Unsupported path: ${roomUrl.pathname}`);
        }
        mapUrl = `${roomUrl.protocol}//${globalMatch[1]}`;
      }

      return {
        mapUrl,
        wamUrl,
        editable,
        // The hub is SSO-only: anonymous entry is refused platform-wide
        authenticationMandatory: true,
        group: wamUrl ? "manytowns" : null,
        contactPage: null,
        opidLogoutRedirectUrl: null,
        provideDefaultWokaTexture: "random",
        skipCameraPage: true,
        bypassPwa: true,
        enableSay: true,
        canReport: true,
        // Heads this room in the list of who is online.
        roomName,
      };
    });

    // Somebody signed in, and the game's server asked the sign-in server who they are. From then on
    // it knows them by their account alone, so this is where a row that waits under their address
    // becomes theirs.
    authed.post<{ Body: { sub?: unknown; email?: unknown } | null }>(
      "/api/signed-in",
      async (request, reply) => {
        const { sub, email } = request.body ?? {};
        if (typeof sub !== "string" || !sub.trim() || typeof email !== "string") {
          return reply.code(400).send({ error: "Who signed in?" });
        }
        try {
          await findOrCreatePlayer(db, { sub, email, username: "", outsideId: null }, config);
        } catch (error) {
          if (!(error instanceof IdentityReconciliationError)) throw error;
          // The room tells them so, in words.
          request.log.warn({ err: error }, "somebody signed in who can't come in");
        }
        return { ok: true };
      },
    );

    authed.get<{
      Querystring: {
        userIdentifier?: string;
        playUri?: string;
        characterTextureIds?: string | string[];
      };
    }>("/api/room/access", async (request, reply) => {
      // Actor-specific authority, a signed token, and personalized avatar URLs
      // all live in this envelope. No intermediary may reuse any early return.
      reply.header("Cache-Control", "private, no-store");
      const { userIdentifier, playUri } = request.query;
      if (!userIdentifier || !playUri) {
        return reply
          .code(400)
          .send(errorEnvelope("BAD_REQUEST", "Missing userIdentifier or playUri"));
      }
      let playUriUrl: URL;
      try {
        playUriUrl = new URL(playUri);
      } catch {
        return reply.code(400).send(errorEnvelope("BAD_REQUEST", "Invalid playUri"));
      }

      // The game's userIdentifier for OIDC users is email if present, else the OIDC
      // sub (AuthenticateController.ts:313) — match either, JIT-provision new.
      let player;
      try {
        player = await findOrCreatePlayerByIdentifier(db, userIdentifier, config);
      } catch (error) {
        if (!(error instanceof IdentityReconciliationError)) throw error;
        request.log.warn("room access denied by administrative identity authority");
        return reply.code(200).send(identitySessionUnavailableEnvelope());
      }
      if (!player.identityActive || player.roomTokenReauthRequired) {
        return reply.code(200).send(identitySessionUnavailableEnvelope());
      }

      const isGuest = homeOf(player.authentikSub) !== null;
      const notHere = isGuest && (await crossing.whyNotHere(player));
      if (notHere) {
        const { title, refused } = notHere;
        return reply.code(200).send({
          ...{ status: "error", type: "unauthorized", code: "GUEST_NOT_WELCOME" },
          ...{ title, subtitle: refused, details: "" },
        });
      }

      // Platform bans are the durable authority. Any lookup failure denies entry
      // rather than silently converting a database outage into a lifted ban.
      try {
        const decision = await activeBanForPlayer(db, player.id, playUriUrl.toString());
        if (decision.banned && decision.ban) {
          return reply.code(200).send(bannedEnvelope(decision.ban));
        }
      } catch (error) {
        request.log.error({ err: error }, "player ban lookup failed; denying room access");
        return reply.code(200).send(banCheckUnavailableEnvelope());
      }

      const tags: string[] = [];
      if (player.isStaff) tags.push("admin");
      if (player.isGm) tags.push("editor");
      const canEditMap = player.isStaff || player.isGm;
      if (canEditMap) tags.push(FIGURE_DIRECTOR_TAG);
      // A shared variable in a map can name one tag that may write it, so the two
      // roles share this one (wa-maps src/light/room-light.ts, LIGHT_KEEPER_TAG).
      if (canEditMap) tags.push(LIGHT_KEEPER_TAG);
      let canEditCurrentRoom = canEditMap;

      // Map-storage access has one authority decision per path. Recognized
      // module rooms preserve their signup/assigned-GM/staff gate. Every ordinary
      // path is fail-closed for players and must be an active public compiler/staff
      // room in an active public hub. Staff and global GMs retain their diagnostic
      // bypass for ordinary paths only.
      const localRoom = classifyMapStorageRoomPathname(playUriUrl.pathname);
      // Every rule is about the room as everybody knows it, also in a visitor's own copy of it.
      const shared = localRoom.kind === "local" ? sharedRoom(localRoom.roomPath) : "";
      const entry: Entry =
        localRoom.kind === "local" && game.rooms?.enter
          ? await game.rooms.enter(player, shared)
          : { state: "as-usual" };
      const target = entry.state === "elsewhere" ? entry.path : shared;
      const theirs = visitors?.roomFor(player, target) ?? target;
      if (localRoom.kind === "local" && theirs !== localRoom.roomPath) {
        playUriUrl.pathname = `/~/${theirs}`;
        return reply
          .code(200)
          .send({ type: "redirect" as const, urlToRedirect: playUriUrl.toString() });
      }
      if (entry.state === "refused") return reply.code(200).send(refusedEnvelope(entry));
      if (localRoom.kind !== "nonlocal") {
        const accessDecision =
          localRoom.kind === "local"
            ? await roomAccessDecisionByPath(db, shared)
            : ({ kind: "ordinary", access: "denied" } as const);
        if (entry.state === "in") {
          if (entry.isPrivate) tags.push(PRIVATE_ROOM_TAG);
        } else if (accessDecision.kind === "module" && localRoom.kind === "local") {
          const answer = await askModuleDoor(
            db,
            localRoom.roomPath,
            player,
            new Date(),
            doorService.sheetHas,
          );
          if (!answer.admitted) return reply.code(200).send(moduleDoorEnvelope(answer));
          tags.push(PRIVATE_ROOM_TAG);
          if (answer.runs) {
            if (!tags.includes("editor")) tags.push("editor");
            if (!tags.includes(LIGHT_KEEPER_TAG)) tags.push(LIGHT_KEEPER_TAG);
            canEditCurrentRoom = true;
          }
        } else if (accessDecision.kind === "door" && localRoom.kind === "local") {
          const played = canEditMap ? null : await loadPlayedCharacter(db, player.id);
          const admitted =
            canEditMap ||
            (accessDecision.registered &&
              played !== null &&
              ((await hasDoorPass(db, played.id, shared)) ||
                (await takesOpenWay(db, config, player.id, played.id, shared))));
          if (!admitted) return reply.code(200).send(lockedDoorEnvelope());
          tags.push(PRIVATE_ROOM_TAG);
        } else if (
          accessDecision.kind === "ordinary" &&
          accessDecision.access === "denied" &&
          !canEditMap &&
          entry.state !== "open"
        ) {
          return reply.code(200).send(staffOnlyEnvelope());
        }
        if (localRoom.kind === "local" && game.rooms?.isGuide?.(player, shared)) {
          tags.push(LIGHT_KEEPER_TAG);
        }
      }

      // A player explicitly chooses the character they enter the game as. When selected,
      // its name is the game display name and its derived WOKA overrides the picker.
      // Without a selection/appearance, refuse entry instead of letting the game fall
      // back to account identity and a default/picker texture.
      //
      // "Shown" rather than "selected": somebody playing an NPC enters as the NPC,
      // and somebody disguised as the disguise. Only the presented persona
      // moves — userUuid and the room token below stay this account's, so
      // moderation and reports still land on the actual human.
      const selectedCharacter = await loadShownCharacter(db, player.id);
      if (!selectedCharacter) {
        return reply.code(200).send(characterRequiredEnvelope(config, game.openSite?.home));
      }
      if (selectedCharacter.possessing || selectedCharacter.disguised) tags.push(HIDDEN_CHAT_TAG);

      const appearance = await db.query.characterAppearance.findFirst({
        columns: { characterId: true, updatedAt: true, layers: true },
        where: eq(schema.characterAppearance.characterId, selectedCharacter.id),
      });
      if (!appearance) {
        return reply
          .code(200)
          .send(characterAppearanceRequiredEnvelope(config, selectedCharacter.id));
      }

      const registryRows = await loadAvatarRegistryRecords(db);
      const avatarVersion = avatarEffectiveCacheComponent(
        appearance.updatedAt,
        avatarPolicyCacheComponent(getCatalog(), registryRows),
        avatarAuthorityTier(player),
      );
      const characterTextures = [
        characterWokaTexture(
          selectedCharacter.id,
          wokaUrls,
          avatarVersion,
          figureMarks(appearance),
        ),
      ];

      const { context: reportContext, isHome } = await resolveServedRoom(playUriUrl, config, {
        mapOf,
      });
      if (isHome && !tags.includes(PRIVATE_ROOM_TAG)) tags.push(PRIVATE_ROOM_TAG);
      try {
        await recordRoomAccess(db, player.id, playUriUrl.toString());
      } catch (error) {
        // Presence is display-only. A failed observation must never turn a valid
        // character/room authorization into an outage.
        request.log.warn({ err: error }, "room-access presence observation failed");
      }

      const room = localRoom.kind === "local" ? shared : null;
      return {
        ...(room && game.rooms?.arrival?.(player, room)),
        status: "ok" as const,
        email: player.email || null,
        username: selectedCharacter.name,
        // The game persists this value in personal-area ownership data, so
        // it must not follow the Authentik subject when a provisional login
        // converges onto its canonical OIDC identity. The room token below keeps
        // using authentikSub because that is the API authentication authority.
        userUuid: player.gameUserUuid,
        // The only one of the two that may leave the game's server.
        uuidForOthers: idForOthers(player),
        isGuest,
        isVisitor: isVisitor(player),
        // A signed token WA plumbs to WA.player.userRoomToken so the (third-party
        // iframe) chat panel can authenticate to the api WITHOUT a cross-site
        // cookie. `uid` is the player's current authentikSub (not the mutable
        // email), so both chat auth paths resolve to the same platform row. It is
        // intentionally separate from the durable game ownership key.
        // Room/build are captured here, where the game has authenticated the room
        // access, and signed so browser JSON cannot forge report context.
        userRoomToken: signRoomToken(
          player.authentikSub,
          config.roomTokenSecret,
          Date.now(),
          undefined,
          { ...reportContext, sessionVersion: player.roomTokenVersion },
        ),
        tags,
        visitCardUrl: null,
        isCharacterTexturesValid: true,
        characterTextures,
        messages: [],
        world: "manytowns",
        canEdit: localRoom.kind === "local" && canEditCurrentRoom,
        startHour: game.startHour,
        interactionPromptLayout,
      };
    });

    // Going to another world and coming from one: crossing/crossing.ts has the steps.
    const said = (body: unknown, name: string): string | undefined => {
      const value = (body as Record<string, unknown> | null)?.[name];
      return typeof value === "string" ? value : undefined;
    };
    authed.post("/api/crossing/leave", async ({ body }, reply) => {
      const [who, to] = [said(body, "who"), said(body, "to")];
      if (!who || !to) return reply.code(400).send({ error: "Who, and where to?" });
      return crossing.leave({
        ...{ who, to, from: said(body, "from"), state: said(body, "state") },
        hasAgreed: (body as { hasAgreed?: unknown }).hasAgreed === true,
      });
    });
    authed.get("/api/crossing/welcomed", async () => ({ worlds: await crossing.welcomed() }));
    authed.post("/api/crossing/arrive", async ({ body }, reply) => {
      const [from, state, pass] = [said(body, "from"), said(body, "state"), said(body, "pass")];
      if (!from || !state || !pass) return reply.code(400).send({ error: "What pass?" });
      return crossing.arrive({
        ...{ from, state, pass },
        ...{ password: said(body, "password"), invite: said(body, "invite") },
      });
    });
    authed.post("/api/crossing/invited", async ({ body }) => ({
      isInvited: await crossing.isInvited(said(body, "code") ?? ""),
    }));

    // Somebody who tries the game without an account: visitors/visitors.ts.
    authed.post("/api/visitors/page", async ({ body }) => ({
      page: (await visitors?.page(said(body, "address") ?? null, said(body, "who"))) ?? null,
    }));
    authed.post("/api/visitors", async ({ body }, reply) => {
      const answer = await visitors?.letIn({
        address: said(body, "address") ?? null,
        name: said(body, "name") ?? "",
        choice: said(body, "choice"),
      });
      return answer ?? reply.code(404).send({ error: "This game has no visitors" });
    });

    // The game server asks this for the rooms people are in; a browser never does.
    const weatherAt = createTownWeather(db, game.places?.weather ?? {}, game.places);
    authed.get<{ Querystring: { playUri?: string } }>("/api/weather", async (request, reply) => {
      const { playUri } = request.query;
      if (!playUri || !URL.canParse(playUri)) return reply.code(400).send({ error: "Which room?" });
      const room = classifyMapStorageRoomPathname(new URL(playUri).pathname);
      if (room.kind !== "local") return { weather: null };
      const weather = await weatherAt(mapOf(room.roomPath));
      // What a Guide picks in a copy of the town counts in that copy. A copy of a module's room is
      // no town, so it goes by the real one.
      const isCopy = mapOf(room.roomPath) !== room.roomPath && !weather?.isElsewhere;
      const visit = readCopy(room.roomPath);
      if (weather && isCopy && visit) {
        return { weather: { ...weather, town: copyFor(visit.playerId, weather.town) } };
      }
      return { weather: weather && isCopy ? { ...weather, town: room.roomPath } : weather };
    });

    // Whoever lies in a room, and whether somebody may drag them. For the game server too.
    const roomOf = (url: unknown) =>
      typeof url === "string" && URL.canParse(url) ? canonicalRoomUrl(url) : null;
    authed.get<{ Querystring: { playUri?: string } }>("/api/fallen", async (request, reply) => {
      const roomUrl = roomOf(request.query.playUri);
      if (!roomUrl) return reply.code(400).send({ error: "Which room?" });
      return { fallen: (await game.fallen?.in(roomUrl)) ?? [] };
    });
    authed.post<{ Body: { playUri?: unknown; who?: unknown; whom?: unknown } | null }>(
      "/api/drag",
      async (request, reply) => {
        const { playUri, who, whom } = request.body ?? {};
        const roomUrl = roomOf(playUri);
        if (!roomUrl || typeof who !== "string" || typeof whom !== "string") {
          return reply.code(400).send({ error: "Who, whom and where?" });
        }
        return { whyNot: (await game.fallen?.whyNotDrag({ roomUrl, who, whom })) ?? null };
      },
    );

    // Whether somebody may go over a ladder or a rope, and that they did. For the game server too.
    authed.post<{
      Body: { playUri?: unknown; who?: unknown; crossing?: any; isOver?: unknown } | null;
    }>("/api/map-crossing", async (request, reply) => {
      const { playUri, who, crossing: over, isOver } = request.body ?? {};
      const roomUrl = roomOf(playUri);
      if (!roomUrl || typeof who !== "string" || typeof over?.id !== "string") {
        return reply.code(400).send({ error: "Who, over what and where?" });
      }
      const { whyNotCross, crossed } = game.crossings ?? {};
      if (isOver ? !crossed : !whyNotCross) return { whyNot: null };
      const player = await findPlayerByIdentifier(db, who);
      if (!player) return { whyNot: null };
      const crosser = { playerId: player.id, roomUrl };
      const { id, kind, name } = over;
      if (!isOver) return { whyNot: await whyNotCross!(crosser, { id, kind, name }) };
      await crossed!(crosser, { id, kind, name });
      return { whyNot: null };
    });

    // What stands over people's heads in a room: something the game settles, or a win at a table.
    authed.get<{ Querystring: { playUri?: string } }>("/api/busy", async (request, reply) => {
      const { playUri } = request.query;
      if (!playUri || !URL.canParse(playUri)) return reply.code(400).send({ error: "Which room?" });
      const room = classifyMapStorageRoomPathname(new URL(playUri).pathname);
      return { busy: room.kind === "local" ? await busyIn(db, game.contests, room.roomPath) : [] };
    });

    // WOKA picker list (capability-gated; replaces the built-in collection)

    if (cloudflareTurnService) {
      authed.get<{
        Querystring: { userIdentifier?: string; roomUrl?: string };
      }>("/api/ice-servers", async (request, reply) => {
        const userIdentifier = request.query.userIdentifier?.trim();
        if (!userIdentifier) {
          return reply.code(400).send({ error: "Missing userIdentifier" });
        }
        try {
          return await cloudflareTurnService.getIceServers(userIdentifier);
        } catch (error) {
          request.log.error(
            { error: error instanceof Error ? error.message : "Unknown TURN provider error" },
            "Cloudflare TURN credential request failed; returning STUN-only fallback",
          );
          return stunOnlyIceServers(config.stunServerUrls);
        }
      });
    }

    authed.get<{
      Querystring: { token?: string; ipAddress?: string; roomUrl?: string };
    }>("/api/ban", async (request, reply) => {
      const token = request.query.token?.trim();
      const roomUrl = request.query.roomUrl?.trim();
      if (!token || !roomUrl) {
        return reply.code(400).send({ is_banned: false, message: "" });
      }
      const player = await findPlayerForModeration(db, token);
      if (!player) return { is_banned: false, message: "" };
      const decision = await activeBanForPlayer(db, player.id, roomUrl);
      return decision.banned && decision.ban
        ? { is_banned: true, message: banResponseMessage(decision.ban) }
        : { is_banned: false, message: "" };
    });

    authed.post<{
      Body: {
        uuidToBan?: string;
        playUri?: string;
        name?: string;
        message?: string;
        byUserUuid?: string;
      };
    }>("/api/ban", async (request, reply) => {
      const target = await findPlayerForGameModeration(db, request.body.uuidToBan ?? "");
      const actor = await findPlayerForGameModeration(db, request.body.byUserUuid ?? "");
      if (
        !target ||
        !actor ||
        !request.body.playUri ||
        !canonicalRoomUrl(request.body.playUri) ||
        !request.body.message
      ) {
        return reply.code(400).send(false);
      }
      try {
        await createPlayerBan(
          db,
          {
            playerId: target.id,
            actorPlayerId: actor.id,
            scope: "world",
            reason: request.body.message,
          },
          prepareWorldPlotClaims,
        );
      } catch (error) {
        if (error instanceof Error && error.message === "moderator_permission_required") {
          return reply.code(403).send(false);
        }
        if (error instanceof PlotClaimLifecycleError) {
          const statusCode =
            error.statusCode === 403 || error.statusCode === 404 || error.statusCode === 409
              ? 409
              : 503;
          return reply.code(statusCode).send(false);
        }
        if (error instanceof Error && error.message === "plot_claim_lifecycle_required") {
          return reply.code(503).send(false);
        }
        throw error;
      }
      return reply.code(200).send(true);
    });

    authed.post<{
      Body: {
        reportedUserUuid?: string;
        reportedUserComment?: string;
        reporterUserUuid?: string;
        reportWorldSlug?: string;
      };
    }>("/api/report", async (request, reply) => {
      const reportedPlayer = await findPlayerForGameModeration(
        db,
        request.body.reportedUserUuid ?? "",
      );
      const reporterPlayer = await findPlayerForGameModeration(
        db,
        request.body.reporterUserUuid ?? "",
      );
      if (!reportedPlayer || !reporterPlayer || !request.body.reportWorldSlug) {
        return reply.code(400).send({ error: "Invalid report identity or room." });
      }
      try {
        await recordPlayerReport(db, {
          reportedPlayer,
          reporterPlayer,
          roomUrl: request.body.reportWorldSlug,
          comment: request.body.reportedUserComment,
        });
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("invalid_report_")) {
          return reply.code(400).send({ error: "Invalid report details." });
        }
        if (
          error instanceof Error &&
          (error.message === "report_rate_limited" || error.message === "report_duplicate")
        ) {
          return reply.code(429).send({ error: "Please wait before sending another report." });
        }
        throw error;
      }
      return reply.code(200).send({});
    });

    authed.get("/api/room/tags", async () => [...(await roomTags())]);
    authed.get<{
      Querystring: {
        roomUrl?: string;
        tags?: string | string[];
        bypassTagFilter?: string | boolean;
      };
    }>("/api/room/sameWorld", async (request) => {
      try {
        return await roomsFromSameWorldDb(db, {
          roomUrl: request.query.roomUrl,
          tags: request.query.tags,
          bypassTagFilter: request.query.bypassTagFilter,
          config,
        });
      } catch (err) {
        // Fail-safe: a registry/DB fault degrades the room-switcher (empty list)
        // but must NEVER block play — /api/map (room entry) does not read the
        // registry, so room entry is unaffected. Log at error so a silent-empty
        // from a real fault is observable (not mistaken for a legitimately empty
        // same-world list).
        request.log.error(
          { err },
          "roomsFromSameWorldDb failed; returning [] (room-switcher degraded)",
        );
        return [];
      }
    });
    authed.get("/api/members", async () => []);
    authed.get("/api/chat/members", async () => ({ total: 0, members: [] }));
  });
}

/** ErrorApiData "error" variant — all four text fields are required by the zod schema. */
function errorEnvelope(code: string, details: string) {
  return {
    status: "error" as const,
    type: "error" as const,
    code,
    title: "ERROR",
    subtitle: "",
    details,
  };
}

function mapError(reply: FastifyReply, code: string, details: string) {
  // The game parses the 200 body through MapDetailsData -> RoomRedirect -> ErrorApiData;
  // a non-2xx status would surface as a generic "Connection error" instead.
  return reply.code(200).send(errorEnvelope(code, details));
}

function characterHubUrl(config: ApiConfig, path = "/characters"): string {
  return `${config.appExternalUrl.replace(/\/+$/, "")}${path}`;
}

function characterRequiredEnvelope(config: ApiConfig, openSiteHome?: string) {
  return {
    status: "error" as const,
    type: "redirect" as const,
    // On an open site, a visitor whose visit is over picks somebody again.
    urlToRedirect: openSiteHome ?? characterHubUrl(config),
  };
}

function characterAppearanceRequiredEnvelope(config: ApiConfig, characterId: string) {
  return {
    status: "error" as const,
    type: "redirect" as const,
    urlToRedirect: characterHubUrl(config, `/characters/${characterId}/appearance`),
  };
}

/** ErrorApiData "unauthorized" envelope for a staff-only room (Map Manager option b). */
function lockedDoorEnvelope() {
  return {
    status: "error" as const,
    type: "unauthorized" as const,
    code: "LOCKED_DOOR",
    title: "It's locked",
    subtitle: "You can't get in this way.",
    details: "Go back to town and try the door.",
  };
}

/** Kept out by the game's own rules, in the game's words. */
function refusedEnvelope({ code, title, subtitle, details }: Extract<Entry, { state: "refused" }>) {
  return {
    status: "error" as const,
    type: "unauthorized" as const,
    ...{ code, title, subtitle, details },
  };
}

function staffOnlyEnvelope() {
  return {
    status: "error" as const,
    type: "unauthorized" as const,
    code: "STAFF_ONLY_ROOM",
    title: "Staff area",
    subtitle: "This room is restricted to staff.",
    details: "This is a staff-only area. Talk to staff if you believe you should have access.",
  };
}

function bannedEnvelope(ban: PlayerBan) {
  return {
    status: "error" as const,
    type: "unauthorized" as const,
    code: "PLAYER_BANNED",
    title: "Access suspended",
    subtitle: ban.expiresAt ? `Until ${ban.expiresAt.toISOString()}` : "Until lifted by staff",
    details: ban.reason,
  };
}

function banCheckUnavailableEnvelope() {
  return {
    status: "error" as const,
    type: "unauthorized" as const,
    code: "BAN_CHECK_UNAVAILABLE",
    title: "Access check unavailable",
    subtitle: "Room entry is temporarily paused.",
    details: "Please retry shortly. Staff have been notified if the problem continues.",
  };
}

function identitySessionUnavailableEnvelope() {
  return {
    status: "error" as const,
    type: "unauthorized" as const,
    code: "IDENTITY_SESSION_UNAVAILABLE",
    title: "Sign-in required",
    subtitle: "Your platform session was revoked or the identity is inactive.",
    details:
      "Sign in again through the main platform. Contact staff if the account was deactivated.",
  };
}

type PlayerRow = typeof schema.players.$inferSelect;

/** Says why a module's room stays shut, without telling anybody whose it is. */
function moduleDoorEnvelope(answer: Extract<DoorAnswer, { admitted: false }>) {
  const refusal = {
    empty: {
      code: "MODULE_ROOM_EMPTY",
      title: "Nobody is meeting here",
      subtitle: "No module is using this room right now.",
      details: "Open Game night to see where yours is.",
    },
    not_yours: {
      code: "MODULE_SIGNUP_REQUIRED",
      title: "This room is taken",
      subtitle: "You aren't on the list for what is meeting here.",
      details: "If you should be, ask staff to add you.",
    },
    too_early: {
      code: "MODULE_NOT_OPEN_YET",
      title: "You're early",
      subtitle: "The room opens 15 minutes before your module starts.",
      details: "Open Game night to see when that is.",
    },
  }[answer.reason];
  return { status: "error" as const, type: "unauthorized" as const, ...refusal };
}
