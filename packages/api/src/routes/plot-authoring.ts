import type { FastifyInstance } from "fastify";
import type { ApiConfig } from "../config.ts";
import {
  PlotAuthoringError,
  type LivePlotAreaInput,
  type LivePlotMutationInput,
  type PlotAuthoringService,
  type PlotMutationAction,
  type PlotMutationDenialReason,
} from "../plot-authoring.ts";
import { isCanonicalRoomStoragePath } from "../registry/room-path.ts";
import { matchesSecret } from "../secret-equality.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const AREA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u;
const ACTIONS = new Set<PlotMutationAction>([
  "plot.create.staff",
  "plot.resize.staff",
  "plot.delete.staff",
]);
const DENIAL_REASONS = new Set<PlotMutationDenialReason>([
  "room_not_home",
  "overlay_policy_not_merge",
  "occupied_delete_requires_revoke",
  "occupied_resize_requires_studio",
  "plot_projection_unsettled",
  "invalid_plot_mutation",
]);

interface PlotIntentRequest {
  schemaVersion: "live-plot-mutation-intent@1";
  roomPath: string;
  actorOwnerId: string;
  mutation: LivePlotMutationInput;
}

interface PlotCompletionRequest {
  schemaVersion: "live-plot-mutation-completion@1";
  correlationId: string;
  action: PlotMutationAction;
  roomPath: string;
  areaId: string;
  actorOwnerId: string;
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

function boundedString(value: unknown, maximum = 512): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximum &&
    value === value.trim() &&
    !CONTROL_CHARACTERS.test(value)
  );
}

function parseArea(value: unknown, areaId: string): LivePlotAreaInput | null {
  if (!plainRecord(value)) return null;
  if (!exactKeys(value, ["id", "name", "x", "y", "width", "height", "properties"])) {
    return null;
  }
  const { id, name, x, y, width, height, properties } = value;
  if (
    id !== areaId ||
    !AREA_UUID.test(areaId) ||
    !boundedString(name) ||
    typeof x !== "number" ||
    !Number.isFinite(x) ||
    typeof y !== "number" ||
    !Number.isFinite(y) ||
    typeof width !== "number" ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof height !== "number" ||
    !Number.isFinite(height) ||
    height <= 0 ||
    !Number.isFinite(x + width) ||
    !Number.isFinite(y + height) ||
    !Array.isArray(properties)
  ) {
    return null;
  }
  return { id: areaId, name, x, y, width, height, properties };
}

function parseMutation(value: unknown): LivePlotMutationInput | null {
  if (!plainRecord(value) || !exactKeys(value, ["kind", "areaId", "area"])) return null;
  if (
    (value.kind !== "create" && value.kind !== "modify" && value.kind !== "delete") ||
    typeof value.areaId !== "string" ||
    !AREA_UUID.test(value.areaId)
  ) {
    return null;
  }
  if (value.kind === "delete") {
    return value.area === null ? { kind: "delete", areaId: value.areaId, area: null } : null;
  }
  const area = parseArea(value.area, value.areaId);
  return area ? { kind: value.kind, areaId: value.areaId, area } : null;
}

function parseIntent(value: unknown): PlotIntentRequest | null {
  if (
    !plainRecord(value) ||
    !exactKeys(value, ["schemaVersion", "roomPath", "actorOwnerId", "mutation"]) ||
    value.schemaVersion !== "live-plot-mutation-intent@1" ||
    typeof value.roomPath !== "string" ||
    !isCanonicalRoomStoragePath(value.roomPath) ||
    !boundedString(value.actorOwnerId)
  ) {
    return null;
  }
  const mutation = parseMutation(value.mutation);
  return mutation
    ? {
        schemaVersion: "live-plot-mutation-intent@1",
        roomPath: value.roomPath,
        actorOwnerId: value.actorOwnerId,
        mutation,
      }
    : null;
}

function parseCompletion(value: unknown): PlotCompletionRequest | null {
  if (
    !plainRecord(value) ||
    !exactKeys(value, [
      "schemaVersion",
      "correlationId",
      "action",
      "roomPath",
      "areaId",
      "actorOwnerId",
    ]) ||
    value.schemaVersion !== "live-plot-mutation-completion@1" ||
    typeof value.correlationId !== "string" ||
    !UUID.test(value.correlationId) ||
    typeof value.action !== "string" ||
    !ACTIONS.has(value.action as PlotMutationAction) ||
    typeof value.roomPath !== "string" ||
    !isCanonicalRoomStoragePath(value.roomPath) ||
    typeof value.areaId !== "string" ||
    !AREA_UUID.test(value.areaId) ||
    !boundedString(value.actorOwnerId)
  ) {
    return null;
  }
  return {
    schemaVersion: "live-plot-mutation-completion@1",
    correlationId: value.correlationId,
    action: value.action as PlotMutationAction,
    roomPath: value.roomPath,
    areaId: value.areaId,
    actorOwnerId: value.actorOwnerId,
  };
}

export function registerPlotAuthoringRoutes(
  app: FastifyInstance,
  config: Pick<ApiConfig, "registryActivationToken">,
  service: PlotAuthoringService,
): void {
  app.addHook("preHandler", async (request, reply) => {
    if (!matchesSecret(request.headers.authorization, `Bearer ${config.registryActivationToken}`)) {
      return reply.code(403).send({ error: "forbidden" });
    }
  });

  app.post<{ Body: unknown }>(
    "/internal/plot-authoring/intent",
    { bodyLimit: 64 * 1024 },
    async (request, reply) => {
      const input = parseIntent(request.body);
      if (!input) return reply.code(400).send({ error: "invalid_plot_mutation_intent" });
      try {
        const permit = await service.authorizeEditorMutation(input);
        return reply.code(200).send({
          schemaVersion: "live-plot-mutation-permit@1",
          ...permit,
        });
      } catch (error) {
        if (
          error instanceof PlotAuthoringError &&
          DENIAL_REASONS.has(error.code as PlotMutationDenialReason)
        ) {
          return reply.code(409).send({
            schemaVersion: "live-plot-mutation-denial@1",
            reason: error.code,
          });
        }
        request.log.error({ err: error }, "live plot mutation intent failed");
        return reply.code(503).send({ error: "plot_authoring_unavailable" });
      }
    },
  );

  app.post<{ Body: unknown }>(
    "/internal/plot-authoring/complete",
    { bodyLimit: 8 * 1024 },
    async (request, reply) => {
      const input = parseCompletion(request.body);
      if (!input) return reply.code(400).send({ error: "invalid_plot_mutation_completion" });
      try {
        await service.completeEditorMutation(input);
        return reply.code(200).send({
          schemaVersion: "live-plot-mutation-completion-result@1",
          completed: true,
        });
      } catch (error) {
        request.log.error({ err: error }, "live plot mutation completion failed");
        return reply.code(503).send({ error: "plot_authoring_unavailable" });
      }
    },
  );
}
