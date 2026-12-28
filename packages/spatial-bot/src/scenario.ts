import { readFileSync } from "node:fs";
import type { BotContext, NavigationOptions, Waypoint } from "./bot-context.js";
import { tendLights } from "./town-lights.js";
import {
  captureParty,
  followPlayer,
  waitForParty,
  waitForZoneEntry,
  type CapturePartyOptions,
  type FollowPlayerOptions,
  type PlayerIdentity,
  type PlayerSelector,
  type WaitForPartyOptions,
  type WaitForZoneEntryOptions,
} from "./player-coordination.js";

export interface NpcScenario {
  version: 1;
  name: string;
  actor: string;
  loop: boolean;
  steps: NpcScenarioStep[];
}

export interface NpcScenarioRunPolicy {
  requireAudience: boolean;
  speechGapMs: number | null;
  startOffsetMs: number | null;
  npcPlayerUuids: ReadonlySet<string>;
  /**
   * What it says at this point of its round, given the line its routine has there;
   * null to say nothing. Without it the routine's own line is said.
   */
  nextLine?: (own: string) => Promise<string | null>;
}

export type NpcScenarioStep =
  | ({ type: "move"; waypoint: Waypoint } & NavigationOptions)
  | { type: "wait"; durationMs: number }
  | { type: "say"; message: string; author?: string; radiusPx: number }
  | {
      type: "wait-for-players";
      minimum: number;
      radiusPx: number;
      timeoutMs: number;
      onTimeout: "fail" | "continue";
    }
  | ({ type: "follow"; onTargetLoss: "fail" | "continue" } & FollowPlayerOptions)
  | ({ type: "capture-party"; onTimeout: "fail" | "continue" } & CapturePartyOptions)
  | ({ type: "wait-for-party"; onTimeout: "fail" | "continue" } & WaitForPartyOptions)
  | ({ type: "wait-for-zone-entry"; onTimeout: "fail" | "continue" } & Omit<
      WaitForZoneEntryOptions,
      "ignoreUuids"
    >)
  | {
      type: "tend-lamps";
      speed: number;
      pauseMs: number;
      finishWithinMs: number;
      sayLighting?: string;
      sayDousing?: string;
    }
  | { type: "hold" }
  | { type: "checkpoint"; name: string; details: Record<string, unknown> };

interface ScenarioState {
  party: PlayerIdentity[];
}

export function loadNpcScenario(path: string): NpcScenario {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`Could not load NPC scenario ${path}.`, { cause: error });
  }
  return parseNpcScenario(parsed);
}

export function parseNpcScenario(value: unknown): NpcScenario {
  const scenario = asRecord(value, "NPC scenario");
  if (scenario.version !== 1) {
    throw new Error(`NPC scenario version must be 1, got ${String(scenario.version)}.`);
  }
  const name = parseString(scenario.name, "NPC scenario name", 100);
  const actor =
    scenario.actor === undefined
      ? "Automated character"
      : parseString(scenario.actor, "NPC scenario actor", 80);
  const loop =
    scenario.loop === undefined ? false : parseBoolean(scenario.loop, "NPC scenario loop");
  if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) {
    throw new Error("NPC scenario steps must be a non-empty array.");
  }
  if (scenario.steps.length > 1_000) {
    throw new Error("NPC scenario cannot contain more than 1000 steps.");
  }

  return {
    version: 1,
    name,
    actor,
    loop,
    steps: scenario.steps.map((step, index) => parseStep(step, index)),
  };
}

export async function runNpcScenario(
  context: BotContext,
  scenario: NpcScenario,
  signal: AbortSignal,
  policy?: NpcScenarioRunPolicy,
): Promise<void> {
  context.checkpoint("scenario:start", { scenario: scenario.name, actor: scenario.actor });
  const state: ScenarioState = { party: [] };
  let iteration = 0;
  if (policy && policy.startOffsetMs !== null && policy.startOffsetMs > 0) {
    const completed = await context.wait(policy.startOffsetMs, signal);
    if (!completed) {
      context.checkpoint("scenario:complete", {
        scenario: scenario.name,
        iterations: iteration,
        status: signal.aborted ? "aborted" : "complete",
      });
      return;
    }
  }
  do {
    iteration += 1;
    context.checkpoint("scenario:iteration", { scenario: scenario.name, iteration });
    for (let index = 0; index < scenario.steps.length && !signal.aborted; index += 1) {
      const step = scenario.steps[index]!;
      context.checkpoint("scenario:step", {
        scenario: scenario.name,
        iteration,
        index,
        type: step.type,
      });
      const completed = await runStep(context, scenario, state, step, signal, policy);
      if (!completed) break;
    }
  } while (scenario.loop && !signal.aborted);
  context.checkpoint("scenario:complete", {
    scenario: scenario.name,
    iterations: iteration,
    status: signal.aborted ? "aborted" : "complete",
  });
}

async function runStep(
  context: BotContext,
  scenario: NpcScenario,
  state: ScenarioState,
  step: NpcScenarioStep,
  signal: AbortSignal,
  policy: NpcScenarioRunPolicy | undefined,
): Promise<boolean> {
  switch (step.type) {
    case "move": {
      const result = await context.moveTo(
        step.waypoint,
        {
          speed: step.speed,
          tolerancePx: step.tolerancePx,
          timeoutMs: step.timeoutMs,
          maxAttempts: step.maxAttempts,
        },
        signal,
      );
      return result.status === "arrived";
    }
    case "wait":
      return context.wait(policy?.speechGapMs ?? step.durationMs, signal);
    case "say": {
      if (policy?.requireAudience) {
        const nearbyPlayers = await context.getNearbyPlayers(step.radiusPx);
        if (signal.aborted) return false;
        const hasNonNpcAudience = nearbyPlayers.some(
          (player) => !policy.npcPlayerUuids.has(player.uuid),
        );
        if (!hasNonNpcAudience) return true;
      }
      const message = policy?.nextLine ? await policy.nextLine(step.message) : step.message;
      if (message === null) return true;
      if (signal.aborted) return false;
      await context.say(message, step.author ?? scenario.actor, step.radiusPx);
      return !signal.aborted;
    }
    case "wait-for-players": {
      const result = await context.waitForNearbyPlayers(
        {
          minimum: step.minimum,
          radiusPx: step.radiusPx,
          timeoutMs: step.timeoutMs,
        },
        signal,
      );
      if (result.status === "timeout" && step.onTimeout === "fail") {
        throw new Error(
          `NPC scenario ${scenario.name} timed out waiting for ${step.minimum} player(s) ` +
            `within ${step.radiusPx}px.`,
        );
      }
      return result.status !== "aborted";
    }
    case "follow": {
      const result = await followPlayer(
        context,
        {
          target: step.target ?? state.party[0],
          acquireRadiusPx: step.acquireRadiusPx,
          acquireTimeoutMs: step.acquireTimeoutMs,
          durationMs: step.durationMs,
          stopDistancePx: step.stopDistancePx,
          resumeDistancePx: step.resumeDistancePx,
          targetLossGraceMs: step.targetLossGraceMs,
          pollIntervalMs: step.pollIntervalMs,
          moveTimeoutMs: step.moveTimeoutMs,
        },
        signal,
      );
      if (result.target) reconcileScenarioPartyMember(state.party, result.target);
      if (result.status === "target-lost" && step.onTargetLoss === "fail") {
        throw new Error(`NPC scenario ${scenario.name} lost its follow target.`);
      }
      return result.status !== "aborted";
    }
    case "capture-party": {
      const result = await captureParty(context, step, signal);
      if (result.status === "captured") {
        state.party = result.members;
        return true;
      }
      if (result.status === "timeout" && step.onTimeout === "fail") {
        throw new Error(`NPC scenario ${scenario.name} timed out while capturing its party.`);
      }
      return result.status !== "aborted";
    }
    case "wait-for-party": {
      const result = await waitForParty(context, state.party, step, signal);
      state.party = result.members;
      if (result.status === "timeout" && step.onTimeout === "fail") {
        throw new Error(`NPC scenario ${scenario.name} timed out waiting for its captured party.`);
      }
      return result.status !== "aborted";
    }
    case "wait-for-zone-entry": {
      // The cast list comes from the run policy, not the document: a scenario
      // must not be able to name whose presence it ignores.
      const result = await waitForZoneEntry(
        context,
        {
          zone: step.zone,
          tileSizePx: step.tileSizePx,
          timeoutMs: step.timeoutMs,
          pollIntervalMs: step.pollIntervalMs,
          ignoreUuids: policy?.npcPlayerUuids,
        },
        signal,
      );
      if (result.status === "timeout" && step.onTimeout === "fail") {
        throw new Error(
          `NPC scenario ${scenario.name} timed out waiting for someone to enter ` +
            `(${step.zone.x}, ${step.zone.y}) ${step.zone.w}x${step.zone.h}.`,
        );
      }
      return result.status !== "aborted";
    }
    case "tend-lamps": {
      await tendLights(
        context,
        {
          ...step,
          onSetOff: async (lighting) => {
            const message = lighting ? step.sayLighting : step.sayDousing;
            const say = { type: "say" as const, radiusPx: 320 };
            if (message) {
              // These belong to the lamps, so news never takes their place.
              const own = policy && { ...policy, nextLine: undefined };
              await runStep(context, scenario, state, { ...say, message }, signal, own);
            }
          },
        },
        signal,
      );
      return false;
    }
    case "hold":
      // A stationary scenario remains alive until its session is stopped. This
      // wait deliberately ignores speech cadence and cannot loop back into a
      // movement step.
      return context.wait(Number.MAX_SAFE_INTEGER, signal);
    case "checkpoint":
      context.checkpoint(step.name, step.details);
      return !signal.aborted;
  }
}

function parseStep(value: unknown, index: number): NpcScenarioStep {
  const step = asRecord(value, `NPC scenario step ${index}`);
  switch (step.type) {
    case "move":
      return {
        type: "move",
        waypoint: {
          name: optionalString(step.name, `step ${index} name`, 100),
          x: parseFiniteNumber(step.x, `step ${index} x`),
          y: parseFiniteNumber(step.y, `step ${index} y`),
          unit: parseUnit(step.unit, index),
        },
        speed: optionalPositiveNumber(step.speed, `step ${index} speed`),
        tolerancePx: optionalPositiveNumber(step.tolerancePx, `step ${index} tolerancePx`),
        timeoutMs: optionalPositiveNumber(step.timeoutMs, `step ${index} timeoutMs`),
        maxAttempts: optionalPositiveInteger(step.maxAttempts, `step ${index} maxAttempts`),
      };
    case "wait":
      return {
        type: "wait",
        durationMs: parseNonNegativeNumber(step.durationMs, `step ${index} durationMs`),
      };
    case "say":
      return {
        type: "say",
        message: parseString(step.message, `step ${index} message`, 500),
        author: optionalString(step.author, `step ${index} author`, 80),
        radiusPx:
          step.radiusPx === undefined
            ? 160
            : parseNonNegativeNumber(step.radiusPx, `step ${index} radiusPx`),
      };
    case "wait-for-players":
      return {
        type: "wait-for-players",
        minimum:
          step.minimum === undefined
            ? 1
            : parsePositiveInteger(step.minimum, `step ${index} minimum`),
        radiusPx: parseNonNegativeNumber(step.radiusPx, `step ${index} radiusPx`),
        timeoutMs: parsePositiveNumber(step.timeoutMs, `step ${index} timeoutMs`),
        onTimeout: parseTimeoutPolicy(step.onTimeout, index),
      };
    case "follow":
      return {
        type: "follow",
        target: parseOptionalPlayerSelector(step.target, index),
        durationMs: parsePositiveNumber(step.durationMs, `step ${index} durationMs`),
        acquireRadiusPx: optionalNonNegativeNumber(
          step.acquireRadiusPx,
          `step ${index} acquireRadiusPx`,
        ),
        acquireTimeoutMs: optionalPositiveNumber(
          step.acquireTimeoutMs,
          `step ${index} acquireTimeoutMs`,
        ),
        stopDistancePx: optionalNonNegativeNumber(
          step.stopDistancePx,
          `step ${index} stopDistancePx`,
        ),
        resumeDistancePx: optionalNonNegativeNumber(
          step.resumeDistancePx,
          `step ${index} resumeDistancePx`,
        ),
        targetLossGraceMs: optionalNonNegativeNumber(
          step.targetLossGraceMs,
          `step ${index} targetLossGraceMs`,
        ),
        pollIntervalMs: optionalPositiveNumber(step.pollIntervalMs, `step ${index} pollIntervalMs`),
        moveTimeoutMs: optionalPositiveNumber(step.moveTimeoutMs, `step ${index} moveTimeoutMs`),
        onTargetLoss: parseTargetLossPolicy(step.onTargetLoss, index),
      };
    case "capture-party":
      return {
        type: "capture-party",
        minimum: parsePositiveInteger(step.minimum, `step ${index} minimum`),
        maximum: optionalPositiveInteger(step.maximum, `step ${index} maximum`),
        radiusPx: parseNonNegativeNumber(step.radiusPx, `step ${index} radiusPx`),
        timeoutMs: parsePositiveNumber(step.timeoutMs, `step ${index} timeoutMs`),
        pollIntervalMs: optionalPositiveNumber(step.pollIntervalMs, `step ${index} pollIntervalMs`),
        onTimeout: parseTimeoutPolicy(step.onTimeout, index),
      };
    case "wait-for-party":
      return {
        type: "wait-for-party",
        minimum: optionalPositiveInteger(step.minimum, `step ${index} minimum`),
        radiusPx: parseNonNegativeNumber(step.radiusPx, `step ${index} radiusPx`),
        timeoutMs: parsePositiveNumber(step.timeoutMs, `step ${index} timeoutMs`),
        stableMs: optionalNonNegativeNumber(step.stableMs, `step ${index} stableMs`),
        pollIntervalMs: optionalPositiveNumber(step.pollIntervalMs, `step ${index} pollIntervalMs`),
        onTimeout: parseTimeoutPolicy(step.onTimeout, index),
      };
    case "wait-for-zone-entry":
      return {
        type: "wait-for-zone-entry",
        zone: parseZone(step.zone, index),
        tileSizePx: optionalPositiveNumber(step.tileSizePx, `step ${index} tileSizePx`),
        timeoutMs: parsePositiveNumber(step.timeoutMs, `step ${index} timeoutMs`),
        pollIntervalMs: optionalPositiveNumber(step.pollIntervalMs, `step ${index} pollIntervalMs`),
        onTimeout: parseTimeoutPolicy(step.onTimeout, index),
      };
    case "tend-lamps":
      return {
        type: "tend-lamps",
        speed: parsePositiveNumber(step.speed ?? 5, `step ${index} speed`),
        pauseMs: parseNonNegativeNumber(step.pauseMs ?? 1_500, `step ${index} pauseMs`),
        finishWithinMs: parsePositiveNumber(
          step.finishWithinMs ?? 5 * 60_000,
          `step ${index} finishWithinMs`,
        ),
        sayLighting: optionalString(step.sayLighting, `step ${index} sayLighting`, 500),
        sayDousing: optionalString(step.sayDousing, `step ${index} sayDousing`, 500),
      };
    case "hold":
      return { type: "hold" };
    case "checkpoint":
      return {
        type: "checkpoint",
        name: parseString(step.name, `step ${index} checkpoint name`, 100),
        details:
          step.details === undefined
            ? {}
            : asRecord(step.details, `step ${index} checkpoint details`),
      };
    default:
      throw new Error(
        `Unsupported NPC scenario step type ${JSON.stringify(step.type)} at index ${index}.`,
      );
  }
}

function parseZone(value: unknown, index: number): { x: number; y: number; w: number; h: number } {
  const zone = asRecord(value, `step ${index} zone`);
  return {
    x: parseNonNegativeInteger(zone.x, `step ${index} zone x`),
    y: parseNonNegativeInteger(zone.y, `step ${index} zone y`),
    w: parsePositiveInteger(zone.w, `step ${index} zone w`),
    h: parsePositiveInteger(zone.h, `step ${index} zone h`),
  };
}

function parseUnit(value: unknown, index: number): "tile" | "pixel" {
  if (value === undefined || value === "tile") return "tile";
  if (value === "pixel") return value;
  throw new Error(`Step ${index} unit must be "tile" or "pixel".`);
}

function parseTimeoutPolicy(value: unknown, index: number): "fail" | "continue" {
  if (value === undefined || value === "fail") return "fail";
  if (value === "continue") return value;
  throw new Error(`Step ${index} onTimeout must be "fail" or "continue".`);
}

function parseTargetLossPolicy(value: unknown, index: number): "fail" | "continue" {
  if (value === undefined || value === "fail") return "fail";
  if (value === "continue") return value;
  throw new Error(`Step ${index} onTargetLoss must be "fail" or "continue".`);
}

function parseOptionalPlayerSelector(value: unknown, index: number): PlayerSelector | undefined {
  if (value === undefined) return undefined;
  const selector = asRecord(value, `step ${index} target`);
  const parsed: PlayerSelector = {
    playerId:
      selector.playerId === undefined
        ? undefined
        : parsePositiveInteger(selector.playerId, `step ${index} target playerId`),
    uuid: optionalString(selector.uuid, `step ${index} target uuid`, 200),
    name: optionalString(selector.name, `step ${index} target name`, 80),
  };
  if (parsed.playerId === undefined && parsed.uuid === undefined && parsed.name === undefined) {
    throw new Error(`Step ${index} target must contain playerId, uuid, or name.`);
  }
  return parsed;
}

function reconcileScenarioPartyMember(party: PlayerIdentity[], member: PlayerIdentity): void {
  const index = party.findIndex(
    (candidate) =>
      candidate.playerId === member.playerId ||
      (candidate.uuid.length > 0 && candidate.uuid === member.uuid) ||
      candidate.name === member.name,
  );
  if (index >= 0) party[index] = member;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function parseString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw new Error(`${label} must be a non-empty string of at most ${maxLength} characters.`);
  }
  return value;
}

function optionalString(value: unknown, label: string, maxLength: number): string | undefined {
  return value === undefined ? undefined : parseString(value, label, maxLength);
}

function parseBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean.`);
  return value;
}

function parseFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number.`);
  }
  return value;
}

function parseNonNegativeNumber(value: unknown, label: string): number {
  const number = parseFiniteNumber(value, label);
  if (number < 0) throw new Error(`${label} must be non-negative.`);
  return number;
}

function parsePositiveNumber(value: unknown, label: string): number {
  const number = parseFiniteNumber(value, label);
  if (number <= 0) throw new Error(`${label} must be positive.`);
  return number;
}

function optionalPositiveNumber(value: unknown, label: string): number | undefined {
  return value === undefined ? undefined : parsePositiveNumber(value, label);
}

function optionalNonNegativeNumber(value: unknown, label: string): number | undefined {
  return value === undefined ? undefined : parseNonNegativeNumber(value, label);
}

function parseNonNegativeInteger(value: unknown, label: string): number {
  const number = parseNonNegativeNumber(value, label);
  if (!Number.isInteger(number)) throw new Error(`${label} must be an integer.`);
  return number;
}

function parsePositiveInteger(value: unknown, label: string): number {
  const number = parsePositiveNumber(value, label);
  if (!Number.isInteger(number)) throw new Error(`${label} must be an integer.`);
  return number;
}

function optionalPositiveInteger(value: unknown, label: string): number | undefined {
  return value === undefined ? undefined : parsePositiveInteger(value, label);
}
