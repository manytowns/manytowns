import { describe, expect, it } from "vitest";
import {
  cellMaskCellCount,
  cellMaskContains,
  cellMaskFromPoints,
  emptyCellMask,
  type CellMaskFrameV1,
  type CellMaskV1,
  type TilePointV1,
} from "../../src/spec/cell-mask.ts";
import {
  MAX_ROUTE_PLANNER_STATE_BUDGET_V1,
  ROUTE_PLANNER_NEIGHBOR_ORDER_V1,
  RoutePlannerError,
  cornerVertexMaskFromCellMaskV1,
  planOrthogonalCorridorV1,
  preflightRoutePlannerStateBudgetsV1,
} from "../../src/spec/route-planner.ts";

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: "room/route-planner-test",
  x: 0,
  y: 0,
  width: 7,
  height: 5,
};

function mask(points: readonly TilePointV1[], frame: CellMaskFrameV1 = FRAME): CellMaskV1 {
  return cellMaskFromPoints(frame, points);
}

function plan(
  start: readonly TilePointV1[],
  target: readonly TilePointV1[],
  collision: readonly TilePointV1[] = [],
  overrides: Partial<{
    frame: CellMaskFrameV1;
    widthTiles: number;
    stateBudget: number;
  }> = {},
) {
  const frame = overrides.frame ?? FRAME;
  return planOrthogonalCorridorV1({
    frame,
    startTerminalMask: mask(start, frame),
    targetTerminalMask: mask(target, frame),
    collisionMask: mask(collision, frame),
    widthTiles: overrides.widthTiles ?? 1,
    stateBudget: overrides.stateBudget ?? 1_000,
  });
}

function capturedPlannerError(run: () => unknown): RoutePlannerError {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(RoutePlannerError);
  return caught as RoutePlannerError;
}

describe("planOrthogonalCorridorV1", () => {
  it("admits the exact room-wide state ceiling and rejects one aggregate row beyond it", () => {
    const routes = Array.from({ length: 16 }, (_, index) => ({
      id: `route-${String(index).padStart(2, "0")}`,
      widthTiles: 2,
    }));
    const exact = preflightRoutePlannerStateBudgetsV1({ width: 257, height: 257 }, routes);
    expect([...exact.values()].reduce((sum, value) => sum + value, 0)).toBe(
      MAX_ROUTE_PLANNER_STATE_BUDGET_V1,
    );
    expect(() => preflightRoutePlannerStateBudgetsV1({ width: 258, height: 257 }, routes)).toThrow(
      /room-wide 1,048,576 state planner budget/,
    );
  });

  it("selects the canonical straight shortest path and emits a canonical mask", () => {
    const result = plan([{ x: 1, y: 2 }], [{ x: 5, y: 2 }]);

    expect(ROUTE_PLANNER_NEIGHBOR_ORDER_V1).toEqual(["north", "east", "south", "west"]);
    expect(result.footprintTopLeftPath).toEqual([
      { x: 1, y: 2 },
      { x: 2, y: 2 },
      { x: 3, y: 2 },
      { x: 4, y: 2 },
      { x: 5, y: 2 },
    ]);
    expect(result.routeMask).toEqual({
      encoding: "row-spans-v1",
      frame: FRAME,
      spans: [{ rowOffset: 2, startOffset: 1, endOffset: 6 }],
    });
  });

  it("uses the fixed neighbor order to resolve equal-length obstacle detours", () => {
    const first = plan([{ x: 1, y: 2 }], [{ x: 5, y: 2 }], [{ x: 3, y: 2 }]);
    const second = plan([{ x: 1, y: 2 }], [{ x: 5, y: 2 }], [{ x: 3, y: 2 }]);

    expect(first).toEqual(second);
    expect(first.footprintTopLeftPath).toEqual([
      { x: 1, y: 2 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
      { x: 4, y: 1 },
      { x: 5, y: 1 },
      { x: 5, y: 2 },
    ]);
  });

  it("keeps the full square width through bends and contains both terminal masks", () => {
    const wideFrame: CellMaskFrameV1 = {
      ...FRAME,
      frameId: "room/wide-route-test",
      width: 8,
      height: 7,
    };
    const start = [
      { x: 1, y: 5 },
      { x: 2, y: 5 },
    ];
    const target = [
      { x: 5, y: 1 },
      { x: 6, y: 1 },
      { x: 5, y: 2 },
      { x: 6, y: 2 },
    ];
    const result = plan(start, target, [], {
      frame: wideFrame,
      widthTiles: 2,
    });

    for (const topLeft of result.footprintTopLeftPath) {
      for (let y = topLeft.y; y < topLeft.y + 2; y += 1) {
        for (let x = topLeft.x; x < topLeft.x + 2; x += 1) {
          expect(cellMaskContains(result.routeMask, { x, y })).toBe(true);
        }
      }
    }
    for (const point of [...start, ...target]) {
      expect(cellMaskContains(result.routeMask, point)).toBe(true);
    }
    const bendIndex = result.footprintTopLeftPath.findIndex((point, index, path) => {
      const previous = path[index - 1];
      const next = path[index + 1];
      if (previous == null || next == null) return false;
      return previous.x !== next.x && previous.y !== next.y;
    });
    expect(bendIndex).toBeGreaterThan(0);
  });

  it("detours a width-two footprint around obstacles without clipping a corner", () => {
    const detourFrame: CellMaskFrameV1 = {
      ...FRAME,
      frameId: "room/wide-obstacle-detour-test",
      width: 9,
      height: 7,
    };
    const start = [
      { x: 1, y: 3 },
      { x: 2, y: 3 },
      { x: 1, y: 4 },
      { x: 2, y: 4 },
    ];
    const target = [
      { x: 6, y: 3 },
      { x: 7, y: 3 },
      { x: 6, y: 4 },
      { x: 7, y: 4 },
    ];
    const collision = [
      { x: 4, y: 3 },
      { x: 4, y: 4 },
    ];

    const result = plan(start, target, collision, {
      frame: detourFrame,
      widthTiles: 2,
    });

    expect(result.footprintTopLeftPath).toEqual([
      { x: 1, y: 3 },
      { x: 1, y: 2 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
      { x: 4, y: 1 },
      { x: 5, y: 1 },
      { x: 6, y: 1 },
      { x: 6, y: 2 },
      { x: 6, y: 3 },
    ]);
    for (const point of collision) {
      expect(cellMaskContains(result.routeMask, point)).toBe(false);
    }
  });

  it("permits a one-tile choke only for a one-tile corridor", () => {
    const chokeFrame: CellMaskFrameV1 = {
      ...FRAME,
      frameId: "room/route-choke-test",
      height: 7,
    };
    const separatingWall = Array.from({ length: chokeFrame.height }, (_, y) => ({
      x: 3,
      y,
    })).filter((point) => point.y !== 3);
    const start = [{ x: 1, y: 3 }];
    const target = [{ x: 5, y: 3 }];

    const narrow = plan(start, target, separatingWall, {
      frame: chokeFrame,
      widthTiles: 1,
    });
    expect(cellMaskContains(narrow.routeMask, { x: 3, y: 3 })).toBe(true);

    const wide = capturedPlannerError(() =>
      plan(start, target, separatingWall, {
        frame: chokeFrame,
        widthTiles: 2,
      }),
    );
    expect(wide).toMatchObject({ code: "no-route", path: "input" });
  });

  it("treats containing terminal footprints as canonical multi-source and multi-target sets", () => {
    const result = plan([{ x: 2, y: 2 }], [{ x: 2, y: 2 }], [], {
      widthTiles: 2,
      stateBudget: 4,
    });

    expect(result.footprintTopLeftPath).toEqual([{ x: 1, y: 1 }]);
    expect(result.visitedStateCount).toBe(4);
    expect(cellMaskCellCount(result.routeMask)).toBe(4);

    const belowExactBudget = capturedPlannerError(() =>
      plan([{ x: 2, y: 2 }], [{ x: 2, y: 2 }], [], {
        widthTiles: 2,
        stateBudget: 3,
      }),
    );
    expect(belowExactBudget).toMatchObject({
      code: "state-budget-exceeded",
      path: "input.stateBudget",
    });
  });

  it("rejects mismatched, empty, oversized, blocked, and unplaceable terminals", () => {
    const otherFrame: CellMaskFrameV1 = {
      ...FRAME,
      frameId: "room/other-route-test",
    };
    const mismatch = capturedPlannerError(() =>
      planOrthogonalCorridorV1({
        frame: FRAME,
        startTerminalMask: mask([{ x: 1, y: 1 }], otherFrame),
        targetTerminalMask: mask([{ x: 5, y: 1 }]),
        collisionMask: emptyCellMask(FRAME),
        widthTiles: 1,
        stateBudget: 100,
      }),
    );
    expect(mismatch).toMatchObject({
      code: "frame-mismatch",
      path: "input.startTerminalMask.frame",
    });

    const empty = capturedPlannerError(() =>
      planOrthogonalCorridorV1({
        frame: FRAME,
        startTerminalMask: emptyCellMask(FRAME),
        targetTerminalMask: mask([{ x: 5, y: 1 }]),
        collisionMask: emptyCellMask(FRAME),
        widthTiles: 1,
        stateBudget: 100,
      }),
    );
    expect(empty).toMatchObject({
      code: "empty-terminal",
      path: "input.startTerminalMask",
    });

    const tooLarge = capturedPlannerError(() =>
      plan(
        [
          { x: 1, y: 1 },
          { x: 3, y: 1 },
        ],
        [{ x: 5, y: 1 }],
        [],
        { widthTiles: 2 },
      ),
    );
    expect(tooLarge).toMatchObject({
      code: "terminal-too-large",
      path: "input.startTerminalMask",
    });

    const blocked = capturedPlannerError(() =>
      plan([{ x: 1, y: 1 }], [{ x: 5, y: 1 }], [{ x: 1, y: 1 }]),
    );
    expect(blocked).toMatchObject({
      code: "terminal-blocked",
      path: "input.startTerminalMask",
    });

    const unplaceableFrame: CellMaskFrameV1 = {
      ...FRAME,
      frameId: "room/unplaceable-route-test",
      width: 3,
      height: 3,
    };
    const unplaceable = capturedPlannerError(() =>
      plan(
        [{ x: 1, y: 1 }],
        [{ x: 1, y: 1 }],
        [
          { x: 0, y: 0 },
          { x: 2, y: 0 },
          { x: 0, y: 2 },
          { x: 2, y: 2 },
        ],
        { frame: unplaceableFrame, widthTiles: 2 },
      ),
    );
    expect(unplaceable).toMatchObject({
      code: "terminal-unplaceable",
      path: "input.startTerminalMask",
    });
  });

  it("reports blocked and unplaceable target terminals at the target path", () => {
    const blocked = capturedPlannerError(() =>
      plan([{ x: 1, y: 1 }], [{ x: 5, y: 1 }], [{ x: 5, y: 1 }]),
    );
    expect(blocked).toMatchObject({
      code: "terminal-blocked",
      path: "input.targetTerminalMask",
    });

    const targetFrame: CellMaskFrameV1 = {
      ...FRAME,
      frameId: "room/unplaceable-target-test",
      width: 5,
      height: 3,
    };
    const unplaceable = capturedPlannerError(() =>
      plan(
        [{ x: 0, y: 1 }],
        [{ x: 3, y: 1 }],
        [
          { x: 2, y: 0 },
          { x: 4, y: 0 },
          { x: 2, y: 2 },
          { x: 4, y: 2 },
        ],
        { frame: targetFrame, widthTiles: 2 },
      ),
    );
    expect(unplaceable).toMatchObject({
      code: "terminal-unplaceable",
      path: "input.targetTerminalMask",
    });
  });

  it("caps terminal-footprint preprocessing before enumerating a huge candidate set", () => {
    const largeFrame: CellMaskFrameV1 = {
      ...FRAME,
      frameId: "room/terminal-preprocessing-budget-test",
      width: 2_050,
      height: 2_050,
    };
    const center = [{ x: 1_025, y: 1_025 }];

    const error = capturedPlannerError(() =>
      plan(center, center, [], {
        frame: largeFrame,
        widthTiles: 1_025,
        stateBudget: MAX_ROUTE_PLANNER_STATE_BUDGET_V1,
      }),
    );
    expect(error).toMatchObject({
      code: "terminal-footprint-budget-exceeded",
      path: "input.startTerminalMask",
    });
  });

  it("distinguishes an exhausted state budget from a proven no-route result", () => {
    const budget = capturedPlannerError(() =>
      plan([{ x: 0, y: 0 }], [{ x: 6, y: 4 }], [], { stateBudget: 1 }),
    );
    expect(budget).toMatchObject({
      code: "state-budget-exceeded",
      path: "input.stateBudget",
    });

    const separatingWall = Array.from({ length: FRAME.height }, (_, y) => ({
      x: 3,
      y,
    }));
    const noRoute = capturedPlannerError(() =>
      plan([{ x: 1, y: 2 }], [{ x: 5, y: 2 }], separatingWall),
    );
    expect(noRoute).toMatchObject({ code: "no-route", path: "input" });
  });

  it("enforces safe explicit width and state-budget bounds without mutating inputs", () => {
    const invalidWidth = capturedPlannerError(() =>
      plan([{ x: 1, y: 1 }], [{ x: 5, y: 1 }], [], { widthTiles: 0 }),
    );
    expect(invalidWidth.code).toBe("invalid-width");

    const invalidBudget = capturedPlannerError(() =>
      plan([{ x: 1, y: 1 }], [{ x: 5, y: 1 }], [], {
        stateBudget: MAX_ROUTE_PLANNER_STATE_BUDGET_V1 + 1,
      }),
    );
    expect(invalidBudget.code).toBe("invalid-state-budget");

    const frozenInput = {
      frame: Object.freeze({ ...FRAME }),
      startTerminalMask: mask([{ x: 1, y: 2 }]),
      targetTerminalMask: mask([{ x: 5, y: 2 }]),
      collisionMask: emptyCellMask(FRAME),
      widthTiles: 1,
      stateBudget: 100,
    };
    frozenInput.startTerminalMask.spans.forEach(Object.freeze);
    frozenInput.targetTerminalMask.spans.forEach(Object.freeze);
    frozenInput.collisionMask.spans.forEach(Object.freeze);
    Object.freeze(frozenInput.startTerminalMask.spans);
    Object.freeze(frozenInput.targetTerminalMask.spans);
    Object.freeze(frozenInput.collisionMask.spans);
    Object.freeze(frozenInput.startTerminalMask);
    Object.freeze(frozenInput.targetTerminalMask);
    Object.freeze(frozenInput.collisionMask);
    Object.freeze(frozenInput);

    expect(() => planOrthogonalCorridorV1(frozenInput)).not.toThrow();
  });
});

describe("cornerVertexMaskFromCellMaskV1", () => {
  it("unions each routed cell's four corners in canonical row-major order", () => {
    const routeMask = mask([
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 2, y: 2 },
    ]);

    expect(cornerVertexMaskFromCellMaskV1(routeMask)).toEqual({
      frameId: FRAME.frameId,
      roomWidth: FRAME.width,
      roomHeight: FRAME.height,
      points: [
        { x: 1, y: 1 },
        { x: 2, y: 1 },
        { x: 3, y: 1 },
        { x: 1, y: 2 },
        { x: 2, y: 2 },
        { x: 3, y: 2 },
        { x: 2, y: 3 },
        { x: 3, y: 3 },
      ],
    });
  });

  it("rejects non-room masks instead of silently changing coordinate semantics", () => {
    const prefabFrame: CellMaskFrameV1 = {
      coordinateSpace: "prefab-local",
      frameId: "prefab/route-planner-test",
      x: -2,
      y: -1,
      width: 3,
      height: 3,
    };
    const error = capturedPlannerError(() =>
      cornerVertexMaskFromCellMaskV1(mask([{ x: -1, y: 0 }], prefabFrame)),
    );
    expect(error).toMatchObject({
      code: "unsupported-coordinate-space",
      path: "mask.frame.coordinateSpace",
    });
  });
});
