import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, isNull, schema, type Db } from "@manytowns/db";
import { eq } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import { parseStepsJson, studioStepsFromDocument } from "./npc-scenario-steps.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header("cache-control", "no-store");
}
import { NPC_SCENARIO_ADMIN_BASE_PATH, type NpcScenarioAdminService } from "./npc-scenarios.ts";
import {
  renderNpcScenarioEditorPage,
  renderNpcScenariosPage,
  scenarioPath,
  type NpcScenarioEditorDraft,
} from "./npc-scenarios-page.ts";

interface ManagerActor {
  id: string;
  isGm: boolean;
}

interface ScenarioParams {
  key: string;
}

interface ScenarioForm {
  name?: string | string[];
  roomPath?: string | string[];
  loop?: string | string[];
  stepsJson?: string | string[];
  confirm?: string | string[];
}

function formValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function registerNpcScenarioRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  service: NpcScenarioAdminService,
  managerActor: (request: FastifyRequest) => ManagerActor,
): void {
  const listActiveRooms = async () =>
    db
      .select({ id: schema.rooms.id, path: schema.rooms.path })
      .from(schema.rooms)
      .where(and(isNull(schema.rooms.retiredAt)))
      .orderBy(asc(schema.rooms.path));

  const gmOnly = (request: FastifyRequest, reply: FastifyReply): ManagerActor | null => {
    const actor = managerActor(request);
    if (actor.isGm) return actor;
    void noStore(reply)
      .code(403)
      .type("text/html")
      .send(
        managerPageMessage(
          config,
          "GM only",
          "Only GMs can author scenarios. Nothing changed.",
          "npc-runtimes",
        ),
      );
    return null;
  };

  const sendList = async (reply: FastifyReply, notice?: string) =>
    noStore(reply)
      .type("text/html")
      .send(
        managerLayout(
          config,
          "Scenarios",
          renderNpcScenariosPage(await service.listScenarios(), notice),
          {
            current: "npc-runtimes",
          },
        ),
      );

  const sendEditor = async (
    reply: FastifyReply,
    draft: NpcScenarioEditorDraft,
    statusCode = 200,
    error?: string,
  ) =>
    noStore(reply)
      .code(statusCode)
      .type("text/html")
      .send(
        managerLayout(
          config,
          draft.key === null ? "Author a scenario" : `Edit ${draft.name}`,
          renderNpcScenarioEditorPage({
            rooms: await listActiveRooms(),
            draft,
            ...(error ? { error } : {}),
          }),
          { current: "npc-runtimes" },
        ),
      );

  const draftFromForm = (key: string | null, body: ScenarioForm): NpcScenarioEditorDraft => ({
    key,
    name: formValue(body.name)?.trim() ?? "",
    roomPath: formValue(body.roomPath)?.trim() ?? "",
    loop: formValue(body.loop) === "1",
    stepsJson: formValue(body.stepsJson) ?? "[]",
  });

  app.get<{ Querystring: { saved?: string; offered?: string; withdrawn?: string } }>(
    NPC_SCENARIO_ADMIN_BASE_PATH,
    async (request, reply) => {
      if (!gmOnly(request, reply)) return reply;
      const notice = request.query.saved
        ? "Scenario saved. Anyone performing it starts again with the new steps within a few seconds."
        : request.query.offered
          ? "Offered. The scenario now appears in cast bindings for its room."
          : request.query.withdrawn
            ? "Withdrawn. Characters bound to it will fail to launch until it is offered again or rebound."
            : undefined;
      return sendList(reply, notice);
    },
  );

  app.get(`${NPC_SCENARIO_ADMIN_BASE_PATH}/new`, async (request, reply) => {
    if (!gmOnly(request, reply)) return reply;
    return sendEditor(reply, { key: null, name: "", roomPath: "", loop: true, stepsJson: "[]" });
  });

  app.get<{ Params: ScenarioParams }>(
    `${NPC_SCENARIO_ADMIN_BASE_PATH}/:key/edit`,
    async (request, reply) => {
      if (!gmOnly(request, reply)) return reply;
      const scenario = await service.findScenario(request.params.key);
      if (!scenario) {
        return noStore(reply)
          .code(404)
          .type("text/html")
          .send(
            managerPageMessage(
              config,
              "Scenario not found",
              "No scenario has that key.",
              "npc-runtimes",
            ),
          );
      }
      const steps = studioStepsFromDocument(scenario.document);
      if (!steps.ok) {
        return noStore(reply)
          .code(409)
          .type("text/html")
          .send(
            managerPageMessage(
              config,
              "Scenario cannot be edited here",
              `Step ${steps.position} (${JSON.stringify(steps.type)}) is outside the ` +
                "studio's vocabulary, so opening it for editing would silently rewrite its " +
                "meaning on save. It can still be offered, withdrawn, or deleted.",
              "npc-runtimes",
            ),
          );
      }
      return sendEditor(reply, {
        key: scenario.key,
        name: scenario.name,
        roomPath: scenario.roomPath,
        loop: Boolean(scenario.document.loop),
        stepsJson: JSON.stringify(steps.steps),
      });
    },
  );

  const handleSave = async (
    request: FastifyRequest,
    reply: FastifyReply,
    key: string | null,
  ): Promise<FastifyReply> => {
    const actor = gmOnly(request, reply);
    if (!actor) return reply;
    const body = (request.body ?? {}) as ScenarioForm;
    const draft = draftFromForm(key, body);
    const steps = parseStepsJson(draft.stepsJson);
    if (steps === null) {
      return sendEditor(reply, draft, 400, "The step list could not be read. Re-add the steps.");
    }
    const input = {
      name: draft.name,
      roomPath: draft.roomPath,
      loop: draft.loop,
      steps,
      actorPlayerId: actor.id,
    };
    const result =
      key === null ? await service.createScenario(input) : await service.updateScenario(key, input);
    if (result.kind === "saved") {
      return noStore(reply).code(303).redirect(`/manager${NPC_SCENARIO_ADMIN_BASE_PATH}?saved=1`);
    }
    if (result.kind === "invalid") return sendEditor(reply, draft, 400, result.error);
    if (result.kind === "duplicate-key") {
      return sendEditor(
        reply,
        draft,
        409,
        "Another scenario already answers to that name's key. Rename it.",
      );
    }
    return noStore(reply)
      .code(404)
      .type("text/html")
      .send(
        managerPageMessage(
          config,
          "Scenario not found",
          "No scenario has that key.",
          "npc-runtimes",
        ),
      );
  };

  app.post<{ Body: ScenarioForm }>(NPC_SCENARIO_ADMIN_BASE_PATH, (request, reply) =>
    handleSave(request, reply, null),
  );
  app.post<{ Params: ScenarioParams; Body: ScenarioForm }>(
    `${NPC_SCENARIO_ADMIN_BASE_PATH}/:key`,
    (request, reply) => handleSave(request, reply, request.params.key),
  );

  for (const [suffix, enabled, query] of [
    ["/enable", true, "offered"],
    ["/disable", false, "withdrawn"],
  ] as const) {
    app.post<{ Params: ScenarioParams }>(
      `${NPC_SCENARIO_ADMIN_BASE_PATH}/:key${suffix}`,
      async (request, reply) => {
        if (!gmOnly(request, reply)) return reply;
        if (!(await service.setScenarioEnabled(request.params.key, enabled))) {
          return noStore(reply)
            .code(404)
            .type("text/html")
            .send(
              managerPageMessage(
                config,
                "Scenario not found",
                "No scenario has that key.",
                "npc-runtimes",
              ),
            );
        }
        return noStore(reply)
          .code(303)
          .redirect(`/manager${NPC_SCENARIO_ADMIN_BASE_PATH}?${query}=1`);
      },
    );
  }

  app.post<{ Params: ScenarioParams; Body: ScenarioForm }>(
    `${NPC_SCENARIO_ADMIN_BASE_PATH}/:key/delete`,
    async (request, reply) => {
      if (!gmOnly(request, reply)) return reply;
      if (formValue(request.body?.confirm)?.trim() !== request.params.key) {
        return noStore(reply)
          .code(400)
          .type("text/html")
          .send(
            managerPageMessage(
              config,
              "Confirmation required",
              "Type the scenario's key exactly to delete it. Nothing changed.",
              "npc-runtimes",
              { href: `/manager${NPC_SCENARIO_ADMIN_BASE_PATH}`, label: "Back to Scenarios" },
            ),
          );
      }
      const result = await service.deleteScenario(request.params.key);
      if (result === "deleted") {
        return noStore(reply).code(303).redirect(`/manager${NPC_SCENARIO_ADMIN_BASE_PATH}`);
      }
      if (result === "not-found") {
        return noStore(reply)
          .code(404)
          .type("text/html")
          .send(
            managerPageMessage(
              config,
              "Scenario not found",
              "No scenario has that key.",
              "npc-runtimes",
            ),
          );
      }
      return noStore(reply)
        .code(409)
        .type("text/html")
        .send(
          managerPageMessage(
            config,
            "Scenario is in use",
            `${result.count} cast member${result.count === 1 ? " is" : "s are"} bound to this scenario. ` +
              "Rebind or retire them first; withdrawing the scenario stops new launches without deleting it.",
            "npc-runtimes",
            // The list, not the editor: a scenario outside the studio's
            // vocabulary cannot be opened at all, and those are exactly the
            // ones a staffer reaches for delete on.
            { href: `/manager${NPC_SCENARIO_ADMIN_BASE_PATH}`, label: "Back to Scenarios" },
          ),
        );
    },
  );
}
