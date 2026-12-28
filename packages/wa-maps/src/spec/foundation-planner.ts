import {
  assertCellMaskFrameEqual,
  assertCellMaskV1,
  cellMaskCellCount,
  cellMaskEquals,
  cellMaskIntersection,
  createCellMask,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "./cell-mask.ts";

export type FoundationPlanningErrorCodeV1 =
  "foundation.bounds-invalid" | "foundation.route-connection-mismatch";

export class FoundationPlanningErrorV1 extends TypeError {
  readonly code: FoundationPlanningErrorCodeV1;

  constructor(code: FoundationPlanningErrorCodeV1, message: string) {
    super(`${code}: ${message}`);
    this.name = "FoundationPlanningErrorV1";
    this.code = code;
  }
}

export interface StructureFoundationPlanInputV1 {
  frame: CellMaskFrameV1;
  structuralOccupancyMask: CellMaskV1;
  routeMask: CellMaskV1;
  targetThresholdMask: CellMaskV1;
}

export interface StructureFoundationPlanV1 {
  foundationMask: CellMaskV1;
  routeConnectionMask: CellMaskV1;
}

function rectangularFoundationMask(
  frame: CellMaskFrameV1,
  occupancy: CellMaskV1,
): CellMaskV1 {
  if (occupancy.spans.length === 0) {
    throw new FoundationPlanningErrorV1(
      "foundation.bounds-invalid",
      "structural occupancy must not be empty",
    );
  }
  const top = occupancy.spans[0]!.rowOffset;
  const bottom = occupancy.spans.at(-1)!.rowOffset + 1;
  const left = Math.min(...occupancy.spans.map((span) => span.startOffset));
  const right = Math.max(...occupancy.spans.map((span) => span.endOffset));

  return createCellMask(
    frame,
    Array.from({ length: bottom - top }, (_, rowOffset) => ({
      rowOffset: top + rowOffset,
      startOffset: left,
      endOffset: right,
    })),
  );
}

/**
 * Derive the sole T3 foundation footprint and prove its T2 route seam.
 *
 * The structural bounds, route reservation, and target threshold are already
 * semantic authorities. This planner only derives their canonical masks; it
 * never reads renderer data or invents collision.
 */
export function planStructureFoundationV1(
  input: StructureFoundationPlanInputV1,
): StructureFoundationPlanV1 {
  assertCellMaskV1(input.structuralOccupancyMask);
  assertCellMaskV1(input.routeMask);
  assertCellMaskV1(input.targetThresholdMask);
  assertCellMaskFrameEqual(input.structuralOccupancyMask.frame, input.frame);
  assertCellMaskFrameEqual(input.routeMask.frame, input.frame);
  assertCellMaskFrameEqual(input.targetThresholdMask.frame, input.frame);
  if (cellMaskCellCount(input.targetThresholdMask) === 0) {
    throw new FoundationPlanningErrorV1(
      "foundation.route-connection-mismatch",
      "the route target threshold must not be empty",
    );
  }

  const foundationMask = rectangularFoundationMask(input.frame, input.structuralOccupancyMask);
  const routeConnectionMask = cellMaskIntersection(input.routeMask, foundationMask);
  if (!cellMaskEquals(routeConnectionMask, input.targetThresholdMask)) {
    throw new FoundationPlanningErrorV1(
      "foundation.route-connection-mismatch",
      "the route may enter the structural foundation only through its complete target threshold",
    );
  }

  return { foundationMask, routeConnectionMask };
}
