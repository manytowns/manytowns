import type { AuthentikSourceConnection } from "../../authentik/admin-client.ts";
import { outsideIdentity } from "../../outside-identity.ts";
import { loginProvenanceFor } from "../../player-management/lint.ts";
import { platformPlayerKey } from "../../player-management/types.ts";
import { evaluateNpcDuty } from "../../../../spatial-bot/src/npc-schedule.ts";
import type { NpcSupervisorLivenessStatus } from "../../npc-supervisor-liveness.ts";

/**
 * A running runtime is stale once its heartbeat is this old. Canonical home:
 * the board chip and this evaluator must agree on what "stale" means, and this
 * module imports nothing from the manager pages, so the constant lives here.
 */
export const STALE_HEARTBEAT_AFTER_MS = 45_000;

/**
 * The supervisor polls every ~5 seconds; a minute of silence is not jitter.
 * Also the grace after api start, since a fresh process has seen nothing yet.
 */
export const SUPERVISOR_UNREACHABLE_AFTER_MS = 60_000;

export type NpcReadinessCode =
  | "no-runtime"
  | "cannot-enter-world"
  | "runtime-disabled"
  | "runtime-off-duty"
  | "runtime-failed"
  | "runtime-restarting"
  | "runtime-stale"
  | "supervisor-unreachable"
  | "human-account-marked-npc";

export interface NpcReadinessFinding {
  id: string;
  code: NpcReadinessCode;
  severity: "danger" | "warning" | "info";
  title: string;
  detail: string;
  playerKeys: string[];
  repairKey: string | null;
}

export interface NpcReadinessResult {
  findings: readonly NpcReadinessFinding[];
  identityInventory: "available" | "unknown";
  /**
   * Whether the game's operator socket can see room occupancy. When it
   * cannot, possession still refuses to hand a seat over on unproven evidence —
   * which is correct, but looks like an inexplicable possession fault unless the
   * real cause is named somewhere an operator will read it.
   */
  presenceObservation: "available" | "unavailable";
}

/** Read-only player facts needed by the readiness evaluator. */
export interface NpcReadinessPlayerProjection {
  id: string;
  displayName: string;
  isNpc: boolean;
  /**
   * Room access refuses entry without a selected character AND an appearance
   * for it. Both are silent blockers: the runtime looks configured, the
   * supervisor launches it, and it is simply turned away at the door.
   */
  entersWorld: { hasSelection: boolean; hasAppearance: boolean };
  hasOutsideCharacters: boolean;
  sourceConnections: readonly AuthentikSourceConnection[];
}

/** Read-only runtime facts needed by the readiness evaluator. */
export interface NpcReadinessRuntimeProjection {
  key: string;
  displayName: string;
  playerId: string;
  enabled: boolean;
  summonWindow: unknown;
  summonRestoresEnabled: boolean | null;
  scheduleWindow: unknown;
  state: "stopped" | "starting" | "running" | "failed";
  lastHeartbeatAt: Date | null;
  lastError: string | null;
  restartCount: number;
}

export interface NpcReadinessOptions {
  identityInventory: NpcReadinessResult["identityInventory"];
  presenceObservation: NpcReadinessResult["presenceObservation"];
  observedAt: Date;
  /**
   * When the supervisor last read the roster. Absent means the caller cannot
   * observe it (unit fixtures); no liveness finding is emitted rather than
   * guessing. The service always passes it.
   */
  supervisor?: NpcSupervisorLivenessStatus;
}

function finding(
  code: NpcReadinessCode,
  suffix: string,
  severity: NpcReadinessFinding["severity"],
  title: string,
  detail: string,
  playerKeys: string[],
  repairKey: string | null,
): NpcReadinessFinding {
  return {
    id: `${code}:${suffix}`,
    code,
    severity,
    title,
    detail,
    playerKeys: [...new Set(playerKeys)].sort(),
    repairKey,
  };
}

function runtimeStatusDetail(runtime: NpcReadinessRuntimeProjection): string {
  const lastHeartbeat = runtime.lastHeartbeatAt?.toISOString() ?? "never";
  return (
    `State: ${runtime.state}. Last error: ${runtime.lastError ?? "none"}. ` +
    `Restarts: ${runtime.restartCount}. Last heartbeat: ${lastHeartbeat}.`
  );
}

const severityOrder: Record<NpcReadinessFinding["severity"], number> = {
  danger: 0,
  warning: 1,
  info: 2,
};

function compareFindings(left: NpcReadinessFinding, right: NpcReadinessFinding): number {
  return (
    severityOrder[left.severity] - severityOrder[right.severity] ||
    left.code.localeCompare(right.code) ||
    left.id.localeCompare(right.id) ||
    left.title.localeCompare(right.title) ||
    left.detail.localeCompare(right.detail) ||
    (left.repairKey ?? "").localeCompare(right.repairKey ?? "") ||
    left.playerKeys.join("\u0000").localeCompare(right.playerKeys.join("\u0000"))
  );
}

function stableUniqueFindings(findings: NpcReadinessFinding[]): NpcReadinessFinding[] {
  const sorted = findings.sort(compareFindings);
  const seen = new Set<string>();
  return sorted.filter((candidate) => {
    if (seen.has(candidate.id)) return false;
    seen.add(candidate.id);
    return true;
  });
}

/**
 * Derive manager-facing readiness from current platform, runtime, and identity
 * inventory facts. Source connections remain the sole login-provenance authority.
 */
export function buildNpcReadiness(
  players: readonly NpcReadinessPlayerProjection[],
  runtimes: readonly NpcReadinessRuntimeProjection[],
  options: NpcReadinessOptions,
): NpcReadinessResult {
  const findings: NpcReadinessFinding[] = [];
  const runtimePlayerIds = new Set(runtimes.map((runtime) => runtime.playerId));
  const cannotEnterWorldPlayerKeys = new Set<string>();

  // The supervisor's silence outranks every per-runtime diagnosis: when the
  // roster has not been read for a minute, NOTHING launches, relaunches, or
  // honors a summon, and a board full of quiet "stopped" rows is the outage
  // wearing its healthiest face. Gated on having runtimes at all — with an
  // empty roster there is nothing the silence is failing to do.
  let supervisorUnreachable = false;
  if (options.supervisor && runtimes.length > 0) {
    const referenceAt = options.supervisor.lastRosterPollAt ?? options.supervisor.sinceAt;
    supervisorUnreachable =
      options.observedAt.valueOf() - referenceAt.valueOf() > SUPERVISOR_UNREACHABLE_AFTER_MS;
    if (supervisorUnreachable) {
      const silence = options.supervisor.lastRosterPollAt
        ? `has not read the roster since ${options.supervisor.lastRosterPollAt.toISOString()}`
        : `has not been seen since the api started at ${options.supervisor.sinceAt.toISOString()}`;
      findings.push(
        finding(
          "supervisor-unreachable",
          "roster",
          "danger",
          "The NPC supervisor is not polling",
          `The supervisor ${silence}. No NPC will launch, relaunch, or answer a ` +
            "summon until it returns; every NPC below is frozen as last " +
            "reported, so suspect the supervisor container, not the NPCs. " +
            "Check the npc-supervisor service on the host.",
          [],
          null,
        ),
      );
    }
  }

  for (const player of players) {
    if (!player.isNpc) continue;
    const playerKey = platformPlayerKey(player.id);

    // Ahead of the identity checks: a runtime that cannot pass the door is not
    // waiting on Authentik, and reporting the softer finding first would send
    // staff to reconcile an identity that is already fine.
    const missing = [
      ...(player.entersWorld.hasSelection ? [] : ["no character is selected for it"]),
      ...(player.entersWorld.hasAppearance ? [] : ["its character has no appearance"]),
    ];
    if (missing.length > 0) {
      cannotEnterWorldPlayerKeys.add(playerKey);
      findings.push(
        finding(
          "cannot-enter-world",
          player.id,
          "danger",
          `${player.displayName} cannot enter the world`,
          `Room access will refuse this NPC because ${missing.join(" and ")}. ` +
            "It will be turned away at the door. " +
            "Give the character an appearance from its NPC page.",
          [playerKey],
          // The runtime's own page, because that is where the appearance link
          // lives. readinessAction routes unlisted codes to the runtime page.
          runtimes.find((runtime) => runtime.playerId === player.id)?.key ?? null,
        ),
      );
    }

    if (
      options.identityInventory === "available" &&
      player.hasOutsideCharacters &&
      loginProvenanceFor(player.sourceConnections) === "game"
    ) {
      findings.push(
        finding(
          "human-account-marked-npc",
          player.id,
          "warning",
          "Possible human account marked as an NPC",
          `${player.displayName} has both a ${outsideIdentity()!.name} login and ${outsideIdentity()!.name}-backed character history. ` +
            "Review the player before treating this account as a system actor.",
          [playerKey],
          playerKey,
        ),
      );
    }

    if (!runtimePlayerIds.has(player.id)) {
      findings.push(
        finding(
          "no-runtime",
          player.id,
          "info",
          "No shift assigned",
          `${player.displayName} is in the NPC cast but has nowhere to stand. ` +
            "No action is needed unless this NPC should stand a shift.",
          [playerKey],
          playerKey,
        ),
      );
    }
  }

  for (const runtime of runtimes) {
    const playerKey = platformPlayerKey(runtime.playerId);
    // Suppressed while the same NPC cannot enter the world at all: creation is
    // deliberately off duty, and the danger card already names the real next
    // step (dress it), so a second card saying "enable it" would advise
    // launching a session the door is guaranteed to refuse.
    if (!runtime.enabled && !cannotEnterWorldPlayerKeys.has(playerKey)) {
      findings.push(
        finding(
          "runtime-disabled",
          runtime.key,
          "warning",
          "NPC off duty",
          `${runtime.displayName} cannot stand while off duty. ` +
            "Put it on duty when it should appear.",
          [playerKey],
          runtime.key,
        ),
      );
    }

    // Only a schedule can put a runtime off duty. Having no schedule means no
    // constraint, and a closed summon window simply stops applying.
    if (
      runtime.scheduleWindow !== null &&
      runtime.scheduleWindow !== undefined &&
      evaluateNpcDuty(
        runtime.scheduleWindow,
        runtime.summonWindow,
        options.observedAt,
        runtime.summonRestoresEnabled,
      ) === "inactive"
    ) {
      findings.push(
        finding(
          "runtime-off-duty",
          runtime.key,
          "info",
          "NPC outside its schedule",
          `${runtime.displayName} is outside its configured schedule. ` +
            "Adjust the schedule if it should be standing now.",
          [playerKey],
          runtime.key,
        ),
      );
    }

    if (runtime.state === "failed") {
      findings.push(
        finding(
          "runtime-failed",
          runtime.key,
          "danger",
          "NPC failed",
          `${runtime.displayName} cannot stand because its last launch failed. ` +
            `${runtimeStatusDetail(runtime)} Review the error, then use ` +
            `"Clear failure and relaunch" on its page, or take it off duty.`,
          [playerKey],
          runtime.key,
        ),
      );
    } else if (
      // A runtime claiming "running" whose heartbeat has gone quiet is wedged
      // in a way the state machine cannot see — but only when the supervisor
      // itself is polling. During an outage EVERY row is stale, and the
      // supervisor-unreachable danger above already says so once.
      !supervisorUnreachable &&
      runtime.enabled &&
      runtime.state === "running" &&
      (runtime.lastHeartbeatAt === null ||
        options.observedAt.valueOf() - runtime.lastHeartbeatAt.valueOf() > STALE_HEARTBEAT_AFTER_MS)
    ) {
      findings.push(
        finding(
          "runtime-stale",
          runtime.key,
          "warning",
          "NPC heartbeat is stale",
          `${runtime.displayName} reports running but has not heartbeat since ` +
            `${runtime.lastHeartbeatAt?.toISOString() ?? "its launch"}. The NPC service or its ` +
            "session may be wedged. Take it off duty and back on to relaunch it.",
          [playerKey],
          runtime.key,
        ),
      );
    } else if (
      runtime.enabled &&
      runtime.restartCount > 0 &&
      (runtime.state === "starting" || (runtime.state === "stopped" && runtime.lastError !== null))
    ) {
      const progress =
        runtime.state === "starting"
          ? `${runtime.displayName} is launching after a prior failure.`
          : `${runtime.displayName} is waiting for another launch attempt.`;
      const action =
        runtime.state === "starting"
          ? "Wait for the launch to finish; investigate if it remains stuck."
          : "Review the error, or take it off duty if it should stop retrying.";
      findings.push(
        finding(
          "runtime-restarting",
          runtime.key,
          "warning",
          "NPC restarting",
          `${progress} ${runtimeStatusDetail(runtime)} ${action}`,
          [playerKey],
          runtime.key,
        ),
      );
    }
  }

  return {
    findings: stableUniqueFindings(findings),
    identityInventory: options.identityInventory,
    presenceObservation: options.presenceObservation,
  };
}
