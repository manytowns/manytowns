import type { FastifyInstance, FastifyReply } from "fastify";
import type { ApiConfig } from "../../config.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";
import { npcDraft, renderNpcEditorPage, renderNpcsPage } from "./npcs-page.ts";
import {
  NPC_ADMIN_BASE_PATH,
  NpcInputError,
  NpcKeyConflictError,
  npcDraftFromForm,
  parseNpcForm,
  type NpcAdminService,
  type NpcFormBody,
  type NpcFormDraft,
  type NpcSummary,
} from "./npcs.ts";

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header("Cache-Control", "no-store");
}

function firstQueryValue(value: unknown): string | undefined {
  const entry = Array.isArray(value) ? value[0] : value;
  return typeof entry === "string" ? entry : undefined;
}

function formText(value: unknown): string {
  if (Array.isArray(value)) {
    const last = value[value.length - 1];
    return typeof last === "string" ? last : "";
  }
  return typeof value === "string" ? value : "";
}

interface NpcParams {
  key: string;
}

interface NpcListQuery {
  created?: unknown;
  updated?: unknown;
  deleted?: unknown;
  toggled?: unknown;
  on?: unknown;
}

interface NpcEditQuery {
  saved?: unknown;
}

function notFound(config: ApiConfig, reply: FastifyReply): FastifyReply {
  return noStore(reply)
    .code(404)
    .type("text/html")
    .send(
      managerPageMessage(
        config,
        "Area message not found",
        "There is no such area message.",
        "npc-runtimes",
      ),
    );
}

/** Register only inside the authenticated, origin-checked manager scope. */
export function registerNpcRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  service: NpcAdminService,
): void {
  const sendList = async (reply: FastifyReply, notice?: string): Promise<FastifyReply> =>
    noStore(reply)
      .type("text/html")
      .send(
        managerLayout(config, "Area messages", renderNpcsPage(await service.listNpcs(), notice), {
          current: "npc-runtimes",
        }),
      );

  const sendEditor = (
    reply: FastifyReply,
    npc: NpcSummary | undefined,
    options: { draft?: NpcFormDraft; error?: string; saved?: boolean; code?: number } = {},
  ): FastifyReply =>
    noStore(reply)
      .code(options.code ?? 200)
      .type("text/html")
      .send(
        managerLayout(
          config,
          npc ? `Edit ${npc.displayName}` : "Create an area message",
          renderNpcEditorPage(npc, options),
          { current: "npc-runtimes" },
        ),
      );

  app.get<{ Querystring: NpcListQuery }>(NPC_ADMIN_BASE_PATH, async (request, reply) => {
    const toggled = firstQueryValue(request.query.toggled);
    const notice = firstQueryValue(request.query.created)
      ? "NPC created. Its current script is available without a deploy."
      : firstQueryValue(request.query.updated)
        ? "NPC updated. New dialogue is available on the next runtime request."
        : firstQueryValue(request.query.deleted)
          ? "NPC deleted."
          : toggled
            ? `${toggled} is now ${firstQueryValue(request.query.on) === "1" ? "enabled" : "disabled"}.`
            : undefined;
    return sendList(reply, notice);
  });

  app.get(`${NPC_ADMIN_BASE_PATH}/new`, async (_request, reply) =>
    sendEditor(reply, undefined, { draft: npcDraft() }),
  );

  app.post<{ Body: NpcFormBody }>(NPC_ADMIN_BASE_PATH, async (request, reply) => {
    const body = request.body ?? {};
    const draft = npcDraftFromForm(body);
    let input;
    try {
      input = parseNpcForm(body);
    } catch (error) {
      if (!(error instanceof NpcInputError)) throw error;
      return sendEditor(reply, undefined, { draft, error: error.message, code: 400 });
    }
    try {
      await service.createNpc(input);
    } catch (error) {
      if (!(error instanceof NpcKeyConflictError)) throw error;
      return sendEditor(reply, undefined, { draft, error: error.message, code: 409 });
    }
    return noStore(reply).code(303).redirect(`/manager${NPC_ADMIN_BASE_PATH}?created=1`);
  });

  app.get<{ Params: NpcParams; Querystring: NpcEditQuery }>(
    `${NPC_ADMIN_BASE_PATH}/:key/edit`,
    async (request, reply) => {
      const npc = await service.findNpc(request.params.key);
      if (!npc) return notFound(config, reply);
      return sendEditor(reply, npc, { saved: firstQueryValue(request.query.saved) === "1" });
    },
  );

  app.post<{ Params: NpcParams; Body: NpcFormBody }>(
    `${NPC_ADMIN_BASE_PATH}/:key`,
    async (request, reply) => {
      const npc = await service.findNpc(request.params.key);
      if (!npc) return notFound(config, reply);
      const body = request.body ?? {};
      const draft = npcDraftFromForm(body);
      let input;
      try {
        input = parseNpcForm(body);
      } catch (error) {
        if (!(error instanceof NpcInputError)) throw error;
        return sendEditor(reply, npc, { draft, error: error.message, code: 400 });
      }
      try {
        if (!(await service.updateNpc(npc.key, input))) return notFound(config, reply);
      } catch (error) {
        if (!(error instanceof NpcKeyConflictError)) throw error;
        return sendEditor(reply, npc, { draft, error: error.message, code: 409 });
      }
      return noStore(reply)
        .code(303)
        .redirect(`/manager${NPC_ADMIN_BASE_PATH}/${encodeURIComponent(input.key)}/edit?saved=1`);
    },
  );

  const setEnabled = async (
    reply: FastifyReply,
    key: string,
    enabled: boolean,
  ): Promise<FastifyReply> => {
    if (!(await service.setEnabled(key, enabled))) return notFound(config, reply);
    return noStore(reply)
      .code(303)
      .redirect(
        `/manager${NPC_ADMIN_BASE_PATH}?toggled=${encodeURIComponent(key)}&on=${enabled ? 1 : 0}`,
      );
  };

  app.post<{ Params: NpcParams }>(`${NPC_ADMIN_BASE_PATH}/:key/enable`, async (request, reply) =>
    setEnabled(reply, request.params.key, true),
  );
  app.post<{ Params: NpcParams }>(`${NPC_ADMIN_BASE_PATH}/:key/disable`, async (request, reply) =>
    setEnabled(reply, request.params.key, false),
  );

  app.post<{ Params: NpcParams; Body: { confirm?: unknown } }>(
    `${NPC_ADMIN_BASE_PATH}/:key/delete`,
    async (request, reply) => {
      const npc = await service.findNpc(request.params.key);
      if (!npc) return notFound(config, reply);
      if (formText(request.body?.confirm).trim() !== npc.key) {
        return sendEditor(reply, npc, {
          error: `Type ${npc.key} exactly to confirm permanent deletion.`,
          code: 400,
        });
      }
      if (!(await service.deleteNpc(npc.key))) return notFound(config, reply);
      return noStore(reply).code(303).redirect(`/manager${NPC_ADMIN_BASE_PATH}?deleted=1`);
    },
  );
}
