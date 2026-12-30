/** The paved base a building stands on. It goes where the building goes. */
import { assembly } from "../../packs/building-assembly.ts";
import { buildingParts } from "../../packs/building-footprint.ts";
import type { BuildingRecord } from "../../packs/building-bands.ts";
import { groundNames, WATER_GROUNDS, type MapPlan, type PlanRect } from "./map-plan.ts";
import { ASPHALTS, canTouch } from "./overlays.ts";

/** How far a base shows beside a building and in front of it, in tiles. */
const RIM = 1;
/** How far back it goes from the front. A building's walls hide the rest of its plot. */
const BACK = 4;

/** The tiles the base of one part of a building covers, also under the posts of a gallery. */
export function padOf(record: BuildingRecord): PlanRect {
  const front = record.y + record.depth;
  const feet = Math.max(...buildingParts(record).map(({ row }) => row + 1));
  const foot = Math.max(front + RIM, feet);
  const top = front - BACK;
  return { x: record.x - RIM, y: top, w: record.width + 2 * RIM, h: foot - top };
}

/**
 * The paving of a map with the bases of its buildings in it, by name at every corner. What
 * somebody laid by hand stays: a base stops a tile short of another kind of paving, which it has no
 * tile to meet on, and it never lies on a road or on water.
 */
export function pavingWithPads(plan: MapPlan): string[][] | undefined {
  const laid = plan.paving && groundNames(plan.paving);
  const padded = plan.buildings.flatMap((record) =>
    record.pad ? assembly(record).map((part) => ({ pad: record.pad!, part })) : [],
  );
  if (!padded.length) return laid;
  const names =
    laid ??
    Array.from({ length: plan.height + 1 }, () => new Array<string>(plan.width + 1).fill(""));
  const ground = groundNames(plan.ground);
  const tracks = plan.tracks && groundNames(plan.tracks);
  for (const { pad, part } of padded) {
    const { x, y, w, h } = padOf(part);
    for (let cy = Math.max(0, y); cy <= Math.min(plan.height, y + h); cy++) {
      for (let cx = Math.max(0, x); cx <= Math.min(plan.width, x + w); cx++) {
        if (WATER_GROUNDS.has(ground[cy]![cx]!) || ASPHALTS.includes(tracks?.[cy]?.[cx] ?? "")) {
          continue;
        }
        const around = [-1, 0, 1].flatMap((dy) =>
          [-1, 0, 1].map((dx) => names[cy + dy]?.[cx + dx] ?? ""),
        );
        if (around.every((one) => !one || canTouch(one, pad))) names[cy]![cx] = pad;
      }
    }
  }
  return names;
}
