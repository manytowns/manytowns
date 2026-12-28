import type { Town } from "./town-lights.js";

export interface WorldPoint {
  x: number;
  y: number;
}

export interface Waypoint extends WorldPoint {
  name?: string;
  unit?: "pixel" | "tile";
}

export interface TrackedPlayer {
  playerId: number;
  uuid: string;
  name: string;
  position: WorldPoint;
}

export interface NearbyPlayer extends TrackedPlayer {
  distancePx: number;
}

export interface RuntimeMoveResult extends WorldPoint {
  cancelled: boolean;
}

export interface BotRuntime {
  getPosition(): Promise<WorldPoint>;
  moveTo(target: WorldPoint, speed?: number): Promise<RuntimeMoveResult>;
  getNearbyPlayers(): Promise<TrackedPlayer[]>;
  say(message: string, author: string, radiusPx: number): Promise<void>;
  sayViaPanel(message: string): Promise<void>;
  pressKey(key: string, durationMs: number, signal: AbortSignal): Promise<void>;
  cancelMovement(): Promise<void>;
  /** The room's shared variables, where the runtime can reach them. */
  readonly town?: Town;
}

export interface BotCheckpoint {
  name: string;
  at: string;
  details: Record<string, unknown>;
}

export interface NavigationOptions {
  speed?: number;
  tolerancePx?: number;
  timeoutMs?: number;
  maxAttempts?: number;
}

export interface NavigationResult {
  status: "arrived" | "aborted";
  position: WorldPoint;
  target: WorldPoint;
  attempts: number;
  distancePx: number;
}

export interface WaitForPlayersOptions {
  minimum?: number;
  radiusPx: number;
  timeoutMs: number;
  pollIntervalMs?: number;
}

export interface WaitForPlayersResult {
  status: "matched" | "timeout" | "aborted";
  players: NearbyPlayer[];
}

export interface BotContext {
  readonly town?: Town;
  getPosition(): Promise<WorldPoint>;
  moveTo(
    waypoint: Waypoint,
    options: NavigationOptions,
    signal: AbortSignal,
  ): Promise<NavigationResult>;
  getNearbyPlayers(radiusPx?: number): Promise<NearbyPlayer[]>;
  waitForNearbyPlayers(
    options: WaitForPlayersOptions,
    signal: AbortSignal,
  ): Promise<WaitForPlayersResult>;
  say(message: string, author: string, radiusPx: number): Promise<void>;
  pressKey(key: string, durationMs: number, signal: AbortSignal): Promise<void>;
  wait(durationMs: number, signal: AbortSignal): Promise<boolean>;
  checkpoint(name: string, details?: Record<string, unknown>): void;
}

export interface RuntimeBotContextOptions {
  tileSizePx?: number;
  checkpointSink?: (checkpoint: BotCheckpoint) => void;
  now?: () => Date;
  speechTransport?: "driver" | "panel";
  movementSettlementTimeoutMs?: number;
}

export interface DurationTimer {
  schedule(callback: () => void, delayMs: number): () => void;
}

export const MAX_TIMER_DELAY_MS = 2_147_483_647;

const systemDurationTimer: DurationTimer = {
  schedule(callback, delayMs) {
    const timeout = setTimeout(callback, delayMs);
    return () => clearTimeout(timeout);
  },
};

const RECOVERY_KEYS = ["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"] as const;

export class NavigationError extends Error {
  public constructor(
    message: string,
    public readonly result: Omit<NavigationResult, "status">,
    public readonly reason: "unreachable" | "cancellation-unsettled" = "unreachable",
  ) {
    super(message);
    this.name = "NavigationError";
  }
}

export class RuntimeBotContext implements BotContext {
  private readonly tileSizePx: number;
  private readonly checkpointSink: (checkpoint: BotCheckpoint) => void;
  private readonly now: () => Date;
  private readonly speechTransport: "driver" | "panel";
  private readonly movementSettlementTimeoutMs: number;
  private unsettledMovement: Promise<RuntimeMoveResult> | null = null;

  public constructor(
    private readonly runtime: BotRuntime,
    options: RuntimeBotContextOptions = {},
  ) {
    this.tileSizePx = options.tileSizePx ?? 32;
    assertPositive(this.tileSizePx, "tile size");
    this.checkpointSink = options.checkpointSink ?? (() => undefined);
    this.now = options.now ?? (() => new Date());
    this.speechTransport = options.speechTransport ?? "driver";
    this.movementSettlementTimeoutMs = options.movementSettlementTimeoutMs ?? 1_000;
    assertPositive(this.movementSettlementTimeoutMs, "movement settlement timeout");
  }

  public get town(): Town | undefined {
    return this.runtime.town;
  }

  public hasUnsettledMovement(): boolean {
    return this.unsettledMovement !== null;
  }

  public getPosition(): Promise<WorldPoint> {
    return this.runtime.getPosition();
  }

  public async moveTo(
    waypoint: Waypoint,
    options: NavigationOptions,
    signal: AbortSignal,
  ): Promise<NavigationResult> {
    const target = waypointToPixels(waypoint, this.tileSizePx);
    const tolerancePx = options.tolerancePx ?? Math.max(4, this.tileSizePx / 2 + 1);
    const timeoutMs = options.timeoutMs ?? 30_000;
    const maxAttempts = options.maxAttempts ?? 3;
    assertPositive(tolerancePx, "navigation tolerance");
    assertPositive(timeoutMs, "navigation timeout");
    assertPositiveInteger(maxAttempts, "navigation attempts");

    let position = await this.runtime.getPosition();
    let distancePx = distance(position, target);
    if (distancePx <= tolerancePx) {
      return { status: "arrived", position, target, attempts: 0, distancePx };
    }

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (signal.aborted) {
        return { status: "aborted", position, target, attempts: attempt - 1, distancePx };
      }

      this.checkpoint("navigation:attempt", {
        waypoint: waypoint.name,
        attempt,
        target,
        position,
      });
      const movePromise = this.runtime.moveTo(target, options.speed);
      const outcome = await waitForMove(movePromise, timeoutMs, signal);

      if (outcome.status === "timeout" || outcome.status === "aborted") {
        this.trackUnsettledMovement(movePromise);
        await this.runtime.cancelMovement();
        const settled = await waitForSettlement(movePromise, this.movementSettlementTimeoutMs);
        if (!settled) {
          position = await this.runtime.getPosition();
          distancePx = distance(position, target);
          throw new NavigationError(
            `Movement to ${waypoint.name ?? `(${target.x}, ${target.y})`} did not settle after cancellation.`,
            { position, target, attempts: attempt, distancePx },
            "cancellation-unsettled",
          );
        }
      }
      if (outcome.status === "rejected") {
        throw outcome.error;
      }

      position = await this.runtime.getPosition();
      distancePx = distance(position, target);
      if (distancePx <= tolerancePx) {
        this.checkpoint("navigation:arrived", {
          waypoint: waypoint.name,
          attempt,
          target,
          position,
          distancePx,
        });
        return { status: "arrived", position, target, attempts: attempt, distancePx };
      }
      if (outcome.status === "aborted" || signal.aborted) {
        return { status: "aborted", position, target, attempts: attempt, distancePx };
      }

      this.checkpoint("navigation:recovery", {
        waypoint: waypoint.name,
        attempt,
        reason: outcome.status === "timeout" ? "timeout" : "cancelled-or-off-target",
        position,
        distancePx,
      });
      if (attempt < maxAttempts) {
        const recoveryKey = RECOVERY_KEYS[(attempt - 1) % RECOVERY_KEYS.length];
        await this.runtime.pressKey(recoveryKey!, 80, signal);
      }
    }

    const result = { position, target, attempts: maxAttempts, distancePx };
    throw new NavigationError(
      `Could not reach ${waypoint.name ?? `(${target.x}, ${target.y})`} after ${maxAttempts} attempts; ` +
        `remaining distance ${distancePx.toFixed(1)}px.`,
      result,
    );
  }

  public async getNearbyPlayers(radiusPx = Number.POSITIVE_INFINITY): Promise<NearbyPlayer[]> {
    if (radiusPx < 0) {
      throw new Error(`Nearby-player radius must be non-negative, got ${radiusPx}.`);
    }
    const [position, players] = await Promise.all([
      this.runtime.getPosition(),
      this.runtime.getNearbyPlayers(),
    ]);
    return players
      .map((player) => ({ ...player, distancePx: distance(position, player.position) }))
      .filter((player) => player.distancePx <= radiusPx)
      .sort((left, right) => left.distancePx - right.distancePx || left.playerId - right.playerId);
  }

  private trackUnsettledMovement(movePromise: Promise<RuntimeMoveResult>): void {
    this.unsettledMovement = movePromise;
    void movePromise.then(
      () => {
        if (this.unsettledMovement === movePromise) this.unsettledMovement = null;
      },
      () => {
        if (this.unsettledMovement === movePromise) this.unsettledMovement = null;
      },
    );
  }

  public async waitForNearbyPlayers(
    options: WaitForPlayersOptions,
    signal: AbortSignal,
  ): Promise<WaitForPlayersResult> {
    const minimum = options.minimum ?? 1;
    const pollIntervalMs = options.pollIntervalMs ?? 250;
    assertPositiveInteger(minimum, "minimum nearby players");
    assertPositive(options.timeoutMs, "nearby-player timeout");
    assertPositive(pollIntervalMs, "nearby-player poll interval");

    const deadline = Date.now() + options.timeoutMs;
    let players: NearbyPlayer[] = [];
    while (!signal.aborted) {
      players = await this.getNearbyPlayers(options.radiusPx);
      if (players.length >= minimum) {
        this.checkpoint("players:matched", {
          minimum,
          radiusPx: options.radiusPx,
          players: players.map(({ playerId, name, distancePx }) => ({
            playerId,
            name,
            distancePx,
          })),
        });
        return { status: "matched", players };
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return { status: "timeout", players };
      }
      await this.wait(Math.min(pollIntervalMs, remainingMs), signal);
    }
    return { status: "aborted", players };
  }

  public say(message: string, author: string, radiusPx: number): Promise<void> {
    return this.speechTransport === "panel"
      ? this.runtime.sayViaPanel(message)
      : this.runtime.say(message, author, radiusPx);
  }

  public pressKey(key: string, durationMs: number, signal: AbortSignal): Promise<void> {
    return this.runtime.pressKey(key, durationMs, signal);
  }

  public wait(durationMs: number, signal: AbortSignal): Promise<boolean> {
    return waitForDuration(durationMs, signal);
  }

  public checkpoint(name: string, details: Record<string, unknown> = {}): void {
    this.checkpointSink({ name, at: this.now().toISOString(), details });
  }
}

export function waypointToPixels(waypoint: Waypoint, tileSizePx: number): WorldPoint {
  if (!Number.isFinite(waypoint.x) || !Number.isFinite(waypoint.y)) {
    throw new Error("Waypoint coordinates must be finite numbers.");
  }
  assertPositive(tileSizePx, "tile size");
  if (waypoint.unit === "pixel") {
    return { x: waypoint.x, y: waypoint.y };
  }
  return {
    x: (waypoint.x + 0.5) * tileSizePx,
    y: (waypoint.y + 0.5) * tileSizePx,
  };
}

export async function waitForDuration(
  durationMs: number,
  signal: AbortSignal,
  timer: DurationTimer = systemDurationTimer,
): Promise<boolean> {
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    throw new Error(`Wait duration must be non-negative, got ${durationMs}.`);
  }
  if (signal.aborted) {
    return false;
  }

  return new Promise<boolean>((resolve) => {
    let remainingMs = durationMs;
    let cancelCurrent: (() => void) | undefined;
    let settled = false;

    const finish = (completed: boolean): void => {
      if (settled) return;
      settled = true;
      cancelCurrent?.();
      cancelCurrent = undefined;
      signal.removeEventListener("abort", onAbort);
      resolve(completed);
    };
    const onAbort = () => {
      finish(false);
    };

    const scheduleNext = (): void => {
      if (signal.aborted) {
        finish(false);
        return;
      }
      const delayMs = Math.min(remainingMs, MAX_TIMER_DELAY_MS);
      remainingMs -= delayMs;
      cancelCurrent = timer.schedule(() => {
        cancelCurrent = undefined;
        if (remainingMs <= 0) finish(true);
        else scheduleNext();
      }, delayMs);
    };

    signal.addEventListener("abort", onAbort, { once: true });
    scheduleNext();
  });
}

function distance(left: WorldPoint, right: WorldPoint): number {
  return Math.hypot(left.x - right.x, left.y - right.y);
}

type MoveOutcome =
  | { status: "resolved"; result: RuntimeMoveResult }
  | { status: "rejected"; error: unknown }
  | { status: "timeout" }
  | { status: "aborted" };

async function waitForMove(
  movePromise: Promise<RuntimeMoveResult>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<MoveOutcome> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const deadline = new Promise<MoveOutcome>((resolve) => {
    timeout = setTimeout(() => resolve({ status: "timeout" }), timeoutMs);
    onAbort = () => resolve({ status: "aborted" });
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([
      movePromise.then<MoveOutcome, MoveOutcome>(
        (result) => ({ status: "resolved", result }),
        (error: unknown) => ({ status: "rejected", error }),
      ),
      deadline,
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

async function waitForSettlement(
  movePromise: Promise<RuntimeMoveResult>,
  timeoutMs: number,
): Promise<boolean> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      movePromise.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function assertPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive number, got ${value}.`);
  }
}

function assertPositiveInteger(value: number, label: string): void {
  assertPositive(value, label);
  if (!Number.isInteger(value)) {
    throw new Error(`${label} must be an integer, got ${value}.`);
  }
}
