import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiConfig } from "../../config.ts";
import {
  PlotAuthoringError,
  type PlotAuthoringService,
  type PlotStudioAdministrationView,
} from "../../plot-authoring.ts";
import { renderHousingPage, type HousingPageOptions } from "./housing-page.ts";
import { managerLayout } from "./pages.ts";

interface HousingQuery {
  room?: string;
  resized?: string;
  deleted?: string;
}

function staffActorId(request: FastifyRequest): string {
  const actorPlayerId = request.staffPlayer?.id;
  if (!actorPlayerId) {
    throw new Error("housing routes must be registered inside the authenticated manager scope");
  }
  return actorPlayerId;
}

function formValue(value: unknown): string {
  if (Array.isArray(value)) {
    const last = value.at(-1);
    return typeof last === "string" ? last : "";
  }
  return typeof value === "string" ? value : "";
}

function finiteNumber(value: unknown): number | null {
  const text = formValue(value).trim();
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function authoringMessage(error: unknown): string {
  if (!(error instanceof PlotAuthoringError)) {
    return "The live plot outcome could not be confirmed. Reload the room state before retrying.";
  }
  switch (error.code) {
    case "room_not_home":
      return "Plot authoring is only available in compiler-designated property rooms.";
    case "overlay_policy_not_merge":
      return "Plot authoring requires this property room to use merge overlays.";
    case "occupied_delete_requires_revoke":
      return "This occupied plot must be revoked through its audited claim control before deletion.";
    case "occupied_resize_requires_studio":
      return "Occupied plots must be resized through this Properties studio.";
    case "plot_projection_unsettled":
      return "Plot occupancy is still reconciling. Nothing was changed; try again after the projection settles.";
    case "invalid_plot_mutation":
      return "That plot change is invalid. Occupied plots may only expand and plot rectangles may not overlap.";
    case "plot_authoring_outcome_unconfirmed":
      return "The live map may have changed, but its final state or audit could not be confirmed. Reload before retrying.";
    case "plot_authoring_unavailable":
      return "Live plot authoring is unavailable. Nothing was changed; try again after map-storage is healthy.";
    default:
      return "The live plot outcome could not be confirmed. Reload the room state before retrying.";
  }
}

function render(
  reply: FastifyReply,
  config: ApiConfig,
  view: PlotStudioAdministrationView | null,
  options: HousingPageOptions = {},
): FastifyReply {
  return reply
    .header("Cache-Control", "private, no-store")
    .type("text/html")
    .send(
      managerLayout(config, "Properties", renderHousingPage(view, options), {
        current: "housing",
      }),
    );
}

/** Register the live studio inside the manager's existing staff gate. Claim
 * revocation deliberately remains on the audited player lifecycle route. */
export function registerHousingRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  authoring: PlotAuthoringService,
): void {
  app.get<{ Querystring: HousingQuery }>("/housing", async (request, reply) => {
    try {
      const view = await authoring.loadStudio(staffActorId(request));
      return render(reply, config, view, {
        selectedRoomPath: typeof request.query.room === "string" ? request.query.room : undefined,
        resized: request.query.resized === "1",
        deleted: request.query.deleted === "1",
      });
    } catch (error) {
      request.log.error({ err: error }, "staff housing studio read failed");
      return render(reply.code(503), config, null);
    }
  });

  app.post<{
    Params: { areaId: string };
    Body: {
      roomPath?: unknown;
      x?: unknown;
      y?: unknown;
      width?: unknown;
      height?: unknown;
      expectedClaimId?: unknown;
      confirm?: unknown;
    };
  }>("/housing/plots/:areaId/resize", async (request, reply) => {
    const actorPlayerId = staffActorId(request);
    const roomPath = formValue(request.body?.roomPath).trim();
    const x = finiteNumber(request.body?.x);
    const y = finiteNumber(request.body?.y);
    const width = finiteNumber(request.body?.width);
    const height = finiteNumber(request.body?.height);
    try {
      if (x === null || y === null || width === null || height === null) {
        throw new PlotAuthoringError("invalid_plot_mutation", 400);
      }
      await authoring.resizePlot({
        actorPlayerId,
        roomPath,
        areaId: request.params.areaId,
        rectangle: { x, y, width, height },
        expectedClaimId: formValue(request.body?.expectedClaimId) || null,
        confirmation: formValue(request.body?.confirm),
      });
      return reply
        .code(303)
        .header("Cache-Control", "no-store")
        .redirect(`/manager/housing?room=${encodeURIComponent(roomPath)}&resized=1`);
    } catch (error) {
      request.log.warn({ err: error }, "staff live plot resize refused");
      try {
        const view = await authoring.loadStudio(actorPlayerId);
        const status = error instanceof PlotAuthoringError ? error.statusCode : 503;
        return render(reply.code(status), config, view, {
          selectedRoomPath: roomPath,
          error: authoringMessage(error),
        });
      } catch (readError) {
        request.log.error({ err: readError }, "staff housing studio recovery read failed");
        return render(reply.code(503), config, null);
      }
    }
  });

  app.post<{
    Params: { areaId: string };
    Body: { roomPath?: unknown; confirm?: unknown };
  }>("/housing/plots/:areaId/delete", async (request, reply) => {
    const actorPlayerId = staffActorId(request);
    const roomPath = formValue(request.body?.roomPath).trim();
    try {
      await authoring.deletePlot({
        actorPlayerId,
        roomPath,
        areaId: request.params.areaId,
        confirmation: formValue(request.body?.confirm),
      });
      return reply
        .code(303)
        .header("Cache-Control", "no-store")
        .redirect(`/manager/housing?room=${encodeURIComponent(roomPath)}&deleted=1`);
    } catch (error) {
      request.log.warn({ err: error }, "staff live plot deletion refused");
      try {
        const view = await authoring.loadStudio(actorPlayerId);
        const status = error instanceof PlotAuthoringError ? error.statusCode : 503;
        return render(reply.code(status), config, view, {
          selectedRoomPath: roomPath,
          error: authoringMessage(error),
        });
      } catch (readError) {
        request.log.error({ err: readError }, "staff housing studio recovery read failed");
        return render(reply.code(503), config, null);
      }
    }
  });
}
