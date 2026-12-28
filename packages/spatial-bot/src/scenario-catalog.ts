import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ScenarioCatalogError } from "./bot-errors.js";
import type { WorldPoint } from "./bot-context.js";
import type { NpcStationFacing } from "./runtime-repository.js";
import { parseNpcScenario, type NpcScenario } from "./scenario.js";

const SUMMON_STATION_URL = new URL("../scenarios/summon-station.json", import.meta.url);

export interface SummonStationWaypoints {
  approach: WorldPoint;
  station: WorldPoint;
}

/**
 * The internal stand-at-a-point scenario, parameterized by the summon's
 * station. Deliberately independent of the runtime's bound scenario key:
 * while a summon applies, EVERY cast member
 * stands the post the summon names. Binding validation happens where the
 * binding is written (create/move), not here.
 */
export function resolveSummonStationScenario(
  stationX: number | null,
  stationY: number | null,
  stationFacing: NpcStationFacing | null,
): NpcScenario {
  const waypoints = resolveSummonStationWaypoints(stationX, stationY, stationFacing);
  const path = fileURLToPath(SUMMON_STATION_URL);
  if (!existsSync(path)) {
    throw new ScenarioCatalogError("The internal summon-station scenario is missing.");
  }
  try {
    const template = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parseNpcScenario(resolveSummonStationTemplate(template, waypoints));
  } catch (error) {
    throw new ScenarioCatalogError("The internal summon-station scenario is invalid.", {
      cause: error,
    });
  }
}

export function resolveSummonStationWaypoints(
  stationX: number | null,
  stationY: number | null,
  stationFacing: NpcStationFacing | null,
): SummonStationWaypoints {
  if (
    !Number.isSafeInteger(stationX) ||
    !Number.isSafeInteger(stationY) ||
    stationX === null ||
    stationY === null ||
    stationX < 0 ||
    stationY < 0 ||
    stationFacing === null
  ) {
    throw new ScenarioCatalogError("A summoned NPC requires a valid station and facing.");
  }
  const approachOffsets: Record<NpcStationFacing, WorldPoint> = {
    north: { x: 0, y: 1 },
    south: { x: 0, y: -1 },
    east: { x: -1, y: 0 },
    west: { x: 1, y: 0 },
  };
  if (!Object.hasOwn(approachOffsets, stationFacing)) {
    throw new ScenarioCatalogError("A summoned NPC requires a valid station facing.");
  }
  const offset = approachOffsets[stationFacing];
  return {
    approach: { x: stationX + offset.x, y: stationY + offset.y },
    station: { x: stationX, y: stationY },
  };
}

function resolveSummonStationTemplate(value: unknown, waypoints: SummonStationWaypoints): unknown {
  const scenario = asRecord(value, "Summon-station scenario");
  if (!Array.isArray(scenario.steps)) {
    throw new Error("Summon-station scenario steps must be an array.");
  }
  const resolvedParameters: string[] = [];
  const steps = scenario.steps.map((value, index) => {
    const step = asRecord(value, `Summon-station step ${index}`);
    if (!Object.hasOwn(step, "waypointParameter")) return step;
    if (
      step.type !== "move" ||
      (step.waypointParameter !== "approach" && step.waypointParameter !== "station") ||
      Object.hasOwn(step, "x") ||
      Object.hasOwn(step, "y")
    ) {
      throw new Error(`Summon-station step ${index} has an invalid waypoint parameter.`);
    }
    const parameter = step.waypointParameter;
    resolvedParameters.push(parameter);
    const { waypointParameter: _waypointParameter, ...resolved } = step;
    return { ...resolved, ...waypoints[parameter] };
  });
  if (resolvedParameters.join(",") !== "approach,station") {
    throw new Error("Summon-station scenario must resolve approach then station exactly once.");
  }
  return { ...scenario, steps };
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}
