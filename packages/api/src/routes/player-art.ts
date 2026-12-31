/**
 * "Add your art": people turn a picture of their own into something they can place.
 *
 * Two groups of routes. The /chat/art ones are the screen itself, opened over the game
 * as a game modal: like the runner's kit they skip forward auth, so each is in
 * the skip_path_regex, and every data route takes only the room token. The
 * /editor-assets/art ones answer on the game's own origin (see the Traefik rules in
 * docker-compose.yml), where the map editor reads what it may offer.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import { loadPlayedCharacter } from "../character-selection.ts";
import { ART_REASON_MAX, type ArtResponse } from "../chat/rp-art.ts";
import type { ApiConfig } from "../config.ts";
import { findPlayerByIdentifier } from "../identity.ts";
import {
  ART_ID,
  artCollection,
  artPalette,
  ArtError,
  creditName,
  hideArt,
  listArt,
  loadArtPicture,
  loadArtSprite,
  oneLine,
  readSubmission,
  removeArt,
  reviewArt,
  reviewsArt,
  submitArt,
  type ArtViewer,
} from "../player-art.ts";
import { roomTokenMatchesPlayer, verifyRoomToken } from "../room-token.ts";
import { characterWokaTexture } from "../woka.ts";
import { ART_BODY, ART_CSS } from "./player-art-page.ts";
import { gameScreenHtml } from "./game-screen.ts";

const MAX_SUBMISSION_BYTES = 3 * 1024 * 1024;
const ROOM_TOKEN_HEADER = "x-room-token";

const idIn = (body: unknown): string | null => {
  const id = (body as { id?: unknown } | null)?.id;
  return typeof id === "string" && ART_ID.test(id) ? id : null;
};

export function registerPlayerArtRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  deps: { resolveSession: (request: FastifyRequest) => Promise<{ player: ArtViewer } | null> },
  options: { context?: "game" | "manager" } = {},
): void {
  const manager = options.context === "manager";
  const base = manager ? "/assets/add/prop" : "/chat/art";
  const page = gameScreenHtml(config.playUrl, {
    title: manager ? "One prop" : "Add your art",
    module: "rp-art",
    css:
      ART_CSS +
      (manager
        ? "header a{color:var(--amber);margin-left:auto;min-height:44px;display:flex;align-items:center} @media(max-width:767px){header{padding-right:12px}}"
        : ""),
    body: manager
      ? ART_BODY.replace('<div id="add-art">', '<div id="add-art" data-context="manager">')
          .replace(
            "<h1>Add your art</h1>",
            '<h1>One prop</h1><a href="/manager/assets/add">Add art</a>',
          )
          .replace(
            '<nav id="tabs"',
            '<p class="scope" style="padding:10px 12px">Your upload stays yours in Added art. Staff and GMs can place approved uploads; players can place their own approved art.</p><nav id="tabs"',
          )
      : ART_BODY,
    isOutside: manager,
  });
  app.get(base, async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(page),
  );

  /** The signed-in player, or null once the refusal has been sent. */
  async function signedIn(
    request: FastifyRequest,
    reply: FastifyReply,
    staffOnly = false,
  ): Promise<ArtViewer | null> {
    reply.header("cache-control", "private, no-store");
    const session = await deps.resolveSession(request);
    if (!session) {
      await reply.code(401).send({ error: "unauthenticated" });
      return null;
    }
    if (staffOnly && !reviewsArt(session.player)) {
      await reply.code(403).send({ error: "staff_only" });
      return null;
    }
    return session.player;
  }

  async function answer(player: ArtViewer, added?: string): Promise<ArtResponse> {
    const [art, you, played] = await Promise.all([
      listArt(db, player),
      creditName(db, player),
      loadPlayedCharacter(db, player.id),
    ]);
    return {
      staff: reviewsArt(player),
      you,
      // Their own character stands beside the picture in the previews.
      figure: played
        ? characterWokaTexture(played.id, {
            playUrl: config.playUrl,
            publicMapStorageUrl: config.publicMapStorageUrl,
            avatarPublicUrl: config.avatarPublicUrl,
            avatarCacheSigningKey: config.avatarInternalToken,
          }).url
        : null,
      art,
      ...(added ? { added } : {}),
    };
  }

  const refuse = (reply: FastifyReply, code: number, message: string) =>
    reply.code(code).send({ error: "refused", message });

  app.get(`${base}.json`, async (request, reply) => {
    const player = await signedIn(request, reply);
    return player ? reply.send(await answer(player)) : reply;
  });

  app.post(`${base}/send`, { bodyLimit: MAX_SUBMISSION_BYTES }, async (request, reply) => {
    const player = await signedIn(request, reply);
    if (!player) return reply;
    try {
      const id = await submitArt(db, player, readSubmission(request.body));
      request.log.info({ playerId: player.id, art: id }, "player art sent");
      return reply.send(await answer(player, id));
    } catch (error) {
      if (!(error instanceof ArtError)) throw error;
      return refuse(reply, 400, error.message);
    }
  });

  app.post(`${base}/review`, async (request, reply) => {
    const player = await signedIn(request, reply, true);
    if (!player) return reply;
    const id = idIn(request.body);
    const { approve, reason } = (request.body ?? {}) as { approve?: unknown; reason?: unknown };
    if (!id || typeof approve !== "boolean") return refuse(reply, 400, "Pick a picture first.");
    const why = approve ? null : oneLine(reason, ART_REASON_MAX);
    if (why === "") return refuse(reply, 400, "Say why, so they know what to change.");
    if (!(await reviewArt(db, player.id, id, why))) {
      return refuse(reply, 409, "That one was already reviewed or taken back.");
    }
    request.log.info({ playerId: player.id, art: id, approve }, "player art reviewed");
    return reply.send(await answer(player));
  });

  app.post(`${base}/hide`, async (request, reply) => {
    const player = await signedIn(request, reply, true);
    if (!player) return reply;
    const id = idIn(request.body);
    const hidden = (request.body as { hidden?: unknown } | null)?.hidden;
    if (!id || typeof hidden !== "boolean" || !(await hideArt(db, id, hidden))) {
      return refuse(reply, 409, "That picture is not in the game any more.");
    }
    request.log.info({ playerId: player.id, art: id, hidden }, "player art hidden or shown");
    return reply.send(await answer(player));
  });

  app.post(`${base}/remove`, async (request, reply) => {
    const player = await signedIn(request, reply);
    if (!player) return reply;
    const id = idIn(request.body);
    if (!id || !(await removeArt(db, player.id, id))) {
      return refuse(reply, 409, "Staff approved that one before you took it back.");
    }
    return reply.send(await answer(player));
  });

  app.get<{ Params: { id: string } }>(`${base}/picture/:id`, async (request, reply) => {
    const player = await signedIn(request, reply);
    if (!player) return reply;
    const { id } = request.params;
    const picture = ART_ID.test(id) ? await loadArtPicture(db, player, id) : null;
    if (!picture) return reply.code(404).send({ error: "not_found" });
    return reply.type("image/webp").header("x-content-type-options", "nosniff").send(picture);
  });
}

export function registerPlayerArtEditorRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  isOpenSite: boolean,
): void {
  app.get("/editor-assets/art.json", async (_request, reply) =>
    reply.header("cache-control", "no-store").send(await artCollection(db)),
  );

  app.get<{ Params: { file: string } }>("/editor-assets/art/:file", async (request, reply) => {
    const id = request.params.file.replace(/\.png$/u, "");
    const sprite =
      id !== request.params.file && ART_ID.test(id) ? await loadArtSprite(db, id) : null;
    if (!sprite) {
      return reply.code(404).header("cache-control", "no-store").send({ error: "not_found" });
    }
    return (
      reply
        .type("image/png")
        .header("x-content-type-options", "nosniff")
        // An approved sprite never changes; hiding one takes it out of art.json.
        .header("cache-control", "public, max-age=86400")
        .send(sprite)
    );
  });

  app.get("/editor-assets/art-palette.json", async (request, reply) => {
    reply.header("cache-control", "private, no-store").header("vary", ROOM_TOKEN_HEADER);
    const payload = verifyRoomToken(
      request.headers[ROOM_TOKEN_HEADER],
      config.roomTokenSecret,
      Date.now(),
    );
    const player = payload ? await findPlayerByIdentifier(db, payload.uid) : null;
    if (!payload || !player || !roomTokenMatchesPlayer(payload, player)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    return reply.send({
      // A visitor of an open site has no account to send art from, and nobody there looks at it.
      page: isOpenSite ? null : `${config.appExternalUrl.replace(/\/$/u, "")}/chat/art`,
      ...(await artPalette(db, player)),
    });
  });
}
