import { describe, expect, it } from "vitest";
import { cellMaskFromPoints, type CellMaskFrameV1 } from "../../src/spec/cell-mask.ts";
import { violatesMinimumChebyshevGapV1 } from "../../src/spec/semantic-limits.ts";

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: "room/semantic-limits-test",
  x: 0,
  y: 0,
  width: 8,
  height: 8,
};

describe("shared structural placement limits", () => {
  it("uses one Chebyshev empty-gap predicate for RoomSpec and MapIR placement rules", () => {
    const origin = cellMaskFromPoints(FRAME, [{ x: 2, y: 2 }]);
    const adjacent = cellMaskFromPoints(FRAME, [{ x: 3, y: 3 }]);
    const oneEmptyTile = cellMaskFromPoints(FRAME, [{ x: 4, y: 4 }]);

    expect(violatesMinimumChebyshevGapV1(origin, adjacent, 0)).toBe(false);
    expect(violatesMinimumChebyshevGapV1(origin, adjacent, 1)).toBe(true);
    expect(violatesMinimumChebyshevGapV1(origin, oneEmptyTile, 1)).toBe(false);
    expect(violatesMinimumChebyshevGapV1(origin, oneEmptyTile, 2)).toBe(true);
  });
});
