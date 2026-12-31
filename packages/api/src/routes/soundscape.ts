import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { parseSoundscape } from "../../../../rpgjs/src/shared/soundscape.ts";
import type { Session } from "../game/game.ts";
import type { SoundscapeRules } from "../game/soundscape.ts";
import { isCanonicalRoomStoragePath } from "../registry/room-path.ts";
import { forScript } from "./map-script.ts";
import { editorSoundscape, type PublishedSoundRoom } from "../map-sounds.ts";
import { parseSoundRecordings } from "@manytowns/wa-maps/src/plan/sounds.ts";

export function registerSoundscapeRoutes(
  app: FastifyInstance,
  deps: {
    sessionOf(request: FastifyRequest): Promise<Session | null>;
    soundscape?: SoundscapeRules["soundscape"];
    playUrl?: string;
    publishedSounds?(session: Session): Promise<PublishedSoundRoom | null>;
  },
): void {
  const playOrigin = deps.playUrl ? new URL(deps.playUrl).origin : undefined;
  const headers = (request: FastifyRequest, reply: FastifyReply) => {
    forScript(request, reply);
    if (playOrigin && request.headers.origin === playOrigin) {
      reply
        .header("access-control-allow-origin", playOrigin)
        .header("access-control-allow-methods", "GET")
        .header("access-control-allow-headers", "x-room-token")
        .header("access-control-max-age", "600");
    }
  };
  app.options("/chat/soundscape.json", async (request, reply) => {
    headers(request, reply);
    return reply.code(204).send();
  });
  app.get("/chat/soundscape.json", async (request, reply) => {
    headers(request, reply);
    const session = await deps.sessionOf(request);
    if (!session || !isCanonicalRoomStoragePath(session.roomId))
      return reply.code(401).send({ error: "unauthenticated" });
    if (!deps.soundscape) return reply.send({ soundscape: null });
    try {
      const answer = await deps.soundscape.forRoom?.(session);
      const hasCatalogue = parseSoundRecordings(deps.soundscape.recordings).length > 0;
      const room =
        deps.publishedSounds && hasCatalogue ? await deps.publishedSounds(session) : null;
      return reply.send({
        soundscape: await editorSoundscape(session, deps.soundscape, room, parseSoundscape(answer)),
        ...(hasCatalogue ? { refreshAfterMs: 5000 } : {}),
      });
    } catch (error) {
      request.log.warn({ err: error }, "game soundscape unavailable");
      return reply.code(503).send({ error: "soundscape_unavailable" });
    }
  });
}
