import assert from "node:assert/strict";
import test from "node:test";
import {
  HttpRuntimeRepository,
  LaunchSupersededError,
  NPC_RUNTIME_NEWS_SCHEMA,
  NPC_RUNTIME_PRESENCE_SCHEMA,
  NPC_RUNTIME_ROSTER_SCHEMA,
  NPC_RUNTIME_SPEECH_SCHEMA,
  NPC_RUNTIME_STATUS_SCHEMA,
  parseRoster,
  type NpcRuntimeRosterRow,
} from "./runtime-repository.js";

const row: NpcRuntimeRosterRow = {
  key: "wick",
  displayName: "Wick",
  playerId: "player-wick",
  characterId: "character-wick",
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
  state: "running",
  configurationUpdatedAt: "2026-08-14T11:59:00.000Z",
  lastHeartbeatAt: "2026-08-14T12:00:00.000Z",
  lastError: null,
  restartCount: 1,
};
const { npcPlayerUuids: rowNpcPlayerUuids, ...wireRow } = row;

test("HTTP runtime repository owns exact internal paths and Bearer authentication", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init: init ?? {} });
    if ((init?.method ?? "GET") === "GET") {
      return Response.json({
        schemaVersion: NPC_RUNTIME_ROSTER_SCHEMA,
        npcPlayerUuids: ["npc-wick", "npc-alpha", "npc-wick"],
        runtimes: [{ ...wireRow, username: "unused-player-email@example.test" }],
      });
    }
    return new Response(null, { status: 204 });
  };
  const repository = new HttpRuntimeRepository("http://api:3000/", "supervisor-secret", {
    fetch: fakeFetch as typeof fetch,
  });

  const runtimes = await repository.listRuntimes();
  assert.deepEqual(runtimes, [{ ...row, npcPlayerUuids: ["npc-alpha", "npc-wick"] }]);
  assert.equal(Object.isFrozen(runtimes[0]?.npcPlayerUuids), true);
  await repository.updateStatus("wick", {
    launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
    state: "running",
    lastHeartbeatAt: "2026-08-14T12:00:15.000Z",
    lastError: null,
    restartCount: 1,
  });

  assert.equal(requests[0]?.url, "http://api:3000/internal/npc-runtimes");
  assert.equal(requests[1]?.url, "http://api:3000/internal/npc-runtimes/wick/status");
  assert.equal(
    new Headers(requests[0]?.init.headers).get("authorization"),
    "Bearer supervisor-secret",
  );
  assert.equal(requests[1]?.init.method, "PATCH");
  assert.deepEqual(JSON.parse(String(requests[1]?.init.body)), {
    schemaVersion: NPC_RUNTIME_STATUS_SCHEMA,
    launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
    state: "running",
    lastHeartbeatAt: "2026-08-14T12:00:15.000Z",
    lastError: null,
    restartCount: 1,
  });
});

test("HTTP runtime repository rejects malformed roster data fail-closed", async () => {
  const repository = new HttpRuntimeRepository("http://api:3000", "secret", {
    fetch: (async () =>
      // A superseded contract, which is the real partial-deploy case: an api
      // still serving @3 omits `possessed`, and launching from that roster would
      // put a bot on a stage a director already holds.
      Response.json({ schemaVersion: "npc-runtime-roster@3", runtimes: [row] })) as typeof fetch,
  });
  await assert.rejects(repository.listRuntimes(), /unsupported schema/u);
});

test("HTTP runtime repository carries malformed schedule payloads for per-row refusal", async () => {
  const scheduleWindow = { kind: "daily", startTime: "not-a-time", endTime: "21:00" };
  const repository = new HttpRuntimeRepository("http://api:3000", "secret", {
    fetch: (async () =>
      Response.json({
        schemaVersion: NPC_RUNTIME_ROSTER_SCHEMA,
        npcPlayerUuids: rowNpcPlayerUuids,
        runtimes: [{ ...wireRow, scheduleWindow }],
      })) as typeof fetch,
  });

  const [scheduled] = await repository.listRuntimes();
  assert.deepEqual(scheduled?.scheduleWindow, scheduleWindow);
});

test("roster parsing carries a complete summoned station and attribution", () => {
  const summonWindow = {
    startsAt: "2026-08-14T11:00:00.000Z",
    endsAt: "2026-08-14T13:00:00.000Z",
  };
  const [summoned] = parseRoster({
    schemaVersion: NPC_RUNTIME_ROSTER_SCHEMA,
    npcPlayerUuids: rowNpcPlayerUuids,
    runtimes: [
      {
        ...wireRow,
        summonWindow,
        summonRestoresEnabled: true,
        stationX: 35,
        stationY: 51,
        stationFacing: "north",
        summonedByPlayerId: "player-summoner",
      },
    ],
  });

  assert.deepEqual(summoned, {
    ...row,
    summonWindow,
    summonRestoresEnabled: true,
    stationX: 35,
    stationY: 51,
    stationFacing: "north",
    summonedByPlayerId: "player-summoner",
  });
});

test("roster parsing rejects malformed audience and timing policy fail-closed", () => {
  const roster = (runtime: Record<string, unknown>, npcPlayerUuids: unknown = ["npc-wick"]) => ({
    schemaVersion: NPC_RUNTIME_ROSTER_SCHEMA,
    npcPlayerUuids,
    runtimes: [runtime],
  });

  for (const invalid of [
    roster({ ...wireRow, requireAudience: "true" }),
    roster({ ...wireRow, speechGapSeconds: undefined }),
    roster({ ...wireRow, speechGapSeconds: -1 }),
    roster({ ...wireRow, speechGapSeconds: 1.5 }),
    roster({ ...wireRow, startOffsetSeconds: undefined }),
    roster({ ...wireRow, startOffsetSeconds: Number.MAX_SAFE_INTEGER }),
    roster({ ...wireRow, configurationUpdatedAt: undefined }),
    roster({ ...wireRow, configurationUpdatedAt: "2026-08-14 12:00:00Z" }),
    roster({ ...wireRow, stationX: undefined }),
    roster({ ...wireRow, stationX: -1 }),
    roster({ ...wireRow, stationX: 1.5 }),
    roster({ ...wireRow, stationFacing: "up" }),
    roster({ ...wireRow, summonedByPlayerId: undefined }),
    // A window with nowhere to stand, and a station with no window: the overlay
    // is all-or-none on the wire exactly as it is in the database.
    roster({
      ...wireRow,
      summonWindow: {
        startsAt: "2026-08-14T11:00:00.000Z",
        endsAt: "2026-08-14T13:00:00.000Z",
      },
    }),
    roster({
      ...wireRow,
      stationX: 35,
      stationY: 51,
      stationFacing: "north",
      summonedByPlayerId: "player-summoner",
    }),
    { schemaVersion: NPC_RUNTIME_ROSTER_SCHEMA, runtimes: [wireRow] },
    roster(wireRow, null),
    roster(wireRow, [" npc-wick"]),
    roster(wireRow, ["npc-wick\n"]),
  ]) {
    assert.throws(() => parseRoster(invalid));
  }
});

test("HTTP runtime repository requires an API origin rather than a duplicated endpoint", () => {
  assert.throws(
    () => new HttpRuntimeRepository("http://api:3000/internal/npc-runtimes", "secret"),
    /must be an origin/u,
  );
});

const presence = {
  name: "Wick",
  userUuid: "wa-wick",
  textures: [{ id: "char-wick", url: "https://play.example.test/avatars/wick.png" }],
  roomUrl: "https://play.example.test/~/maps/millbrook.wam",
  playUrl: "https://play.example.test",
  wamUrl: "http://map-storage:3000/maps/millbrook.wam",
  publicMapStorageUrl: "https://play.example.test/map-storage",
  internalMapStorageUrl: "http://map-storage:3000",
};

function stageRepository(answer: () => Response) {
  const requests: Array<{ url: string; body: unknown; authorization: string | null }> = [];
  const repository = new HttpRuntimeRepository("http://api:3000", "supervisor-secret", {
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(input),
        body: JSON.parse(String(init?.body)),
        authorization: new Headers(init?.headers).get("authorization"),
      });
      return answer();
    }) as typeof fetch,
  });
  return { repository, requests };
}

test("a session asks who its NPC is and has its lines signed", async () => {
  const asking = stageRepository(() =>
    Response.json({ schemaVersion: NPC_RUNTIME_PRESENCE_SCHEMA, ...presence }),
  );
  assert.deepEqual(await asking.repository.getPresence("wick", "launch-1"), presence);
  assert.deepEqual(asking.requests, [
    {
      url: "http://api:3000/internal/npc-runtimes/wick/presence",
      body: { schemaVersion: NPC_RUNTIME_PRESENCE_SCHEMA, launchId: "launch-1" },
      authorization: "Bearer supervisor-secret",
    },
  ]);

  const wire = { v: 1, verb: "say", body: "Mind the step." };
  const speaking = stageRepository(() =>
    Response.json({ schemaVersion: NPC_RUNTIME_SPEECH_SCHEMA, wire, persisted: true }),
  );
  const line = { launchId: "launch-1", message: "Mind the step.", x: 320, y: 640 };
  assert.deepEqual(await speaking.repository.speak("wick", line), wire);
  assert.deepEqual(speaking.requests[0]?.body, {
    schemaVersion: NPC_RUNTIME_SPEECH_SCHEMA,
    ...line,
  });
});

test("a session asks for the news, and hears when it has none to call", async () => {
  const asked = (calls: unknown) =>
    stageRepository(() => Response.json({ schemaVersion: NPC_RUNTIME_NEWS_SCHEMA, calls }));
  const calls = { news: ["The mill stands."], usual: ["Mind the step."] };
  assert.deepEqual(await asked(calls).repository.getNews("wick", "launch-1"), calls);
  assert.equal(await asked(null).repository.getNews("wick", "launch-1"), null);
  await assert.rejects(asked({ news: "one" }).repository.getNews("wick", "launch-1"), /array/u);
});

test("stage refusals name their reason, and a lost fence is its own error", async () => {
  const superseded = stageRepository(() =>
    Response.json({ error: "launch_superseded" }, { status: 409 }),
  );
  await assert.rejects(superseded.repository.getPresence("wick", "old"), LaunchSupersededError);

  const refused = stageRepository(() =>
    Response.json({ error: "character_appearance_required" }, { status: 409 }),
  );
  await assert.rejects(
    refused.repository.getPresence("wick", "launch-1"),
    /HTTP 409: character_appearance_required/u,
  );

  const odd = stageRepository(() => Response.json({ schemaVersion: "npc-runtime-presence@9" }));
  await assert.rejects(odd.repository.getPresence("wick", "launch-1"), /unsupported schema/u);
  await assert.rejects(odd.repository.getPresence("Not A Key", "launch-1"), /Invalid NPC/u);
  assert.equal(odd.requests.length, 1);
});
