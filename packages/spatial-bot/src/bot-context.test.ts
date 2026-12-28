import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_TIMER_DELAY_MS,
  NavigationError,
  RuntimeBotContext,
  waitForDuration,
  waypointToPixels,
  type BotRuntime,
  type DurationTimer,
  type RuntimeMoveResult,
  type TrackedPlayer,
  type WorldPoint,
} from "./bot-context.js";

class FakeRuntime implements BotRuntime {
  public position: WorldPoint = { x: 0, y: 0 };
  public players: TrackedPlayer[] = [];
  public queuedMoves: Array<{ result: RuntimeMoveResult; position?: WorldPoint }> = [];
  public moveCalls: WorldPoint[] = [];
  public pressedKeys: string[] = [];
  public cancelCount = 0;
  public driverSpeech: Array<{ message: string; author: string; radiusPx: number }> = [];
  public panelSpeech: string[] = [];

  public async getPosition(): Promise<WorldPoint> {
    return { ...this.position };
  }

  public async moveTo(target: WorldPoint): Promise<RuntimeMoveResult> {
    this.moveCalls.push(target);
    const queued = this.queuedMoves.shift();
    if (!queued) {
      this.position = { ...target };
      return { ...target, cancelled: false };
    }
    if (queued.position) this.position = { ...queued.position };
    return queued.result;
  }

  public async getNearbyPlayers(): Promise<TrackedPlayer[]> {
    return this.players;
  }

  public async say(message: string, author: string, radiusPx: number): Promise<void> {
    this.driverSpeech.push({ message, author, radiusPx });
  }

  public async sayViaPanel(message: string): Promise<void> {
    this.panelSpeech.push(message);
  }

  public async pressKey(key: string): Promise<void> {
    this.pressedKeys.push(key);
  }

  public async cancelMovement(): Promise<void> {
    this.cancelCount += 1;
  }
}

class HangingRuntime extends FakeRuntime {
  private resolveMove?: (result: RuntimeMoveResult) => void;

  public override async moveTo(target: WorldPoint): Promise<RuntimeMoveResult> {
    this.moveCalls.push(target);
    return new Promise<RuntimeMoveResult>((resolve) => {
      this.resolveMove = resolve;
    });
  }

  public override async cancelMovement(): Promise<void> {
    await super.cancelMovement();
    this.resolveMove?.({ ...this.position, cancelled: true });
  }
}

class NeverSettlingRuntime extends FakeRuntime {
  public override async moveTo(target: WorldPoint): Promise<RuntimeMoveResult> {
    this.moveCalls.push(target);
    return new Promise<RuntimeMoveResult>(() => undefined);
  }
}

class RejectingCancellationRuntime extends NeverSettlingRuntime {
  public override async cancelMovement(): Promise<void> {
    this.cancelCount += 1;
    throw new Error("movement cancellation unavailable");
  }
}

class ManualDurationTimer implements DurationTimer {
  public readonly scheduled: Array<{
    callback: () => void;
    delayMs: number;
    cancelled: boolean;
    fired: boolean;
  }> = [];
  public cancelCount = 0;

  public schedule(callback: () => void, delayMs: number): () => void {
    const entry = { callback, delayMs, cancelled: false, fired: false };
    this.scheduled.push(entry);
    return () => {
      if (entry.cancelled || entry.fired) return;
      entry.cancelled = true;
      this.cancelCount += 1;
    };
  }

  public fireNext(): void {
    const entry = this.scheduled.find((candidate) => !candidate.cancelled && !candidate.fired);
    if (!entry) throw new Error("No scheduled duration timer remains.");
    entry.fired = true;
    entry.callback();
  }

  public delays(): number[] {
    return this.scheduled.map((entry) => entry.delayMs);
  }
}

test("tile waypoints resolve to the center of the shipped 32px tile", () => {
  assert.deepEqual(waypointToPixels({ x: 10, y: 4, unit: "tile" }, 32), { x: 336, y: 144 });
  assert.deepEqual(waypointToPixels({ x: 10, y: 4, unit: "pixel" }, 16), { x: 10, y: 4 });
});

test("coordinate navigation records arrival at an exact waypoint", async () => {
  const runtime = new FakeRuntime();
  const checkpoints: string[] = [];
  const context = new RuntimeBotContext(runtime, {
    tileSizePx: 32,
    checkpointSink: ({ name }) => checkpoints.push(name),
  });

  const result = await context.moveTo(
    { name: "marker", x: 10, y: 4, unit: "tile" },
    {},
    new AbortController().signal,
  );

  assert.equal(result.status, "arrived");
  assert.equal(result.attempts, 1);
  assert.deepEqual(result.target, { x: 336, y: 144 });
  assert.deepEqual(checkpoints, ["navigation:attempt", "navigation:arrived"]);
});

test("navigation retries a cancelled off-target move with a recovery nudge", async () => {
  const runtime = new FakeRuntime();
  runtime.queuedMoves.push(
    { result: { x: 20, y: 0, cancelled: true }, position: { x: 20, y: 0 } },
    { result: { x: 100, y: 0, cancelled: false }, position: { x: 100, y: 0 } },
  );
  const context = new RuntimeBotContext(runtime);

  const result = await context.moveTo(
    { x: 100, y: 0, unit: "pixel" },
    { tolerancePx: 2, maxAttempts: 2 },
    new AbortController().signal,
  );

  assert.equal(result.attempts, 2);
  assert.deepEqual(runtime.pressedKeys, ["ArrowUp"]);
});

test("navigation fails with measured state after exhausting recovery", async () => {
  const runtime = new FakeRuntime();
  runtime.queuedMoves.push(
    { result: { x: 0, y: 0, cancelled: true } },
    { result: { x: 0, y: 0, cancelled: true } },
  );
  const context = new RuntimeBotContext(runtime);

  await assert.rejects(
    context.moveTo(
      { name: "blocked", x: 100, y: 0, unit: "pixel" },
      { tolerancePx: 2, maxAttempts: 2 },
      new AbortController().signal,
    ),
    (error: unknown) =>
      error instanceof NavigationError &&
      error.result.attempts === 2 &&
      error.result.distancePx === 100,
  );
});

test("a timed-out path is cancelled before navigation fails", async () => {
  const runtime = new HangingRuntime();
  const context = new RuntimeBotContext(runtime);

  await assert.rejects(
    context.moveTo(
      { name: "unreachable", x: 100, y: 0, unit: "pixel" },
      { timeoutMs: 5, maxAttempts: 1 },
      new AbortController().signal,
    ),
    NavigationError,
  );
  assert.equal(runtime.cancelCount, 1);
});

test("an aborted path that never settles remains unsafe for independent movement", async () => {
  const runtime = new NeverSettlingRuntime();
  const context = new RuntimeBotContext(runtime, { movementSettlementTimeoutMs: 1 });
  const controller = new AbortController();
  const moving = context.moveTo(
    { name: "interrupted", x: 100, y: 0, unit: "pixel" },
    { timeoutMs: 1_000, maxAttempts: 1 },
    controller.signal,
  );
  await Promise.resolve();
  controller.abort();

  await assert.rejects(
    moving,
    (error: unknown) =>
      error instanceof NavigationError && error.reason === "cancellation-unsettled",
  );
  assert.equal(runtime.cancelCount, 1);
  assert.equal(context.hasUnsettledMovement(), true);
});

test("a rejected cancellation marks the still-live move unsafe", async () => {
  const runtime = new RejectingCancellationRuntime();
  const context = new RuntimeBotContext(runtime, { movementSettlementTimeoutMs: 1 });
  const controller = new AbortController();
  const moving = context.moveTo(
    { name: "interrupted", x: 100, y: 0, unit: "pixel" },
    { timeoutMs: 1_000, maxAttempts: 1 },
    controller.signal,
  );
  await Promise.resolve();
  controller.abort();

  await assert.rejects(moving, /movement cancellation unavailable/u);
  assert.equal(runtime.cancelCount, 1);
  assert.equal(context.hasUnsettledMovement(), true);
});

test("long abortable waits are split at the platform timer boundary", async () => {
  const timer = new ManualDurationTimer();
  const waiting = waitForDuration(MAX_TIMER_DELAY_MS + 1_234, new AbortController().signal, timer);

  assert.deepEqual(timer.delays(), [MAX_TIMER_DELAY_MS]);
  timer.fireNext();
  assert.deepEqual(timer.delays(), [MAX_TIMER_DELAY_MS, 1_234]);
  timer.fireNext();

  assert.equal(await waiting, true);
  assert.equal(timer.cancelCount, 0);
});

test("aborting a chunked wait cancels its active remainder timer", async () => {
  const timer = new ManualDurationTimer();
  const controller = new AbortController();
  const waiting = waitForDuration(MAX_TIMER_DELAY_MS + 1, controller.signal, timer);

  assert.deepEqual(timer.delays(), [MAX_TIMER_DELAY_MS]);
  timer.fireNext();
  assert.deepEqual(timer.delays(), [MAX_TIMER_DELAY_MS, 1]);
  controller.abort();

  assert.equal(await waiting, false);
  assert.equal(timer.cancelCount, 1);
  assert.throws(() => timer.fireNext(), /No scheduled duration timer remains/u);
});

test("a zero-duration wait retains its scheduled completion semantics", async () => {
  const timer = new ManualDurationTimer();
  const waiting = waitForDuration(0, new AbortController().signal, timer);

  assert.deepEqual(timer.delays(), [0]);
  timer.fireNext();
  assert.equal(await waiting, true);
});

test("nearby-player observations are radius-filtered and distance-sorted", async () => {
  const runtime = new FakeRuntime();
  runtime.players = [
    { playerId: 3, uuid: "far", name: "Far", position: { x: 30, y: 0 } },
    { playerId: 2, uuid: "near", name: "Near", position: { x: 4, y: 3 } },
  ];
  const context = new RuntimeBotContext(runtime);

  const nearby = await context.getNearbyPlayers(10);
  assert.deepEqual(
    nearby.map(({ name, distancePx }) => ({ name, distancePx })),
    [{ name: "Near", distancePx: 5 }],
  );
  const matched = await context.waitForNearbyPlayers(
    { radiusPx: 10, timeoutMs: 50 },
    new AbortController().signal,
  );
  assert.equal(matched.status, "matched");
  assert.equal(matched.players[0]?.name, "Near");
});

test("production speech uses the panel without reaching direct driver speech", async () => {
  const runtime = new FakeRuntime();
  const context = new RuntimeBotContext(runtime, { speechTransport: "panel" });

  await context.say("Ordinary IC speech.", "Wick", 160);

  assert.deepEqual(runtime.panelSpeech, ["Ordinary IC speech."]);
  assert.deepEqual(runtime.driverSpeech, []);
});

test("test-room speech preserves the full driver author and radius contract", async () => {
  const runtime = new FakeRuntime();
  const context = new RuntimeBotContext(runtime);

  await context.say("Range check.", "Signal Crier", 240);

  assert.deepEqual(runtime.driverSpeech, [
    { message: "Range check.", author: "Signal Crier", radiusPx: 240 },
  ]);
  assert.deepEqual(runtime.panelSpeech, []);
});
