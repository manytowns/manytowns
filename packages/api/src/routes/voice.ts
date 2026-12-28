/**
 * The pictures of the button that says how loud a player speaks. The button itself is
 * the map script's (packages/wa-maps/client/chat-panel-script.ts).
 *
 * Like the rest of /chat, they are listed in the forward-auth skip_path_regex.
 */
import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";

export function registerVoiceRoutes(app: FastifyInstance): void {
  for (const level of ["whisper", "normal", "shout"]) {
    const icon = readFileSync(new URL(`../assets/voice/${level}.png`, import.meta.url));
    app.get(`/chat/voice/${level}.png`, async (_request, reply) =>
      reply.type("image/png").header("cache-control", "public, max-age=3600").send(icon),
    );
  }
}
