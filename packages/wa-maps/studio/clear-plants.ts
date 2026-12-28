import { buildingShape } from "../packs/building-footprint.ts";
import { overlap, pieceFoot } from "../src/plan/edit.ts";
import type { MapPlan, PlanRect } from "../src/plan/map-plan.ts";
import { PIECES } from "../src/plan/pieces.ts";

/** The plan once this building has come down where it is: plants under its walls make way. */
export function clearPlants(plan: MapPlan, building: number): MapPlan {
  const { walls, deck } = buildingShape(plan.buildings[building]!);
  const under = (foot: PlanRect) =>
    [...walls, ...deck].some(([x, y]) => overlap({ x, y, w: 1, h: 1 }, foot));
  const pieces = plan.pieces.filter(
    (piece) =>
      piece.anchor !== undefined ||
      PIECES[piece.prefab]?.class !== "flora" ||
      !under(pieceFoot(piece)),
  );
  return { ...plan, pieces };
}
