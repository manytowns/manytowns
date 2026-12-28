import { describe, expect, it } from "vitest";
import {
  cellMaskContains,
  cellMaskFromPoints,
  createCellMask,
  emptyCellMask,
  type CellMaskFrameV1,
} from "../../src/spec/cell-mask.ts";
import {
  ElevationPlanningErrorV1,
  planImpassableCliffMassV1,
} from "../../src/spec/elevation-planner.ts";

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: "room/test/elevation",
  x: 0,
  y: 0,
  width: 8,
  height: 6,
};

describe("impassable elevation planner", () => {
  it("derives exact collision, unique corner geometry, and clipped render authority", () => {
    const cliffMask = cellMaskFromPoints(FRAME, [
      { x: 2, y: 2 },
      { x: 3, y: 2 },
      { x: 2, y: 3 },
      { x: 3, y: 3 },
    ]);
    const plan = planImpassableCliffMassV1({ frame: FRAME, cliffMask });

    expect(plan.cliffMask).toEqual(cliffMask);
    expect(plan.cliffMask).not.toBe(cliffMask);
    expect(plan.collisionMask).toEqual(cliffMask);
    expect(plan.collisionMask).not.toBe(cliffMask);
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
    expect(new Set(plan.surfaceVertices.points.map(({ x, y }) => `${x},${y}`)).size).toBe(
      plan.surfaceVertices.points.length,
    );
    expect(plan.renderMask.spans).toEqual(
      Array.from({ length: 4 }, (_, rowOffset) => ({
        rowOffset: 1 + rowOffset,
        startOffset: 1,
        endOffset: 5,
      })),
    );
    expect(plan).not.toHaveProperty("faceProjection");
  });

  it("derives one exact in-band south face without changing cliff collision", () => {
    const cliffMask = cellMaskFromPoints(
      FRAME,
      Array.from({ length: 4 }, (_, rowOffset) =>
        Array.from({ length: 4 }, (_, columnOffset) => ({
          x: 2 + columnOffset,
          y: 1 + rowOffset,
        })),
      ).flat(),
    );
    const plan = planImpassableCliffMassV1({
      frame: FRAME,
      cliffMask,
      faceProjection: {
        kind: "south-facing-cliff-v1",
        placement: "in-band",
        rowCount: 2,
      },
    });

    expect(plan.collisionMask).toEqual(cliffMask);
    expect(plan.faceProjection).toEqual({
      kind: "south-facing-cliff-v1",
      placement: "in-band",
      rowCount: 2,
      mask: createCellMask(FRAME, [
        { rowOffset: 3, startOffset: 2, endOffset: 6 },
        { rowOffset: 4, startOffset: 2, endOffset: 6 },
      ]),
    });
  });

  it("derives an exact sealed 5x2 plateau with a disjoint three-row hanging face", () => {
    const frame: CellMaskFrameV1 = {
      ...FRAME,
      frameId: "room/test/sealed-plateau",
      height: 8,
    };
    const cliffMask = createCellMask(frame, [
      { rowOffset: 1, startOffset: 1, endOffset: 6 },
      { rowOffset: 2, startOffset: 1, endOffset: 6 },
    ]);
    const plan = planImpassableCliffMassV1({
      frame,
      cliffMask,
      faceProjection: {
        kind: "south-hanging-cliff-v2",
        placement: "below-top",
        rowCount: 3,
      },
    });

    expect(plan.faceProjection).toEqual({
      kind: "south-hanging-cliff-v2",
      placement: "below-top",
      rowCount: 3,
      topMask: cliffMask,
      northRimMask: createCellMask(frame, [{ rowOffset: 1, startOffset: 1, endOffset: 6 }]),
      sideEdgeMask: createCellMask(frame, [
        { rowOffset: 2, startOffset: 1, endOffset: 2 },
        { rowOffset: 2, startOffset: 5, endOffset: 6 },
      ]),
      mask: createCellMask(frame, [
        { rowOffset: 3, startOffset: 1, endOffset: 6 },
        { rowOffset: 4, startOffset: 1, endOffset: 6 },
        { rowOffset: 5, startOffset: 1, endOffset: 6 },
      ]),
    });
    expect(plan.collisionMask).toEqual(
      createCellMask(frame, [
        { rowOffset: 1, startOffset: 1, endOffset: 6 },
        { rowOffset: 2, startOffset: 1, endOffset: 2 },
        { rowOffset: 2, startOffset: 5, endOffset: 6 },
        { rowOffset: 3, startOffset: 1, endOffset: 6 },
        { rowOffset: 4, startOffset: 1, endOffset: 6 },
        { rowOffset: 5, startOffset: 1, endOffset: 6 },
      ]),
    );
    expect(plan.renderMask).toEqual(
      createCellMask(
        frame,
        Array.from({ length: 5 }, (_, rowOffset) => ({
          rowOffset: rowOffset + 1,
          startOffset: 1,
          endOffset: 6,
        })),
      ),
    );
    expect(cellMaskContains(plan.collisionMask, { x: 3, y: 2 })).toBe(false);
    expect(cellMaskContains(plan.renderMask, { x: 3, y: 2 })).toBe(true);
    expect(cellMaskContains(plan.collisionMask, { x: 3, y: 6 })).toBe(false);
    expect(cellMaskContains(plan.renderMask, { x: 3, y: 6 })).toBe(false);
  });

  it("fails closed for nonrectangular or out-of-frame hanging plateaus", () => {
    const faceProjection = {
      kind: "south-hanging-cliff-v2" as const,
      placement: "below-top" as const,
      rowCount: 3,
    };
    expect(() =>
      planImpassableCliffMassV1({
        frame: FRAME,
        cliffMask: createCellMask(FRAME, [
          { rowOffset: 1, startOffset: 1, endOffset: 6 },
          { rowOffset: 2, startOffset: 1, endOffset: 5 },
        ]),
        faceProjection,
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
        code: "elevation.unsupported-face-geometry",
      }),
    );
    expect(() =>
      planImpassableCliffMassV1({
        frame: FRAME,
        cliffMask: createCellMask(FRAME, [
          { rowOffset: 2, startOffset: 1, endOffset: 6 },
          { rowOffset: 3, startOffset: 1, endOffset: 6 },
        ]),
        faceProjection,
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
        code: "elevation.unsupported-face-geometry",
      }),
    );
  });

  it("fails closed for invalid or unsupported south-face geometry", () => {
    const rectangle = (x: number, y: number, width: number, height: number) =>
      cellMaskFromPoints(
        FRAME,
        Array.from({ length: height }, (_, rowOffset) =>
          Array.from({ length: width }, (_, columnOffset) => ({
            x: x + columnOffset,
            y: y + rowOffset,
          })),
        ).flat(),
      );
    const faceProjection = {
      kind: "south-facing-cliff-v1" as const,
      placement: "in-band" as const,
      rowCount: 2,
    };

    expect(() =>
      planImpassableCliffMassV1({
        frame: FRAME,
        cliffMask: rectangle(2, 1, 3, 4),
        faceProjection: { ...faceProjection, rowCount: 1 },
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
        code: "elevation.invalid-face-projection",
      }),
    );
    expect(() =>
      planImpassableCliffMassV1({
        frame: FRAME,
        cliffMask: rectangle(2, 1, 1, 4),
        faceProjection,
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
        code: "elevation.unsupported-face-geometry",
      }),
    );
    expect(() =>
      planImpassableCliffMassV1({
        frame: FRAME,
        cliffMask: rectangle(2, 2, 3, 2),
        faceProjection,
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
        code: "elevation.unsupported-face-geometry",
      }),
    );
    expect(() =>
      planImpassableCliffMassV1({
        frame: FRAME,
        cliffMask: cellMaskFromPoints(FRAME, [
          { x: 2, y: 1 },
          { x: 3, y: 1 },
          { x: 4, y: 1 },
          { x: 2, y: 2 },
          { x: 3, y: 2 },
          { x: 4, y: 2 },
          { x: 2, y: 3 },
          { x: 3, y: 3 },
          { x: 4, y: 3 },
          { x: 2, y: 4 },
          { x: 3, y: 4 },
        ]),
        faceProjection,
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
        code: "elevation.unsupported-face-geometry",
      }),
    );
  });

  it("clips transition writes to the room frame at map edges", () => {
    const plan = planImpassableCliffMassV1({
      frame: FRAME,
      cliffMask: cellMaskFromPoints(FRAME, [{ x: 0, y: 0 }]),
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

  it("rejects a renderer-full non-cliff cell outside physical authority", () => {
    const cliffMask = cellMaskFromPoints(FRAME, [
      { x: 2, y: 2 },
      { x: 3, y: 2 },
      { x: 4, y: 2 },
      { x: 2, y: 3 },
      { x: 3, y: 3 },
      { x: 2, y: 4 },
      { x: 3, y: 4 },
      { x: 4, y: 4 },
    ]);

    expect(() => planImpassableCliffMassV1({ frame: FRAME, cliffMask })).toThrowError(
      expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
        code: "elevation.renderer-full-cell-outside-cliff",
      }),
    );
  });

  it("fails closed for empty, noncanonical, disconnected, or differently framed masks", () => {
    expect(() =>
      planImpassableCliffMassV1({
        frame: FRAME,
        cliffMask: emptyCellMask(FRAME),
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
        code: "elevation.empty-cliff-mass",
      }),
    );

    const malformed = cellMaskFromPoints(FRAME, [{ x: 2, y: 2 }]);
    malformed.spans.push({ rowOffset: 2, startOffset: 2, endOffset: 3 });
    expect(() => planImpassableCliffMassV1({ frame: FRAME, cliffMask: malformed })).toThrowError(
      expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
        code: "elevation.invalid-mask",
      }),
    );

    const otherFrame = { ...FRAME, frameId: "room/test/other" };
    expect(() =>
      planImpassableCliffMassV1({
        frame: FRAME,
        cliffMask: cellMaskFromPoints(otherFrame, [{ x: 2, y: 2 }]),
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
        code: "elevation.frame-mismatch",
      }),
    );

    const offsetFrame = { ...FRAME, x: 1 };
    expect(() =>
      planImpassableCliffMassV1({
        frame: offsetFrame,
        cliffMask: {
          encoding: "row-spans-v1",
          frame: offsetFrame,
          spans: [{ rowOffset: 2, startOffset: 0, endOffset: 1 }],
        },
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
        code: "elevation.invalid-frame",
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
        planImpassableCliffMassV1({
          frame: FRAME,
          cliffMask: cellMaskFromPoints(FRAME, points),
        }),
      ).toThrowError(
        expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
          code: "elevation.disconnected-cliff-mass",
        }),
      );
    }
  });

  it("reports derived cliff complexity as elevation-owned failure", () => {
    const largeFrame: CellMaskFrameV1 = {
      ...FRAME,
      frameId: "room/test/elevation-large",
      width: 4_096,
      height: 24,
    };
    const cliffMask = createCellMask(
      largeFrame,
      Array.from({ length: largeFrame.height }, (_, rowOffset) => ({
        rowOffset,
        startOffset: 0,
        endOffset: largeFrame.width,
      })),
    );

    expect(() => planImpassableCliffMassV1({ frame: largeFrame, cliffMask })).toThrowError(
      expect.objectContaining<Partial<ElevationPlanningErrorV1>>({
        code: "elevation.result-too-complex",
      }),
    );
  });
});
