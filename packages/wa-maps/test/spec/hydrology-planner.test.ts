import { describe, expect, it } from "vitest";
import {
  cellMaskFromPoints,
  createCellMask,
  emptyCellMask,
  type CellMaskFrameV1,
} from "../../src/spec/cell-mask.ts";
import {
  HydrologyPlanningErrorV1,
  planImpassableWaterBodyV1,
} from "../../src/spec/hydrology-planner.ts";

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: "room/test/hydrology",
  x: 0,
  y: 0,
  width: 8,
  height: 6,
};

describe("impassable hydrology planner", () => {
  it("derives exact collision, corner geometry, and shoreline write authority", () => {
    const waterMask = cellMaskFromPoints(FRAME, [
      { x: 2, y: 2 },
      { x: 3, y: 2 },
      { x: 2, y: 3 },
      { x: 3, y: 3 },
    ]);
    const plan = planImpassableWaterBodyV1({ frame: FRAME, waterMask });

    expect(plan.waterMask).toEqual(waterMask);
    expect(plan.waterMask).not.toBe(waterMask);
    expect(plan.collisionMask).toEqual(waterMask);
    expect(plan.collisionMask).not.toBe(waterMask);
    expect(plan.surfaceVertices).toEqual({
      frameId: FRAME.frameId,
      roomWidth: FRAME.width,
      roomHeight: FRAME.height,
      points: Array.from({ length: 3 }, (_, rowOffset) =>
        Array.from({ length: 3 }, (_, columnOffset) => ({
          x: 2 + columnOffset,
          y: 2 + rowOffset,
        })),
      ).flat(),
    });
    expect(plan.renderMask.spans).toEqual(
      Array.from({ length: 4 }, (_, rowOffset) => ({
        rowOffset: 1 + rowOffset,
        startOffset: 1,
        endOffset: 5,
      })),
    );
  });

  it("clips transition writes to the room frame at map edges", () => {
    const plan = planImpassableWaterBodyV1({
      frame: FRAME,
      waterMask: cellMaskFromPoints(FRAME, [{ x: 0, y: 0 }]),
    });

    expect(plan.surfaceVertices.points).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: 1, y: 1 },
    ]);
    expect(plan.renderMask.spans).toEqual([
      { rowOffset: 0, startOffset: 0, endOffset: 2 },
      { rowOffset: 1, startOffset: 0, endOffset: 2 },
    ]);
  });

  it("fails closed for empty, noncanonical, or differently framed masks", () => {
    expect(() =>
      planImpassableWaterBodyV1({
        frame: FRAME,
        waterMask: emptyCellMask(FRAME),
      }),
    ).toThrowError(
      expect.objectContaining<Partial<HydrologyPlanningErrorV1>>({
        code: "hydrology.empty-water-body",
      }),
    );

    const malformed = cellMaskFromPoints(FRAME, [{ x: 2, y: 2 }]);
    malformed.spans.push({ rowOffset: 2, startOffset: 2, endOffset: 3 });
    expect(() => planImpassableWaterBodyV1({ frame: FRAME, waterMask: malformed })).toThrowError(
      expect.objectContaining<Partial<HydrologyPlanningErrorV1>>({
        code: "hydrology.invalid-mask",
      }),
    );

    const otherFrame = { ...FRAME, frameId: "room/test/other" };
    expect(() =>
      planImpassableWaterBodyV1({
        frame: FRAME,
        waterMask: cellMaskFromPoints(otherFrame, [{ x: 2, y: 2 }]),
      }),
    ).toThrowError(
      expect.objectContaining<Partial<HydrologyPlanningErrorV1>>({
        code: "hydrology.frame-mismatch",
      }),
    );

    const offsetFrame = { ...FRAME, x: 1 };
    expect(() =>
      planImpassableWaterBodyV1({
        frame: offsetFrame,
        waterMask: {
          encoding: "row-spans-v1",
          frame: offsetFrame,
          spans: [{ rowOffset: 2, startOffset: 0, endOffset: 1 }],
        },
      }),
    ).toThrowError(
      expect.objectContaining<Partial<HydrologyPlanningErrorV1>>({
        code: "hydrology.invalid-frame",
      }),
    );

    for (const points of [
      [
        { x: 1, y: 1 },
        { x: 5, y: 4 },
      ],
      [
        { x: 1, y: 1 },
        { x: 2, y: 2 },
      ],
    ]) {
      expect(() =>
        planImpassableWaterBodyV1({
          frame: FRAME,
          waterMask: cellMaskFromPoints(FRAME, points),
        }),
      ).toThrowError(
        expect.objectContaining<Partial<HydrologyPlanningErrorV1>>({
          code: "hydrology.disconnected-water-body",
        }),
      );
    }
  });

  it("reports derived shoreline complexity as hydrology-owned failure", () => {
    const largeFrame: CellMaskFrameV1 = {
      ...FRAME,
      frameId: "room/test/hydrology-large",
      width: 4_096,
      height: 24,
    };
    const waterMask = createCellMask(
      largeFrame,
      Array.from({ length: largeFrame.height }, (_, rowOffset) => ({
        rowOffset,
        startOffset: 0,
        endOffset: largeFrame.width,
      })),
    );

    expect(() => planImpassableWaterBodyV1({ frame: largeFrame, waterMask })).toThrowError(
      expect.objectContaining<Partial<HydrologyPlanningErrorV1>>({
        code: "hydrology.result-too-complex",
      }),
    );
  });
});
