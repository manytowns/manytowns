import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import type {
  BotContext,
  NavigationOptions,
  NavigationResult,
  NearbyPlayer,
  WaitForPlayersOptions,
  WaitForPlayersResult,
  Waypoint,
  WorldPoint,
} from "./bot-context.js";
import {
  loadNpcScenario,
  parseNpcScenario,
  runNpcScenario,
  type NpcScenarioRunPolicy,
} from "./scenario.js";
import { assertPanelSpeechLine } from "./speech-line.js";

class RecordingContext implements BotContext {
  public readonly events: string[] = [];
  public readonly nearbyRadii: number[] = [];
  public nearbyCalls = 0;
  public waitForNearbyPlayersCalls = 0;
  public waitForPlayersResult: WaitForPlayersResult = { status: "matched", players: [] };
  public nearbyPlayers: NearbyPlayer[] = [];
  public nearbyProvider: (call: number, radiusPx: number) => NearbyPlayer[] = () =>
    this.nearbyPlayers;
  public onSay: () => void = () => undefined;

  public async getPosition(): Promise<WorldPoint> {
    return { x: 0, y: 0 };
  }

  public async moveTo(
    waypoint: Waypoint,
    _options: NavigationOptions,
    _signal: AbortSignal,
  ): Promise<NavigationResult> {
    this.events.push(`move:${waypoint.name}`);
    return {
      status: "arrived",
      position: { x: waypoint.x, y: waypoint.y },
      target: { x: waypoint.x, y: waypoint.y },
      attempts: 1,
      distancePx: 0,
    };
  }

  public async getNearbyPlayers(radiusPx = Number.POSITIVE_INFINITY): Promise<NearbyPlayer[]> {
    this.nearbyCalls += 1;
    this.nearbyRadii.push(radiusPx);
    return this.nearbyProvider(this.nearbyCalls, radiusPx).filter(
      (player) => player.distancePx <= radiusPx,
    );
  }

  public async waitForNearbyPlayers(options: WaitForPlayersOptions): Promise<WaitForPlayersResult> {
    this.waitForNearbyPlayersCalls += 1;
    this.events.push(`players:${options.minimum}`);
    return this.waitForPlayersResult;
  }

  public async say(message: string, author: string): Promise<void> {
    this.events.push(`say:${author}:${message}`);
    this.onSay();
  }

  public async pressKey(): Promise<void> {}

  public async wait(durationMs: number, signal: AbortSignal): Promise<boolean> {
    this.events.push(`wait:${durationMs}`);
    return !signal.aborted;
  }

  public checkpoint(name: string): void {
    this.events.push(`checkpoint:${name}`);
  }
}

test("scenario parser normalizes deterministic action defaults", () => {
  const scenario = parseNpcScenario({
    version: 1,
    name: "greeter",
    steps: [
      { type: "move", name: "door", x: 2, y: 3 },
      { type: "say", message: "Welcome." },
      { type: "wait-for-players", radiusPx: 100, timeoutMs: 1000 },
    ],
  });

  assert.equal(scenario.actor, "Automated character");
  assert.equal(scenario.loop, false);
  assert.deepEqual(scenario.steps[0], {
    type: "move",
    waypoint: { name: "door", x: 2, y: 3, unit: "tile" },
    speed: undefined,
    tolerancePx: undefined,
    timeoutMs: undefined,
    maxAttempts: undefined,
  });
  assert.deepEqual(scenario.steps[1], {
    type: "say",
    message: "Welcome.",
    author: undefined,
    radiusPx: 160,
  });
});

test("scenario runner composes movement, speech, waiting, and checkpoints", async () => {
  const context = new RecordingContext();
  const scenario = parseNpcScenario({
    version: 1,
    name: "guide",
    actor: "Guide",
    steps: [
      { type: "move", name: "door", x: 2, y: 3 },
      { type: "say", message: "This way." },
      { type: "wait", durationMs: 25 },
      { type: "wait-for-players", minimum: 2, radiusPx: 80, timeoutMs: 1000 },
      { type: "checkpoint", name: "party-ready", details: { gate: "north" } },
    ],
  });

  await runNpcScenario(context, scenario, new AbortController().signal);

  assert.ok(context.events.includes("move:door"));
  assert.ok(context.events.includes("say:Guide:This way."));
  assert.ok(context.events.includes("wait:25"));
  assert.ok(context.events.includes("players:2"));
  assert.ok(context.events.includes("checkpoint:party-ready"));
  assert.equal(context.nearbyCalls, 0);
  assert.equal(context.events.at(-1), "checkpoint:scenario:complete");
});

test("audience-gated speech takes one snapshot, excludes NPCs, and never queues skipped lines", async () => {
  const context = new RecordingContext();
  const npc = nearbyPlayer(1, "npc-wick", "Wick", 10);
  const human = nearbyPlayer(2, "human-player", "Visitor", 20);
  context.nearbyProvider = (call) => (call === 1 ? [npc] : [npc, human]);
  const scenario = parseNpcScenario({
    version: 1,
    name: "audience gate",
    actor: "Guide",
    steps: [
      { type: "move", name: "post", x: 1, y: 1 },
      { type: "say", message: "Missed line.", radiusPx: 96 },
      { type: "move", name: "next post", x: 2, y: 1 },
      { type: "wait", durationMs: 25 },
      { type: "say", message: "Heard line.", radiusPx: 160 },
    ],
  });

  await runNpcScenario(context, scenario, new AbortController().signal, scenarioPolicy());

  assert.deepEqual(context.nearbyRadii, [96, 160]);
  assert.equal(context.waitForNearbyPlayersCalls, 0);
  assert.deepEqual(
    context.events.filter((event) => event.startsWith("move:")),
    ["move:post", "move:next post"],
  );
  assert.ok(context.events.includes("wait:25"));
  assert.equal(
    context.events.some((event) => event.includes("Missed line.")),
    false,
  );
  assert.ok(context.events.includes("say:Guide:Heard line."));
});

test("audience-gated speech skips an empty snapshot without polling", async () => {
  const context = new RecordingContext();
  const scenario = parseNpcScenario({
    version: 1,
    name: "empty audience",
    steps: [{ type: "say", message: "Nobody hears this.", radiusPx: 80 }],
  });

  await runNpcScenario(context, scenario, new AbortController().signal, scenarioPolicy());

  assert.deepEqual(context.nearbyRadii, [80]);
  assert.equal(context.waitForNearbyPlayersCalls, 0);
  assert.equal(
    context.events.some((event) => event.startsWith("say:")),
    false,
  );
});

test("disabled audience gating speaks to an empty room without taking a snapshot", async () => {
  const context = new RecordingContext();
  const scenario = parseNpcScenario({
    version: 1,
    name: "ungated speech",
    actor: "Guide",
    steps: [{ type: "say", message: "Routine patrol report.", radiusPx: 80 }],
  });

  await runNpcScenario(
    context,
    scenario,
    new AbortController().signal,
    scenarioPolicy({ requireAudience: false }),
  );

  assert.equal(context.nearbyCalls, 0);
  assert.ok(context.events.includes("say:Guide:Routine patrol report."));
});

test("scenario timing overrides plain waits, preserves null, and leaves player waits untouched", async () => {
  const scenario = parseNpcScenario({
    version: 1,
    name: "cadence",
    steps: [
      { type: "wait", durationMs: 25 },
      { type: "wait-for-players", radiusPx: 80, timeoutMs: 1000, onTimeout: "continue" },
    ],
  });
  const authored = new RecordingContext();
  const overridden = new RecordingContext();

  await runNpcScenario(
    authored,
    scenario,
    new AbortController().signal,
    scenarioPolicy({ speechGapMs: null }),
  );
  await runNpcScenario(
    overridden,
    scenario,
    new AbortController().signal,
    scenarioPolicy({ speechGapMs: 7_000 }),
  );

  assert.ok(authored.events.includes("wait:25"));
  assert.ok(overridden.events.includes("wait:7000"));
  assert.equal(authored.waitForNearbyPlayersCalls, 1);
  assert.equal(overridden.waitForNearbyPlayersCalls, 1);
});

test("a hold keeps a station scenario from wandering and ignores speech cadence", async () => {
  const context = new RecordingContext();
  const scenario = parseNpcScenario({
    version: 1,
    name: "station",
    loop: false,
    steps: [
      { type: "move", name: "approach", x: 4, y: 6, tolerancePx: 4 },
      { type: "move", name: "station", x: 4, y: 5, tolerancePx: 4 },
      { type: "hold" },
    ],
  });

  await runNpcScenario(
    context,
    scenario,
    new AbortController().signal,
    scenarioPolicy({ speechGapMs: 25 }),
  );

  assert.deepEqual(
    context.events.filter((event) => event.startsWith("move:")),
    ["move:approach", "move:station"],
  );
  assert.ok(context.events.includes(`wait:${Number.MAX_SAFE_INTEGER}`));
  assert.equal(context.events.includes("wait:25"), false);
});

test("null runtime timing preserves the guard's authored one-iteration sequence exactly", async () => {
  const guard = { ...loadNpcScenario(resolve("scenarios/gate-guard.test.json")), loop: false };
  // The guard's zone waits poll for real, so both runs need somebody to walk in or
  // they would spin until a 15-minute deadline. A visitor uuid, not a cast one:
  // the legacy run has no policy and therefore no npcPlayerUuids to mask, so a
  // cast uuid would make the two runs diverge for the wrong reason.
  const arrival = (call: number) =>
    call % 2 === 0 ? [zonePlayer(4, "visitor", "Visitor", 35, 50)] : [];
  const legacy = new RecordingContext();
  const configured = new RecordingContext();
  legacy.nearbyProvider = arrival;
  configured.nearbyProvider = arrival;

  await runNpcScenario(legacy, guard, new AbortController().signal);
  await runNpcScenario(
    configured,
    guard,
    new AbortController().signal,
    scenarioPolicy({
      requireAudience: false,
      speechGapMs: null,
      startOffsetMs: null,
    }),
  );

  // The property under test: all-null timing is indistinguishable from no
  // policy at all. Whether speech takes an audience snapshot is pinned
  // separately, on a scenario with no zone step to confuse the count.
  assert.deepEqual(configured.events, legacy.events);
  assert.equal(configured.nearbyCalls, legacy.nearbyCalls);
  // Six authored cooldowns, one per line. Filtered by exact duration rather
  // than by prefix because a zone wait polls through the same context.wait,
  // so the raw wait stream also carries its 250ms poll ticks.
  assert.equal(configured.events.filter((event) => event === "wait:20000").length, 6);
  assert.equal(
    configured.events.some(
      (event) => event.startsWith("wait:") && event !== "wait:20000" && event !== "wait:250",
    ),
    false,
  );
});

test("scenario start offset waits exactly once before a looping scenario's first step", async () => {
  const context = new RecordingContext();
  const controller = new AbortController();
  let spoken = 0;
  context.onSay = () => {
    spoken += 1;
    if (spoken === 2) controller.abort();
  };
  const scenario = parseNpcScenario({
    version: 1,
    name: "offset loop",
    loop: true,
    steps: [{ type: "say", message: "Loop line." }],
  });

  await runNpcScenario(
    context,
    scenario,
    controller.signal,
    scenarioPolicy({ requireAudience: false, startOffsetMs: 5_000 }),
  );

  assert.equal(context.events.filter((event) => event === "wait:5000").length, 1);
  assert.equal(context.events.filter((event) => event.includes("Loop line.")).length, 2);
  assert.ok(
    context.events.indexOf("wait:5000") <
      context.events.indexOf("say:Automated character:Loop line."),
  );

  const zeroOffset = new RecordingContext();
  await runNpcScenario(
    zeroOffset,
    parseNpcScenario({
      version: 1,
      name: "zero offset",
      steps: [{ type: "say", message: "Immediate line." }],
    }),
    new AbortController().signal,
    scenarioPolicy({ requireAudience: false, startOffsetMs: 0 }),
  );
  assert.equal(
    zeroOffset.events.some((event) => event.startsWith("wait:")),
    false,
  );
});

test("scenario runner fails closed when a required party never arrives", async () => {
  const context = new RecordingContext();
  context.waitForPlayersResult = { status: "timeout", players: [] };
  const scenario = parseNpcScenario({
    version: 1,
    name: "escort",
    steps: [{ type: "wait-for-players", minimum: 2, radiusPx: 80, timeoutMs: 1000 }],
  });

  await assert.rejects(
    runNpcScenario(context, scenario, new AbortController().signal),
    /timed out waiting for 2 player/,
  );
});

test("scenario runner composes captured parties, assembly, and bounded follow", async () => {
  const context = new RecordingContext();
  const nearby: NearbyPlayer = {
    playerId: 7,
    uuid: "stable-user",
    name: "Party Member",
    position: { x: 5, y: 0 },
    distancePx: 5,
  };
  context.nearbyPlayers = [nearby];
  context.waitForPlayersResult = { status: "matched", players: [nearby] };
  const scenario = parseNpcScenario({
    version: 1,
    name: "escort",
    steps: [
      {
        type: "capture-party",
        minimum: 1,
        radiusPx: 100,
        timeoutMs: 100,
      },
      {
        type: "wait-for-party",
        radiusPx: 100,
        timeoutMs: 100,
        stableMs: 0,
      },
      {
        type: "follow",
        durationMs: 2,
        stopDistancePx: 10,
        resumeDistancePx: 20,
      },
    ],
  });

  await runNpcScenario(context, scenario, new AbortController().signal);

  assert.ok(context.events.includes("checkpoint:party:captured"));
  assert.ok(context.events.includes("checkpoint:party:assembled"));
  assert.ok(context.events.includes("checkpoint:follow:acquired"));
});

test("scenario parser validates follow selectors and party policies", () => {
  const scenario = parseNpcScenario({
    version: 1,
    name: "targeted escort",
    steps: [
      {
        type: "follow",
        target: { name: "Alex" },
        durationMs: 5000,
        onTargetLoss: "continue",
      },
      {
        type: "capture-party",
        minimum: 2,
        maximum: 4,
        radiusPx: 200,
        timeoutMs: 10000,
      },
    ],
  });

  assert.deepEqual(scenario.steps[0], {
    type: "follow",
    target: { playerId: undefined, uuid: undefined, name: "Alex" },
    durationMs: 5000,
    acquireRadiusPx: undefined,
    acquireTimeoutMs: undefined,
    stopDistancePx: undefined,
    resumeDistancePx: undefined,
    targetLossGraceMs: undefined,
    pollIntervalMs: undefined,
    moveTimeoutMs: undefined,
    onTargetLoss: "continue",
  });
  assert.throws(
    () =>
      parseNpcScenario({
        version: 1,
        name: "bad target",
        steps: [{ type: "follow", target: {}, durationMs: 1000 }],
      }),
    /target must contain/,
  );
});

test("scenario parser rejects unsupported actions and unsafe message sizes", () => {
  assert.throws(
    () => parseNpcScenario({ version: 1, name: "bad", steps: [{ type: "teleport" }] }),
    /Unsupported NPC scenario step type/,
  );
  assert.throws(
    () =>
      parseNpcScenario({
        version: 1,
        name: "bad",
        steps: [{ type: "say", message: "x".repeat(501) }],
      }),
    /at most 500 characters/,
  );
});

test("checked-in NPC scenarios satisfy the versioned schema", () => {
  assert.equal(loadNpcScenario(resolve("scenarios/town-crier.test.json")).version, 1);
  const escort = loadNpcScenario(resolve("scenarios/escort.test.json"));
  assert.equal(escort.name, "test-range-escort");
  assert.ok(escort.steps.some((step) => step.type === "capture-party"));
  assert.ok(escort.steps.some((step) => step.type === "wait-for-party"));

  const guard = loadNpcScenario(resolve("scenarios/gate-guard.test.json"));
  assert.equal(guard.name, "gate-guard-duty");
  assert.equal(guard.actor, "Bram");
  assert.equal(guard.loop, true);
  const lines = guard.steps.flatMap((step) => (step.type === "say" ? [step.message] : []));
  assert.equal(lines.length, 6);
  for (const line of lines) assert.doesNotThrow(() => assertPanelSpeechLine(line));

  // He paces the arrival road's FULL width (x 34..37),
  // not the single tile he used to shuffle between.
  const moves = guard.steps.flatMap((step) => (step.type === "move" ? [step.waypoint] : []));
  const columns = [...new Set(moves.map((waypoint) => waypoint.x))].sort((a, b) => a - b);
  assert.deepEqual(columns, [34, 37]);

  // Every line is earned by somebody walking into the same area at the gate.
  const zones = guard.steps.flatMap((step) =>
    step.type === "wait-for-zone-entry" ? [step.zone] : [],
  );
  assert.equal(zones.length, lines.length);
  for (const zone of zones) assert.deepEqual(zone, { x: 34, y: 49, w: 4, h: 5 });

  // THE facing contract, and the only mechanism available for it: there is no
  // turn primitive, so a waypoint's facing is whatever direction the leg into
  // it ran. Every move onto the post row is preceded by one on the pace row in
  // the same column, which makes the final leg due SOUTH.
  for (const [index, step] of guard.steps.entries()) {
    if (step.type !== "move" || step.waypoint.y !== 51) continue;
    const previous = guard.steps[index - 1];
    assert.ok(
      previous?.type === "move" &&
        previous.waypoint.x === step.waypoint.x &&
        previous.waypoint.y === step.waypoint.y - 1,
      `step ${index} settles on the post row without a southward leg into it`,
    );
  }
  // The loop boundary alternates like every other pair: the last block posts
  // east and the first posts west, so wrapping never sends him to the same
  // side twice and one full crossing separates consecutive lines.
  const postColumns = moves.filter((waypoint) => waypoint.y === 51).map((waypoint) => waypoint.x);
  assert.deepEqual(postColumns, [34, 37, 34, 37, 34, 37]);
  assert.ok(
    guard.steps.filter((step) => step.type === "wait").every((step) => step.durationMs === 20_000),
  );

  assert.throws(
    () => parseNpcScenario({ ...guard, steps: [{ type: "say", message: "" }] }),
    /non-empty string/,
  );
});

function scenarioPolicy(overrides: Partial<NpcScenarioRunPolicy> = {}): NpcScenarioRunPolicy {
  return {
    requireAudience: true,
    speechGapMs: null,
    startOffsetMs: null,
    npcPlayerUuids: new Set(["npc-wick"]),
    ...overrides,
  };
}

test("a zone-entry step greets an arrival and skips the sitting audience", async () => {
  const context = new RecordingContext();
  const loiterer = zonePlayer(1, "loiterer", "Loiterer", 35, 51);
  // Poll 1 seeds the loiterer as a resident; the arrival on poll 2 is the edge.
  context.nearbyProvider = (call) =>
    call < 2 ? [loiterer] : [loiterer, zonePlayer(2, "arrival", "Arrival", 36, 50)];
  const scenario = parseNpcScenario({
    version: 1,
    name: "crier",
    actor: "Lamplight Crier",
    steps: [
      {
        type: "wait-for-zone-entry",
        zone: { x: 34, y: 49, w: 4, h: 5 },
        timeoutMs: 1_000,
        pollIntervalMs: 1,
        onTimeout: "continue",
      },
      { type: "say", message: "Lamps up at dusk.", radiusPx: 160 },
    ],
  });

  await runNpcScenario(context, scenario, new AbortController().signal, scenarioPolicy());

  assert.ok(context.events.includes("checkpoint:zone:entered"));
  assert.ok(context.events.includes("say:Lamplight Crier:Lamps up at dusk."));
});

test("a zone-entry step ignores other cast members named by the run policy", async () => {
  const context = new RecordingContext();
  // Only another NPC ever stands in the zone; npcPlayerUuids must mask it.
  context.nearbyProvider = (call) => (call < 2 ? [] : [zonePlayer(9, "npc-wick", "Wick", 35, 50)]);
  const scenario = parseNpcScenario({
    version: 1,
    name: "crier",
    steps: [
      {
        type: "wait-for-zone-entry",
        zone: { x: 34, y: 49, w: 4, h: 5 },
        timeoutMs: 20,
        pollIntervalMs: 1,
        onTimeout: "continue",
      },
    ],
  });

  await runNpcScenario(context, scenario, new AbortController().signal, scenarioPolicy());

  assert.ok(context.events.includes("checkpoint:zone:timeout"));
  assert.equal(
    context.events.some((event) => event === "checkpoint:zone:entered"),
    false,
  );
});

test("a zone-entry step fails closed when its document says so", async () => {
  const context = new RecordingContext();
  context.nearbyProvider = () => [];
  const scenario = parseNpcScenario({
    version: 1,
    name: "crier",
    steps: [
      {
        type: "wait-for-zone-entry",
        zone: { x: 34, y: 49, w: 4, h: 5 },
        timeoutMs: 20,
        pollIntervalMs: 1,
        onTimeout: "fail",
      },
    ],
  });

  await assert.rejects(
    runNpcScenario(context, scenario, new AbortController().signal, scenarioPolicy()),
    /timed out waiting for someone to enter \(34, 49\) 4x5/u,
  );
});

test("the zone-entry parser rejects a zone that is not a rectangle of tiles", () => {
  const cases: unknown[] = [
    { x: -1, y: 0, w: 1, h: 1 },
    { x: 0, y: 0, w: 0, h: 1 },
    { x: 0, y: 0, w: 1, h: 0 },
    { x: 1.5, y: 0, w: 1, h: 1 },
    { x: 0, y: 0, w: 1 },
    "34,49,4,5",
  ];
  for (const zone of cases) {
    assert.throws(
      () =>
        parseNpcScenario({
          version: 1,
          name: "crier",
          steps: [{ type: "wait-for-zone-entry", zone, timeoutMs: 1_000 }],
        }),
      /step 0 zone/u,
      `zone ${JSON.stringify(zone)} should not parse`,
    );
  }
});

function zonePlayer(
  playerId: number,
  uuid: string,
  name: string,
  tileX: number,
  tileY: number,
): NearbyPlayer {
  return {
    playerId,
    uuid,
    name,
    position: { x: tileX * 32, y: tileY * 32 },
    distancePx: 0,
  };
}

function nearbyPlayer(
  playerId: number,
  uuid: string,
  name: string,
  distancePx: number,
): NearbyPlayer {
  return {
    playerId,
    uuid,
    name,
    position: { x: distancePx, y: 0 },
    distancePx,
  };
}
