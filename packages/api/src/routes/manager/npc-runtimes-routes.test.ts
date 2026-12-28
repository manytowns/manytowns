import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthentikSourceConnection, AuthentikUser } from "../../authentik/admin-client.ts";
import type { ApiConfig } from "../../config.ts";
import { parseManagerForm } from "../manager.ts";
import {
  parseNpcRuntimeCadenceForm,
  registerNpcRuntimeRoutes,
  type NpcRuntimeRouteDependencies,
} from "./npc-runtimes-routes.ts";
import { createNpcReadinessReader } from "./npc-readiness-service.ts";
import type { NpcScenarioAdminService } from "./npc-scenarios.ts";
import type {
  NpcRuntimeAdminService,
  NpcRuntimeCreateResult,
  NpcRuntimeSummary,
} from "./npc-runtimes.ts";

const config = {
  brandName: "Manytowns",
  appExternalUrl: "http://app.manytowns.localhost",
  playUrl: "http://play.manytowns.localhost",
} as ApiConfig;

const staffPlayerId = "11111111-1111-4111-8111-111111111111";
const npcCharacterId = "22222222-2222-4222-8222-222222222222";
const roomId = "33333333-3333-4333-8333-333333333333";
const roomRender = {
  cols: 20,
  rows: 12,
  tileWidth: 32,
  layers: [],
  tilesets: [],
  tones: "0".repeat(20 * 12),
};

const wick: NpcRuntimeSummary = {
  key: "wick",
  displayName: "Wick",
  characterId: npcCharacterId,
  roomPath: "maps/town/gate.wam",
  scenarioKey: "wick-gate-guide",
  summonStartsAt: null,
  summonEndsAt: null,
  summonRestoresEnabled: null,
  scheduleWindow: null,
  stationX: null,
  stationY: null,
  stationFacing: null,
  summonedByPlayerId: null,
  summonedByDisplayName: null,
  possessedByPlayerId: null,
  possessedByDisplayName: null,
  possessionStartedAt: null,
  possessionExpiresAt: null,
  possessionReason: null,
  identitySessionState: "none",
  hasAppearance: true,
  requireAudience: true,
  speechGapSeconds: null,
  startOffsetSeconds: null,
  enabled: true,
  state: "running",
  lastHeartbeatAt: new Date("2026-08-14T07:15:00.000Z"),
  lastError: "Previous network timeout",
  restartCount: 2,
  updatedAt: new Date("2026-08-14T07:15:02.000Z"),
};

function service(overrides: Partial<NpcRuntimeAdminService> = {}): NpcRuntimeAdminService {
  return {
    identityCreationAvailable: true,
    listRuntimes: async () => [wick],
    readReadiness: async () => ({
      findings: [],
      identityInventory: "available" as const,
      presenceObservation: "available" as const,
    }),
    takeStage: async () => ({
      kind: "ready",
      key: wick.key,
      displayName: wick.displayName,
      username: `npc-${wick.key}`,
      reason: "Scene support",
      expiresAt: new Date("2026-08-14T08:15:00.000Z"),
    }),
    releaseStage: async () => "released",
    retireNpc: async () => ({ kind: "deleted", displayName: wick.displayName }),
    createNpc: async () => ({
      kind: "created",
      key: "market-crier",
      characterId: npcCharacterId,
    }),
    listSummonCandidates: async () => [
      {
        key: wick.key,
        displayName: wick.displayName,
        roomPath: wick.roomPath,
        possessed: false,
        enabled: true,
        state: "stopped" as const,
        room: { id: roomId, path: wick.roomPath },
      },
    ],
    resolveSummonTarget: async (key) =>
      key === wick.key
        ? {
            key: wick.key,
            displayName: wick.displayName,
            runtimeRoomPath: wick.roomPath,
            room: { id: roomId, path: wick.roomPath },
          }
        : null,
    summonNpc: async () => "summoned",
    dismissSummon: async () => "dismissed",
    setEnabled: async () => true,
    setScheduleWindow: async () => true,
    setCadence: async () => true,
    clearFailure: async () => "cleared",
    listActiveRooms: async () => [{ path: "/~/maps/millbrook.wam", name: "Millbrook" }],
    moveNpc: async () => ({ kind: "moved" }),
    ...overrides,
  };
}

/** One routine to bind, written for Millbrook. */
function scenarioService(): NpcScenarioAdminService {
  return {
    listOfferedScenarios: async () => [
      { key: "wick-gate", name: "wick-gate", roomPath: "/~/maps/millbrook.wam" },
    ],
    findScenario: async () => null,
  } as Partial<NpcScenarioAdminService> as NpcScenarioAdminService;
}

const apps: FastifyInstance[] = [];

async function managerApp(
  runtimeService: NpcRuntimeAdminService,
  isGm = true,
  dependencies: NpcRuntimeRouteDependencies = {},
  actorPlayerId = staffPlayerId,
): Promise<FastifyInstance> {
  const app = Fastify();
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => done(null, parseManagerForm(body as string)),
  );
  app.addHook("preHandler", async (request) => {
    (
      request as FastifyRequest & {
        staffPlayer: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
      }
    ).staffPlayer = {
      id: actorPlayerId,
      authentikSub: "staff-sub",
      isStaff: true,
      isGm,
    };
  });
  registerNpcRuntimeRoutes(app, config, runtimeService, {
    scenarioService: scenarioService(),
    ...dependencies,
  });
  await app.ready();
  apps.push(app);
  return app;
}

function summonPayload(overrides: Record<string, string> = {}): string {
  return new URLSearchParams({
    runtimeKey: "wick",
    stationX: "10",
    stationY: "8",
    stationFacing: "north",
    durationMinutes: "30",
    ...overrides,
  }).toString();
}

function createPayload(overrides: Record<string, string> = {}): string {
  return new URLSearchParams({
    displayName: "Market Crier",
    roomPath: "/~/maps/millbrook.wam",
    scenarioKey: "wick-gate",
    scheduleKind: "",
    startsAt: "",
    endsAt: "",
    startTime: "",
    endTime: "",
    requireAudience: "true",
    speechGapSeconds: "",
    startOffsetSeconds: "",
    ...overrides,
  }).toString();
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("NPC runtime manager routes", () => {
  it("parses only canonical nonnegative PostgreSQL integer seconds with blank nullable values", () => {
    expect(
      parseNpcRuntimeCadenceForm({
        requireAudience: "false",
        speechGapSeconds: "000",
        startOffsetSeconds: "2147483647",
      }),
    ).toEqual({
      ok: true,
      cadence: {
        requireAudience: false,
        speechGapSeconds: 0,
        startOffsetSeconds: 2_147_483_647,
      },
    });
    expect(
      parseNpcRuntimeCadenceForm({
        requireAudience: "true",
        speechGapSeconds: "",
        startOffsetSeconds: "",
      }),
    ).toEqual({
      ok: true,
      cadence: { requireAudience: true, speechGapSeconds: null, startOffsetSeconds: null },
    });
    for (const values of [
      { requireAudience: "", speechGapSeconds: "", startOffsetSeconds: "" },
      { requireAudience: "yes", speechGapSeconds: "", startOffsetSeconds: "" },
      { requireAudience: "true", speechGapSeconds: "-1", startOffsetSeconds: "" },
      { requireAudience: "true", speechGapSeconds: "1.5", startOffsetSeconds: "" },
      { requireAudience: "true", speechGapSeconds: "1e3", startOffsetSeconds: "" },
      { requireAudience: "true", speechGapSeconds: "12seconds", startOffsetSeconds: "" },
      { requireAudience: "true", speechGapSeconds: "2147483648", startOffsetSeconds: "" },
      { requireAudience: "true", speechGapSeconds: "", startOffsetSeconds: "+1" },
    ]) {
      expect(parseNpcRuntimeCadenceForm(values)).toMatchObject({ ok: false });
    }
  });

  it("loads GM creation, appearance, and status controls through the service", async () => {
    const listRuntimes = vi.fn(async () => [wick]);
    const app = await managerApp(service({ listRuntimes }));
    const response = await app.inject({ method: "GET", url: "/npc-runtimes" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("Previous network timeout");
    expect(response.body).toContain("2026-08-14T07:15:00.000Z");
    expect(response.body).toContain('id="npc-runtime-create-form"');
    expect(response.body).toContain('href="/manager/npc-runtimes/wick"');
    expect(response.body).toContain('href="/manager/npc-runtimes" aria-current="page">NPCs</a>');
    expect(listRuntimes).toHaveBeenCalledOnce();
  });

  it("keeps the page available and identity findings unknown when Authentik times out", async () => {
    vi.useFakeTimers();
    const fixedNow = new Date("2026-08-17T16:00:00.000Z");
    const localPlayerId = "44444444-4444-4444-8444-444444444444";
    const disabledWick: NpcRuntimeSummary = {
      ...wick,
      enabled: false,
      state: "stopped",
      lastError: null,
      restartCount: 0,
    };
    let usersSignal: AbortSignal | undefined;
    let connectionsSignal: AbortSignal | undefined;
    const listUsers = vi.fn((signal?: AbortSignal) => {
      usersSignal = signal;
      return new Promise<AuthentikUser[]>(() => undefined);
    });
    const listSourceConnections = vi.fn((options?: { signal?: AbortSignal }) => {
      connectionsSignal = options?.signal;
      return new Promise<AuthentikSourceConnection[]>(() => undefined);
    });
    const readReadiness = createNpcReadinessReader({
      loadDb: async () => ({
        players: [
          {
            id: localPlayerId,
            displayName: "Local Guide",
            isNpc: true,
            authentikSub: "local-guide-sub",
          },
        ],
        runtimes: [
          {
            key: disabledWick.key,
            displayName: disabledWick.displayName,
            playerId: localPlayerId,
            enabled: disabledWick.enabled,
            summonWindow: null,
            summonRestoresEnabled: null,
            scheduleWindow: disabledWick.scheduleWindow,
            state: disabledWick.state,
            lastHeartbeatAt: disabledWick.lastHeartbeatAt,
            lastError: disabledWick.lastError,
            restartCount: disabledWick.restartCount,
          },
        ],
        outsidePlayerIds: [],
        selectedPlayerIds: [localPlayerId],
        appearancePlayerIds: [localPlayerId],
      }),
      authentik: { listUsers, listSourceConnections },
      identityTimeoutMs: 25,
    });
    const app = await managerApp(
      service({ listRuntimes: async () => [disabledWick], readReadiness }),
      true,
      { now: () => fixedNow },
    );

    const responsePromise = app.inject({ method: "GET", url: "/npc-runtimes" });
    await vi.advanceTimersByTimeAsync(25);
    const response = await responsePromise;

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain("<h2>NPCs</h2>");
    expect(response.body).toContain("Identity readiness unknown.");
    expect(response.body).toContain("NPC off duty");
    expect(response.body).not.toContain('data-readiness-code="no-federated-identity"');
    expect(usersSignal?.aborted).toBe(true);
    expect(connectionsSignal?.aborted).toBe(true);
  });

  it("keeps the board readable for non-GM staff while hiding GM-only surfaces", async () => {
    const app = await managerApp(service(), false);
    const board = await app.inject({ method: "GET", url: "/npc-runtimes" });
    const detail = await app.inject({ method: "GET", url: "/npc-runtimes/wick" });

    expect(board.statusCode).toBe(200);
    expect(board.body).not.toContain('id="npc-runtime-create-form"');
    expect(board.body).toContain('href="/manager/npc-runtimes/wick"');
    expect(detail.statusCode).toBe(200);
    expect(detail.body).toContain('action="/manager/npc-runtimes/wick/disable"');
    expect(detail.body).toContain('action="/manager/npc-runtimes/wick/cadence"');
    // Directing and dressing an NPC are GM acts; the page still reports it.
    expect(detail.body).not.toContain("/possession");
    expect(detail.body).not.toContain(`/characters/${npcCharacterId}/appearance`);
  });

  it("serves the summon canvas rather than reading 'summon' as an NPC key", async () => {
    const resolveSummonTarget = vi.fn<NpcRuntimeAdminService["resolveSummonTarget"]>();
    const app = await managerApp(service({ resolveSummonTarget }));
    const response = await app.inject({ method: "GET", url: "/npc-runtimes/summon" });

    // A static segment must win over the parametric one, or the summon flow
    // disappears the moment the detail route exists.
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Summon");
    expect(resolveSummonTarget).not.toHaveBeenCalled();
  });

  it("returns a no-store manager 404 for an unknown NPC page", async () => {
    const app = await managerApp(service());
    const response = await app.inject({ method: "GET", url: "/npc-runtimes/missing" });

    expect(response.statusCode).toBe(404);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain("NPC not found");
  });

  it("loads the summon canvas from existing runtime candidates without launching a browser", async () => {
    const listSummonCandidates = vi.fn<NpcRuntimeAdminService["listSummonCandidates"]>(async () => [
      {
        key: "wick",
        displayName: "Wick",
        roomPath: "maps/town/gate.wam",
        possessed: false,
        enabled: true,
        state: "stopped" as const,
        room: { id: roomId, path: "maps/town/gate.wam" },
      },
    ]);
    const loadRoomRender = vi.fn();
    const app = await managerApp(service({ listSummonCandidates }), false, { loadRoomRender });

    const response = await app.inject({ method: "GET", url: "/npc-runtimes/summon" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain('id="npc-summon-form"');
    expect(response.body).toContain('fetch("/manager/buildings/room-map.json?room="+');
    expect(response.body).toContain("within <b>a minute</b>");
    expect(listSummonCandidates).toHaveBeenCalledOnce();
    expect(loadRoomRender).not.toHaveBeenCalled();
  });

  it("derives summon attribution and ignores forged authority, time, and placement fields", async () => {
    const resolveSummonTarget = vi.fn<NpcRuntimeAdminService["resolveSummonTarget"]>(async () => ({
      key: "wick",
      displayName: "Wick",
      runtimeRoomPath: "/~/maps/town/gate.wam",
      room: { id: roomId, path: "maps/town/gate.wam" },
    }));
    const summonNpc = vi.fn<NpcRuntimeAdminService["summonNpc"]>(async () => "summoned");
    const loadRoomRender = vi.fn(async () => roomRender);
    const app = await managerApp(service({ resolveSummonTarget, summonNpc }), false, {
      loadRoomRender,
    });
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/summon",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload:
        summonPayload() +
        `&actorPlayerId=${encodeURIComponent(crypto.randomUUID())}` +
        "&startsAt=1999-01-01T00%3A00%3A00.000Z&endsAt=2999-01-01T00%3A00%3A00.000Z" +
        "&enabled=false&scenarioKey=attacker-scenario&roomPath=%2Fattacker.wam",
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/manager/npc-runtimes?summoning=wick");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(resolveSummonTarget).toHaveBeenCalledExactlyOnceWith("wick");
    expect(loadRoomRender).toHaveBeenCalledExactlyOnceWith(config, "maps/town/gate.wam");
    expect(summonNpc).toHaveBeenCalledExactlyOnceWith({
      key: "wick",
      expectedRuntimeRoomPath: "/~/maps/town/gate.wam",
      expectedRoomId: roomId,
      stationX: 10,
      stationY: 8,
      stationFacing: "north",
      durationMinutes: 30,
      actorPlayerId: staffPlayerId,
    });
  });

  it("renders a no-store 403 when service authority rejects replacing another active summon", async () => {
    const summonNpc = vi.fn<NpcRuntimeAdminService["summonNpc"]>(async () => "forbidden");
    const app = await managerApp(service({ summonNpc }), false, {
      now: () => new Date("2026-08-15T16:00:00.000Z"),
      loadRoomRender: async () => roomRender,
    });
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/summon",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: summonPayload(),
    });

    expect(response.statusCode).toBe(403);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain("another staff member&#39;s active summon");
    expect(response.body).toContain("Only its summoner or a GM can replace it");
    expect(summonNpc).toHaveBeenCalledOnce();
  });

  it("refuses a summon when the authoritative room render is unavailable", async () => {
    const summonNpc = vi.fn<NpcRuntimeAdminService["summonNpc"]>();
    const loadRoomRender = vi.fn(async () => null);
    const app = await managerApp(service({ summonNpc }), false, { loadRoomRender });
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/summon",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: summonPayload(),
    });

    expect(response.statusCode).toBe(503);
    expect(response.body).toContain("authoritative room layout is unavailable");
    expect(loadRoomRender).toHaveBeenCalledExactlyOnceWith(config, "maps/town/gate.wam");
    expect(summonNpc).not.toHaveBeenCalled();
  });

  it.each([
    ["station", { stationX: "20", stationY: "8", stationFacing: "north" }],
    ["north approach", { stationX: "10", stationY: "11", stationFacing: "north" }],
    ["south approach", { stationX: "10", stationY: "0", stationFacing: "south" }],
    ["east approach", { stationX: "0", stationY: "8", stationFacing: "east" }],
    ["west approach", { stationX: "19", stationY: "8", stationFacing: "west" }],
  ])(
    "refuses an out-of-bounds %s using the authoritative room dimensions",
    async (_label, fields) => {
      const summonNpc = vi.fn<NpcRuntimeAdminService["summonNpc"]>();
      const app = await managerApp(service({ summonNpc }), false, {
        loadRoomRender: async () => roomRender,
      });
      const response = await app.inject({
        method: "POST",
        url: "/npc-runtimes/summon",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: summonPayload(fields),
      });

      expect(response.statusCode).toBe(400);
      expect(response.body).toContain("station and its facing approach tile must both be inside");
      expect(summonNpc).not.toHaveBeenCalled();
    },
  );

  it("refuses an ambiguous or inactive room registration before fetching a map", async () => {
    const resolveSummonTarget = vi.fn<NpcRuntimeAdminService["resolveSummonTarget"]>(
      async () => null,
    );
    const summonNpc = vi.fn<NpcRuntimeAdminService["summonNpc"]>();
    const loadRoomRender = vi.fn();
    const app = await managerApp(service({ resolveSummonTarget, summonNpc }), false, {
      loadRoomRender,
    });
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/summon",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: summonPayload(),
    });

    expect(response.statusCode).toBe(409);
    expect(response.body).toContain("one active registered room");
    expect(loadRoomRender).not.toHaveBeenCalled();
    expect(summonNpc).not.toHaveBeenCalled();
  });

  it.each([
    ["summoner", false, staffPlayerId, "dismissed", 303],
    ["unrelated staff", false, "44444444-4444-4444-8444-444444444444", "forbidden", 403],
    ["GM", true, "55555555-5555-4555-8555-555555555555", "dismissed", 303],
  ] as const)(
    "passes the authenticated %s to attributed dismissal authority",
    async (_label, isGm, actorPlayerId, result, statusCode) => {
      const fixedNow = new Date("2026-08-15T16:10:00.000Z");
      const dismissSummon = vi.fn<NpcRuntimeAdminService["dismissSummon"]>(async () => result);
      const app = await managerApp(
        service({ dismissSummon }),
        isGm,
        { now: () => fixedNow },
        actorPlayerId,
      );
      const response = await app.inject({
        method: "POST",
        url: "/npc-runtimes/wick/dismiss",
      });

      expect(response.statusCode).toBe(statusCode);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(dismissSummon).toHaveBeenCalledExactlyOnceWith("wick", actorPlayerId, fixedNow);
      if (result === "dismissed") {
        expect(response.headers.location).toBe("/manager/npc-runtimes/wick?dismissed=1");
      } else {
        expect(response.body).toContain("Only the summoner or a GM");
      }
    },
  );

  it("creates all NPC plumbing with 303 PRG while ignoring identity fields", async () => {
    const createNpc = vi.fn<NpcRuntimeAdminService["createNpc"]>(async () => ({
      kind: "created",
      key: "market-crier",
      characterId: npcCharacterId,
    }));
    const app = await managerApp(service({ createNpc }));
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: createPayload({
        displayName: " Market Crier ",
        roomPath: " /~/maps/millbrook.wam ",
        key: "attacker-key",
        playerId: "attacker-player",
        characterId: "attacker-character",
        enabled: "true",
      }),
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/manager/npc-runtimes/market-crier?created=1");
    expect(createNpc).toHaveBeenCalledExactlyOnceWith(
      {
        displayName: "Market Crier",
        roomPath: "/~/maps/millbrook.wam",
        scenarioKey: "wick-gate",
        scheduleWindow: null,
        requireAudience: true,
        speechGapSeconds: null,
        startOffsetSeconds: null,
      },
      staffPlayerId,
    );
    expect(createNpc.mock.calls[0]![0]).not.toHaveProperty("key");
    expect(createNpc.mock.calls[0]![0]).not.toHaveProperty("characterId");
    expect(createNpc.mock.calls[0]![0]).not.toHaveProperty("enabled");
  });

  it.each([
    ["cleared", "cleared", "/manager/npc-runtimes/wick?relaunched=1"],
    ["not-failed", "not-failed", "/manager/npc-runtimes/wick?relaunched=2"],
  ] as const)(
    "clear-failure %s redirects to the runtime with a distinct notice",
    async (_label, outcome, location) => {
      const clearFailure = vi.fn<NpcRuntimeAdminService["clearFailure"]>(async () => outcome);
      const app = await managerApp(service({ clearFailure }));
      const response = await app.inject({
        method: "POST",
        url: "/npc-runtimes/wick/clear-failure",
      });
      expect(response.statusCode).toBe(303);
      expect(response.headers.location).toBe(location);
      expect(clearFailure).toHaveBeenCalledExactlyOnceWith("wick");
    },
  );

  it("clear-failure of an unknown runtime is a 404, not a silent redirect", async () => {
    const clearFailure = vi.fn<NpcRuntimeAdminService["clearFailure"]>(async () => "not-found");
    const app = await managerApp(service({ clearFailure }));
    const response = await app.inject({ method: "POST", url: "/npc-runtimes/wick/clear-failure" });
    expect(response.statusCode).toBe(404);
    expect(response.body).toContain("No NPC has that key.");
  });

  it("move applies, confirms, and preserves a rejected draft", async () => {
    const moveNpc = vi.fn<NpcRuntimeAdminService["moveNpc"]>(async () => ({ kind: "moved" }));
    const app = await managerApp(service({ moveNpc }), true);
    const payload = (overrides: Record<string, string> = {}) =>
      new URLSearchParams({
        displayName: "Warden",
        roomPath: "/~/maps/millbrook.wam",
        scenarioKey: "wick-gate",
        reason: "moving the scene",
        ...overrides,
      }).toString();

    const moved = await app.inject({
      method: "POST",
      url: "/npc-runtimes/wick/move",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: payload(),
    });
    expect(moved.statusCode).toBe(303);
    expect(moved.headers.location).toBe("/manager/npc-runtimes/wick?moved=1");
    expect(moveNpc).toHaveBeenCalledExactlyOnceWith({
      key: "wick",
      displayName: "Warden",
      roomPath: "/~/maps/millbrook.wam",
      scenarioKey: "wick-gate",
      reason: "moving the scene",
      actorPlayerId: staffPlayerId,
    });

    // A bad room re-renders the page with the typed values and no service call.
    const rejected = await app.inject({
      method: "POST",
      url: "/npc-runtimes/wick/move",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: payload({ roomPath: "not a room", displayName: "Kept Draft" }),
    });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.body).toContain('value="Kept Draft"');
    expect(rejected.body).toContain("maps/*.wam");
    expect(moveNpc).toHaveBeenCalledOnce();
  });

  it.each([
    ["possessed", 409, "have the stage released first"],
    ["summoned", 409, "Dismiss the summon first"],
    ["not-stopped", 409, "leave it standing in the old room"],
  ] as const)("move refusal %s explains itself and links back", async (kind, status, message) => {
    const moveNpc = vi.fn<NpcRuntimeAdminService["moveNpc"]>(async () => ({ kind }));
    const app = await managerApp(service({ moveNpc }), true);
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/wick/move",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        displayName: "Warden",
        roomPath: "/~/maps/millbrook.wam",
        scenarioKey: "wick-gate",
        reason: "moving",
      }).toString(),
    });
    expect(response.statusCode).toBe(status);
    expect(response.body).toContain(message);
    expect(response.body).toContain('href="/manager/npc-runtimes/wick"');
  });

  it("choosing no schedule clears it even though the editor prefilled the window text", async () => {
    const setScheduleWindow = vi.fn<NpcRuntimeAdminService["setScheduleWindow"]>(async () => true);
    const app = await managerApp(service({ setScheduleWindow }));
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/wick/schedule",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      // Exactly what the browser submits when a staffer picks "none" without
      // hand-blanking the prefilled daily fields.
      payload: new URLSearchParams({
        scheduleKind: "",
        startsAt: "",
        endsAt: "",
        startTime: "22:00",
        endTime: "02:00",
      }).toString(),
    });
    expect(response.statusCode).toBe(303);
    expect(setScheduleWindow).toHaveBeenCalledExactlyOnceWith("wick", null);
  });

  it("possession notices render only while the state still backs them", async () => {
    // wick is not possessed: a replayed ?possessed=1 (browser Back after
    // release) must not claim the GM holds a stage they gave up.
    const app = await managerApp(service());
    const stale = await app.inject({ method: "GET", url: "/npc-runtimes/wick?possessed=1" });
    expect(stale.body).not.toContain("The stage is yours");
    const released = await app.inject({ method: "GET", url: "/npc-runtimes/wick?released=1" });
    expect(released.body).toContain("Reload your game tab to return to your own character");
  });

  it("everyday actions confirm themselves: created, enabled, saved", async () => {
    const app = await managerApp(service());
    const created = await app.inject({ method: "GET", url: "/npc-runtimes/wick?created=1" });
    // The wick fixture has an appearance, so nothing is said about dressing.
    expect(created.body).toContain("is saved and out of sight");
    const enabled = await app.inject({ method: "GET", url: "/npc-runtimes/wick?enabled=1" });
    expect(enabled.body).toContain("On duty. It launches within a few seconds");
    const saved = await app.inject({ method: "GET", url: "/npc-runtimes/wick?scheduleSaved=1" });
    expect(saved.body).toContain("Schedule saved.");
  });

  it("a rejected possession form re-renders the page with the typed reason intact", async () => {
    const app = await managerApp(service());
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/wick/possession",
      payload: new URLSearchParams({
        durationMinutes: "0",
        reason: "the sentence the audit is owed",
      }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain('value="the sentence the audit is owed"');
  });

  it("renders the two relaunch notices on the detail page", async () => {
    const app = await managerApp(service());
    const cleared = await app.inject({ method: "GET", url: "/npc-runtimes/wick?relaunched=1" });
    expect(cleared.body).toContain("Failure cleared and the restart budget reset.");
    const already = await app.inject({ method: "GET", url: "/npc-runtimes/wick?relaunched=2" });
    expect(already.body).toContain("no longer in a failed state");
  });

  it.each([
    ["outside the scenario catalog", { scenarioKey: "other-scenario" }],
    ["with the internal parameterized summon scenario", { scenarioKey: "summon-station" }],
    [
      "with mixed schedule shapes",
      {
        scheduleKind: "daily",
        startsAt: "2026-08-15T20:00:00-04:00",
        startTime: "22:00",
        endTime: "02:00",
      },
    ],
    ["without a display name", { displayName: "   " }],
    ["without an identity-safe character", { displayName: "!!!" }],
    ["without a room path", { roomPath: "   " }],
    ["with a forged audience boolean", { requireAudience: "yes" }],
    ["with a fractional speech gap", { speechGapSeconds: "1.5" }],
    ["with an oversized start offset", { startOffsetSeconds: "2147483648" }],
  ])("refuses creation %s before calling the service", async (_label, overrides) => {
    const createNpc = vi.fn<NpcRuntimeAdminService["createNpc"]>();
    const app = await managerApp(service({ createNpc }));
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: createPayload(overrides),
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain('role="alert"');
    expect(response.body).toContain('id="npc-runtime-create-form"');
    expect(createNpc).not.toHaveBeenCalled();
  });

  it.each([
    ["displayName", "D".repeat(81), "Display name must be at most 80 characters"],
    ["roomPath", `/${"r".repeat(2_000)}`, "Room path must be at most 2000 characters"],
  ])("refuses an oversized %s before calling the service", async (field, value, message) => {
    const createNpc = vi.fn<NpcRuntimeAdminService["createNpc"]>();
    const app = await managerApp(service({ createNpc }));
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: createPayload({ [field]: value }),
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain(message);
    expect(response.body).toContain('id="npc-runtime-create-form"');
    expect(createNpc).not.toHaveBeenCalled();
  });

  it("returns 503 with the preserved form when identity creation is not configured", async () => {
    const createNpc = vi.fn<NpcRuntimeAdminService["createNpc"]>();
    const app = await managerApp(service({ identityCreationAvailable: false, createNpc }));
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: createPayload(),
    });

    expect(response.statusCode).toBe(503);
    expect(response.body).toContain("Authentik administration is not configured");
    expect(response.body).toContain('value="Market Crier"');
    expect(response.body).toContain('id="npc-runtime-create-form"');
    expect(response.body).toContain(" disabled");
    expect(createNpc).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid-display-name", 400, "valid NPC identity"],
    ["duplicate-key", 409, "key that is already registered"],
    ["duplicate-display-name", 409, "display name is already registered"],
    ["identity-conflict", 409, "Existing identities are never reused"],
    ["identity-unavailable", 503, "identity provisioning is unavailable"],
    ["create-failed", 500, "rollback was confirmed"],
    ["rollback-unconfirmed", 503, "Stop and reconcile"],
  ] as const)(
    "renders a legible %s refusal with the form preserved",
    async (kind, status, message) => {
      const result = { kind } as NpcRuntimeCreateResult;
      const createNpc = vi.fn<NpcRuntimeAdminService["createNpc"]>(async () => result);
      const app = await managerApp(service({ createNpc }));
      const response = await app.inject({
        method: "POST",
        url: "/npc-runtimes",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: createPayload(),
      });

      expect(response.statusCode).toBe(status);
      expect(response.body).toContain(message);
      expect(response.body).toContain('value="Market Crier"');
      expect(response.body).toContain('id="npc-runtime-create-form"');
      if (kind === "identity-unavailable" || kind === "rollback-unconfirmed") {
        const createForm = response.body.match(
          /<form method="post" action="\/manager\/npc-runtimes"[\s\S]*?<\/form>/u,
        )?.[0];
        // Every control, counted rather than sampled, so a field added later
        // cannot quietly stay live while the rest of the form is refused.
        // One fewer than before: the lifecycle select is gone.
        expect(
          createForm?.match(/<(?:input|select|button)\b[^>]*\sdisabled(?=[\s>])/gu),
        ).toHaveLength(13);
      }
      expect(createNpc).toHaveBeenCalledExactlyOnceWith(
        {
          displayName: "Market Crier",
          roomPath: "/~/maps/millbrook.wam",
          scenarioKey: "wick-gate",
          scheduleWindow: null,
          requireAudience: true,
          speechGapSeconds: null,
          startOffsetSeconds: null,
        },
        staffPlayerId,
      );
    },
  );

  it("passes a valid scheduled create through with its exact daily window", async () => {
    const createNpc = vi.fn<NpcRuntimeAdminService["createNpc"]>(async () => ({
      kind: "created",
      key: "market-crier",
      characterId: npcCharacterId,
    }));
    const app = await managerApp(service({ createNpc }));
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: createPayload({
        scheduleKind: "daily",
        startTime: "22:00",
        endTime: "02:00",
        requireAudience: "false",
        speechGapSeconds: "7",
        startOffsetSeconds: "0",
      }),
    });

    expect(response.statusCode).toBe(303);
    expect(createNpc).toHaveBeenCalledExactlyOnceWith(
      {
        displayName: "Market Crier",
        roomPath: "/~/maps/millbrook.wam",
        scenarioKey: "wick-gate",
        scheduleWindow: { kind: "daily", startTime: "22:00", endTime: "02:00" },
        requireAudience: false,
        speechGapSeconds: 7,
        startOffsetSeconds: 0,
      },
      staffPlayerId,
    );
  });

  it("hides creation if the service observes a mid-request GM demotion", async () => {
    const createNpc = vi.fn<NpcRuntimeAdminService["createNpc"]>(async () => ({
      kind: "gm-required",
    }));
    const app = await managerApp(service({ createNpc }));
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: createPayload(),
    });

    expect(response.statusCode).toBe(403);
    expect(response.body).toContain("Only GMs can create NPCs");
    expect(response.body).not.toContain('id="npc-runtime-create-form"');
    expect(createNpc).toHaveBeenCalledOnce();
  });

  it("rejects non-GM creation before service work without hiding their status access", async () => {
    const createNpc = vi.fn<NpcRuntimeAdminService["createNpc"]>();
    const listRuntimes = vi.fn(async () => [wick]);
    const app = await managerApp(service({ createNpc, listRuntimes }), false);
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: createPayload(),
    });

    expect(response.statusCode).toBe(403);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("GM only");
    expect(response.body).not.toContain('id="npc-runtime-create-form"');
    expect(createNpc).not.toHaveBeenCalled();
    expect(listRuntimes).not.toHaveBeenCalled();

    const status = await app.inject({ method: "GET", url: "/npc-runtimes" });
    expect(status.statusCode).toBe(200);
    expect(status.body).toContain('href="/manager/npc-runtimes/wick"');
  });

  it("allows non-GM staff to use idempotent enable and disable POSTs", async () => {
    const setEnabled = vi.fn(async () => true);
    const app = await managerApp(service({ setEnabled }), false);

    const enabled = await app.inject({ method: "POST", url: "/npc-runtimes/wick/enable" });
    const disabled = await app.inject({ method: "POST", url: "/npc-runtimes/wick/disable" });

    expect(enabled.statusCode).toBe(303);
    expect(disabled.statusCode).toBe(303);
    expect(enabled.headers.location).toBe("/manager/npc-runtimes/wick?enabled=1");
    expect(disabled.headers.location).toBe("/manager/npc-runtimes/wick?disabled=1");
    expect(enabled.headers["cache-control"]).toBe("no-store");
    expect(disabled.headers["cache-control"]).toBe("no-store");
    expect(setEnabled.mock.calls).toEqual([
      ["wick", true],
      ["wick", false],
    ]);
  });

  it("lets staff adjust only a scheduled runtime's schedule", async () => {
    const setScheduleWindow = vi.fn<NpcRuntimeAdminService["setScheduleWindow"]>(async () => true);
    const setEnabled = vi.fn<NpcRuntimeAdminService["setEnabled"]>();
    const createNpc = vi.fn<NpcRuntimeAdminService["createNpc"]>();
    const app = await managerApp(service({ setScheduleWindow, setEnabled, createNpc }), false);
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/wick/schedule",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        scheduleKind: "daily",
        startsAt: "",
        endsAt: "",
        startTime: "22:00",
        endTime: "02:00",
        lifecycle: "always",
        roomPath: "/attacker-room.wam",
        scenarioKey: "attacker-scenario",
        characterId: "attacker-character",
      }).toString(),
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/manager/npc-runtimes/wick?scheduleSaved=1");
    expect(setScheduleWindow).toHaveBeenCalledExactlyOnceWith("wick", {
      kind: "daily",
      startTime: "22:00",
      endTime: "02:00",
    });
    expect(setEnabled).not.toHaveBeenCalled();
    expect(createNpc).not.toHaveBeenCalled();
  });

  it("preserves and escapes a malformed schedule adjustment without service work", async () => {
    const scheduled = {
      ...wick,
      scheduleWindow: { kind: "daily" as const, startTime: "22:00", endTime: "02:00" },
    };
    const setScheduleWindow = vi.fn<NpcRuntimeAdminService["setScheduleWindow"]>();
    const app = await managerApp(
      service({ listRuntimes: async () => [scheduled], setScheduleWindow }),
    );
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/wick/schedule",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        scheduleKind: "daily",
        startsAt: "",
        endsAt: "",
        startTime: '<script>alert("start")</script>',
        endTime: "02:00",
      }).toString(),
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("<details open>");
    expect(response.body).toContain('role="alert"');
    expect(response.body).toContain(
      'value="&lt;script&gt;alert(&quot;start&quot;)&lt;/script&gt;"',
    );
    expect(response.body).not.toContain('<script>alert("start")</script>');
    expect(setScheduleWindow).not.toHaveBeenCalled();
  });

  it.each(["always-runtime", "missing"])(
    "returns a no-store 404 when %s is not an adjustable scheduled row",
    async (key) => {
      const setScheduleWindow = vi.fn<NpcRuntimeAdminService["setScheduleWindow"]>(
        async () => false,
      );
      const app = await managerApp(service({ setScheduleWindow }));
      const response = await app.inject({
        method: "POST",
        url: `/npc-runtimes/${key}/schedule`,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({
          scheduleKind: "absolute",
          startsAt: "2026-08-15T20:00:00-04:00",
          endsAt: "2026-08-16T02:00:00-04:00",
          startTime: "",
          endTime: "",
        }).toString(),
      });

      expect(response.statusCode).toBe(404);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).toContain("NPC not found");
      expect(setScheduleWindow).toHaveBeenCalledOnce();
    },
  );

  it("lets non-GM staff atomically adjust only cadence fields", async () => {
    const setCadence = vi.fn<NpcRuntimeAdminService["setCadence"]>(async () => true);
    const setScheduleWindow = vi.fn<NpcRuntimeAdminService["setScheduleWindow"]>();
    const setEnabled = vi.fn<NpcRuntimeAdminService["setEnabled"]>();
    const createNpc = vi.fn<NpcRuntimeAdminService["createNpc"]>();
    const app = await managerApp(
      service({ setCadence, setScheduleWindow, setEnabled, createNpc }),
      false,
    );
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/wick/cadence",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload:
        "requireAudience=false&requireAudience=true&speechGapSeconds=12&startOffsetSeconds=" +
        "&enabled=false&state=failed&scenarioKey=attacker-scenario&roomPath=%2Fattacker.wam",
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/manager/npc-runtimes/wick?cadenceSaved=1");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(setCadence).toHaveBeenCalledExactlyOnceWith("wick", {
      requireAudience: true,
      speechGapSeconds: 12,
      startOffsetSeconds: null,
    });
    expect(setScheduleWindow).not.toHaveBeenCalled();
    expect(setEnabled).not.toHaveBeenCalled();
    expect(createNpc).not.toHaveBeenCalled();
  });

  it("preserves and escapes malformed row-local cadence values without service work", async () => {
    const setCadence = vi.fn<NpcRuntimeAdminService["setCadence"]>();
    const app = await managerApp(service({ setCadence }), false);
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/wick/cadence",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        requireAudience: "true",
        speechGapSeconds: '<script>alert("gap")</script>',
        startOffsetSeconds: "2",
      }).toString(),
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain('value="&lt;script&gt;alert(&quot;gap&quot;)&lt;/script&gt;"');
    expect(response.body).not.toContain('<script>alert("gap")</script>');
    expect(response.body).toMatch(
      /<details open><summary class="mini-link">Adjust cadence<\/summary>[\s\S]*?role="alert"/u,
    );
    expect(setCadence).not.toHaveBeenCalled();
  });

  it("returns a no-store 404 when the cadence runtime row is missing", async () => {
    const setCadence = vi.fn<NpcRuntimeAdminService["setCadence"]>(async () => false);
    const app = await managerApp(service({ setCadence }));
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/missing/cadence",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        requireAudience: "false",
        speechGapSeconds: "",
        startOffsetSeconds: "0",
      }).toString(),
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain("NPC not found");
    expect(setCadence).toHaveBeenCalledExactlyOnceWith("missing", {
      requireAudience: false,
      speechGapSeconds: null,
      startOffsetSeconds: 0,
    });
  });

  it("returns a no-store manager 404 when the runtime row is missing", async () => {
    const setEnabled = vi.fn(async () => false);
    const app = await managerApp(service({ setEnabled }));
    const response = await app.inject({
      method: "POST",
      url: "/npc-runtimes/missing/disable",
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("NPC not found");
    expect(response.body).toContain('href="/manager/npc-runtimes" aria-current="page">NPCs</a>');
    expect(setEnabled).toHaveBeenCalledExactlyOnceWith("missing", false);
  });

  describe("possession", () => {
    const possessionPayload = (overrides: Record<string, string> = {}): string =>
      new URLSearchParams({
        durationMinutes: "45",
        reason: "Running the gate scene",
        ...overrides,
      }).toString();

    it("passes the lease through and redirects with a ready notice", async () => {
      const takeStage = vi.fn(async () => ({
        kind: "ready" as const,
        key: "wick",
        displayName: "Wick",
        username: "npc-wick",
        reason: "Running the gate scene",
        expiresAt: new Date("2026-08-14T08:15:00.000Z"),
      }));
      const app = await managerApp(service({ takeStage }));
      const response = await app.inject({
        method: "POST",
        url: "/npc-runtimes/wick/possession",
        payload: possessionPayload(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });

      expect(response.statusCode).toBe(303);
      expect(response.headers.location).toBe("/manager/npc-runtimes/wick?possessed=1");
      expect(takeStage).toHaveBeenCalledExactlyOnceWith({
        key: "wick",
        actorPlayerId: staffPlayerId,
        actorIsNpcDirector: true,
        durationMinutes: 45,
        reason: "Running the gate scene",
      });
    });

    it("redirects a pending vacate to its own warning, not the ready notice", async () => {
      // Reporting this as success would tell the director to walk on while the
      // seat may still be occupied — the exact collision possession prevents.
      const app = await managerApp(
        service({
          takeStage: async () => ({
            kind: "pending-vacate" as const,
            blocker: "presence-unprovable" as const,
            key: "wick",
            displayName: "Wick",
            username: "npc-wick",
            reason: "Running the gate scene",
            expiresAt: new Date("2026-08-14T08:15:00.000Z"),
          }),
        }),
      );
      const response = await app.inject({
        method: "POST",
        url: "/npc-runtimes/wick/possession",
        payload: possessionPayload(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });

      expect(response.statusCode).toBe(303);
      expect(response.headers.location).toBe("/manager/npc-runtimes/wick?pending=1");
    });

    it("requires a reason before any service work", async () => {
      const takeStage = vi.fn();
      const app = await managerApp(service({ takeStage }));
      const response = await app.inject({
        method: "POST",
        url: "/npc-runtimes/wick/possession",
        payload: possessionPayload({ reason: "   " }),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).toContain("A possession reason is required.");
      expect(takeStage).not.toHaveBeenCalled();
    });

    it("refuses a non-GM before any service work", async () => {
      const takeStage = vi.fn<NpcRuntimeAdminService["takeStage"]>(async () => ({
        kind: "forbidden" as const,
      }));
      const app = await managerApp(service({ takeStage }), false);
      const response = await app.inject({
        method: "POST",
        url: "/npc-runtimes/wick/possession",
        payload: possessionPayload(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });

      expect(response.statusCode).toBe(403);
      expect(response.body).toContain("Only GMs can direct NPCs");
      expect(takeStage.mock.calls[0]?.[0]).toMatchObject({ actorIsNpcDirector: false });
    });

    it("tells staff a refused release left the stage with them", async () => {
      for (const [result, status, phrase] of [
        ["vacate-unconfirmed", 409, "still in the room"],
        ["presence-unavailable", 503, "Cannot confirm the room"],
        ["session-revocation-unconfirmed", 503, "Cannot confirm sign-out"],
      ] as const) {
        const app = await managerApp(service({ releaseStage: async () => result }));
        const response = await app.inject({
          method: "POST",
          url: "/npc-runtimes/wick/possession/release",
          payload: "",
          headers: { "content-type": "application/x-www-form-urlencoded" },
        });

        expect(response.statusCode).toBe(status);
        expect(response.body).toContain(phrase);
        // Staff must not walk away assuming the bot took over again.
        expect(response.body).toContain("remains yours");
      }
    });

    it("never reports a possession-blocked summon or dismissal as done", async () => {
      // Widening a result union without widening its handler is silent: the new
      // case falls straight through to the success redirect and staff are told
      // the NPC moved when it did not.
      const summon = await managerApp(
        service({
          summonNpc: async () => "possessed",
          resolveSummonTarget: async () => ({
            key: "wick",
            displayName: "Wick",
            runtimeRoomPath: "/~/maps/town/gate.wam",
            room: { id: roomId, path: "maps/town/gate.wam" },
          }),
        }),
        true,
        { loadRoomRender: async () => roomRender },
      );
      const summoned = await summon.inject({
        method: "POST",
        url: "/npc-runtimes/summon",
        payload: summonPayload(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });
      expect(summoned.statusCode).toBe(409);
      expect(summoned.body).toContain("Release the stage before changing its summon");

      const dismiss = await managerApp(service({ dismissSummon: async () => "possessed" }));
      const dismissed = await dismiss.inject({
        method: "POST",
        url: "/npc-runtimes/wick/dismiss",
      });
      expect(dismissed.statusCode).toBe(409);
      expect(dismissed.body).toContain("Release the stage before dismissing its summon");
    });

    it("sends a retirement back to the board and distinguishes gone from tombstoned", async () => {
      const gone = await managerApp(service());
      const removed = await gone.inject({
        method: "POST",
        url: "/npc-runtimes/wick/retire",
        payload: new URLSearchParams({ confirm: "wick" }).toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });
      // The board, not the NPC's page: that page describes a runtime that no
      // longer exists either way.
      expect(removed.statusCode).toBe(303);
      expect(removed.headers.location).toBe("/manager/npc-runtimes?retired=Wick");

      const kept = await managerApp(
        service({
          retireNpc: async () => ({
            kind: "retired",
            displayName: "Wick",
            retainedBy: [{ table: "conduct_reports", column: "subject_player_id", count: 2 }],
          }),
        }),
      );
      const tombstoned = await kept.inject({
        method: "POST",
        url: "/npc-runtimes/wick/retire",
        payload: new URLSearchParams({ confirm: "wick" }).toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });
      expect(tombstoned.headers.location).toBe("/manager/npc-runtimes?retired=Wick&retained=1");
    });

    it("passes the typed confirmation through and explains every retirement refusal", async () => {
      const retireNpc = vi.fn<NpcRuntimeAdminService["retireNpc"]>(async () => ({
        kind: "confirm-required",
      }));
      const app = await managerApp(service({ retireNpc }));
      const response = await app.inject({
        method: "POST",
        url: "/npc-runtimes/wick/retire",
        payload: new URLSearchParams({ confirm: "nope" }).toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });
      expect(response.statusCode).toBe(400);
      expect(retireNpc).toHaveBeenCalledExactlyOnceWith({
        key: "wick",
        actorPlayerId: staffPlayerId,
        confirm: "nope",
      });

      for (const [kind, status, phrase] of [
        ["possessed", 409, "Release it before retiring"],
        ["vacate-unconfirmed", 409, "still occupied"],
        ["presence-unavailable", 503, "Cannot confirm the room"],
        ["identity-deletion-unconfirmed", 503, "strand an account that can still sign in"],
      ] as const) {
        const refusing = await managerApp(service({ retireNpc: async () => ({ kind }) }));
        const refused = await refusing.inject({
          method: "POST",
          url: "/npc-runtimes/wick/retire",
          payload: new URLSearchParams({ confirm: "wick" }).toString(),
          headers: { "content-type": "application/x-www-form-urlencoded" },
        });
        expect(refused.statusCode).toBe(status);
        expect(refused.body).toContain(phrase);
      }
    });

    it("carries the force flag only when it was actually submitted", async () => {
      const releaseStage = vi.fn<NpcRuntimeAdminService["releaseStage"]>(
        async () => "released-unproven" as const,
      );
      const app = await managerApp(service({ releaseStage }));
      await app.inject({
        method: "POST",
        url: "/npc-runtimes/wick/possession/release",
        payload: "",
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });
      expect(releaseStage).toHaveBeenCalledExactlyOnceWith({
        key: "wick",
        actorPlayerId: staffPlayerId,
      });

      // Force skips the vacate proof, so it now carries retire's typed-confirm
      // weight: without the exact key nothing reaches the service.
      const unconfirmed = await app.inject({
        method: "POST",
        url: "/npc-runtimes/wick/possession/release",
        payload: new URLSearchParams({ force: "1" }).toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });
      expect(unconfirmed.statusCode).toBe(400);
      expect(unconfirmed.body).toContain("Type the NPC&#39;s key exactly");
      expect(releaseStage).toHaveBeenCalledOnce();

      const forced = await app.inject({
        method: "POST",
        url: "/npc-runtimes/wick/possession/release",
        payload: new URLSearchParams({ force: "1", confirm: "wick" }).toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });
      expect(forced.statusCode).toBe(303);
      expect(forced.headers.location).toBe("/manager/npc-runtimes/wick?released=1");
      expect(releaseStage.mock.calls[1]?.[0]).toEqual({
        key: "wick",
        actorPlayerId: staffPlayerId,
        force: true,
      });
    });
  });
});
