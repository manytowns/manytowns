import type { MapPlan, PlanRect } from "@manytowns/wa-maps/src/plan/map-plan.ts";

/** Add an exit to a known destination. Without one, leave the plan alone. */
export function withWayOut(
  plan: MapPlan,
  road: string | undefined,
  at: PlanRect = { x: Math.floor(plan.width / 2) - 1, y: plan.height - 2, w: 3, h: 1 },
): MapPlan {
  if (!road) return plan;
  return { ...plan, areas: [...plan.areas, { name: "way-out", ...at, exit: { url: road } }] };
}
