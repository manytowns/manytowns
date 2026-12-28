import type { FastifyInstance, FastifyReply } from "fastify";
import type { Db } from "@manytowns/db";
import { loadPlayedCharacter } from "../../character-selection.ts";
import type { ApiConfig } from "../../config.ts";
import {
  addDoorPerson,
  note,
  recentDoorLog,
  removeDoorPerson,
  type Door,
  type DoorRole,
  type DoorRules,
} from "../../doors.ts";
import {
  characterLabel,
  renderDoorEditorPage,
  renderDoorsPage,
  type DoorEditorOptions,
} from "./doors-page.ts";
import {
  createDoorAdminService,
  DOOR_ADMIN_BASE_PATH,
  doorDraft,
  doorDraftFromForm,
  DoorInputError,
  type DoorFormBody,
} from "./doors.ts";
import { managerActor } from "./npc-runtimes-routes.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const ROLES: readonly DoorRole[] = ["owner", "key", "guest"];
const NOTICES: Record<string, string> = {
  created: "Door made. Give out keys below.",
  saved: "Door saved.",
  locked: "Locked.",
  added: "Added.",
  removed: "Removed. They keep their place if they are already inside.",
  deleted: "Door deleted.",
};

interface DoorParams {
  id: string;
}
interface NoticeQuery {
  done?: unknown;
}
interface PersonBody {
  character?: unknown;
  role?: unknown;
}

const noticeFor = (query: NoticeQuery): string | undefined =>
  typeof query.done === "string" && Object.hasOwn(NOTICES, query.done)
    ? NOTICES[query.done]
    : undefined;

/** Register only inside the authenticated, origin-checked manager scope. */
export function registerDoorAdminRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  game: DoorRules,
): void {
  const service = createDoorAdminService(db, config.startRoomUrl, game);

  const send = (reply: FastifyReply, title: string, body: string, code = 200): FastifyReply =>
    reply
      .header("Cache-Control", "no-store")
      .code(code)
      .type("text/html")
      .send(managerLayout(config, title, body, { current: "doors" }));

  const go = (reply: FastifyReply, path: string): FastifyReply =>
    reply
      .header("Cache-Control", "no-store")
      .code(303)
      .redirect(`/manager${DOOR_ADMIN_BASE_PATH}${path}`);

  async function sendEditor(
    reply: FastifyReply,
    door: Door | undefined,
    {
      asked,
      ...options
    }: Partial<Pick<DoorEditorOptions, "draft" | "notice" | "error">> & {
      /** What was picked for the game's part and couldn't be saved. */
      asked?: Record<string, unknown>;
    } = {},
  ): Promise<FastifyReply> {
    const [rooms, groups, people, characters, log, secret, opens, fittings] = await Promise.all([
      service.rooms(),
      service.openerGroups(),
      door ? service.people(door.id) : [],
      door ? service.characters() : [],
      door ? recentDoorLog(db, door.id) : [],
      door ? service.secret(door.id) : undefined,
      door ? service.opens([door]) : undefined,
      door ? service.fittings(door.id, asked) : "",
    ]);
    const draft = options.draft ?? (door ? doorDraft(door, secret) : doorDraftFromForm({}));
    return send(
      reply,
      door?.name ?? "New door",
      renderDoorEditorPage({
        ...options,
        door,
        draft,
        rooms,
        groups,
        people,
        characters,
        log,
        opens: (door && opens?.get(door.id)) ?? [],
        fittings,
      }),
      options.error ? 400 : 200,
    );
  }

  /** The door in the address, or null once the 404 has been sent. */
  async function found(id: string, reply: FastifyReply): Promise<Door | null> {
    const door = UUID.test(id) ? await service.find(id) : undefined;
    if (door) return door;
    await reply
      .code(404)
      .type("text/html")
      .send(managerPageMessage(config, "Door not found", "There is no such door.", "doors"));
    return null;
  }

  app.get<{ Querystring: NoticeQuery }>(DOOR_ADMIN_BASE_PATH, async (request, reply) => {
    const [doors, hidden, rooms, keyless] = await Promise.all([
      service.list(),
      service.hidden(),
      service.rooms(),
      service.keyless(),
    ]);
    return send(
      reply,
      "Doors",
      renderDoorsPage(doors, hidden, rooms, await service.opens(doors), {
        keyless: new Set(keyless.map(({ id }) => id)),
        notice: noticeFor(request.query),
      }),
    );
  });

  app.get(`${DOOR_ADMIN_BASE_PATH}/new`, async (_request, reply) => sendEditor(reply, undefined));

  app.post<{ Body: DoorFormBody }>(DOOR_ADMIN_BASE_PATH, async (request, reply) => {
    const draft = doorDraftFromForm(request.body ?? {});
    try {
      const id = await service.create(draft);
      request.log.info({ actorPlayerId: managerActor(request).id, door: id }, "door created");
      return go(reply, `/${id}?done=created`);
    } catch (error) {
      if (!(error instanceof DoorInputError)) throw error;
      return sendEditor(reply, undefined, { draft, error: error.message });
    }
  });

  app.get<{ Params: DoorParams; Querystring: NoticeQuery }>(
    `${DOOR_ADMIN_BASE_PATH}/:id`,
    async (request, reply) => {
      const door = await found(request.params.id, reply);
      return door ? sendEditor(reply, door, { notice: noticeFor(request.query) }) : reply;
    },
  );

  app.post<{ Params: DoorParams; Body: DoorFormBody }>(
    `${DOOR_ADMIN_BASE_PATH}/:id`,
    async (request, reply) => {
      const door = await found(request.params.id, reply);
      if (!door) return reply;
      if (door.mapPlanId) {
        await service.setUnlocked(door.id, request.body?.unlocked === "true");
        return go(reply, `/${door.id}?done=saved`);
      }
      const draft = doorDraftFromForm(request.body ?? {});
      try {
        await service.update(door.id, draft);
      } catch (error) {
        if (!(error instanceof DoorInputError)) throw error;
        return sendEditor(reply, door, { draft, error: error.message });
      }
      request.log.info({ actorPlayerId: managerActor(request).id, door: door.id }, "door changed");
      return go(reply, `/${door.id}?done=saved`);
    },
  );

  app.post<{ Params: DoorParams; Body: Record<string, unknown> | null }>(
    `${DOOR_ADMIN_BASE_PATH}/:id/fittings`,
    async (request, reply) => {
      const door = await found(request.params.id, reply);
      if (!door) return reply;
      const asked = request.body ?? {};
      try {
        await service.fit(door.id, asked);
      } catch (error) {
        if (!(error instanceof DoorInputError)) throw error;
        return sendEditor(reply, door, { asked, error: error.message });
      }
      const actorPlayerId = managerActor(request).id;
      request.log.info({ actorPlayerId, door: door.id, fittings: asked }, "door fitted");
      return go(reply, `/${door.id}?done=saved#fittings`);
    },
  );

  app.post<{ Params: DoorParams }>(`${DOOR_ADMIN_BASE_PATH}/:id/lock`, async (request, reply) => {
    const door = await found(request.params.id, reply);
    if (!door) return reply;
    const actor = managerActor(request).id;
    await service.lock(door.id);
    const played = await loadPlayedCharacter(db, actor);
    if (played) await note(db, door.id, played.id, "relocked");
    request.log.info({ actorPlayerId: actor, door: door.id }, "picked door locked");
    return go(reply, `/${door.id}?done=locked#fittings`);
  });

  app.post<{ Params: DoorParams }>(`${DOOR_ADMIN_BASE_PATH}/:id/delete`, async (request, reply) => {
    const door = await found(request.params.id, reply);
    if (!door) return reply;
    if (door.mapPlanId) {
      return sendEditor(reply, door, { error: "Take this door off on its map." });
    }
    await service.remove(door);
    request.log.info({ actorPlayerId: managerActor(request).id, door: door.id }, "door deleted");
    return go(reply, "?done=deleted");
  });

  app.post<{ Params: DoorParams; Body: PersonBody }>(
    `${DOOR_ADMIN_BASE_PATH}/:id/people`,
    async (request, reply) => {
      const door = await found(request.params.id, reply);
      if (!door) return reply;
      const typed = String(request.body?.character ?? "")
        .trim()
        .toLowerCase();
      const role = ROLES.find((one) => one === request.body?.role);
      const matches = (await service.characters()).filter(
        (character) =>
          characterLabel(character).toLowerCase() === typed ||
          character.name.toLowerCase() === typed,
      );
      if (!role || matches.length !== 1) {
        return sendEditor(reply, door, {
          error:
            matches.length > 1
              ? "More than one character has that name. Pick the one you mean from the list."
              : "Pick a character from the list.",
        });
      }
      await addDoorPerson(db, managerActor(request).id, door.id, matches[0]!.id, role);
      return go(reply, `/${door.id}?done=added#people`);
    },
  );

  app.post<{ Params: DoorParams; Body: PersonBody }>(
    `${DOOR_ADMIN_BASE_PATH}/:id/people/remove`,
    async (request, reply) => {
      const door = await found(request.params.id, reply);
      if (!door) return reply;
      const character = String(request.body?.character ?? "");
      const role = ROLES.find((one) => one === request.body?.role);
      if (!role || !UUID.test(character)) {
        return sendEditor(reply, door, { error: "Pick somebody to remove." });
      }
      await removeDoorPerson(db, door.id, character, role);
      return go(reply, `/${door.id}?done=removed#people`);
    },
  );
}
