import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../config.ts";
import { TEST_ADMIN_API_TOKEN } from "../../test/internal-secret-fixture.ts";
import {
  registerNpcRuntimeSupervisorRoutes,
  type NpcRuntimeRosterRecord,
  type NpcRuntimeStatusPatch,
  type NpcRuntimeSupervisorService,
} from "./npc-runtimes.ts";

const TOKEN = "test-npc-supervisor-token-000000000001";
const heartbeat = new Date("2026-08-14T07:08:09.000Z");
const configurationUpdatedAt = new Date("2026-08-14T06:00:00.000Z");

function runtime(overrides: Partial<NpcRuntimeRosterRecord> = {}): NpcRuntimeRosterRecord {
  return {
    key: "wick",
    displayName: "Wick",
    playerId: "74a45e6a-533e-49cc-804e-d3fde439db53",
    characterId: "939d995f-da2a-4867-a123-81ef4b65b1e9",
    characterName: "Wick",
    playerIsNpc: true,
    roomPath: "/~/maps/demo/mainstreet.wam",
    scenarioKey: "wick-gate",
    summonStartsAt: null,
    summonEndsAt: null,
    summonRestoresEnabled: null,
    stationX: null,
    stationY: null,
    stationFacing: null,
    summonedByPlayerId: null,
    requireAudience: true,
    speechGapSeconds: null,
    startOffsetSeconds: null,
    enabled: true,
    possessed: false,
    state: "running",
    lastHeartbeatAt: heartbeat,
    lastError: null,
    restartCount: 1,
    configurationUpdatedAt,
    ...overrides,
    scheduleWindow: overrides.scheduleWindow ?? null,
  };
}

async function buildTestApp(
  rows: NpcRuntimeRosterRecord[] = [runtime()],
  npcPlayerUuids: string[] = ["wa-npc-wick"],
  config: Partial<Pick<ApiConfig, "gameAdmin">> = {},
) {
  const updates: Array<{ key: string; patch: NpcRuntimeStatusPatch }> = [];
  const service: NpcRuntimeSupervisorService = {
    listRuntimes: vi.fn(async () => rows),
    getScenarioDocument: async () => null,
    listNpcPlayerUuids: vi.fn(async () => npcPlayerUuids),
    updateStatus: vi.fn(async (key, patch) => {
      updates.push({ key, patch });
      if (key === "missing") return "missing";
      return key === "fenced" ? "fenced" : "applied";
    }),
  };
  const app = Fastify();
  registerNpcRuntimeSupervisorRoutes(
    app,
    {
      npcSupervisorToken: TOKEN,
      adminApiToken: TEST_ADMIN_API_TOKEN,
      playUrl: "https://play.example.com",
      ...config,
    },
    service,
  );
  await app.ready();
  return { app, service, updates };
}

describe("NPC runtime supervisor API", () => {
  it("pauses placed sources and resumes them after removal or a game-server restart", async () => {
    const ordinary = runtime();
    const held = runtime({
      key: "held",
      characterId: "a1506fd3-77af-4445-b5d1-997fdba3b328",
      possessed: true,
    });
    let sources: string[] = [];
    const requests: any[] = [];
    const rpc = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      requests.push({
        url: String(url),
        body: JSON.parse(String(init?.body)),
        authorization: new Headers(init?.headers).get("authorization"),
      });
      return Response.json({ answer: { characterIds: sources, npcIds: [] } });
    });
    const { app } = await buildTestApp([ordinary, held], [], {
      gameAdmin: {
        httpUrl: "https://game.example.com",
        webSocketUrl: "",
        adminApiToken: "",
        adminSocketsToken: "",
      },
    });
    try {
      for (const paused of [false, true, false, true, false]) {
        sources = paused ? [ordinary.characterId.toUpperCase()] : [];
        const response = await app.inject({
          method: "GET",
          url: "/internal/npc-runtimes",
          headers: { authorization: `Bearer ${TOKEN}` },
        });
        expect(response.statusCode).toBe(200);
        const rows = response.json().runtimes;
        expect(rows.map((row: any) => row.possessed)).toEqual([paused, true]);
        expect(rows.map((row: any) => row.restartCount)).toEqual([1, 1]);
        expect(rows.map((row: any) => row.enabled)).toEqual([true, true]);
      }
      expect(ordinary.possessed).toBe(false);
      expect(held.possessed).toBe(true);
      expect(requests).toHaveLength(5);
      expect(requests[0]).toEqual({
        url: "https://game.example.com/figures",
        authorization: TEST_ADMIN_API_TOKEN,
        body: { room: "https://play.example.com", ask: "npc sources" },
      });
    } finally {
      rpc.mockRestore();
      await app.close();
    }
  });

  it.each(["unavailable", "malformed"])(
    "does not unpause sources when the game-server read is %s",
    async (failure) => {
      const rpc = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () =>
          failure === "unavailable"
            ? new Response("Unavailable", { status: 503 })
            : Response.json({ answer: { characterIds: null } }),
        );
      const { app } = await buildTestApp([runtime()], [], {
        gameAdmin: {
          httpUrl: "https://game.example.com",
          webSocketUrl: "",
          adminApiToken: "",
          adminSocketsToken: "",
        },
      });
      try {
        const response = await app.inject({
          method: "GET",
          url: "/internal/npc-runtimes",
          headers: { authorization: `Bearer ${TOKEN}` },
        });
        expect(response.statusCode).toBe(503);
        expect(response.json()).toMatchObject({ error: "npc_sources_unavailable" });
        expect(response.json()).not.toHaveProperty("runtimes");
      } finally {
        rpc.mockRestore();
        await app.close();
      }
    },
  );

  it("requires its dedicated bearer token and keeps responses private", async () => {
    const { app, service } = await buildTestApp();
    const missing = await app.inject({ method: "GET", url: "/internal/npc-runtimes" });
    const wrong = await app.inject({
      method: "GET",
      url: "/internal/npc-runtimes",
      headers: { authorization: "Bearer wrong-npc-supervisor-token-0000001" },
    });

    expect(missing.statusCode).toBe(403);
    expect(wrong.statusCode).toBe(403);
    expect(missing.headers["cache-control"]).toBe("private, no-store");
    expect(service.listRuntimes).not.toHaveBeenCalled();
    expect(service.listNpcPlayerUuids).not.toHaveBeenCalled();
    await app.close();
  });

  it("returns a deterministic versioned roster without credentials", async () => {
    const summoned = runtime({
      summonStartsAt: new Date("2026-08-14T07:00:00.000Z"),
      summonEndsAt: new Date("2026-08-14T08:00:00.000Z"),
      stationX: 35,
      stationY: 51,
      stationFacing: "north",
      summonedByPlayerId: "9bc38fc9-d876-409e-a8db-88c82c6e4a7e",
    });
    // The two summon columns leave as one window object, so the supervisor
    // reads a summon exactly the way it reads an absolute schedule.
    const { summonStartsAt, summonEndsAt, ...summonedWire } = summoned;
    const { app } = await buildTestApp([summoned]);
    const response = await app.inject({
      method: "GET",
      url: "/internal/npc-runtimes",
      headers: { authorization: `Bearer ${TOKEN}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      schemaVersion: "npc-runtime-roster@6",
      npcPlayerUuids: ["wa-npc-wick"],
      runtimes: [
        {
          ...summonedWire,
          summonWindow: {
            startsAt: summonStartsAt?.toISOString(),
            endsAt: summonEndsAt?.toISOString(),
          },
          lastHeartbeatAt: heartbeat.toISOString(),
          configurationUpdatedAt: configurationUpdatedAt.toISOString(),
        },
      ],
    });
    expect(response.body).not.toContain("password");
    expect(response.body).not.toContain("username");
    await app.close();
  });

  it("hands out no NPC logins", async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({
      method: "GET",
      url: "/internal/npc-runtimes/wick/credentials",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("returns unique sorted authoritative NPC UUIDs independently of runtime rows", async () => {
    const rows = [
      runtime({ key: "zeta", playerId: "shared-db-id" }),
      runtime({
        key: "human-row",
        playerId: "human-db-id",
        playerIsNpc: false,
      }),
    ];
    const { app } = await buildTestApp(rows, ["wa-zeta", "wa-orphan-npc", "wa-zeta", "wa-alpha"]);
    const response = await app.inject({
      method: "GET",
      url: "/internal/npc-runtimes",
      headers: { authorization: `Bearer ${TOKEN}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ npcPlayerUuids: string[] }>().npcPlayerUuids).toEqual([
      "wa-alpha",
      "wa-orphan-npc",
      "wa-zeta",
    ]);
    expect(response.json<{ npcPlayerUuids: string[] }>().npcPlayerUuids).not.toContain("wa-human");
    await app.close();
  });

  it("accepts only bounded status fields and converts canonical heartbeats", async () => {
    const { app, updates } = await buildTestApp();
    const response = await app.inject({
      method: "PATCH",
      url: "/internal/npc-runtimes/wick/status",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: {
        schemaVersion: "npc-runtime-status@2",
        launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
        state: "failed",
        lastHeartbeatAt: heartbeat.toISOString(),
        lastError: "movement timed out",
        restartCount: 3,
      },
    });

    expect(response.statusCode).toBe(204);
    expect(updates).toEqual([
      {
        key: "wick",
        patch: {
          launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
          state: "failed",
          lastHeartbeatAt: heartbeat,
          lastError: "movement timed out",
          restartCount: 3,
        },
      },
    ]);

    const V = "npc-runtime-status@2";
    for (const payload of [
      // Wrong schema version, and the retired one specifically: an unfenced @1
      // write is the hazard @2 exists to close.
      {
        schemaVersion: "npc-runtime-status@3",
        launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
        state: "running",
      },
      { schemaVersion: "npc-runtime-status@1", state: "running" },
      // Right version, no fence.
      { schemaVersion: V, state: "running" },
      // Fence present but not a uuid.
      { schemaVersion: V, launchId: "not-a-uuid", state: "running" },
      { schemaVersion: V, launchId: "", state: "running" },
      // Fence present, nothing actually reported.
      { schemaVersion: V, launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93" },
      {
        schemaVersion: V,
        launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
        reserveLaunch: "yes",
        state: "running",
      },
      { schemaVersion: V, launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93", enabled: false },
      {
        schemaVersion: V,
        launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
        requireAudience: false,
      },
      { schemaVersion: V, launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93", speechGapSeconds: 3 },
      { schemaVersion: V, launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93", startOffsetSeconds: 2 },
      { schemaVersion: V, launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93", state: "unknown" },
      {
        schemaVersion: V,
        launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
        lastHeartbeatAt: "yesterday",
      },
      { schemaVersion: V, launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93", restartCount: -1 },
      { schemaVersion: V, launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93", lastError: "   " },
      { schemaVersion: V },
    ]) {
      const invalid = await app.inject({
        method: "PATCH",
        url: "/internal/npc-runtimes/wick/status",
        headers: { authorization: `Bearer ${TOKEN}` },
        payload,
      });
      expect(invalid.statusCode).toBe(400);
    }
    expect(updates).toHaveLength(1);
    await app.close();
  });

  it("rejects invalid or missing roster keys", async () => {
    const { app, updates } = await buildTestApp();
    const payload = {
      schemaVersion: "npc-runtime-status@2",
      launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
      state: "stopped",
    };
    const invalid = await app.inject({
      method: "PATCH",
      url: "/internal/npc-runtimes/not_valid/status",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload,
    });
    const missing = await app.inject({
      method: "PATCH",
      url: "/internal/npc-runtimes/missing/status",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload,
    });

    expect(invalid.statusCode).toBe(400);
    expect(missing.statusCode).toBe(404);
    expect(updates).toEqual([
      {
        key: "missing",
        patch: { launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93", state: "stopped" },
      },
    ]);
    await app.close();
  });

  it("answers a superseded launch with 409 rather than a success or a 404", async () => {
    const { app, updates } = await buildTestApp();
    const superseded = await app.inject({
      method: "PATCH",
      url: "/internal/npc-runtimes/fenced/status",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: {
        schemaVersion: "npc-runtime-status@2",
        launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
        state: "stopped",
      },
    });

    // 409 rather than 404 so a fenced supervisor can tell "someone else owns this"
    // from "this runtime is gone", and rather than 204 so it never believes a stop
    // it did not perform was recorded.
    expect(superseded.statusCode).toBe(409);
    expect(superseded.json<{ error: string }>().error).toBe("launch_superseded");
    expect(updates).toHaveLength(1);
    await app.close();
  });
});
