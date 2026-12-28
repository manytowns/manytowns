import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { asc, isNull, schema, type Db } from "@manytowns/db";
import type { StudioStepInput } from "../../../../spatial-bot/src/scenario-studio.ts";
import type { ApiConfig } from "../../config.ts";
import { loadRoomGround } from "./npc-builder-data.ts";
import {
  NPC_BUILDER_BASE_PATH,
  NPC_BUILDER_ROOM_GROUPS,
  renderNpcBuilderPage,
  type NpcBuilderDraft,
  type NpcBuilderPageOptions,
  type NpcBuilderRoom,
} from "./npc-builder-page.ts";
import type { NpcRuntimeAdminService, NpcRuntimeCreateResult } from "./npc-runtimes.ts";
import { NPC_RUNTIME_ADMIN_BASE_PATH, normalizeNpcRuntimeRoomPath } from "./npc-runtimes.ts";
import { npcScheduleFormValues, parseNpcScheduleForm } from "./npc-schedule-form.ts";
import { parseStepsJson, studioStepsFromDocument } from "./npc-scenario-steps.ts";
import type { NpcScenarioAdminService } from "./npc-scenarios.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";

interface BuilderForm {
  name?: string;
  roomPath?: string;
  stepsJson?: string;
  when?: string;
  startTime?: string;
  endTime?: string;
  duty?: string;
}

const NOT_CREATED: Record<Exclude<NpcRuntimeCreateResult["kind"], "created">, string> = {
  "gm-required": "Only GMs can add NPCs. Nothing was saved.",
  "invalid-display-name": "That name can't be used. It needs at least one letter or number.",
  "duplicate-key": "Somebody already has that name. Pick another.",
  "duplicate-display-name": "Somebody already has that name. Pick another.",
  "identity-conflict": "Another account already uses that name. Pick another.",
  "identity-unavailable": "The sign-in service can't be reached, so nobody new can be added now.",
  "create-failed": "Something went wrong and nothing was saved. Try again.",
  "rollback-unconfirmed":
    "Something went wrong halfway. Ask an administrator to check the sign-in accounts before trying again.",
};

/** Steps that would run round and round with nothing to slow them down. */
function neverPauses(steps: readonly StudioStepInput[]): boolean {
  const spots = new Set(
    steps.flatMap((step) => (step.type === "walk" ? [`${step.x},${step.y}`] : [])),
  );
  return spots.size < 2 && steps.every(({ type }) => type === "walk" || type === "say");
}

export function registerNpcBuilderRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  runtimes: NpcRuntimeAdminService,
  scenarios: NpcScenarioAdminService,
  managerActor: (request: FastifyRequest) => { id: string; isGm: boolean },
): void {
  const send = (reply: FastifyReply, status: number, html: string): FastifyReply =>
    reply.header("cache-control", "no-store").code(status).type("text/html").send(html);
  const sendPage = (
    reply: FastifyReply,
    options: NpcBuilderPageOptions,
    status = 200,
  ): FastifyReply =>
    send(
      reply,
      status,
      managerLayout(
        config,
        options.npc ? `What ${options.draft.name} does` : "Add an NPC",
        renderNpcBuilderPage(options),
        { current: "npc-runtimes", showTitle: false },
      ),
    );
  const refuse = (reply: FastifyReply, status: number, title: string, text: string, key?: string) =>
    send(
      reply,
      status,
      managerPageMessage(config, title, text, "npc-runtimes", {
        href: `/manager${NPC_RUNTIME_ADMIN_BASE_PATH}${key ? `/${encodeURIComponent(key)}` : ""}`,
        label: key ? "Back to them" : "Back to NPCs",
      }),
    );
  const notGm = (reply: FastifyReply) =>
    refuse(reply, 403, "GMs only", "Only GMs can add NPCs or change what they do.");

  /** Towns first, led by the one newcomers arrive in; demo and staff rooms last. */
  const listRooms = async (): Promise<NpcBuilderRoom[]> => {
    const rows = await db
      .select({
        id: schema.rooms.id,
        path: schema.rooms.path,
        name: schema.rooms.name,
        visibility: schema.rooms.visibility,
      })
      .from(schema.rooms)
      .where(isNull(schema.rooms.retiredAt))
      .orderBy(asc(schema.rooms.name), asc(schema.rooms.path));
    // A map drawn on the Maps page is staff-only until it opens: not a test room.
    const groupOf = (path: string, visibility: string): NpcBuilderRoom["group"] =>
      path.startsWith("maps/demo/") || (visibility === "staff" && !path.startsWith("built/"))
        ? "Test and demo rooms"
        : /^maps\/[^/]+$/u.test(path)
          ? "Towns"
          : "Other rooms";
    const rank = ({ group, path }: NpcBuilderRoom): number =>
      config.startRoomUrl.endsWith(`/${path}`) ? -1 : NPC_BUILDER_ROOM_GROUPS.indexOf(group);
    return rows
      .map(({ id, path, name, visibility }) => ({
        id,
        path,
        name,
        group: groupOf(path, visibility),
      }))
      .sort((left, right) => rank(left) - rank(right));
  };

  const createUnavailable = runtimes.identityCreationAvailable
    ? {}
    : { unavailable: NOT_CREATED["identity-unavailable"] };

  /** The NPC, its routine and who else shares it, or the page that says why not. */
  const loadNpc = async (reply: FastifyReply, key: string) => {
    const everyone = await runtimes.listRuntimes();
    const runtime = everyone.find((entry) => entry.key === key);
    if (!runtime) {
      return { refusal: refuse(reply, 404, "NPC not found", "There is no NPC by that name.") };
    }
    const scenario = await scenarios.findScenario(runtime.scenarioKey);
    const steps = scenario ? studioStepsFromDocument(scenario.document) : null;
    if (!scenario || !steps?.ok) {
      return {
        refusal: refuse(
          reply,
          409,
          "This one can't be changed here",
          `The routine ${runtime.displayName} follows is missing or has steps this page can't show.`,
          key,
        ),
      };
    }
    const sharedWith = everyone.filter(
      (entry) => entry.scenarioKey === scenario.key && entry.key !== key,
    ).length;
    return { runtime, scenario, steps: steps.steps, sharedWith };
  };

  app.get<{ Querystring: { room?: string } }>(
    `${NPC_BUILDER_BASE_PATH}/ground.json`,
    async (request, reply) => {
      const room = (await listRooms()).find(({ id }) => id === request.query.room);
      if (!room) return reply.code(404).send({ error: "unknown_room" });
      const ground = await loadRoomGround(config, room.path);
      return reply
        .header("cache-control", "no-store")
        .send(ground ? { available: true, ...ground } : { available: false });
    },
  );

  app.get<{ Querystring: { room?: string; at?: string } }>(
    NPC_BUILDER_BASE_PATH,
    async (request, reply) => {
      if (!managerActor(request).isGm) return notGm(reply);
      const rooms = await listRooms();
      const spot = /^(\d{1,4}),(\d{1,4})$/u.exec(request.query.at ?? "");
      const asked = normalizeNpcRuntimeRoomPath(request.query.room ?? "");
      const found = rooms.find(({ path }) => path === asked);
      const room = found ?? rooms[0];
      return sendPage(reply, {
        rooms,
        draft: {
          name: "",
          roomPath: room?.path ?? "",
          steps: [],
          when: "always",
          startTime: "",
          endTime: "",
        },
        ...(found && spot ? { at: { x: Number(spot[1]), y: Number(spot[2]) } } : {}),
        ...createUnavailable,
      });
    },
  );

  app.get<{ Params: { key: string } }>(`${NPC_BUILDER_BASE_PATH}/:key`, async (request, reply) => {
    if (!managerActor(request).isGm) return notGm(reply);
    const npc = await loadNpc(reply, request.params.key);
    if (npc.refusal) return npc.refusal;
    const schedule = npcScheduleFormValues(npc.runtime.scheduleWindow, "");
    return sendPage(reply, {
      rooms: await listRooms(),
      draft: {
        name: npc.runtime.displayName,
        roomPath: normalizeNpcRuntimeRoomPath(npc.scenario.roomPath) ?? npc.scenario.roomPath,
        steps: npc.steps,
        when:
          schedule.scheduleKind === "daily"
            ? "daily"
            : schedule.scheduleKind === "absolute"
              ? "dates"
              : "always",
        startTime: schedule.startTime,
        endTime: schedule.endTime,
      },
      npc: { key: npc.runtime.key, onDuty: npc.runtime.enabled, sharedWith: npc.sharedWith },
    });
  });

  const readForm = (body: BuilderForm) => {
    const steps = parseStepsJson(body.stepsJson ?? "[]");
    const draft: NpcBuilderDraft = {
      name: body.name?.trim() ?? "",
      roomPath: body.roomPath ?? "",
      steps: steps ?? [],
      when: body.when === "daily" || body.when === "dates" ? body.when : "always",
      startTime: body.startTime ?? "",
      endTime: body.endTime ?? "",
    };
    const daily = draft.when === "daily";
    const schedule = parseNpcScheduleForm(daily, {
      scheduleKind: daily ? "daily" : "",
      startsAt: "",
      endsAt: "",
      startTime: daily ? draft.startTime : "",
      endTime: daily ? draft.endTime : "",
    });
    const error =
      steps === null
        ? "The steps didn't come through. Add them again."
        : neverPauses(draft.steps)
          ? "They would never stop to breathe. Let them stay a while at their spot, or add a wait."
          : schedule.ok
            ? undefined
            : schedule.error;
    return { draft, schedule: schedule.ok ? schedule.scheduleWindow : null, error };
  };

  app.post<{ Body: BuilderForm }>(NPC_BUILDER_BASE_PATH, async (request, reply) => {
    const actor = managerActor(request);
    if (!actor.isGm) return notGm(reply);
    const { draft, schedule, error } = readForm(request.body ?? {});
    const again = async (status: number, message: string) =>
      sendPage(
        reply,
        { rooms: await listRooms(), draft, error: message, ...createUnavailable },
        status,
      );
    if (error) return again(400, error);
    if (!(await listRooms()).some(({ path }) => path === draft.roomPath)) {
      return again(400, "Pick where they live.");
    }
    const routine = await scenarios.createScenario({
      name: draft.name,
      roomPath: draft.roomPath,
      loop: true,
      steps: draft.steps,
      actorPlayerId: actor.id,
      forOneNpc: true,
    });
    if (routine.kind !== "saved") {
      return again(400, routine.kind === "invalid" ? routine.error : NOT_CREATED["create-failed"]);
    }
    const created = await runtimes.createNpc(
      {
        displayName: draft.name,
        roomPath: `/~/${draft.roomPath}`,
        scenarioKey: routine.key,
        scheduleWindow: schedule,
        requireAudience: true,
        speechGapSeconds: null,
        startOffsetSeconds: null,
      },
      actor.id,
    );
    if (created.kind !== "created") {
      await scenarios.deleteScenario(routine.key);
      return again(409, NOT_CREATED[created.kind]);
    }
    const inTown = request.body?.duty === "town" && (await runtimes.setEnabled(created.key, true));
    return reply
      .code(303)
      .redirect(
        `/manager${NPC_RUNTIME_ADMIN_BASE_PATH}/${encodeURIComponent(created.key)}?created=${inTown ? "town" : "1"}`,
      );
  });

  app.post<{ Params: { key: string }; Body: BuilderForm }>(
    `${NPC_BUILDER_BASE_PATH}/:key`,
    async (request, reply) => {
      const actor = managerActor(request);
      if (!actor.isGm) return notGm(reply);
      const npc = await loadNpc(reply, request.params.key);
      if (npc.refusal) return npc.refusal;
      const { key, displayName, enabled, scheduleWindow } = npc.runtime;
      const form = readForm(request.body ?? {});
      const draft = { ...form.draft, name: displayName };
      const again = async (status: number, message: string) =>
        sendPage(
          reply,
          {
            rooms: await listRooms(),
            draft,
            error: message,
            npc: { key, onDuty: enabled, sharedWith: npc.sharedWith },
          },
          status,
        );
      if (form.error) return again(400, form.error);
      const saved = await scenarios.updateScenario(npc.scenario.key, {
        name: npc.scenario.name,
        roomPath: npc.scenario.roomPath,
        loop: true,
        steps: draft.steps,
        actorPlayerId: actor.id,
      });
      if (saved.kind !== "saved") {
        return again(400, saved.kind === "invalid" ? saved.error : "Nothing was saved. Try again.");
      }
      if (
        draft.when !== "dates" &&
        JSON.stringify(npcScheduleFormValues(form.schedule, "")) !==
          JSON.stringify(npcScheduleFormValues(scheduleWindow, ""))
      ) {
        await runtimes.setScheduleWindow(key, form.schedule);
      }
      if (!enabled && request.body?.duty === "town") await runtimes.setEnabled(key, true);
      return reply
        .code(303)
        .redirect(
          `/manager${NPC_RUNTIME_ADMIN_BASE_PATH}/${encodeURIComponent(key)}?routineSaved=1`,
        );
    },
  );
}
