import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../../config.ts";
import {
  PlotAuthoringError,
  type PlotAuthoringService,
  type PlotStudioAdministrationView,
} from "../../plot-authoring.ts";
import { registerHousingRoutes } from "./housing-routes.ts";

const STAFF_PLAYER_ID = "10000000-0000-4000-8000-000000000099";
const AREA_ID = "20000000-0000-4000-8000-000000000001";
const ROOM_PATH = "maps/millbrook/shop.wam";
const config = {
  brandName: "Manytowns",
  appExternalUrl: "http://app.manytowns.localhost",
  playUrl: "http://play.manytowns.localhost",
} as ApiConfig;

const view: PlotStudioAdministrationView = {
  rooms: [
    {
      roomPath: ROOM_PATH,
      roomName: "Millbrook Shop",
      overlayPolicy: "merge",
      plotType: "shop",
      authoringAvailable: true,
      roomUrl: "https://play.example.test/~/maps/millbrook/shop.wam",
    },
  ],
  housing: {
    plotRooms: [{ path: ROOM_PATH, plotType: "shop" }],
    units: [
      {
        roomPath: ROOM_PATH,
        areaId: AREA_ID,
        areaName: "Shop One",
        plotType: "shop",
        x: 0,
        y: 0,
        width: 64,
        height: 64,
        availability: "vacant",
        owner: null,
        activeClaimId: null,
        claimedAt: null,
        projectionState: "none",
      },
    ],
    history: [],
  },
};

const apps: FastifyInstance[] = [];

async function managerApp(authoring: PlotAuthoringService): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))),
  );
  app.addHook("preHandler", async (request) => {
    (
      request as FastifyRequest & {
        staffPlayer: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
      }
    ).staffPlayer = {
      id: STAFF_PLAYER_ID,
      authentikSub: "staff-sub",
      isStaff: true,
      isGm: false,
    };
  });
  registerHousingRoutes(app, config, authoring);
  await app.ready();
  apps.push(app);
  return app;
}

function service(overrides: Partial<PlotAuthoringService> = {}): PlotAuthoringService {
  return {
    loadStudio: async () => view,
    assertOverlayPolicyChangeAllowed: async () => undefined,
    assertRoomRetirementAllowed: async () => undefined,
    authorizeEditorMutation: async () => {
      throw new Error("not used");
    },
    completeEditorMutation: async () => undefined,
    resizePlot: async () => ({
      correlationId: "30000000-0000-4000-8000-000000000001",
      action: "plot.resize.staff",
      roomPath: ROOM_PATH,
      areaId: AREA_ID,
    }),
    deletePlot: async () => ({
      correlationId: "30000000-0000-4000-8000-000000000002",
      action: "plot.delete.staff",
      roomPath: ROOM_PATH,
      areaId: AREA_ID,
    }),
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("registerHousingRoutes", () => {
  it("passes the gated staff actor to the studio and renders private HTML", async () => {
    const loadStudio = vi.fn(async () => view);
    const app = await managerApp(service({ loadStudio }));

    const response = await app.inject({ method: "GET", url: "/housing" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("<h1>Properties</h1>");
    expect(response.body).toContain("Shop One");
    expect(response.body).toContain("<td>shop</td>");
    expect(response.body).toContain('href="/manager/housing" aria-current="page">Properties</a>');
    expect(loadStudio).toHaveBeenCalledExactlyOnceWith(STAFF_PLAYER_ID);
  });

  it("replaces any failed authoritative read with an explicit incomplete response", async () => {
    const app = await managerApp(
      service({
        loadStudio: async () => {
          throw new Error("malformed served WAM");
        },
      }),
    );

    const response = await app.inject({ method: "GET", url: "/housing" });

    expect(response.statusCode).toBe(503);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.body).toContain('data-state="housing_unavailable"');
    expect(response.body).toContain("This page can't be shown just now.");
    expect(response.body).not.toContain("malformed served WAM");
  });

  it("posts a confirmed live resize with the staff actor and redirects", async () => {
    const resizePlot = vi.fn(service().resizePlot);
    const app = await managerApp(service({ resizePlot }));

    const response = await app.inject({
      method: "POST",
      url: `/housing/plots/${AREA_ID}/resize`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        roomPath: ROOM_PATH,
        x: "0",
        y: "0",
        width: "96",
        height: "64",
        expectedClaimId: "",
        confirm: "RESIZE",
      }).toString(),
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe(
      `/manager/housing?room=${encodeURIComponent(ROOM_PATH)}&resized=1`,
    );
    expect(resizePlot).toHaveBeenCalledExactlyOnceWith({
      actorPlayerId: STAFF_PLAYER_ID,
      roomPath: ROOM_PATH,
      areaId: AREA_ID,
      rectangle: { x: 0, y: 0, width: 96, height: 64 },
      expectedClaimId: null,
      confirmation: "RESIZE",
    });
  });

  it("renders an occupied-delete refusal without exposing internals", async () => {
    const deletePlot = vi.fn(async () => {
      throw new PlotAuthoringError("occupied_delete_requires_revoke", 409, "secret detail");
    });
    const app = await managerApp(service({ deletePlot }));

    const response = await app.inject({
      method: "POST",
      url: `/housing/plots/${AREA_ID}/delete`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        roomPath: ROOM_PATH,
        confirm: "DELETE",
      }).toString(),
    });

    expect(response.statusCode).toBe(409);
    expect(response.body).toContain("must be revoked through its audited claim control");
    expect(response.body).not.toContain("secret detail");
  });

  it("reports a post-write audit ambiguity without claiming nothing changed", async () => {
    const deletePlot = vi.fn(async () => {
      throw new PlotAuthoringError("plot_authoring_outcome_unconfirmed", 503, "secret detail");
    });
    const app = await managerApp(service({ deletePlot }));

    const response = await app.inject({
      method: "POST",
      url: `/housing/plots/${AREA_ID}/delete`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ roomPath: ROOM_PATH, confirm: "DELETE" }).toString(),
    });

    expect(response.statusCode).toBe(503);
    expect(response.body).toContain("live map may have changed");
    expect(response.body).toContain("Reload before retrying");
    expect(response.body).not.toContain("Nothing was changed");
    expect(response.body).not.toContain("secret detail");
  });

  it("does not register a catch-all housing mutation endpoint", async () => {
    const app = await managerApp(service());
    const response = await app.inject({ method: "POST", url: "/housing" });
    expect(response.statusCode).toBe(404);
  });
});
