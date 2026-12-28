import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export const ROOM_TOKEN_HEADER = "x-room-token";

/**
 * Let a room's map script read this answer. The game runs map scripts in a
 * sandboxed frame whose origin is "null", so that origin is answered and no other.
 */
export function forScript(request: FastifyRequest, reply: FastifyReply): void {
  reply.header("cache-control", "private, no-store").header("vary", `Origin, ${ROOM_TOKEN_HEADER}`);
  if (request.headers.origin !== "null") return;
  reply
    .header("access-control-allow-origin", "null")
    .header("access-control-allow-methods", "GET, POST")
    .header("access-control-allow-headers", `${ROOM_TOKEN_HEADER}, content-type`)
    .header("access-control-max-age", "600");
}

/** The browser asks before it sends the room token; say yes for these paths. */
export function answerPreflight(app: FastifyInstance, paths: readonly string[]): void {
  for (const path of paths) {
    app.options(path, async (request, reply) => {
      forScript(request, reply);
      return reply.code(204).send();
    });
  }
}
