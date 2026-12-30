/**
 * A building on its own, to be put on any map: with what hangs on its walls and stands on its roof,
 * but without the ways in through its doors.
 */
import type { BuildingRecord } from "../../packs/building-bands.ts";
import { blankPlan, boxOf, MAP_SIZE, movePicked } from "./edit.ts";
import type { MapPlan, PlanPiece } from "./map-plan.ts";
import { readMapPlan } from "./read-plan.ts";

export interface BuildingShape {
  building: BuildingRecord;
  pieces: readonly PlanPiece[];
}
/** One that staff kept for the whole town. */
export interface SavedShape extends BuildingShape {
  id: string;
  name: string;
}
export const SHAPE_NAME_LENGTH = 40;

/** Room round it, for things that stick out. */
const MARGIN = 4;
const BUILDING = { kind: "building", index: 0 } as const;

/** The shape somewhere else. */
export const shapeAt = (
  { building, pieces }: BuildingShape,
  x: number,
  y: number,
): BuildingShape => {
  const [dx, dy] = [x - building.x, y - building.y];
  return {
    building: { ...building, x, y },
    pieces: pieces.map((piece) => ({
      ...piece,
      x: piece.x + dx,
      y: piece.y + dy,
      ...(piece.anchor === undefined ? {} : { anchor: piece.anchor + dy }),
    })),
  };
};

/** The shape of a building on a map, in the corner of nowhere. */
export function shapeOf(plan: MapPlan, index: number): BuildingShape {
  const what = { kind: "building", index } as const;
  const building = plan.buildings[index]!;
  const moved = movePicked(plan, what, 1, 0).pieces;
  const pieces = plan.pieces.filter((piece, i) => moved[i] !== piece);
  const box = boxOf(plan, what)!;
  return shapeAt({ building, pieces }, building.x - box.x + MARGIN, building.y - box.y + MARGIN);
}

/** A map with nothing but this building on it, no larger than it must be. */
export function planOfShape(shape: BuildingShape): MapPlan {
  const { building, pieces } = shapeOf({ ...EMPTY, ...laid(shape) }, 0);
  const plan = { ...EMPTY, ...laid({ building, pieces }) };
  const { x, y, w, h } = boxOf(plan, BUILDING)!;
  const size = (length: number) => Math.max(MAP_SIZE.min, length + MARGIN);
  return { ...blankPlan("Shape", size(x + w), size(y + h)), ...laid({ building, pieces }) };
}
const laid = ({ building, pieces }: BuildingShape) => ({ buildings: [building], pieces });
const EMPTY = blankPlan("Shape", MAP_SIZE.max, MAP_SIZE.max);

/** Reads one that came from outside, as readMapPlan does a map. */
export function readShape(building: unknown, pieces: unknown): BuildingShape | { error: string } {
  const read = readMapPlan({ ...EMPTY, buildings: [building], pieces });
  return "error" in read ? read : shapeOf(read.plan, 0);
}
