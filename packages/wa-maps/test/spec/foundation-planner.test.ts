import { describe, expect, it } from "vitest";
import {
  cellMaskCellCount,
  cellMaskEquals,
  cellMaskFromPoints,
  type CellMaskFrameV1,
  type TilePointV1,
} from "../../src/spec/cell-mask.ts";
import {
  FoundationPlanningErrorV1,
  planStructureFoundationV1,
} from "../../src/spec/foundation-planner.ts";

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: "room/foundation-planner-test",
  x: 0,
  y: 0,
  width: 24,
  height: 18,
};

const PLACEMENT_BOUNDS = { x: 7, y: 3, width: 10, height: 8 };
const THRESHOLD: TilePointV1[] = [
  { x: 11, y: 10 },
  { x: 12, y: 10 },
];
const ROUTE: TilePointV1[] = [
  ...THRESHOLD,
  { x: 11, y: 11 },
  { x: 12, y: 11 },
  { x: 11, y: 12 },
  { x: 12, y: 12 },
];

function plan(
  overrides: {
    occupancy?: readonly TilePointV1[];
    route?: readonly TilePointV1[];
    threshold?: readonly TilePointV1[];
  } = {},
) {
  const occupancy =
    overrides.occupancy ??
    Array.from({ length: PLACEMENT_BOUNDS.height }, (_, rowOffset) =>
      Array.from({ length: PLACEMENT_BOUNDS.width }, (_, columnOffset) => ({
        x: PLACEMENT_BOUNDS.x + columnOffset,
        y: PLACEMENT_BOUNDS.y + rowOffset,
      })),
    ).flat();
  return planStructureFoundationV1({
    frame: FRAME,
    structuralOccupancyMask: cellMaskFromPoints(FRAME, occupancy),
    routeMask: cellMaskFromPoints(FRAME, overrides.route ?? ROUTE),
    targetThresholdMask: cellMaskFromPoints(FRAME, overrides.threshold ?? THRESHOLD),
  });
}

function capturedPlanningError(run: () => unknown): FoundationPlanningErrorV1 {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(FoundationPlanningErrorV1);
  return caught as FoundationPlanningErrorV1;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe("planStructureFoundationV1", () => {
  it("derives the complete placement rectangle and exact threshold-only route seam", () => {
    const first = plan();
    const second = plan();

    expect(first).toEqual(second);
    expect(first.foundationMask).toEqual({
      encoding: "row-spans-v1",
      frame: FRAME,
      spans: Array.from({ length: 8 }, (_, rowOffset) => ({
        rowOffset: rowOffset + 3,
        startOffset: 7,
        endOffset: 17,
      })),
    });
    expect(cellMaskCellCount(first.foundationMask)).toBe(80);
    expect(cellMaskEquals(first.routeConnectionMask, cellMaskFromPoints(FRAME, THRESHOLD))).toBe(
      true,
    );
  });

  it("accepts frozen inputs without mutation and rejects mismatched mask frames", () => {
    const input = deepFreeze({
      frame: { ...FRAME },
      structuralOccupancyMask: cellMaskFromPoints(
        FRAME,
        Array.from({ length: PLACEMENT_BOUNDS.height }, (_, rowOffset) =>
          Array.from({ length: PLACEMENT_BOUNDS.width }, (_, columnOffset) => ({
            x: PLACEMENT_BOUNDS.x + columnOffset,
            y: PLACEMENT_BOUNDS.y + rowOffset,
          })),
        ).flat(),
      ),
      routeMask: cellMaskFromPoints(FRAME, ROUTE),
      targetThresholdMask: cellMaskFromPoints(FRAME, THRESHOLD),
    });
    const before = structuredClone(input);
    expect(planStructureFoundationV1(input).foundationMask.spans).toHaveLength(8);
    expect(input).toEqual(before);

    const otherFrame = { ...FRAME, frameId: "room/other-foundation-planner-test" };
    expect(() =>
      planStructureFoundationV1({
        ...input,
        routeMask: cellMaskFromPoints(otherFrame, ROUTE),
      }),
    ).toThrow(/frame/i);
  });

  it("rejects a missing, partial, or extra-interior route connection", () => {
    const missing = capturedPlanningError(() =>
      plan({ route: ROUTE.filter((point) => point.y !== 10) }),
    );
    expect(missing.code).toBe("foundation.route-connection-mismatch");

    const partial = capturedPlanningError(() =>
      plan({ route: ROUTE.filter((point) => point.x !== 12 || point.y !== 10) }),
    );
    expect(partial.code).toBe("foundation.route-connection-mismatch");

    const extra = capturedPlanningError(() => plan({ route: [...ROUTE, { x: 11, y: 9 }] }));
    expect(extra.code).toBe("foundation.route-connection-mismatch");
  });

  it("rejects empty thresholds and empty structural occupancy", () => {
    const empty = capturedPlanningError(() => plan({ threshold: [] }));
    expect(empty.code).toBe("foundation.route-connection-mismatch");

    const emptyOccupancy = capturedPlanningError(() => plan({ occupancy: [] }));
    expect(emptyOccupancy.code).toBe("foundation.bounds-invalid");
  });
});
