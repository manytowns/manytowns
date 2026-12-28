import type { FastifyInstance } from "fastify";
import type { ApiConfig } from "../config.ts";
import type { NpcStageRefusal, NpcStageResult, NpcStageService } from "../npc-stage.ts";
import { LAUNCH_ID, requireNpcSupervisor, RUNTIME_KEY } from "./npc-runtimes.ts";

const PRESENCE_SCHEMA = "npc-runtime-presence@1";
const NEWS_SCHEMA = "npc-runtime-news@1";
const SPEECH_SCHEMA = "npc-runtime-speech@1";

const REFUSAL_STATUS: Readonly<Record<NpcStageRefusal, number>> = {
  runtime_not_found: 404,
  room_not_found: 404,
  launch_superseded: 409,
  runtime_not_eligible: 409,
  npc_banned: 409,
  character_appearance_required: 409,
  invalid_speech: 400,
};

/** What a browser-free NPC asks for itself: its looks, and signed speech. */
export function registerNpcStageRoutes(
  app: FastifyInstance,
  config: Pick<ApiConfig, "npcSupervisorToken">,
  service: NpcStageService,
): void {
  requireNpcSupervisor(app, config);

  const route = (
    action: string,
    schemaVersion: string,
    answer: (
      key: string,
      launchId: string,
      body: Record<string, unknown>,
    ) => Promise<NpcStageResult<object>>,
  ): void => {
    app.post<{ Params: { key: string }; Body: unknown }>(
      `/internal/npc-runtimes/:key/${action}`,
      { bodyLimit: 16 * 1024 },
      async (request, reply) => {
        const { key } = request.params;
        if (!RUNTIME_KEY.test(key)) return reply.code(400).send({ error: "invalid_runtime_key" });
        const body = (request.body ?? {}) as Record<string, unknown>;
        if (
          body.schemaVersion !== schemaVersion ||
          typeof body.launchId !== "string" ||
          !LAUNCH_ID.test(body.launchId)
        ) {
          return reply.code(400).send({ error: "invalid_request" });
        }
        const result = await answer(key, body.launchId, body);
        if ("refused" in result) {
          return reply.code(REFUSAL_STATUS[result.refused]).send({ error: result.refused });
        }
        return { schemaVersion, ...result.ok };
      },
    );
  };

  route("presence", PRESENCE_SCHEMA, (key, launchId) => service.presence(key, launchId));
  route("news", NEWS_SCHEMA, (key) => service.news(key));
  route("speech", SPEECH_SCHEMA, (key, launchId, { message, x, y }) =>
    service.speak(key, launchId, { message, x, y }),
  );
}
