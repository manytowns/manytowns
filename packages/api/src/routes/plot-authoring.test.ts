import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PlotAuthoringError,
  type PlotAuthoringService,
  type PlotMutationPermit,
} from "../plot-authoring.ts";
import { registerPlotAuthoringRoutes } from "./plot-authoring.ts";

const TOKEN = "test-registry-activation-token-000000000001";
const ROOM_PATH = "maps/interiors/millbrook/tenement-48.wam";
const AREA_ID = "0a1c5903-f904-459f-8a75-c72eeca140b6";
const CORRELATION_ID = "57f2941d-0367-4dc6-a81b-030b80b4a673";
const ACTOR_OWNER_ID = "staff-game-uuid";
const apps: ReturnType<typeof Fastify>[] = [];

const permit: PlotMutationPermit = {
  correlationId: CORRELATION_ID,
  action: "plot.create.staff",
  roomPath: ROOM_PATH,
  areaId: AREA_ID,
};

function intentPayload() {
  return {
    schemaVersion: "live-plot-mutation-intent@1",
    roomPath: ROOM_PATH,
    actorOwnerId: ACTOR_OWNER_ID,
    mutation: {
      kind: "modify",
      areaId: AREA_ID,
      area: {
        id: AREA_ID,
        name: "New vacant plot",
        x: 32,
        y: 64,
        width: 96,
        height: 128,
        properties: [
          {
            id: `${AREA_ID}-personal-area`,
            type: "personalAreaPropertyData",
            accessClaimMode: "dynamic",
            allowedTags: [],
            ownerId: null,
          },
        ],
      },
    },
  };
}

function completionPayload() {
  return {
    schemaVersion: "live-plot-mutation-completion@1",
    correlationId: CORRELATION_ID,
    action: "plot.create.staff",
    roomPath: ROOM_PATH,
    areaId: AREA_ID,
    actorOwnerId: ACTOR_OWNER_ID,
  };
}

function service(overrides: Partial<PlotAuthoringService> = {}): PlotAuthoringService {
  return {
    loadStudio: vi.fn(),
    assertOverlayPolicyChangeAllowed: vi.fn(async () => undefined),
    assertRoomRetirementAllowed: vi.fn(async () => undefined),
    authorizeEditorMutation: vi.fn(async () => permit),
    completeEditorMutation: vi.fn(async () => undefined),
    resizePlot: vi.fn(),
    deletePlot: vi.fn(),
    ...overrides,
  };
}

async function buildTestApp(overrides: Partial<PlotAuthoringService> = {}) {
  const authoring = service(overrides);
  const app = Fastify({ logger: false });
  apps.push(app);
  registerPlotAuthoringRoutes(app, { registryActivationToken: TOKEN }, authoring);
  await app.ready();
  return { app, authoring };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("plot authoring routes", () => {
  it("requires the exact bearer authorization value before calling the service", async () => {
    const { app, authoring } = await buildTestApp();

    for (const authorization of [
      undefined,
      TOKEN,
      `bearer ${TOKEN}`,
      `Basic ${TOKEN}`,
      `Bearer wrong-${TOKEN}`,
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/internal/plot-authoring/intent",
        headers: authorization === undefined ? undefined : { authorization },
        payload: intentPayload(),
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: "forbidden" });
    }

    expect(authoring.authorizeEditorMutation).not.toHaveBeenCalled();
  });

  it("returns the permit action chosen for a valid modify 0-to-1 intent", async () => {
    const { app, authoring } = await buildTestApp();
    const payload = intentPayload();
    const response = await app.inject({
      method: "POST",
      url: "/internal/plot-authoring/intent",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      schemaVersion: "live-plot-mutation-permit@1",
      correlationId: CORRELATION_ID,
      action: "plot.create.staff",
      roomPath: ROOM_PATH,
      areaId: AREA_ID,
    });
    expect(authoring.authorizeEditorMutation).toHaveBeenCalledOnce();
    expect(authoring.authorizeEditorMutation).toHaveBeenCalledWith(payload);
  });

  it("returns only the bounded denial reason without the internal error message", async () => {
    const internalMessage = "tenant identity and private projection details";
    const { app } = await buildTestApp({
      authorizeEditorMutation: vi.fn(async () => {
        throw new PlotAuthoringError("occupied_resize_requires_studio", 409, internalMessage);
      }),
    });
    const response = await app.inject({
      method: "POST",
      url: "/internal/plot-authoring/intent",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: intentPayload(),
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      schemaVersion: "live-plot-mutation-denial@1",
      reason: "occupied_resize_requires_studio",
    });
    expect(response.body).not.toContain(internalMessage);
  });

  it("rejects malformed intent fields and extra keys before authorization", async () => {
    const { app, authoring } = await buildTestApp();
    const valid = intentPayload();
    const invalidPayloads = [
      { ...valid, unexpected: true },
      { ...valid, mutation: { ...valid.mutation, unexpected: true } },
      {
        ...valid,
        mutation: {
          ...valid.mutation,
          area: { ...valid.mutation.area, width: 0 },
        },
      },
      {
        ...valid,
        mutation: {
          ...valid.mutation,
          area: { ...valid.mutation.area, unexpected: true },
        },
      },
    ];

    for (const payload of invalidPayloads) {
      const response = await app.inject({
        method: "POST",
        url: "/internal/plot-authoring/intent",
        headers: { authorization: `Bearer ${TOKEN}` },
        payload,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "invalid_plot_mutation_intent" });
    }

    expect(authoring.authorizeEditorMutation).not.toHaveBeenCalled();
  });

  it("accepts an exact completion and reports the versioned result", async () => {
    const { app, authoring } = await buildTestApp();
    const payload = completionPayload();
    const response = await app.inject({
      method: "POST",
      url: "/internal/plot-authoring/complete",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      schemaVersion: "live-plot-mutation-completion-result@1",
      completed: true,
    });
    expect(authoring.completeEditorMutation).toHaveBeenCalledOnce();
    expect(authoring.completeEditorMutation).toHaveBeenCalledWith(payload);
  });

  it("rejects completion payloads with extra keys before calling the service", async () => {
    const { app, authoring } = await buildTestApp();
    const response = await app.inject({
      method: "POST",
      url: "/internal/plot-authoring/complete",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { ...completionPayload(), unexpected: true },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "invalid_plot_mutation_completion" });
    expect(authoring.completeEditorMutation).not.toHaveBeenCalled();
  });

  it("returns bounded 503 responses when either service operation fails", async () => {
    const intentMessage = "database host and credential details";
    const completionMessage = "private audit persistence details";
    const { app } = await buildTestApp({
      authorizeEditorMutation: vi.fn(async () => {
        throw new Error(intentMessage);
      }),
      completeEditorMutation: vi.fn(async () => {
        throw new Error(completionMessage);
      }),
    });
    const intentResponse = await app.inject({
      method: "POST",
      url: "/internal/plot-authoring/intent",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: intentPayload(),
    });
    const completionResponse = await app.inject({
      method: "POST",
      url: "/internal/plot-authoring/complete",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: completionPayload(),
    });

    expect(intentResponse.statusCode).toBe(503);
    expect(intentResponse.json()).toEqual({ error: "plot_authoring_unavailable" });
    expect(intentResponse.body).not.toContain(intentMessage);
    expect(completionResponse.statusCode).toBe(503);
    expect(completionResponse.json()).toEqual({ error: "plot_authoring_unavailable" });
    expect(completionResponse.body).not.toContain(completionMessage);
  });
});
