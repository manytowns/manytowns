/**
 * What of a building can hold a loose piece: a wall to hang it on, or a flat roof to stand it on
 * (test/map-plan-on-buildings.test.ts).
 */
import type { BuildingRecord } from "../../packs/building-bands.ts";
import { partShapes } from "../../packs/building-footprint.ts";
import type { PlanPoint, PlanRect } from "./map-plan.ts";

/** A `raised` wall stands on a lower roof. */
export type Hold = "wall" | "raised" | "flat" | "slope";
export interface Held {
  hold: Hold;
  /** The front row of the part of the building it is on. */
  row: number;
}
export type Holds = ReadonlyMap<string, readonly Held[]>;

const key = (x: number, y: number): string => `${x},${y}`;

/** What these buildings hold, tile by tile, the frontmost first. */
export function holdsOf(buildings: readonly BuildingRecord[]): Holds {
  const holds = new Map<string, Held[]>();
  for (const { row, walls, roof, raised, broken, flat } of buildings.flatMap(partShapes)) {
    const gone = new Set(broken.map(([x, y]) => key(x, y)));
    const add = (cells: readonly (readonly [number, number])[], hold: Hold) => {
      for (const [x, y] of cells) {
        const at = key(x, y);
        if (gone.has(at)) continue;
        holds.set(at, [...(holds.get(at) ?? []), { hold, row }]);
      }
    };
    const upright = new Set(raised.map(([x, y]) => key(x, y)));
    add(walls, "wall");
    add(raised, "raised");
    add(
      roof.filter(([x, y]) => !upright.has(key(x, y))),
      flat ? "flat" : "slope",
    );
  }
  for (const all of holds.values()) all.sort((a, b) => b.row - a.row);
  return holds;
}

/** What holds a thing up by all the tiles of its foot, if one of these does. */
export function heldBy(holds: Holds, foot: PlanRect, by: readonly Hold[]): Held | undefined {
  const at = (x: number, y: number) =>
    (holds.get(key(x, y)) ?? []).filter(({ hold }) => by.includes(hold));
  return at(foot.x, foot.y).find(({ hold, row }) =>
    Array.from({ length: foot.w * foot.h }, (_, i) =>
      at(foot.x + (i % foot.w), foot.y + Math.floor(i / foot.w)),
    ).every((there) => there.some((one) => one.hold === hold && one.row === row)),
  );
}

/** The nearest place that holds it, at most this far off, as a step from where it is. */
export function nearestHeld(
  holds: Holds,
  foot: PlanRect,
  by: readonly Hold[],
  far: { across: number; down: number },
): (Held & { dx: number; dy: number }) | undefined {
  const steps: PlanPoint[] = [];
  for (let y = -far.down; y <= far.down; y++) {
    for (let x = -far.across; x <= far.across; x++) steps.push({ x, y });
  }
  steps.sort((a, b) => Math.abs(a.x) + Math.abs(a.y) - Math.abs(b.x) - Math.abs(b.y));
  for (const { x: dx, y: dy } of steps) {
    const held = heldBy(holds, { ...foot, x: foot.x + dx, y: foot.y + dy }, by);
    if (held) return { ...held, dx, dy };
  }
  return undefined;
}
