import { randomUUID } from "node:crypto";
import { PermanentBotSessionError } from "./bot-errors.js";
import {
  NPC_WALK_OFF_TIMEOUT_MS,
  type NpcSession,
  type NpcSessionLauncher,
} from "./npc-session.js";
import { parseNpcScenario, type NpcScenario } from "./scenario.js";
import {
  LaunchSupersededError,
  type NpcRuntimeRepository,
  type NpcRuntimeRosterRow,
  type NpcRuntimeStatusPatch,
} from "./runtime-repository.js";
import { evaluateNpcDuty } from "./npc-schedule.js";

const DEFAULT_NPC_CONCURRENCY_CAP = 20;
export const NPC_ROSTER_POLL_INTERVAL_MS = 5_000;
export const NPC_HEARTBEAT_INTERVAL_MS = 15_000;
export const NPC_HEARTBEAT_TIMEOUT_MS = 5_000;
export const NPC_RESTART_DELAYS_MS = [5_000, 10_000, 20_000] as const;
export { NPC_WALK_OFF_TIMEOUT_MS } from "./npc-session.js";

const MAX_PERSISTED_ERROR_LENGTH = 1_000;

export interface SupervisorLogger {
  info(message: string, details?: Record<string, unknown>): void;
  warn(message: string, details?: Record<string, unknown>): void;
  error(message: string, details?: Record<string, unknown>): void;
}

export interface SupervisorClock {
  now(): Date;
  sleep(milliseconds: number, signal: AbortSignal): Promise<void>;
  withTimeout<T>(operation: Promise<T>, milliseconds: number, label?: string): Promise<T>;
}

export interface NpcSupervisorOptions {
  cap?: number;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  restartDelaysMs?: readonly number[];
}

export interface NpcSupervisorHealth {
  healthy: boolean;
  lastSuccessfulRosterPollAt: string | null;
  activeSessions: number;
}

interface ManagedRuntime {
  row: NpcRuntimeRosterRow;
  /** Fence claimed before this session was created; every report presents it. */
  launchId: string;
  session: NpcSession;
  phase: "starting" | "running";
  restartCount: number;
  /** When this session first reported ready; null until it does. Drives the
   *  budget reset, which is earned by proven uptime rather than by a launch. */
  readyAtMs: number | null;
  lastHeartbeatAtMs: number;
  statusTail: Promise<void>;
}

interface RetryPlan {
  dueAtMs: number;
  restartCount: number;
  summonFingerprint: string | null;
}

export class SystemSupervisorClock implements SupervisorClock {
  public now(): Date {
    return new Date();
  }

  public sleep(milliseconds: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(finish, milliseconds);
      function finish(): void {
        signal.removeEventListener("abort", finish);
        clearTimeout(timer);
        resolve();
      }
      signal.addEventListener("abort", finish, { once: true });
    });
  }

  public async withTimeout<T>(
    operation: Promise<T>,
    milliseconds: number,
    label = "operation",
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`NPC ${label} timed out before its deadline.`)),
        milliseconds,
      );
    });
    try {
      return await Promise.race([operation, deadline]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export class NpcSupervisor {
  private readonly cap: number;
  private readonly pollIntervalMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly restartDelaysMs: readonly number[];
  private readonly managed = new Map<string, ManagedRuntime>();
  private readonly retries = new Map<string, RetryPlan>();
  private readonly terminal = new Set<string>();
  private readonly terminalSummonFingerprints = new Map<string, string>();
  private readonly configurationRevisions = new Map<string, string>();
  private readonly seen = new Set<string>();
  /**
   * Keys whose last reconcile had them standing a summon. Leaving a schedule is
   * an ordinary shift ending; being released from a post is what earns a
   * graceful walk-off, and only the previous duty distinguishes the two.
   */
  private readonly standingSummon = new Set<string>();
  private readonly background = new Set<Promise<void>>();
  private lastSuccessfulRosterPollAt: Date | null = null;
  private rosterHealthy = false;
  private declinedSignature = "";
  private shuttingDown = false;
  private shutdownPromise: Promise<void> | undefined;

  public constructor(
    private readonly repository: NpcRuntimeRepository,
    private readonly launcher: NpcSessionLauncher,
    private readonly clock: SupervisorClock,
    private readonly logger: SupervisorLogger,
    options: NpcSupervisorOptions = {},
  ) {
    const requestedCap = options.cap ?? DEFAULT_NPC_CONCURRENCY_CAP;
    if (!Number.isSafeInteger(requestedCap) || requestedCap <= 0) {
      throw new Error(`NPC supervisor cap must be a positive integer, got ${requestedCap}.`);
    }
    this.cap = Math.min(requestedCap, launcher.concurrencyCeiling);
    if (requestedCap > launcher.concurrencyCeiling) {
      this.logger.warn("NPC supervisor cap was clamped to the hard ceiling.", {
        requestedCap,
        effectiveCap: this.cap,
      });
    }
    this.pollIntervalMs = options.pollIntervalMs ?? NPC_ROSTER_POLL_INTERVAL_MS;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? NPC_HEARTBEAT_INTERVAL_MS;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? NPC_HEARTBEAT_TIMEOUT_MS;
    this.restartDelaysMs = options.restartDelaysMs ?? NPC_RESTART_DELAYS_MS;
    assertPositive(this.pollIntervalMs, "roster poll interval");
    assertPositive(this.heartbeatIntervalMs, "heartbeat interval");
    assertPositive(this.heartbeatTimeoutMs, "heartbeat timeout");
    if (this.restartDelaysMs.length === 0) {
      throw new Error("NPC supervisor requires at least one restart delay.");
    }
    this.restartDelaysMs.forEach((delay) => assertPositive(delay, "restart delay"));
  }

  public async run(signal: AbortSignal): Promise<void> {
    try {
      while (!signal.aborted && !this.shuttingDown) {
        await this.reconcileOnce();
        if (!signal.aborted && !this.shuttingDown) {
          await this.clock.sleep(this.pollIntervalMs, signal);
        }
      }
    } finally {
      await this.shutdown();
    }
  }

  public async reconcileOnce(): Promise<boolean> {
    if (this.shuttingDown) return false;
    let rows: NpcRuntimeRosterRow[];
    try {
      rows = [...(await this.repository.listRuntimes())].sort((left, right) =>
        left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
      );
      this.rosterHealthy = true;
      this.lastSuccessfulRosterPollAt = this.clock.now();
    } catch (error) {
      this.rosterHealthy = false;
      const reason = sanitizeError(error);
      this.logger.error("NPC roster read failed; stopping every session fail-closed.", {
        error: reason,
      });
      this.retries.clear();
      await Promise.all(
        [...this.managed.keys()].map((key) =>
          this.stopManaged(key, `Roster unavailable: ${reason}`, false),
        ),
      );
      return false;
    }

    const rowByKey = new Map(rows.map((row) => [row.key, row]));
    await Promise.all(
      [...this.managed.keys()]
        .filter((key) => !rowByKey.has(key))
        .map((key) => this.stopManaged(key, "Runtime was removed from the roster.", false)),
    );
    for (const key of this.configurationRevisions.keys()) {
      if (rowByKey.has(key)) continue;
      this.configurationRevisions.delete(key);
      this.retries.delete(key);
      this.terminal.delete(key);
      this.terminalSummonFingerprints.delete(key);
      this.standingSummon.delete(key);
      this.seen.delete(key);
    }

    const eligible: NpcRuntimeRosterRow[] = [];
    for (const row of rows) {
      const managed = this.managed.get(row.key);
      const summonFingerprint = summonDesiredStateFingerprint(row);
      const previousConfigurationRevision = this.configurationRevisions.get(row.key);
      this.configurationRevisions.set(row.key, row.configurationUpdatedAt);
      if (row.possessed) {
        // A director holds the stage: stand aside before any other rule runs.
        // This outranks `enabled`, the lifecycle window, and the retry ladder
        // because none of those describe a runtime that is deliberately not
        // being driven by a bot.
        //
        // Three deliberate omissions. Restart budget is left alone — the bot is
        // not failing, and forgiving a real prior failure here would let a
        // release silently resurrect a runtime that had already exhausted its
        // retries. `terminal`/`retries` are left alone for the same reason. And
        // the session is closed abruptly rather than walked off, because the
        // director inherits this very avatar: a walk-off would make the NPC
        // stroll away and reappear at its post a moment later.
        //
        // The status write is a disclaiming reservation, so it lands even when
        // the manager already claimed the fence out from under this launch.
        await this.stopManaged(row.key, null, false);
        await this.ensureStatus(row, { state: "stopped" });
        this.seen.add(row.key);
        continue;
      }
      if (
        previousConfigurationRevision !== undefined &&
        previousConfigurationRevision !== row.configurationUpdatedAt
      ) {
        this.terminal.delete(row.key);
        this.retries.delete(row.key);
        this.terminalSummonFingerprints.delete(row.key);
        // A pre-change session can report status after the manager commits a
        // new desired revision. Reset every revision transition, not only a
        // locally tracked retry, so that late status cannot carry an old
        // restart budget into the replacement launch.
        await this.ensureStatus(row, {
          state: "stopped",
          lastHeartbeatAt: null,
          lastError: null,
          restartCount: 0,
        });
        this.logger.info("NPC configuration revision cleared the prior runtime state.", {
          key: row.key,
          displayName: row.displayName,
        });
      }
      if (!row.enabled) {
        this.terminal.delete(row.key);
        this.terminalSummonFingerprints.delete(row.key);
        this.retries.delete(row.key);
        await this.stopManaged(row.key, null, true);
        // lastError deliberately survives disablement. An NPC can be taken off
        // duty BY automation (the summon off-duty restore) seconds after it
        // failed, and the error record is the only evidence the staffer who
        // summoned it gets. Clearing it is an explicit staff act
        // (clear-failure) or a successful launch, never a duty change.
        await this.ensureStatus(row, {
          state: "stopped",
          restartCount: 0,
        });
        this.seen.add(row.key);
        continue;
      }

      const retry = this.retries.get(row.key);
      if (
        summonFingerprint !== null &&
        ((this.terminal.has(row.key) &&
          this.terminalSummonFingerprints.get(row.key) !== summonFingerprint) ||
          (retry !== undefined && retry.summonFingerprint !== summonFingerprint))
      ) {
        this.terminal.delete(row.key);
        this.terminalSummonFingerprints.delete(row.key);
        this.retries.delete(row.key);
        await this.ensureStatus(row, {
          state: "stopped",
          lastError: null,
          restartCount: 0,
        });
        this.logger.info("A new NPC summon cleared the prior attempt's failure state.", {
          key: row.key,
          displayName: row.displayName,
        });
      }

      if (!this.seen.has(row.key) && row.state === "failed") {
        this.seen.add(row.key);
        this.terminal.add(row.key);
        if (summonFingerprint !== null) {
          this.terminalSummonFingerprints.set(row.key, summonFingerprint);
        }
        this.logger.warn("Enabled NPC runtime remains in its persisted failed state.", {
          key: row.key,
          displayName: row.displayName,
        });
      }
      if (this.terminal.has(row.key)) continue;

      const duty = evaluateNpcDuty(
        row.scheduleWindow,
        row.summonWindow,
        this.clock.now(),
        row.summonRestoresEnabled,
      );
      if (duty === "invalid") {
        await this.stopManaged(row.key, null, false);
        await this.markPermanent(
          row,
          "The configured schedule window is invalid; refusing to launch it.",
          "invalid_schedule",
        );
        continue;
      }
      if (!row.playerIsNpc) {
        await this.stopManaged(row.key, null, false);
        await this.markPermanent(
          row,
          "The bound player has is_npc=false; refusing to launch it.",
          "player_not_npc",
        );
        continue;
      }

      if (!this.seen.has(row.key)) {
        this.seen.add(row.key);
        if (row.state === "starting" || row.state === "running") {
          if (duty === "active" || duty === "summoned") {
            // Record the stale fence WITHOUT charging a rung. This supervisor
            // restarting is evidence about the supervisor, not about the NPC:
            // a deploy, an OOM kill, or a crash loop would otherwise spend the
            // runtime's budget on something it did not do, and four restarts
            // of this process retire a cast member that never misbehaved.
            // The runtime still waits out the backoff its inherited count
            // earned, so a genuinely wedged NPC does not gain a free relaunch.
            await this.safePersistStatus(row, {
              launchId: randomUUID(),
              reserveLaunch: true,
              state: "stopped",
              lastError: sanitizeError(
                `Supervisor found stale persisted state ${JSON.stringify(row.state)} on startup.`,
              ),
              restartCount: row.restartCount,
            });
            if (row.restartCount > 0) {
              this.retries.set(row.key, {
                restartCount: row.restartCount,
                summonFingerprint,
                dueAtMs:
                  this.clock.now().valueOf() +
                  this.restartDelaysMs[
                    Math.min(row.restartCount - 1, this.restartDelaysMs.length - 1)
                  ]!,
              });
            }
          }
        } else if (row.restartCount > 0) {
          // Rebuilt from the COUNT alone, deliberately not gated on lastError:
          // the clean shutdown path nulls lastError while preserving the count
          // (see stopManaged), so requiring both made every scripted restart
          // relaunch immediately at an inherited count — straight back into a
          // platform that is usually still coming up, spending the next rung
          // on the restart itself.
          this.retries.set(row.key, {
            restartCount: row.restartCount,
            summonFingerprint,
            dueAtMs:
              this.clock.now().valueOf() +
              this.restartDelaysMs[
                Math.min(row.restartCount - 1, this.restartDelaysMs.length - 1)
              ]!,
          });
        }
      }

      if (duty === "inactive") {
        // A walk-off is only right when the runtime was standing a post it has
        // now been released from. Leaving a schedule window is an ordinary
        // shift ending, and the previous duty is what says which happened.
        const shouldWalkOff = managed !== undefined && this.standingSummon.has(row.key);
        this.standingSummon.delete(row.key);
        await this.stopManaged(row.key, null, false, shouldWalkOff);
        await this.ensureStatus(row, { state: "stopped" });
        continue;
      }

      // A summon starting or ending changes which scenario this runtime should
      // be running — the station one, or its own. Neither row changed, only the
      // clock, so the fingerprint below cannot see it. Leaving a post earns the
      // graceful walk-off; taking one does not.
      const wasSummoned = this.standingSummon.has(row.key);
      const isSummoned = duty === "summoned";
      if (managed && wasSummoned !== isSummoned) {
        await this.stopManaged(row.key, null, false, wasSummoned);
      }
      if (isSummoned) this.standingSummon.add(row.key);
      else this.standingSummon.delete(row.key);

      // Evaluate inactive summoned windows before treating a changed endsAt or
      // station as an ordinary configuration restart. This is the only safe
      // transition that receives a graceful walk-off.
      if (
        managed &&
        runtimeFingerprint(managed.row, isSummoned) !== runtimeFingerprint(row, isSummoned)
      ) {
        await this.stopManaged(row.key, "Runtime configuration changed.", false);
      } else if (managed) {
        managed.row = row;
      }
      if (!this.terminal.has(row.key)) eligible.push(row);
    }

    const desired = eligible.slice(0, this.cap);
    const desiredKeys = new Set(desired.map((row) => row.key));
    await Promise.all(
      [...this.managed.keys()]
        .filter((key) => !desiredKeys.has(key))
        .map((key) => this.stopManaged(key, "Runtime exceeded the concurrency cap.", false)),
    );

    for (const row of desired) {
      if (this.managed.has(row.key) || this.terminal.has(row.key)) continue;
      const retry = this.retries.get(row.key);
      if (retry && retry.dueAtMs > this.clock.now().valueOf()) continue;
      if (retry) this.retries.delete(row.key);
      await this.beginLaunch(row, retry?.restartCount ?? row.restartCount);
    }

    const declined = eligible.slice(this.cap);
    for (const row of declined) {
      const reason = `Concurrency cap ${this.cap} declined ${row.displayName} (${row.key}).`;
      await this.ensureStatus(row, { state: "stopped", lastError: reason });
    }
    this.logDeclined(declined);

    const heartbeatTasks: Promise<void>[] = [];
    const heartbeatCutoff = this.clock.now().valueOf() - this.heartbeatIntervalMs;
    for (const entry of this.managed.values()) {
      if (entry.phase === "running" && entry.lastHeartbeatAtMs <= heartbeatCutoff) {
        entry.lastHeartbeatAtMs = this.clock.now().valueOf();
        heartbeatTasks.push(this.performHeartbeat(entry));
      }
    }
    await Promise.all(heartbeatTasks);
    return true;
  }

  public health(): NpcSupervisorHealth {
    const lastPoll = this.lastSuccessfulRosterPollAt;
    const recent =
      lastPoll !== null &&
      this.clock.now().valueOf() - lastPoll.valueOf() <= this.pollIntervalMs * 3;
    return {
      healthy: this.rosterHealthy && recent && !this.shuttingDown,
      lastSuccessfulRosterPollAt: lastPoll?.toISOString() ?? null,
      activeSessions: this.managed.size,
    };
  }

  public shutdown(): Promise<void> {
    if (!this.shutdownPromise) {
      this.shutdownPromise = (async () => {
        this.shuttingDown = true;
        this.rosterHealthy = false;
        this.retries.clear();
        this.configurationRevisions.clear();
        await Promise.all(
          [...this.managed.keys()].map((key) => this.stopManaged(key, null, false)),
        );
        await this.settleBackground();
      })();
    }
    return this.shutdownPromise;
  }

  /** Wait for status work triggered by a fake session's ready/done promise. */
  public async settleBackground(): Promise<void> {
    await Promise.resolve();
    while (this.background.size > 0) {
      await Promise.all([...this.background]);
      await Promise.resolve();
    }
  }

  private async beginLaunch(row: NpcRuntimeRosterRow, restartCount: number): Promise<void> {
    // Claim the fence BEFORE a session exists. If this write does not land, no
    // session is created, so a launch can never run unfenced.
    const launchId = randomUUID();
    try {
      await this.persistStatus(row, {
        launchId,
        reserveLaunch: true,
        state: "starting",
        lastError: null,
        restartCount,
      });
    } catch (error) {
      this.logger.error("NPC starting state could not be persisted; launch withheld.", {
        key: row.key,
        displayName: row.displayName,
        error: sanitizeError(error),
      });
      return;
    }

    let session: NpcSession;
    try {
      // Fetch the routine's document from the api. An authoritative absence
      // (deleted or DISABLED — staff's kill switch for the behavior) fails the
      // launch closed with that exact message.
      let registryScenario: NpcScenario | null = null;
      const summonedNow =
        evaluateNpcDuty(
          row.scheduleWindow,
          row.summonWindow,
          this.clock.now(),
          row.summonRestoresEnabled,
        ) === "summoned";
      // A summon outranks every binding, so it needs no document — and a
      // WITHDRAWN authored scenario must not block the posting it is not
      // even part of.
      if (!summonedNow) {
        const document = await this.repository.getScenarioDocument(row.scenarioKey);
        if (document === null) {
          throw new Error(
            `Scenario ${JSON.stringify(row.scenarioKey)} is disabled or no longer exists.`,
          );
        }
        registryScenario = parseNpcScenario(document);
      }
      session = this.launcher.launch(row, registryScenario, launchId);
    } catch (error) {
      await this.handleLaunchFailure(row, restartCount, error, launchId);
      return;
    }
    const entry: ManagedRuntime = {
      row,
      launchId,
      session,
      phase: "starting",
      restartCount,
      readyAtMs: null,
      lastHeartbeatAtMs: this.clock.now().valueOf(),
      statusTail: Promise.resolve(),
    };
    this.managed.set(row.key, entry);
    this.logger.info("NPC launch started.", {
      key: row.key,
      displayName: row.displayName,
      restartCount,
    });

    const readyStatus = session.ready.then(
      () => this.handleReady(entry),
      () => undefined,
    );
    this.track(readyStatus);
    // Serialize completion behind the readiness status write. Otherwise a session that
    // dies immediately after readiness can race a late `running` PATCH over `stopped`.
    void session.done.then(
      () =>
        this.track(
          readyStatus.then(() =>
            this.handleUnexpectedSessionEnd(entry, new Error("NPC session ended unexpectedly.")),
          ),
        ),
      (error: unknown) =>
        this.track(readyStatus.then(() => this.handleUnexpectedSessionEnd(entry, error))),
    );
  }

  private async handleReady(entry: ManagedRuntime): Promise<void> {
    if (this.managed.get(entry.row.key) !== entry || this.shuttingDown) return;
    entry.phase = "running";
    const heartbeat = this.clock.now();
    entry.readyAtMs = heartbeat.valueOf();
    entry.lastHeartbeatAtMs = heartbeat.valueOf();
    await this.queueEntryStatus(entry, {
      state: "running",
      lastHeartbeatAt: heartbeat.toISOString(),
      lastError: null,
      restartCount: entry.restartCount,
    });
    this.logger.info("NPC session is running.", {
      key: entry.row.key,
      displayName: entry.row.displayName,
      restartCount: entry.restartCount,
    });
  }

  private async handleUnexpectedSessionEnd(entry: ManagedRuntime, error: unknown): Promise<void> {
    if (this.managed.get(entry.row.key) !== entry || this.shuttingDown) return;
    this.managed.delete(entry.row.key);
    await entry.session.stop().catch(() => undefined);
    await entry.statusTail;
    await this.handleLaunchFailure(entry.row, entry.restartCount, error, entry.launchId);
  }

  private async handleLaunchFailure(
    row: NpcRuntimeRosterRow,
    restartCount: number,
    error: unknown,
    launchId: string,
  ): Promise<void> {
    const reason = sanitizeError(error);
    if (error instanceof PermanentBotSessionError) {
      this.retries.delete(row.key);
      this.terminal.add(row.key);
      const summonFingerprint = summonDesiredStateFingerprint(row);
      if (summonFingerprint !== null) {
        this.terminalSummonFingerprints.set(row.key, summonFingerprint);
      }
      await this.safePersistStatus(row, {
        launchId,
        state: "failed",
        lastError: reason,
        restartCount,
      });
      this.logger.error("NPC session reached a permanent failure.", {
        key: row.key,
        displayName: row.displayName,
        reason: error.name,
        error: reason,
      });
      return;
    }
    await this.scheduleTransientFailure(row, restartCount, reason, { launchId });
  }

  /**
   * `fence` differs by caller: a failing launch reports under the fence it owns,
   * while a supervisor adopting a row left "running" by a dead predecessor
   * reserves instead, which clears that stale fence as it records the truth.
   */
  private async scheduleTransientFailure(
    row: NpcRuntimeRosterRow,
    restartCount: number,
    reason: string,
    fence: Pick<NpcRuntimeStatusPatch, "launchId" | "reserveLaunch">,
  ): Promise<void> {
    if (restartCount >= this.restartDelaysMs.length) {
      this.retries.delete(row.key);
      this.terminal.add(row.key);
      const summonFingerprint = summonDesiredStateFingerprint(row);
      if (summonFingerprint !== null) {
        this.terminalSummonFingerprints.set(row.key, summonFingerprint);
      }
      await this.safePersistStatus(row, {
        ...fence,
        state: "failed",
        lastError: sanitizeError(reason),
        restartCount,
      });
      this.logger.error("NPC session exhausted its restart limit.", {
        key: row.key,
        displayName: row.displayName,
        restartCount,
        error: sanitizeError(reason),
      });
      return;
    }
    const nextRestartCount = restartCount + 1;
    const delayMs = this.restartDelaysMs[nextRestartCount - 1]!;
    this.retries.set(row.key, {
      restartCount: nextRestartCount,
      summonFingerprint: summonDesiredStateFingerprint(row),
      dueAtMs: this.clock.now().valueOf() + delayMs,
    });
    await this.safePersistStatus(row, {
      ...fence,
      state: "stopped",
      lastError: sanitizeError(reason),
      restartCount: nextRestartCount,
    });
    this.logger.warn("NPC session scheduled for restart.", {
      key: row.key,
      displayName: row.displayName,
      restartCount: nextRestartCount,
      delayMs,
      error: sanitizeError(reason),
    });
  }

  /**
   * True when a running session has outlasted the entire restart ladder and is
   * still carrying a spent budget. Measured from readiness, not from launch:
   * the time before ready is exactly the window in which launches fail.
   */
  private budgetIsSpent(entry: ManagedRuntime, nowMs: number): boolean {
    if (entry.restartCount === 0 || entry.readyAtMs === null) return false;
    const ladderMs = this.restartDelaysMs.reduce((total, delay) => total + delay, 0);
    return nowMs - entry.readyAtMs >= ladderMs;
  }

  private async performHeartbeat(entry: ManagedRuntime): Promise<void> {
    if (this.managed.get(entry.row.key) !== entry || entry.phase !== "running") return;
    try {
      await this.clock.withTimeout(entry.session.heartbeat(), this.heartbeatTimeoutMs, "heartbeat");
      if (this.managed.get(entry.row.key) !== entry || this.shuttingDown) return;
      const heartbeat = this.clock.now();
      entry.lastHeartbeatAtMs = heartbeat.valueOf();
      // The budget is a LIFETIME budget otherwise: every ready and heartbeat
      // write re-persists the inherited count, so a runtime that stumbles once
      // a month still retires on the fourth month. Uptime longer than the whole
      // ladder is the proof that whatever caused the earlier failures is over,
      // and it is the only signal available that does not require guessing at
      // which component was at fault.
      if (this.budgetIsSpent(entry, heartbeat.valueOf())) {
        entry.restartCount = 0;
        this.retries.delete(entry.row.key);
        this.logger.info("NPC restart budget reset after sustained uptime.", {
          key: entry.row.key,
          displayName: entry.row.displayName,
        });
      }
      await this.queueEntryStatus(entry, {
        state: "running",
        lastHeartbeatAt: heartbeat.toISOString(),
        lastError: null,
        restartCount: entry.restartCount,
      });
    } catch (error) {
      if (this.managed.get(entry.row.key) !== entry || this.shuttingDown) return;
      this.managed.delete(entry.row.key);
      await entry.session.stop().catch(() => undefined);
      await entry.statusTail;
      await this.handleLaunchFailure(entry.row, entry.restartCount, error, entry.launchId);
    }
  }

  private async stopManaged(
    key: string,
    lastError: string | null,
    resetRestartCount: boolean,
    gracefulWalkOff = false,
  ): Promise<void> {
    const entry = this.managed.get(key);
    if (!entry) return;
    this.managed.delete(key);
    if (gracefulWalkOff) {
      try {
        await this.clock.withTimeout(entry.session.walkOff(), NPC_WALK_OFF_TIMEOUT_MS, "walk-off");
      } catch (error) {
        this.logger.warn("NPC graceful walk-off failed; closing its session fail-safe.", {
          key,
          displayName: entry.row.displayName,
          error: sanitizeError(error),
        });
      }
    }
    await entry.session.stop().catch((error: unknown) => {
      this.logger.warn("NPC session close reported an error.", {
        key,
        displayName: entry.row.displayName,
        error: sanitizeError(error),
      });
    });
    await this.queueEntryStatus(entry, {
      state: "stopped",
      lastError,
      restartCount: resetRestartCount ? 0 : entry.restartCount,
    });
    this.logger.info("NPC session stopped.", {
      key,
      displayName: entry.row.displayName,
    });
  }

  private async markPermanent(
    row: NpcRuntimeRosterRow,
    reason: string,
    namedReason: string,
  ): Promise<void> {
    this.seen.add(row.key);
    this.retries.delete(row.key);
    const wasTerminal = this.terminal.has(row.key);
    this.terminal.add(row.key);
    const summonFingerprint = summonDesiredStateFingerprint(row);
    if (summonFingerprint !== null) {
      this.terminalSummonFingerprints.set(row.key, summonFingerprint);
    }
    await this.ensureStatus(row, { state: "failed", lastError: reason });
    if (!wasTerminal) {
      this.logger.error("NPC runtime was refused before launch.", {
        key: row.key,
        displayName: row.displayName,
        reason: namedReason,
      });
    }
  }

  private logDeclined(rows: readonly NpcRuntimeRosterRow[]): void {
    const signature = rows.map((row) => `${row.key}\u0000${row.displayName}`).join("\u0001");
    if (signature === this.declinedSignature) return;
    this.declinedSignature = signature;
    if (rows.length > 0) {
      this.logger.warn("NPC concurrency cap declined enabled runtimes.", {
        cap: this.cap,
        declined: rows.map((row) => ({ key: row.key, displayName: row.displayName })),
      });
    }
  }

  /**
   * Reconciliation writes for a runtime this supervisor is NOT running. They
   * disclaim the fence rather than presenting one, which is what lets them
   * assert "nothing holds this runtime" without owning a launch.
   */
  private async ensureStatus(
    row: NpcRuntimeRosterRow,
    patch: Omit<NpcRuntimeStatusPatch, "launchId" | "reserveLaunch">,
  ): Promise<void> {
    if (statusMatches(row, patch)) return;
    await this.safePersistStatus(row, {
      ...patch,
      launchId: randomUUID(),
      reserveLaunch: true,
    });
  }

  private queueEntryStatus(
    entry: ManagedRuntime,
    patch: Omit<NpcRuntimeStatusPatch, "launchId" | "reserveLaunch">,
  ): Promise<void> {
    const operation = entry.statusTail.then(() =>
      this.safePersistStatus(entry.row, { ...patch, launchId: entry.launchId }),
    );
    entry.statusTail = operation;
    return operation;
  }

  private async safePersistStatus(
    row: NpcRuntimeRosterRow,
    patch: NpcRuntimeStatusPatch,
  ): Promise<void> {
    try {
      await this.persistStatus(row, patch);
    } catch (error) {
      if (error instanceof LaunchSupersededError) {
        // Another launch owns this runtime. Retrying loses the same race, so stop
        // driving it — but forgetting it is not enough: this session is still
        // standing in the world as the NPC, and an orphaned session overlapping
        // the owning launch is the exact hazard the fence exists to prevent. Close
        // it, and write no status, because every write from this launch is now
        // refused and the owning launch reports the truth.
        const entry = this.managed.get(row.key);
        if (entry) {
          this.managed.delete(row.key);
          await entry.session.stop().catch((stopError: unknown) => {
            this.logger.warn("NPC session close reported an error after being fenced.", {
              key: row.key,
              displayName: row.displayName,
              error: sanitizeError(stopError),
            });
          });
        }
        this.logger.warn("NPC runtime is owned by a newer launch; closed the local session.", {
          key: row.key,
          displayName: row.displayName,
        });
        return;
      }
      this.logger.error("NPC runtime status update failed.", {
        key: row.key,
        displayName: row.displayName,
        error: sanitizeError(error),
      });
    }
  }

  private async persistStatus(
    row: NpcRuntimeRosterRow,
    patch: NpcRuntimeStatusPatch,
  ): Promise<void> {
    await this.repository.updateStatus(row.key, patch);
    if (patch.state !== undefined) row.state = patch.state;
    if (patch.lastHeartbeatAt !== undefined) row.lastHeartbeatAt = patch.lastHeartbeatAt;
    if (patch.lastError !== undefined) row.lastError = patch.lastError;
    if (patch.restartCount !== undefined) row.restartCount = patch.restartCount;
  }

  private track(promise: Promise<void>): void {
    this.background.add(promise);
    void promise
      .catch((error: unknown) => {
        this.logger.error("NPC supervisor background operation failed.", {
          error: sanitizeError(error),
        });
      })
      .finally(() => this.background.delete(promise));
  }
}

export function sanitizeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const sanitized = raw
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/giu, "https://[redacted]@")
    .replace(/\bauthorization\s*[:=]\s*[^\r\n,;]+/giu, "authorization=[redacted]")
    .replace(/\b(password|token|cookie)\s*[:=]\s*[^\s,;]+/giu, "$1=[redacted]")
    .replace(/[\u0000-\u001f\u007f]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return (sanitized || "Unknown NPC session failure.").slice(0, MAX_PERSISTED_ERROR_LENGTH);
}

function runtimeFingerprint(row: NpcRuntimeRosterRow, summoned: boolean): string {
  return JSON.stringify([
    row.playerId,
    row.characterId,
    row.characterName,
    row.roomPath,
    row.scenarioKey,
    scheduleWindowFingerprint(row.scheduleWindow),
    // The post only describes what this runtime is doing while the summon is
    // actually applying. A summon that opened and closed between two polls
    // never moved the NPC, so it must not restart it either — and a spent
    // window left on the row must not keep counting as a configuration change.
    summoned ? summonDesiredStateFingerprint(row) : null,
    row.requireAudience,
    row.speechGapSeconds,
    row.startOffsetSeconds,
    row.npcPlayerUuids,
    row.configurationUpdatedAt,
  ]);
}

function summonDesiredStateFingerprint(row: NpcRuntimeRosterRow): string | null {
  if (row.summonWindow === null || row.summonWindow === undefined) return null;
  return JSON.stringify([
    scheduleWindowFingerprint(row.summonWindow),
    row.stationX,
    row.stationY,
    row.stationFacing,
    row.summonedByPlayerId,
  ]);
}

function scheduleWindowFingerprint(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const window = value as Record<string, unknown>;
  return Object.hasOwn(window, "kind")
    ? ["recurring", window.kind, window.startTime, window.endTime]
    : ["absolute", window.startsAt, window.endsAt];
}

function statusMatches(
  row: NpcRuntimeRosterRow,
  patch: Omit<NpcRuntimeStatusPatch, "launchId" | "reserveLaunch">,
): boolean {
  return (
    (patch.state === undefined || patch.state === row.state) &&
    (patch.lastHeartbeatAt === undefined || patch.lastHeartbeatAt === row.lastHeartbeatAt) &&
    (patch.lastError === undefined || patch.lastError === row.lastError) &&
    (patch.restartCount === undefined || patch.restartCount === row.restartCount)
  );
}

function assertPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`NPC supervisor ${label} must be positive, got ${value}.`);
  }
}
