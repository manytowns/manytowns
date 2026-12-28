import type { FastifyInstance, FastifyRequest } from "fastify";
import { placePaths, type MapNpc, type MapNpcs } from "@manytowns/wa-maps/src/plan/npcs.ts";
import { loadMapPlan, type MapPlansService } from "./map-plans.ts";
import { NPC_BUILDER_BASE_PATH } from "./npc-builder-page.ts";
import {
  NPC_RUNTIME_ADMIN_BASE_PATH,
  normalizeNpcRuntimeRoomPath,
  type NpcRuntimeAdminService,
} from "./npc-runtimes.ts";
import { studioStepsFromDocument } from "./npc-scenario-steps.ts";
import type { NpcScenarioAdminService } from "./npc-scenarios.ts";

/** Who lives on a map, for the map page to show where they stand. */
export function registerMapNpcsRoutes(
  app: FastifyInstance,
  maps: MapPlansService,
  runtimes: NpcRuntimeAdminService,
  scenarios: NpcScenarioAdminService,
  managerActor: (request: FastifyRequest) => { isGm: boolean },
): void {
  app.get<{ Params: { id: string } }>("/maps/:id/npcs.json", async (request, reply) => {
    const map = await loadMapPlan(maps, request.params.id);
    if (!map) return reply.code(404).send({ error: "This map no longer exists." });
    const { isGm } = managerActor(request);
    // By what is in the game: nobody can live in a room that is only drawn.
    const places = map.builtPlan ? placePaths(map.slug, map.builtPlan) : {};
    const placeAt = new Map(Object.entries(places).map(([place, path]) => [path, place]));
    const npcs: MapNpc[] = [];
    for (const runtime of await runtimes.listRuntimes()) {
      const place = placeAt.get(normalizeNpcRuntimeRoomPath(runtime.roomPath) ?? "");
      if (place === undefined) continue;
      const routine = await scenarios.findScenario(runtime.scenarioKey);
      const read = routine && studioStepsFromDocument(routine.document);
      const steps = read?.ok ? read.steps : [];
      const key = encodeURIComponent(runtime.key);
      npcs.push({
        key: runtime.key,
        name: runtime.displayName,
        place,
        onDuty: runtime.enabled,
        spots: steps.flatMap((step) => (step.type === "walk" ? [{ x: step.x, y: step.y }] : [])),
        watches: steps.flatMap((step) =>
          step.type === "wait-for-passerby" ? [{ x: step.x, y: step.y, w: step.w, h: step.h }] : [],
        ),
        page: `/manager${NPC_RUNTIME_ADMIN_BASE_PATH}/${key}`,
        ...(isGm && read?.ok ? { change: `/manager${NPC_BUILDER_BASE_PATH}/${key}` } : {}),
      });
    }
    const answer: MapNpcs = {
      npcs,
      places,
      ...(isGm ? { add: `/manager${NPC_BUILDER_BASE_PATH}` } : {}),
    };
    return reply.header("cache-control", "no-store").send(answer);
  });
}
