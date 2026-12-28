import type { FastifyInstance } from "fastify";
import type { Db } from "@manytowns/db";
import type { WorldPropManifest } from "../asset-registry/prop-manifest.ts";
import type { ApiConfig } from "../config.ts";
import { findPlayerByIdentifier } from "../identity.ts";
import { activeBanForPlayer } from "../player-management/moderation.ts";
import { createRoomProps, PropRefusal, readPropChange } from "../room-props.ts";
import { roomTokenMatchesPlayer, verifyRoomToken } from "../room-token.ts";
import { moderationRoomUrl } from "./chat.ts";
import { ROOM_TOKEN_HEADER } from "./map-script.ts";

/**
 * One change to the props of the room the token is for. It answers on the game's own address
 * beside the lists of what may be placed (see the Traefik rules in docker-compose.yml).
 */
export function registerRoomPropsRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  manifest: WorldPropManifest,
  fetchImpl: typeof fetch = fetch,
): void {
  const props = createRoomProps(db, config, manifest, fetchImpl);

  app.post("/editor-assets/room-props", { bodyLimit: 4 * 1024 }, async (request, reply) => {
    reply.header("cache-control", "private, no-store").header("vary", ROOM_TOKEN_HEADER);
    const refuse = (code: number, message: string) => reply.code(code).send({ message });
    const token = verifyRoomToken(
      request.headers[ROOM_TOKEN_HEADER],
      config.roomTokenSecret,
      Date.now(),
    );
    const player = token && (await findPlayerByIdentifier(db, token.uid));
    if (!player || !roomTokenMatchesPlayer(token, player))
      return refuse(401, "Sign in again to go on.");
    const change = readPropChange(request.body);
    const roomUrl = token.roomId && moderationRoomUrl(token.roomId, config);
    if (!token.roomId || !roomUrl || !change) return refuse(400, "That can't be done here.");
    if ((await activeBanForPlayer(db, player.id, roomUrl)).banned)
      return refuse(403, "You are banned here.");
    try {
      return await reply.send(await props.change(player, token.roomId, change));
    } catch (error) {
      if (error instanceof PropRefusal) return refuse(error.status, error.message);
      request.log.error({ err: error }, "a prop could not be changed");
      return refuse(503, "The room's map is not answering. Nothing was changed.");
    }
  });
}
