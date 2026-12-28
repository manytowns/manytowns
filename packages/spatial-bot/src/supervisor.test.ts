import assert from "node:assert/strict";
import test from "node:test";
import { BotConfigurationError, CharacterBindingError } from "./bot-errors.js";
import type { NpcSession, NpcSessionLauncher } from "./npc-session.js";
import {
  LaunchSupersededError,
  type NpcRuntimeRepository,
  type NpcRuntimeRosterRow,
  type NpcRuntimeStatusPatch,
} from "./runtime-repository.js";
import { NpcSupervisor, type SupervisorClock, type SupervisorLogger } from "./supervisor.js";

const CRIER_SCENARIO = {
  version: 1,
  name: "Market crier",
  actor: "Market crier",
  loop: true,
  steps: [{ type: "wait", durationMs: 1_000 }],
};

function runtime(key: string, overrides: Partial<NpcRuntimeRosterRow> = {}): NpcRuntimeRosterRow {
  return {
    key,
    displayName: key.toUpperCase(),
    playerId: `player-${key}`,
    characterId: `character-${key}`,
    characterName: key.toUpperCase(),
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
    npcPlayerUuids: [`npc-${key}`],
    enabled: true,
    possessed: false,
    state: "stopped",
    configurationUpdatedAt: "2026-08-14T11:59:00.000Z",
    lastHeartbeatAt: null,
    lastError: null,
    restartCount: 0,
    ...overrides,
  };
}

function summonedRuntime(
  key: string,
  overrides: Partial<NpcRuntimeRosterRow> = {},
): NpcRuntimeRosterRow {
  return runtime(key, {
    // The summon's own window, alongside whatever schedule the runtime has.
    summonWindow: {
      startsAt: "2026-08-14T11:00:00.000Z",
      endsAt: "2026-08-14T13:00:00.000Z",
    },
    summonRestoresEnabled: false,
    stationX: 35,
    stationY: 51,
    stationFacing: "north",
    summonedByPlayerId: "player-summoner",
    ...overrides,
  });
}

class FakeRepository implements NpcRuntimeRepository {
  public scenarioDocuments = new Map<string, Record<string, unknown>>([
    ["wick-gate", CRIER_SCENARIO],
  ]);

  public async getScenarioDocument(key: string): Promise<Record<string, unknown> | null> {
    const error = this.scenarioErrors.get(key);
    if (error) throw error;
    return this.scenarioDocuments.get(key) ?? null;
  }

  public readonly updates: Array<{ key: string; patch: NpcRuntimeStatusPatch }> = [];
  public readonly scenarioErrors = new Map<string, Error>();
  public listError: Error | undefined;
  public updateHook: ((key: string, patch: NpcRuntimeStatusPatch) => Promise<void>) | undefined;

  public constructor(public rows: NpcRuntimeRosterRow[]) {}

  public async listRuntimes(): Promise<NpcRuntimeRosterRow[]> {
    if (this.listError) throw this.listError;
    return this.rows;
  }

  public async updateStatus(key: string, patch: NpcRuntimeStatusPatch): Promise<void> {
    await this.updateHook?.(key, patch);
    this.updates.push({ key, patch: { ...patch } });
    const row = this.rows.find((candidate) => candidate.key === key);
    if (!row) throw new Error(`missing row ${key}`);
    Object.assign(row, patch);
  }
}

class FakeClock implements SupervisorClock {
  public nowMs = Date.parse("2026-08-14T12:00:00.000Z");
  public rejectedTimeoutLabel: string | undefined;

  public now(): Date {
    return new Date(this.nowMs);
  }

  public advance(milliseconds: number): void {
    this.nowMs += milliseconds;
  }

  public sleep(_milliseconds: number, _signal: AbortSignal): Promise<void> {
    return Promise.resolve();
  }

  public withTimeout<T>(operation: Promise<T>, _milliseconds: number, label?: string): Promise<T> {
    if (label === this.rejectedTimeoutLabel) {
      void operation.catch(() => undefined);
      return Promise.reject(new Error(`fake ${label} timeout`));
    }
    return operation;
  }
}

class RecordingLogger implements SupervisorLogger {
  public readonly entries: Array<{
    level: "info" | "warn" | "error";
    message: string;
    details?: Record<string, unknown>;
  }> = [];

  public info(message: string, details?: Record<string, unknown>): void {
    this.entries.push({ level: "info", message, details });
  }

  public warn(message: string, details?: Record<string, unknown>): void {
    this.entries.push({ level: "warn", message, details });
  }

  public error(message: string, details?: Record<string, unknown>): void {
    this.entries.push({ level: "error", message, details });
  }
}

class FakeSession implements NpcSession {
  public readonly ready: Promise<void>;
  public readonly done: Promise<void>;
  public stopCount = 0;
  public walkOffCount = 0;
  public heartbeatCount = 0;
  public heartbeatError: Error | undefined;
  public walkOffError: Error | undefined;
  public readonly events: string[] = [];
  private readonly doneDeferred = deferred<void>();
  private walkOffDeferred: ReturnType<typeof deferred<void>> | undefined;

  public constructor(error?: Error, reachesReady = false) {
    this.ready = error && !reachesReady ? Promise.reject(error) : Promise.resolve();
    this.done = error ? Promise.reject(error) : this.doneDeferred.promise;
    void this.ready.catch(() => undefined);
    void this.done.catch(() => undefined);
  }

  public async heartbeat(): Promise<void> {
    this.heartbeatCount += 1;
    if (this.heartbeatError) throw this.heartbeatError;
  }

  public hangWalkOff(): void {
    this.walkOffDeferred = deferred<void>();
  }

  public async walkOff(): Promise<void> {
    this.walkOffCount += 1;
    this.events.push("walkOff");
    if (this.walkOffError) throw this.walkOffError;
    await this.walkOffDeferred?.promise;
  }

  public async stop(): Promise<void> {
    this.stopCount += 1;
    this.events.push("stop");
    this.walkOffDeferred?.resolve();
    this.doneDeferred.resolve();
  }
}

class FakeLauncher implements NpcSessionLauncher {
  public concurrencyCeiling = 4;
  public readonly launches: NpcRuntimeRosterRow[] = [];
  public readonly sessions = new Map<string, FakeSession[]>();
  public factory: (row: NpcRuntimeRosterRow, attempt: number) => FakeSession = () =>
    new FakeSession();
  public launchError: Error | undefined;

  public readonly registryScenarios: Array<unknown> = [];
  public readonly launchIds: Array<string | undefined> = [];

  public launch(
    row: NpcRuntimeRosterRow,
    registryScenario?: unknown,
    launchId?: string,
  ): NpcSession {
    if (this.launchError) throw this.launchError;
    this.launches.push(row);
    this.registryScenarios.push(registryScenario ?? null);
    this.launchIds.push(launchId);
    const prior = this.sessions.get(row.key) ?? [];
    const session = this.factory(row, prior.length);
    prior.push(session);
    this.sessions.set(row.key, prior);
    return session;
  }
}

function harness(
  rows: NpcRuntimeRosterRow[],
  options: ConstructorParameters<typeof NpcSupervisor>[4] = {},
) {
  const repository = new FakeRepository(rows);
  const launcher = new FakeLauncher();
  const clock = new FakeClock();
  const logger = new RecordingLogger();
  const supervisor = new NpcSupervisor(repository, launcher, clock, logger, options);
  return { repository, launcher, clock, logger, supervisor };
}

async function settle(supervisor: NpcSupervisor): Promise<void> {
  await Promise.resolve();
  await supervisor.settleBackground();
}

test("a fenced supervisor closes its session instead of merely forgetting it", async () => {
  const rows = [runtime("alpha")];
  const { supervisor, launcher, repository, logger, clock } = harness(rows);

  await supervisor.reconcileOnce();
  await settle(supervisor);
  const session = launcher.sessions.get("alpha")?.[0];
  assert.ok(session);
  assert.equal(session.stopCount, 0);

  // A newer launch took the runtime, so every further write from this one is
  // refused. The next heartbeat is what discovers it.
  repository.updateHook = async () => {
    throw new LaunchSupersededError("alpha");
  };

  clock.advance(15_000);
  await supervisor.reconcileOnce();
  await settle(supervisor);

  // Forgetting the runtime without closing the session would leave it standing in
  // the world as the NPC, overlapping the launch that now owns it — the exact
  // hazard the fence exists to prevent.
  assert.equal(session.stopCount, 1);
  assert.ok(logger.entries.some((entry) => entry.message.includes("owned by a newer launch")));
  await supervisor.shutdown();
});

test("N+1 enabled runtimes launch exactly the cap in deterministic key order", async () => {
  const rows = [runtime("charlie"), runtime("alpha"), runtime("bravo")];
  const { supervisor, launcher, repository, logger } = harness(rows, { cap: 2 });

  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.deepEqual(
    launcher.launches.map((row) => row.key),
    ["alpha", "bravo"],
  );
  assert.equal(rows.find((row) => row.key === "charlie")?.state, "stopped");
  assert.match(rows.find((row) => row.key === "charlie")?.lastError ?? "", /CHARLIE/);
  assert.ok(
    repository.updates.some(({ key, patch }) => key === "charlie" && patch.state === "stopped"),
  );
  const declined = logger.entries.find((entry) => entry.message.includes("cap declined"));
  assert.deepEqual(declined?.details?.declined, [{ key: "charlie", displayName: "CHARLIE" }]);
  await supervisor.shutdown();
});

test("a requested cap above four is clamped and logged", async () => {
  const rows = ["a", "b", "c", "d", "e"].map((key) => runtime(key));
  const { supervisor, launcher, logger } = harness(rows, { cap: 99 });

  await supervisor.reconcileOnce();

  assert.equal(launcher.launches.length, 4);
  assert.ok(
    logger.entries.some(
      (entry) =>
        entry.message.includes("hard ceiling") &&
        entry.details?.requestedCap === 99 &&
        entry.details?.effectiveCap === 4,
    ),
  );
  await supervisor.shutdown();
});

test("disabling one runtime stops only that session", async () => {
  const alpha = runtime("alpha");
  const bravo = runtime("bravo");
  const { supervisor, launcher } = harness([alpha, bravo]);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  const alphaSession = launcher.sessions.get("alpha")?.[0];
  const bravoSession = launcher.sessions.get("bravo")?.[0];
  assert.ok(alphaSession && bravoSession);

  alpha.enabled = false;
  await supervisor.reconcileOnce();

  assert.equal(alphaSession.stopCount, 1);
  assert.equal(alphaSession.walkOffCount, 0);
  assert.equal(bravoSession.stopCount, 0);
  assert.equal(alpha.state, "stopped");
  assert.equal(alpha.restartCount, 0);
  await supervisor.shutdown();
});

test("possession stops the session, blocks relaunch, and spends no restart budget", async () => {
  const wick = runtime("wick", { restartCount: 2 });
  const { supervisor, launcher, clock } = harness([wick]);
  // An inherited restart count buys back its backoff on adoption, so the first
  // launch waits out rung 2 (10s). The budget, not the possession behaviour, is
  // what this test is about — it just needs a live session to take the stage from.
  await supervisor.reconcileOnce();
  clock.advance(10_000);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  const session = launcher.sessions.get("wick")?.[0];
  assert.ok(session);

  // Taking the stage bumps the configuration revision too. The hard stop has to
  // win before that bookkeeping runs, or the revision reset would quietly
  // forgive a real prior failure on the way into possession.
  wick.possessed = true;
  wick.configurationUpdatedAt = "2026-08-14T12:05:00.000Z";
  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.equal(session.stopCount, 1);
  // The director inherits this very avatar, so no graceful walk-off: it would
  // make the NPC stroll away and reappear at its post a moment later.
  assert.equal(session.walkOffCount, 0);
  assert.equal(wick.state, "stopped");
  assert.equal(wick.restartCount, 2);

  // The seat stays empty for as long as the lease is held. A 5s roster poll that
  // relaunched here would put a bot on stage next to the director.
  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(launcher.launches.length, 1);
  await supervisor.shutdown();
});

test("a runtime found possessed at startup does not spend a retry on stale state", async () => {
  const wick = runtime("wick", { possessed: true, state: "running" });
  const { supervisor, launcher } = harness([wick]);

  await supervisor.reconcileOnce();
  await settle(supervisor);

  // Without the hard stop this reads as abandoned "running" state from a crashed
  // supervisor, which would burn a restart relaunching into the director's seat.
  assert.equal(launcher.launches.length, 0);
  assert.equal(wick.restartCount, 0);
  assert.equal(wick.state, "stopped");
  await supervisor.shutdown();
});

test("releasing possession lets the bot retake the stage", async () => {
  const wick = runtime("wick", { possessed: true });
  const { supervisor, launcher } = harness([wick]);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(launcher.launches.length, 0);

  wick.possessed = false;
  wick.configurationUpdatedAt = "2026-08-14T12:05:00.000Z";
  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.equal(launcher.launches.length, 1);
  assert.equal(wick.state, "running");
  await supervisor.shutdown();
});

test("audience or cadence configuration changes restart the affected session", async () => {
  const wick = runtime("wick");
  const { supervisor, launcher, repository } = harness([wick]);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  const firstSession = launcher.sessions.get("wick")?.[0];
  assert.ok(firstSession);

  repository.rows = [
    {
      ...wick,
      requireAudience: false,
      speechGapSeconds: 45,
      startOffsetSeconds: 10,
      npcPlayerUuids: ["npc-lookout", "npc-wick"],
    },
  ];
  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.equal(firstSession.stopCount, 1);
  assert.equal(launcher.launches.length, 2);
  assert.equal(launcher.launches[1]?.speechGapSeconds, 45);
  await supervisor.shutdown();
});

test("a configuration revision restarts the runtime with a fresh restart budget", async () => {
  const wick = runtime("wick");
  const { supervisor, launcher, repository, logger } = harness([wick]);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  const firstSession = launcher.sessions.get("wick")?.[0];
  assert.ok(firstSession);

  repository.rows = [
    {
      ...wick,
      // Simulate a late status PATCH from the pre-change session landing
      // after the manager reset. The new revision owns a fresh budget.
      state: "running",
      lastHeartbeatAt: "2026-08-14T12:00:30.000Z",
      lastError: "stale pre-change status",
      restartCount: 2,
      configurationUpdatedAt: "2026-08-14T12:01:00.000Z",
    },
  ];

  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.equal(firstSession.stopCount, 1);
  assert.equal(launcher.launches.length, 2);
  assert.ok(launcher.launchIds[1]);
  assert.notEqual(launcher.launchIds[0], launcher.launchIds[1]);
  assert.equal(repository.rows[0]?.state, "running");
  assert.equal(repository.rows[0]?.restartCount, 0);
  assert.equal(repository.rows[0]?.lastError, null);
  await supervisor.shutdown();
});

test("the launcher sets the hard ceiling on how many NPCs run at once", async () => {
  const rows = ["a", "b", "c", "d", "e", "f"].map((key) => runtime(key));
  const repository = new FakeRepository(rows);
  const launcher = new FakeLauncher();
  launcher.concurrencyCeiling = 5;
  const supervisor = new NpcSupervisor(
    repository,
    launcher,
    new FakeClock(),
    new RecordingLogger(),
    { cap: 100 },
  );

  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.equal(launcher.launches.length, 5);
  await supervisor.shutdown();
});

test("malformed scheduled and summoned windows never launch", async () => {
  const scheduled = runtime("scheduled", {
    scheduleWindow: { kind: "daily", startTime: "bad", endTime: "09:00" },
  });
  // A window IS the schedule now, so this is simply a scheduled runtime whose
  // window is open (12:00Z is 08:00 in the world zone). There is no longer such
  // a thing as an "always runtime with a window" to be invalid.
  const scheduledActive = runtime("scheduled-active", {
    scheduleWindow: { kind: "daily", startTime: "07:00", endTime: "09:00" },
  });
  // A station with no window is not a summon at all; the malformed case that
  // matters now is a window the evaluator cannot read.
  const summoned = summonedRuntime("summoned", {
    summonWindow: { startsAt: "not-a-time", endsAt: "2026-08-14T13:00:00.000Z" },
  });
  const always = runtime("always");
  const { supervisor, launcher, logger } = harness([summoned, scheduled, scheduledActive, always]);

  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.deepEqual(launcher.launches.map((row) => row.key).sort(), ["always", "scheduled-active"]);
  assert.equal(scheduled.state, "failed");
  assert.equal(summoned.state, "failed");
  assert.match(scheduled.lastError ?? "", /schedule window is invalid/u);
  assert.match(summoned.lastError ?? "", /schedule window is invalid/u);
  assert.equal(
    logger.entries.filter((entry) => entry.details?.reason === "invalid_schedule").length,
    2,
  );
  await supervisor.shutdown();
});

test("scheduled runtimes start, stop cleanly, and re-enter on later occurrences", async () => {
  const scheduled = runtime("scheduled", {
    scheduleWindow: { kind: "daily", startTime: "07:00", endTime: "09:00" },
  });
  const { supervisor, launcher, clock } = harness([scheduled]);

  await supervisor.reconcileOnce();
  await settle(supervisor);
  const firstSession = launcher.sessions.get("scheduled")?.[0];
  assert.ok(firstSession);
  assert.equal(scheduled.state, "running");

  clock.advance(60 * 60 * 1_000);
  await supervisor.reconcileOnce();
  assert.equal(firstSession.stopCount, 1);
  assert.equal(firstSession.walkOffCount, 0);
  assert.equal(scheduled.state, "stopped");
  assert.equal(scheduled.lastError, null);
  assert.equal(scheduled.restartCount, 0);

  await supervisor.reconcileOnce();
  assert.equal(launcher.launches.length, 1);

  clock.advance(22 * 60 * 60 * 1_000);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(launcher.launches.length, 2);
  assert.equal(scheduled.state, "running");
  await supervisor.shutdown();
});

test("summoned expiry walks back to entry spawn before stopping without a restart", async () => {
  const summoned = summonedRuntime("summoned");
  const { supervisor, launcher, clock } = harness([summoned]);

  await supervisor.reconcileOnce();
  await settle(supervisor);
  const session = launcher.sessions.get("summoned")?.[0];
  assert.ok(session);
  assert.equal(summoned.state, "running");

  clock.advance(60 * 60 * 1_000);
  await supervisor.reconcileOnce();
  await settle(supervisor);

  // The summon ended, so it walks off the post — and then stands its ordinary
  // shift, because nothing about that shift was ever overwritten. This is the
  // whole point of the overlay: expiry restores rather than terminates.
  assert.deepEqual(session.events, ["walkOff", "stop"]);
  assert.equal(summoned.restartCount, 0);
  assert.equal(launcher.launches.length, 2);
  assert.equal(summoned.state, "running");
  await supervisor.shutdown();
});

test("disablement preserves the failure record; only clearing is an explicit act", async () => {
  // An off-duty restore can disable a runtime seconds after it failed; the
  // error is the only evidence the summoner gets that the NPC never arrived.
  const failed = runtime("failed", {
    enabled: false,
    state: "failed",
    lastError: "Room access refused the character.",
    restartCount: 3,
  });
  const { supervisor, repository } = harness([failed]);
  await supervisor.reconcileOnce();

  assert.equal(failed.state, "stopped");
  assert.equal(failed.restartCount, 0);
  assert.equal(failed.lastError, "Room access refused the character.");
  assert.ok(repository.updates.every((update) => update.patch.lastError === undefined));
  await supervisor.shutdown();
});

test("an authored scenario is fetched through the api and handed to the launch", async () => {
  const authored = runtime("crier", { scenarioKey: "market-crier" });
  const { supervisor, launcher, repository } = harness([authored]);
  repository.scenarioDocuments.set("market-crier", CRIER_SCENARIO);

  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.equal(authored.state, "running");
  assert.equal(launcher.launches.length, 1);
  const passed = launcher.registryScenarios[0] as { name?: unknown } | null;
  assert.equal(passed?.name, "Market crier");
});

test("a disabled or deleted authored scenario fails the launch closed, by name", async () => {
  const authored = runtime("crier", { scenarioKey: "market-crier" });
  const { supervisor, launcher, clock } = harness([authored]);

  await supervisor.reconcileOnce();
  await settle(supervisor);
  // Exhaust the transient retry ladder; nothing may ever launch.
  for (const delay of [5_000, 10_000, 20_000, 20_000]) {
    clock.advance(delay);
    await supervisor.reconcileOnce();
    await settle(supervisor);
  }

  assert.equal(launcher.launches.length, 0);
  assert.equal(authored.state, "failed");
  assert.match(authored.lastError ?? "", /disabled or no longer exists/u);
});

test("a summon outranks an authored binding: no document needed, the post is stood", async () => {
  // The review's high finding: a summoned cast member bound to an authored
  // scenario must stand its post even when the scenario is withdrawn — the
  // summon-station behavior needs no document.
  const summoned = summonedRuntime("crier", { scenarioKey: "market-crier" });
  const { supervisor, launcher } = harness([summoned]);
  // Deliberately NO scenarioDocuments entry: withdrawn/deleted.

  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.equal(summoned.state, "running");
  assert.equal(launcher.launches.length, 1);
  assert.equal(launcher.registryScenarios[0], null);
});

test("a borrowed-off-duty summon expiry walks off with NO home relaunch", async () => {
  // The flagship restore case: the summon put an off-duty NPC on duty, so its
  // expiry owes the NPC its off-duty state back. Until the api's lazy restore
  // lands on the row, enabled still reads true — the pending flag on the wire
  // is what keeps the supervisor from relaunching the NPC at its home post for
  // those few seconds and then killing it abruptly.
  const summoned = summonedRuntime("summoned", { summonRestoresEnabled: true });
  const { supervisor, launcher, clock } = harness([summoned]);

  await supervisor.reconcileOnce();
  await settle(supervisor);
  const session = launcher.sessions.get("summoned")?.[0];
  assert.ok(session);
  assert.equal(summoned.state, "running");

  clock.advance(60 * 60 * 1_000);
  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.deepEqual(session.events, ["walkOff", "stop"]);
  assert.equal(launcher.launches.length, 1);
  assert.equal(summoned.state, "stopped");
  assert.equal(summoned.restartCount, 0);
  await supervisor.shutdown();
});

test("a summon ended early walks the NPC off instead of restarting it abruptly", async () => {
  const summoned = summonedRuntime("summoned");
  const { supervisor, launcher, repository } = harness([summoned]);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  const session = launcher.sessions.get("summoned")?.[0];
  assert.ok(session);

  const dismissed: NpcRuntimeRosterRow = {
    ...summoned,
    summonWindow: {
      startsAt: "2026-08-14T11:00:00.000Z",
      endsAt: "2026-08-14T11:59:59.000Z",
    },
    stationX: 36,
  };
  repository.rows = [dismissed];
  await supervisor.reconcileOnce();
  await settle(supervisor);

  // The station moved in the same poll that ended the summon. Duty is read
  // first, so this is a release from a post — a walk-off — and not the abrupt
  // stop an ordinary configuration change would earn. The runtime then stands
  // its own shift again, which it never stopped being entitled to.
  assert.deepEqual(session.events, ["walkOff", "stop"]);
  assert.equal(launcher.launches.length, 2);
  assert.equal(dismissed.state, "running");
  assert.equal(dismissed.lastError, null);
  await supervisor.shutdown();
});

test("a summon that opens and closes between polls never disturbs the standing runtime", async () => {
  const ordinary = runtime("fast-dismiss");
  const { supervisor, launcher, repository } = harness([ordinary]);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  const session = launcher.sessions.get("fast-dismiss")?.[0];
  assert.ok(session);

  // Spread the live row rather than building a fresh one: the api serves the
  // state the supervisor last persisted, so a fixture that resets it to
  // "stopped" would be testing a roster the api cannot produce.
  const dismissed: NpcRuntimeRosterRow = {
    ...ordinary,
    summonWindow: {
      startsAt: "2026-08-14T11:00:00.000Z",
      endsAt: "2026-08-14T11:59:59.000Z",
    },
    stationX: 35,
    stationY: 51,
    stationFacing: "north",
    summonedByPlayerId: "player-summoner",
  };
  repository.rows = [dismissed];
  await supervisor.reconcileOnce();
  await settle(supervisor);

  // The summon was written and spent before this runtime was ever polled, so
  // the NPC never left the spot it was already standing in. A post it never
  // took is not a configuration change: no walk-off, no stop, no relaunch.
  // Only a summon that is actually applying can move a runtime.
  assert.deepEqual(session.events, []);
  assert.equal(launcher.launches.length, 1);
  assert.equal(dismissed.state, "running");
  await supervisor.shutdown();
});

test("every station field participates in the active runtime fingerprint", async () => {
  const changes: Array<Partial<NpcRuntimeRosterRow>> = [
    { stationX: 36 },
    { stationY: 52 },
    { stationFacing: "west" },
  ];
  for (const change of changes) {
    const summoned = summonedRuntime("summoned");
    const { supervisor, launcher, repository } = harness([summoned]);
    await supervisor.reconcileOnce();
    await settle(supervisor);
    const firstSession = launcher.sessions.get("summoned")?.[0];
    assert.ok(firstSession);

    repository.rows = [{ ...summoned, ...change }];
    await supervisor.reconcileOnce();
    await settle(supervisor);

    assert.equal(firstSession.walkOffCount, 0);
    assert.equal(firstSession.stopCount, 1);
    assert.equal(launcher.launches.length, 2);
    await supervisor.shutdown();
  }
});

test("walk-off failure or timeout still stops an expired summoned session", async () => {
  for (const failure of ["error", "timeout"] as const) {
    const summoned = summonedRuntime(`summoned-${failure}`);
    const { supervisor, launcher, clock, logger } = harness([summoned]);
    await supervisor.reconcileOnce();
    await settle(supervisor);
    const session = launcher.sessions.get(summoned.key)?.[0];
    assert.ok(session);
    if (failure === "error") {
      session.walkOffError = new Error("entry path blocked");
    } else {
      session.hangWalkOff();
      clock.rejectedTimeoutLabel = "walk-off";
    }

    clock.advance(60 * 60 * 1_000);
    await supervisor.reconcileOnce();
    await settle(supervisor);

    // A failed or hung walk-off must never leave the session open. The stop is
    // unconditional; the relaunch that follows is the ordinary shift resuming.
    assert.deepEqual(session.events, ["walkOff", "stop"]);
    assert.equal(session.stopCount, 1);
    assert.equal(launcher.launches.length, 2);
    assert.equal(summoned.state, "running");
    assert.ok(logger.entries.some((entry) => entry.message.includes("walk-off failed")));
    await supervisor.shutdown();
  }
});

test("waiting for a schedule does not consume an existing restart budget", async () => {
  const scheduled = runtime("scheduled", {
    scheduleWindow: { kind: "daily", startTime: "09:00", endTime: "10:00" },
    state: "running",
    restartCount: 2,
  });
  const { supervisor, launcher, clock } = harness([scheduled]);

  await supervisor.reconcileOnce();
  assert.equal(launcher.launches.length, 0);
  assert.equal(scheduled.state, "stopped");
  assert.equal(scheduled.restartCount, 2);

  clock.advance(60 * 60 * 1_000);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(launcher.launches.length, 1);
  assert.equal(scheduled.restartCount, 2);
  assert.equal(scheduled.state, "running");
  await supervisor.shutdown();
});

test("a persisted terminal failure remains terminal across schedule transitions", async () => {
  const scheduled = runtime("scheduled", {
    scheduleWindow: { kind: "daily", startTime: "09:00", endTime: "10:00" },
    state: "failed",
    lastError: "Permanent character binding failure.",
    restartCount: 1,
  });
  const { supervisor, launcher, clock } = harness([scheduled]);

  await supervisor.reconcileOnce();
  assert.equal(scheduled.state, "failed");
  assert.equal(scheduled.lastError, "Permanent character binding failure.");
  assert.equal(scheduled.restartCount, 1);

  clock.advance(60 * 60 * 1_000);
  await supervisor.reconcileOnce();
  assert.equal(launcher.launches.length, 0);
  assert.equal(scheduled.state, "failed");
  await supervisor.shutdown();
});

test("transient failures back off for 5s, 10s, and 20s before give-up", async () => {
  const wick = runtime("wick");
  const { supervisor, launcher, repository, clock, logger } = harness([wick]);
  launcher.factory = (_row, attempt) => new FakeSession(new Error(`network failure ${attempt}`));

  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(launcher.launches.length, 1);
  assert.equal(wick.restartCount, 1);

  clock.advance(4_999);
  await supervisor.reconcileOnce();
  assert.equal(launcher.launches.length, 1);
  clock.advance(1);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(launcher.launches.length, 2);
  assert.equal(wick.restartCount, 2);

  clock.advance(10_000);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(launcher.launches.length, 3);
  assert.equal(wick.restartCount, 3);

  clock.advance(20_000);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(launcher.launches.length, 4);
  assert.equal(wick.state, "failed");
  assert.equal(wick.restartCount, 3);
  assert.ok(logger.entries.some((entry) => entry.message.includes("exhausted")));

  launcher.factory = () => new FakeSession();
  const rotated: NpcRuntimeRosterRow = {
    ...wick,
    state: "stopped",
    lastError: null,
    restartCount: 0,
    configurationUpdatedAt: "2026-08-14T12:01:00.000Z",
  };
  repository.rows = [rotated];
  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.equal(launcher.launches.length, 5);
  assert.equal(rotated.state, "running");
  assert.equal(rotated.restartCount, 0);
  assert.ok(logger.entries.some((entry) => entry.message.includes("revision cleared")));
  await supervisor.shutdown();
});

test("a per-runtime scenario fetch failure consumes retry budget without poisoning roster", async () => {
  const alpha = runtime("alpha", { scenarioKey: "gate-greeting" });
  const bravo = runtime("bravo");
  const { supervisor, launcher, repository, clock } = harness([alpha, bravo]);
  repository.scenarioErrors.set("gate-greeting", new Error("scenario service unavailable"));

  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.deepEqual(
    launcher.launches.map((row) => row.key),
    ["bravo"],
  );
  assert.equal(alpha.state, "stopped");
  assert.equal(alpha.restartCount, 1);
  assert.equal(alpha.lastError, "scenario service unavailable");
  assert.equal(bravo.state, "running");
  assert.equal(supervisor.health().healthy, true);

  repository.scenarioErrors.clear();
  repository.scenarioDocuments.set("gate-greeting", CRIER_SCENARIO);
  clock.advance(5_000);
  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.deepEqual(
    launcher.launches.map((row) => row.key),
    ["bravo", "alpha"],
  );
  assert.equal(alpha.state, "running");
  await supervisor.shutdown();
});

test("a permanent session error is terminal with zero retries", async () => {
  const wick = runtime("wick");
  const { supervisor, launcher, clock } = harness([wick]);
  launcher.factory = () =>
    new FakeSession(new BotConfigurationError("The NPC cannot be set up as it is."));

  await supervisor.reconcileOnce();
  await settle(supervisor);
  clock.advance(60_000);
  await supervisor.reconcileOnce();

  assert.equal(launcher.launches.length, 1);
  assert.equal(wick.state, "failed");
  assert.equal(wick.restartCount, 0);
  await supervisor.shutdown();
});

test("a new summon window clears the prior summon terminal and retry state", async () => {
  const summoned = summonedRuntime("summoned");
  const { supervisor, launcher, repository } = harness([summoned]);
  launcher.factory = () =>
    new FakeSession(new BotConfigurationError("The NPC cannot be set up as it is."));

  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(summoned.state, "failed");
  assert.equal(launcher.launches.length, 1);

  launcher.factory = () => new FakeSession();
  const sameSummonWithRosterPolicyChange: NpcRuntimeRosterRow = {
    ...summoned,
    npcPlayerUuids: ["npc-lookout", "npc-summoned"],
  };
  repository.rows = [sameSummonWithRosterPolicyChange];
  await supervisor.reconcileOnce();
  assert.equal(launcher.launches.length, 1);
  assert.equal(sameSummonWithRosterPolicyChange.state, "failed");

  const nextSummon: NpcRuntimeRosterRow = {
    ...sameSummonWithRosterPolicyChange,
    summonWindow: {
      startsAt: "2026-08-14T11:30:00.000Z",
      endsAt: "2026-08-14T13:30:00.000Z",
    },
    stationY: 52,
    summonedByPlayerId: "player-next-summoner",
  };
  repository.rows = [nextSummon];
  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.equal(launcher.launches.length, 2);
  assert.equal(nextSummon.state, "running");
  assert.equal(nextSummon.lastError, null);
  assert.equal(nextSummon.restartCount, 0);
  await supervisor.shutdown();
});

test("a new summon does not inherit a pending transient retry delay", async () => {
  const summoned = summonedRuntime("summoned");
  const { supervisor, launcher, repository } = harness([summoned]);
  launcher.factory = () => new FakeSession(new Error("temporary network failure"));

  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(summoned.state, "stopped");
  assert.equal(summoned.restartCount, 1);

  launcher.factory = () => new FakeSession();
  const nextSummon: NpcRuntimeRosterRow = {
    ...summoned,
    summonWindow: {
      startsAt: "2026-08-14T11:30:00.000Z",
      endsAt: "2026-08-14T13:30:00.000Z",
    },
  };
  repository.rows = [nextSummon];
  await supervisor.reconcileOnce();
  await settle(supervisor);

  assert.equal(launcher.launches.length, 2);
  assert.equal(nextSummon.state, "running");
  assert.equal(nextSummon.restartCount, 0);
  await supervisor.shutdown();
});

test("a disabled conscious-production flag persists a permanent refusal", async () => {
  const wick = runtime("wick");
  const { supervisor, launcher, clock } = harness([wick]);
  launcher.launchError = new BotConfigurationError(
    "Set SPATIAL_BOT_ALLOW_NON_TEST_NPC=true before enabling production NPCs.",
  );

  await supervisor.reconcileOnce();
  clock.advance(60_000);
  await supervisor.reconcileOnce();

  assert.equal(launcher.launches.length, 0);
  assert.equal(wick.state, "failed");
  assert.equal(wick.restartCount, 0);
  assert.match(wick.lastError ?? "", /SPATIAL_BOT_ALLOW_NON_TEST_NPC=true/u);
  await supervisor.shutdown();
});

test("an exact-character binding failure is terminal with zero retries", async () => {
  const wick = runtime("wick");
  const { supervisor, launcher, clock } = harness([wick]);
  launcher.factory = () =>
    new FakeSession(new CharacterBindingError("Configured character Wick is unavailable."));

  await supervisor.reconcileOnce();
  await settle(supervisor);
  clock.advance(60_000);
  await supervisor.reconcileOnce();

  assert.equal(launcher.launches.length, 1);
  assert.equal(wick.state, "failed");
  assert.equal(wick.restartCount, 0);
  await supervisor.shutdown();
});

test("a runtime bound to a non-NPC player is refused before launch", async () => {
  const impostor = runtime("impostor", { playerIsNpc: false });
  const { supervisor, launcher, logger } = harness([impostor]);

  await supervisor.reconcileOnce();

  assert.equal(launcher.launches.length, 0);
  assert.equal(impostor.state, "failed");
  assert.equal(impostor.lastError, "The bound player has is_npc=false; refusing to launch it.");
  assert.ok(logger.entries.some((entry) => entry.details?.reason === "player_not_npc"));
  await supervisor.shutdown();
});

test("successful bounded heartbeats and sanitized failures are persisted", async () => {
  const wick = runtime("wick");
  const { supervisor, launcher, clock, repository } = harness([wick]);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  const session = launcher.sessions.get("wick")?.[0];
  assert.ok(session);
  assert.ok(
    repository.updates.some(
      ({ patch }) => patch.state === "running" && patch.lastHeartbeatAt !== undefined,
    ),
  );

  clock.advance(15_000);
  await supervisor.reconcileOnce();
  assert.equal(session.heartbeatCount, 1);
  const healthyHeartbeat = wick.lastHeartbeatAt;
  assert.equal(healthyHeartbeat, clock.now().toISOString());

  session.heartbeatError = new Error(
    "socket failed\nAuthorization: Bearer secret-value; password=hunter2 cookie=session-cookie",
  );
  clock.advance(15_000);
  await supervisor.reconcileOnce();

  assert.equal(session.stopCount, 1);
  assert.equal(wick.state, "stopped");
  assert.equal(wick.restartCount, 1);
  assert.doesNotMatch(wick.lastError ?? "", /secret-value|hunter2|session-cookie|\n/u);
  assert.match(wick.lastError ?? "", /authorization=\[redacted\]/u);
  assert.ok(
    repository.updates.some(
      ({ patch }) => patch.lastError !== undefined && patch.restartCount === 1,
    ),
  );
  await supervisor.shutdown();
});

test("session completion cannot race a late running status over failure", async () => {
  const wick = runtime("wick");
  const { supervisor, launcher, repository } = harness([wick]);
  const releaseRunning = deferred<void>();
  let runningWriteStarted = false;
  repository.updateHook = async (_key, patch) => {
    if (patch.state === "running") {
      runningWriteStarted = true;
      await releaseRunning.promise;
    }
  };
  launcher.factory = () => new FakeSession(new Error("crashed after readiness"), true);

  await supervisor.reconcileOnce();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(runningWriteStarted, true);
  assert.equal(
    repository.updates.some(({ patch }) => patch.state === "stopped"),
    false,
  );

  releaseRunning.resolve();
  await settle(supervisor);

  assert.equal(wick.state, "stopped");
  assert.equal(wick.restartCount, 1);
  assert.equal(repository.updates.at(-1)?.patch.state, "stopped");
  await supervisor.shutdown();
});

test("stale starting or running state is recorded without consuming a retry", async () => {
  // A supervisor restart is evidence about the supervisor, not about the NPC.
  // Charging a rung here spent the runtime's budget on deploys, OOM kills, and
  // crash loops — four restarts of this process retired a healthy cast member.
  // The inherited backoff is still honoured, so a wedged NPC gains nothing.
  const wick = runtime("wick", { state: "running", restartCount: 1 });
  const { supervisor, launcher, clock } = harness([wick]);

  await supervisor.reconcileOnce();
  assert.equal(launcher.launches.length, 0);
  assert.equal(wick.state, "stopped");
  assert.equal(wick.restartCount, 1);
  assert.match(String(wick.lastError), /stale persisted state/u);
  clock.advance(5_000);
  await supervisor.reconcileOnce();
  assert.equal(launcher.launches.length, 1);
  await supervisor.shutdown();
});

test("sustained uptime resets a spent restart budget", async () => {
  // Without this the budget is a LIFETIME budget: an NPC that stumbles once a
  // month retires on the fourth month, because every heartbeat re-persists the
  // count it inherited.
  const wick = runtime("wick", { restartCount: 2, lastError: "earlier trouble" });
  const { supervisor, launcher, clock } = harness([wick]);

  // Adoption installs the inherited backoff first; the launch waits it out.
  await supervisor.reconcileOnce();
  clock.advance(10_000);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(launcher.launches.length, 1);
  assert.equal(wick.restartCount, 2);

  // One heartbeat before the ladder has elapsed: the count must stand, or a
  // session that dies at 20s would get a fresh three rungs every time.
  clock.advance(15_000);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(wick.restartCount, 2);

  // Past 35s of proven uptime (5 + 10 + 20), the budget is returned.
  clock.advance(25_000);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(wick.restartCount, 0);
  assert.equal(wick.state, "running");
  await supervisor.shutdown();
});

test("a supervisor restart re-arms the backoff for an inherited restart count", async () => {
  // The clean shutdown path nulls lastError while preserving the count, so a
  // rebuild gated on lastError relaunched instantly at an inherited count —
  // straight into a platform that is usually still coming up after a deploy.
  const wick = runtime("wick", { state: "stopped", restartCount: 2, lastError: null });
  const { supervisor, launcher, clock } = harness([wick]);

  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(launcher.launches.length, 0);

  clock.advance(9_999);
  await supervisor.reconcileOnce();
  assert.equal(launcher.launches.length, 0);
  clock.advance(1);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  assert.equal(launcher.launches.length, 1);
  await supervisor.shutdown();
});

test("a roster read failure stops all active sessions fail-closed", async () => {
  const { supervisor, launcher, repository } = harness([runtime("alpha"), runtime("bravo")]);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  repository.listError = new Error("roster offline");

  assert.equal(await supervisor.reconcileOnce(), false);

  assert.equal(launcher.sessions.get("alpha")?.[0]?.stopCount, 1);
  assert.equal(launcher.sessions.get("bravo")?.[0]?.stopCount, 1);
  assert.equal(supervisor.health().healthy, false);
  await supervisor.shutdown();
});

test("clean shutdown closes sessions and persists stopped state", async () => {
  const wick = runtime("wick");
  const { supervisor, launcher, repository } = harness([wick]);
  await supervisor.reconcileOnce();
  await settle(supervisor);
  const session = launcher.sessions.get("wick")?.[0];
  assert.ok(session);

  await supervisor.shutdown();

  assert.equal(session.stopCount, 1);
  assert.equal(wick.state, "stopped");
  assert.equal(wick.lastError, null);
  assert.equal(repository.updates.at(-1)?.patch.state, "stopped");
});

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
