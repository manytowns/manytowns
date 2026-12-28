import type { BotContext, WorldPoint } from "./bot-context.js";
import { BotConfigurationError } from "./bot-errors.js";
import { evaluateNpcDuty } from "./npc-schedule.js";
import type { NpcRuntimeRosterRow } from "./runtime-repository.js";
import { resolveSummonStationScenario } from "./scenario-catalog.js";
import type { NpcScenario, NpcScenarioRunPolicy } from "./scenario.js";

export interface NpcSessionLogger {
  info(message: string): void;
  error(message: string): void;
}

export interface NpcSession {
  /** Resolves only after world entry and one successful its first look at the map. */
  ready: Promise<void>;
  /** Settles when behavior ends, the room is lost, or stop is requested. */
  done: Promise<void>;
  heartbeat(): Promise<void>;
  /** Best-effort return to the position captured at world entry. */
  walkOff(): Promise<void>;
  stop(): Promise<void>;
}

// Long enough to cross a typical room from a station, while still bounding a
// dismissed NPC's presence to a short operational window.
export const NPC_WALK_OFF_TIMEOUT_MS = 15_000;

export async function walkOffToEntrySpawn(
  context: Pick<BotContext, "moveTo"> & { hasUnsettledMovement?: () => boolean },
  entrySpawnPosition: WorldPoint,
  signal: AbortSignal,
): Promise<void> {
  if (context.hasUnsettledMovement?.()) {
    throw new Error("NPC walk-off refused while prior movement remains unsettled.");
  }
  const result = await context.moveTo(
    {
      name: "entry spawn",
      ...entrySpawnPosition,
      unit: "pixel",
    },
    {
      // No explicit tolerance: inherit the half-tile default. The game
      // reports the avatar's Y at the tile's TOP edge, a constant 16px short
      // of the tile-center target every pixel/tile waypoint computes — the
      // first live summon proved a 4px demand can never be met (the bot
      // "fails" while standing exactly on the right tile). The summon-station
      // scenario dropped its 4px pins for the same reason, same day.
      timeoutMs: NPC_WALK_OFF_TIMEOUT_MS,
      maxAttempts: 1,
    },
    signal,
  );
  if (result.status !== "arrived") {
    throw new Error("NPC walk-off was aborted before reaching entry spawn.");
  }
}

export interface NpcSessionLauncher {
  /** The most sessions this launcher may hold open at once. */
  readonly concurrencyCeiling: number;
  launch(
    runtime: NpcRuntimeRosterRow,
    /**
     * The routine the NPC is bound to, fetched by the supervisor. Null while a
     * summon applies: standing where the summon says outranks every routine.
     */
    registryScenario: NpcScenario | null,
    /** The supervisor's fence for this launch; the api checks it on speech. */
    launchId: string,
  ): NpcSession;
}

/**
 * Whether this runtime is standing a summon right now. The station stays
 * populated after a summon's window closes until someone clears it, so presence
 * alone would let an expired posting quietly reapply itself on the next launch.
 */
function runtimeIsSummoned(runtime: NpcRuntimeRosterRow): boolean {
  return (
    evaluateNpcDuty(
      runtime.scheduleWindow,
      runtime.summonWindow,
      new Date(),
      runtime.summonRestoresEnabled,
    ) === "summoned"
  );
}

export function assertNpcRuntime(runtime: Pick<NpcRuntimeRosterRow, "key" | "playerIsNpc">): void {
  if (!runtime.playerIsNpc) {
    throw new BotConfigurationError(
      `NPC runtime ${JSON.stringify(runtime.key)} is not bound to an NPC player.`,
    );
  }
}

/** An applying summon outranks the routine the NPC is bound to. */
export function selectNpcScenario(
  runtime: NpcRuntimeRosterRow,
  registryScenario: NpcScenario | null,
): NpcScenario {
  if (runtimeIsSummoned(runtime)) {
    return resolveSummonStationScenario(runtime.stationX, runtime.stationY, runtime.stationFacing);
  }
  if (!registryScenario) {
    throw new BotConfigurationError(
      `NPC runtime ${JSON.stringify(runtime.key)} has no routine to perform.`,
    );
  }
  return registryScenario;
}

export function buildNpcScenarioRunPolicy(
  runtime: Pick<
    NpcRuntimeRosterRow,
    "requireAudience" | "speechGapSeconds" | "startOffsetSeconds" | "npcPlayerUuids"
  >,
): NpcScenarioRunPolicy {
  return {
    requireAudience: runtime.requireAudience,
    speechGapMs: intervalSecondsToMilliseconds(runtime.speechGapSeconds, "speech gap"),
    startOffsetMs: intervalSecondsToMilliseconds(runtime.startOffsetSeconds, "start offset"),
    npcPlayerUuids: new Set(runtime.npcPlayerUuids),
  };
}

function intervalSecondsToMilliseconds(value: number | null, label: string): number | null {
  if (value === null) return null;
  const milliseconds = value * 1_000;
  if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(milliseconds)) {
    throw new BotConfigurationError(
      `NPC runtime ${label} must be null or a non-negative safe interval in seconds.`,
    );
  }
  return milliseconds;
}
