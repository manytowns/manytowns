import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiConfig } from "../../config.ts";
import { managerLayout } from "./pages.ts";
import {
  buildingMaterialCatalog,
  buildingMaterialFamilyIdSet,
  normalizeMaterialBulkForm,
  normalizeMaterialToggleForm,
  resolveMaterialFamilies,
  type BuildingMaterialFamily,
  type MaterialBulkForm,
  type MaterialToggleForm,
  type MaterialsAdminService,
} from "./materials.ts";
import { renderMaterialFamilyRow, renderMaterialsPage } from "./materials-page.ts";

/** Row-swap contract: matches the Accept header the shell script sends. */
const ROW_FRAGMENT_CONTENT_TYPE = "text/vnd.mt.row-fragment+html";

function wantsRowFragment(request: FastifyRequest): boolean {
  const accept = request.headers.accept;
  return typeof accept === "string" && accept.includes(ROW_FRAGMENT_CONTENT_TYPE);
}

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header("Cache-Control", "no-store");
}

interface MaterialsListQuery {
  world?: string;
  saved?: string;
  bulkUpdated?: string;
  bulkState?: string;
}

function positiveInt(value: string | undefined): number | undefined {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

/** Register inside the manager's authenticated, origin-checked scope. */
export function registerMaterialsRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  service: MaterialsAdminService,
  catalog: readonly BuildingMaterialFamily[] = buildingMaterialCatalog(),
): void {
  const validFamilyIds = buildingMaterialFamilyIdSet();

  const sendMaterialsPage = async (
    reply: FastifyReply,
    worldId: string | undefined,
    options: { error?: string; query?: MaterialsListQuery } = {},
  ): Promise<FastifyReply> => {
    const worlds = await service.loadWorlds();
    // An unknown/absent world falls back to the first registered world (the
    // registry orders by slug) rather than erroring on a stale bookmark.
    const selected = worlds.find((world) => world.id === worldId) ?? worlds[0];
    const families = selected
      ? resolveMaterialFamilies(catalog, await service.loadToggles(selected.id))
      : [];
    const query = options.query ?? {};
    const bulkUpdated = positiveInt(query.bulkUpdated);
    const bulkState =
      query.bulkState === "enabled" || query.bulkState === "disabled" ? query.bulkState : undefined;
    return noStore(reply)
      .type("text/html")
      .send(
        managerLayout(
          config,
          "Materials",
          renderMaterialsPage(worlds, selected?.id ?? "", families, {
            ...(options.error ? { error: options.error } : {}),
            notice: {
              saved: query.saved === "1",
              ...(bulkUpdated !== undefined && bulkState ? { bulkUpdated, bulkState } : {}),
            },
          }),
          { current: "materials" },
        ),
      );
  };

  app.get<{ Querystring: MaterialsListQuery }>("/materials", async (request, reply) =>
    sendMaterialsPage(reply, request.query.world, { query: request.query }),
  );

  // Toggle ONE family for one world. Supports the row-swap fragment contract:
  // with the Accept header the response is the single replacement <tr>; without
  // it (or without JS) the PRG redirect reloads the filtered page.
  app.post<{ Body: MaterialToggleForm; Querystring: { world?: string } }>(
    "/materials/toggle",
    async (request, reply) => {
      const form = normalizeMaterialToggleForm(request.body ?? {});
      if (!form.worldId || !form.familyId) {
        return sendMaterialsPage(noStore(reply).code(400), form.worldId || request.query.world, {
          error: "World and family are required.",
        });
      }
      if (!validFamilyIds.has(form.familyId)) {
        return sendMaterialsPage(noStore(reply).code(400), form.worldId, {
          error: "That family is not in the building-material catalog.",
        });
      }
      const worlds = await service.loadWorlds();
      if (!worlds.some((world) => world.id === form.worldId)) {
        return sendMaterialsPage(noStore(reply).code(400), request.query.world, {
          error: "That world no longer exists.",
        });
      }
      await service.setFamilies(form.worldId, [form.familyId], form.enabled);
      if (wantsRowFragment(request)) {
        const families = resolveMaterialFamilies(catalog, await service.loadToggles(form.worldId));
        const fresh = families.find((family) => family.id === form.familyId);
        if (fresh) {
          return noStore(reply)
            .code(200)
            .type(ROW_FRAGMENT_CONTENT_TYPE)
            .send(renderMaterialFamilyRow(fresh, form.worldId));
        }
      }
      return noStore(reply).redirect(
        `/manager/materials?world=${encodeURIComponent(form.worldId)}&saved=1`,
      );
    },
  );

  // Bulk enable/disable-selected. The repeated `ids` checkbox keys arrive as an
  // array from the manager scope's urlencoded parser; every id is validated
  // against the code catalog before any row is written.
  app.post<{ Body: MaterialBulkForm; Querystring: { world?: string } }>(
    "/materials/bulk",
    async (request, reply) => {
      const form = normalizeMaterialBulkForm(request.body ?? {});
      if (!form) {
        return sendMaterialsPage(noStore(reply).code(400), request.query.world, {
          error: "Too many families in one bulk change.",
        });
      }
      if (!form.worldId) {
        return sendMaterialsPage(noStore(reply).code(400), request.query.world, {
          error: "World is required.",
        });
      }
      if (!form.familyIds.length) {
        return sendMaterialsPage(noStore(reply).code(400), form.worldId, {
          error: "Select at least one family.",
        });
      }
      const unknown = form.familyIds.filter((id) => !validFamilyIds.has(id));
      if (unknown.length) {
        return sendMaterialsPage(noStore(reply).code(400), form.worldId, {
          error: `Not in the building-material catalog: ${unknown.join(", ")}.`,
        });
      }
      const worlds = await service.loadWorlds();
      if (!worlds.some((world) => world.id === form.worldId)) {
        return sendMaterialsPage(noStore(reply).code(400), request.query.world, {
          error: "That world no longer exists.",
        });
      }
      await service.setFamilies(form.worldId, form.familyIds, form.enabled);
      const state = form.enabled ? "enabled" : "disabled";
      return noStore(reply)
        .code(303)
        .redirect(
          `/manager/materials?world=${encodeURIComponent(form.worldId)}&bulkUpdated=${form.familyIds.length}&bulkState=${state}`,
        );
    },
  );
}
