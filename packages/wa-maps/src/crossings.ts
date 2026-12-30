/**
 * What a built map says of its crossings: ladders, ziplines, ropes and rubble that take people from
 * one square to another. A property of the map, as text. The game reads it
 * (rpgjs/src/world/crossings.ts), and so do its NPCs (packages/spatial-bot/src/room-map.ts).
 * The ladders on buildings are not in it: roofs.ts has those.
 */
import type { PlanCrossing, PlanPoint } from "./plan/map-plan.ts";
import type { TmjMap } from "./tmj.ts";

export const CROSSINGS_PROPERTY = "crossings";

/** What each kind is called until somebody names it. The kind only says how it looks and how people
 * move along it. */
export const CROSSING_KINDS = {
  ladder: "Ladder",
  zipline: "Zipline",
  rope: "Rope",
  rubble: "Rubble",
} as const;
export type CrossingKind = keyof typeof CROSSING_KINDS;

/** Further than this nobody can see where it goes. */
export const LONGEST_CROSSING = 40;

/** Why nobody could build it, or null. */
export function crossingFault({
  kind,
  from,
  to,
}: Pick<PlanCrossing, "kind" | "from" | "to">): string | null {
  const [across, down] = [Math.abs(to.x - from.x), Math.abs(to.y - from.y)];
  if (kind === "ladder" && across)
    return "A ladder goes straight up. Pick two tiles in one column.";
  if (Math.hypot(across, down) < 2) return "Its two ends need at least a tile between them.";
  if (Math.hypot(across, down) > LONGEST_CROSSING)
    return `Its two ends can be ${LONGEST_CROSSING} tiles apart at most.`;
  return null;
}

/** The tiles in a line between its ends. */
export function tilesBetween({ from, to }: Pick<PlanCrossing, "from" | "to">): PlanPoint[] {
  const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
  return Array.from({ length: Math.max(0, steps - 1) }, (_, i) => ({
    x: Math.round(from.x + ((to.x - from.x) * (i + 1)) / steps),
    y: Math.round(from.y + ((to.y - from.y) * (i + 1)) / steps),
  }));
}

type Square = [x: number, y: number];
export interface WrittenCrossing {
  id: string;
  kind: CrossingKind;
  name: string;
  from: Square;
  to: Square;
  oneWay?: true;
}

export const writeCrossings = (crossings: readonly PlanCrossing[]): string =>
  JSON.stringify(
    crossings.map(({ id, kind, name, from, to, oneWay }): WrittenCrossing => ({
      ...{ id, kind, name, from: [from.x, from.y], to: [to.x, to.y] },
      ...(oneWay ? { oneWay } : {}),
    })),
  );

export function readCrossings({ properties = [] }: Pick<TmjMap, "properties">): WrittenCrossing[] {
  const text = properties.find(({ name }) => name === CROSSINGS_PROPERTY)?.value;
  return typeof text === "string" ? JSON.parse(text) : [];
}

interface Level {
  x: number;
  y: number;
  level: number;
}
/** Where the crossings of a built map take somebody who stands here. `standingAt` says how high the
 * squares are. */
export function waysAcross(
  crossings: readonly Pick<WrittenCrossing, "from" | "to" | "oneWay">[],
  standingAt: (x: number, y: number) => number,
): (at: Level) => Level[] {
  const ways = crossings.flatMap(({ from, to, oneWay }) => {
    const [near, far] = [from, to].map(([x, y]) => ({ x, y, level: standingAt(x, y) }));
    return [[near!, far!], ...(oneWay ? [] : [[far!, near!]])] as [Level, Level][];
  });
  return ({ x, y, level }) =>
    ways.filter(([at]) => at.x === x && at.y === y && at.level === level).map(([, to]) => to);
}
