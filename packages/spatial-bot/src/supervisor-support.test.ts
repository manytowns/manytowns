import assert from "node:assert/strict";
import test from "node:test";
import {
  buildNpcScenarioRunPolicy,
  NPC_WALK_OFF_TIMEOUT_MS,
  selectNpcScenario,
  walkOffToEntrySpawn,
} from "./npc-session.js";
import { BotConfigurationError } from "./bot-errors.js";
import type { NpcRuntimeRosterRow } from "./runtime-repository.js";
import { resolveSummonStationScenario, resolveSummonStationWaypoints } from "./scenario-catalog.js";
import { parseNpcScenario } from "./scenario.js";
import { loadSupervisorProcessConfig } from "./supervisor-config.js";

const wick: NpcRuntimeRosterRow = {
  key: "wick",
  displayName: "Wick",
  playerId: "player-wick",
  characterId: "11111111-1111-4111-8111-111111111111",
  characterName: "Wick",
  playerIsNpc: true,
  roomPath: "/~/maps/millbrook.wam",
  scenarioKey: "wick-gate",
  scheduleWindow: null,
  summonWindow: null,
  summonRestoresEnabled: null,
  stationX: null,
  stationY: null,
  stationFacing: null,
  summonedByPlayerId: null,
  requireAudience: true,
  speechGapSeconds: null,
  startOffsetSeconds: null,
  npcPlayerUuids: ["npc-wick"],
  enabled: true,
  possessed: false,
  state: "stopped",
  configurationUpdatedAt: "2026-08-14T11:59:00.000Z",
  lastHeartbeatAt: null,
  lastError: null,
  restartCount: 0,
};

test("summoned runtimes resolve the internal station scenario from roster coordinates", () => {
  const loaded = resolveSummonStationScenario(35, 51, "north");

  assert.equal(loaded.loop, false);
  assert.deepEqual(loaded.steps, [
    {
      type: "move",
      waypoint: { name: "summon approach", x: 35, y: 52, unit: "tile" },
      speed: undefined,
      tolerancePx: undefined,
      timeoutMs: 30_000,
      maxAttempts: 3,
    },
    {
      type: "move",
      waypoint: { name: "summon station", x: 35, y: 51, unit: "tile" },
      speed: undefined,
      tolerancePx: undefined,
      timeoutMs: 30_000,
      maxAttempts: 3,
    },
    { type: "hold" },
  ]);
});

test("station facing derives an adjacent approach that leaves the NPC facing the station", () => {
  assert.deepEqual(resolveSummonStationWaypoints(10, 20, "north"), {
    approach: { x: 10, y: 21 },
    station: { x: 10, y: 20 },
  });
  assert.deepEqual(resolveSummonStationWaypoints(10, 20, "south"), {
    approach: { x: 10, y: 19 },
    station: { x: 10, y: 20 },
  });
  assert.deepEqual(resolveSummonStationWaypoints(10, 20, "east"), {
    approach: { x: 9, y: 20 },
    station: { x: 10, y: 20 },
  });
  assert.deepEqual(resolveSummonStationWaypoints(10, 20, "west"), {
    approach: { x: 11, y: 20 },
    station: { x: 10, y: 20 },
  });
  assert.throws(() => resolveSummonStationWaypoints(null, 20, "north"), /valid station/u);
});

test("an NPC performs its routine unless a summon applies, and never nothing", () => {
  const routine = parseNpcScenario({
    version: 1,
    name: "Watch",
    actor: "Wick",
    loop: true,
    steps: [{ type: "wait", durationMs: 1_000 }],
  });
  assert.equal(selectNpcScenario(wick, routine), routine);
  assert.throws(() => selectNpcScenario(wick, null), /"wick" has no routine to perform/u);
  const summoned = {
    ...wick,
    summonWindow: { startsAt: "2026-08-14T11:00:00.000Z", endsAt: "2999-08-14T13:00:00.000Z" },
    stationX: 35,
    stationY: 51,
    stationFacing: "north" as const,
  };
  assert.deepEqual(
    selectNpcScenario(summoned, routine),
    resolveSummonStationScenario(35, 51, "north"),
  );
});

test("runtime audience and timing fields normalize into a pure scenario policy", () => {
  const policy = buildNpcScenarioRunPolicy({
    ...wick,
    speechGapSeconds: 42,
    startOffsetSeconds: 0,
    npcPlayerUuids: ["npc-wick", "npc-lookout", "npc-wick"],
  });

  assert.equal(policy.requireAudience, true);
  assert.equal(policy.speechGapMs, 42_000);
  assert.equal(policy.startOffsetMs, 0);
  assert.deepEqual([...policy.npcPlayerUuids].sort(), ["npc-lookout", "npc-wick"]);
  assert.equal(buildNpcScenarioRunPolicy(wick).speechGapMs, null);
  assert.equal(buildNpcScenarioRunPolicy(wick).startOffsetMs, null);
  assert.throws(
    () =>
      buildNpcScenarioRunPolicy({
        ...wick,
        speechGapSeconds: Number.MAX_SAFE_INTEGER,
      }),
    BotConfigurationError,
  );

  const summonedRuntime = {
    ...wick,
    lifecycle: "summoned" as const,
    requireAudience: false,
    speechGapSeconds: 12,
    startOffsetSeconds: 3,
    npcPlayerUuids: ["npc-wick", "npc-summoner"],
  };
  const summonedPolicy = buildNpcScenarioRunPolicy(summonedRuntime);
  assert.deepEqual(
    {
      ...summonedPolicy,
      npcPlayerUuids: [...summonedPolicy.npcPlayerUuids].sort(),
    },
    {
      requireAudience: false,
      speechGapMs: 12_000,
      startOffsetMs: 3_000,
      npcPlayerUuids: ["npc-summoner", "npc-wick"],
    },
  );
});

test("walk-off uses the captured pixel spawn with one tight bounded attempt", async () => {
  const calls: Array<Record<string, unknown>> = [];
  await walkOffToEntrySpawn(
    {
      async moveTo(waypoint, options, signal) {
        calls.push({ waypoint, options, signal });
        return {
          status: "arrived",
          position: { x: 320, y: 640 },
          target: { x: 320, y: 640 },
          attempts: 1,
          distancePx: 0,
        };
      },
    },
    { x: 320, y: 640 },
    new AbortController().signal,
  );

  assert.equal(NPC_WALK_OFF_TIMEOUT_MS, 15_000);
  assert.deepEqual(calls[0]?.waypoint, {
    name: "entry spawn",
    x: 320,
    y: 640,
    unit: "pixel",
  });
  assert.deepEqual(calls[0]?.options, {
    timeoutMs: NPC_WALK_OFF_TIMEOUT_MS,
    maxAttempts: 1,
  });

  await assert.rejects(
    walkOffToEntrySpawn(
      {
        async moveTo() {
          return {
            status: "aborted",
            position: { x: 0, y: 0 },
            target: { x: 320, y: 640 },
            attempts: 0,
            distancePx: 715,
          };
        },
      },
      { x: 320, y: 640 },
      AbortSignal.abort(),
    ),
    /aborted before reaching entry spawn/u,
  );

  let unsafeMoveCalled = false;
  await assert.rejects(
    walkOffToEntrySpawn(
      {
        hasUnsettledMovement: () => true,
        async moveTo() {
          unsafeMoveCalled = true;
          throw new Error("must not run");
        },
      },
      { x: 320, y: 640 },
      new AbortController().signal,
    ),
    /prior movement remains unsettled/u,
  );
  assert.equal(unsafeMoveCalled, false);
});

test("supervisor process config needs only the api, and checks the game's address", () => {
  const base = {
    NPC_SUPERVISOR_API_URL: "http://api:3000",
    NPC_SUPERVISOR_TOKEN: "opaque-token",
  };
  assert.deepEqual(loadSupervisorProcessConfig(base), {
    apiUrl: "http://api:3000",
    token: "opaque-token",
    cap: 20,
    healthPort: 8080,
    gameAddress: "game:50051",
  });
  assert.equal(
    loadSupervisorProcessConfig({ ...base, NPC_SUPERVISOR_GAME_ADDRESS: "127.0.0.1:50051" })
      .gameAddress,
    "127.0.0.1:50051",
  );
  assert.throws(
    () => loadSupervisorProcessConfig({ ...base, NPC_SUPERVISOR_GAME_ADDRESS: "http://game" }),
    /NPC_SUPERVISOR_GAME_ADDRESS must be host:port/u,
  );
});

test("the supervisor's entry module is import-safe", async () => {
  await import("./supervisor-main.js");
});
