import { describe, expect, it } from "vitest";
import {
  assertCellMaskV1,
  assertCellMaskFrameEqual,
  cellMaskCellCount,
  cellMaskContains,
  cellMaskDifference,
  cellMaskEquals,
  cellMaskFromPoints,
  cellMaskIntersection,
  cellMaskSha256,
  cellMaskUnion,
  createCellMask,
  emptyCellMask,
  isCellMaskV1,
  normalizeCellMask,
  projectCellMaskToRoomFrame,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "../../src/spec/cell-mask.ts";

const ROOM_FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: "room/test-room",
  x: 0,
  y: 0,
  width: 5,
  height: 4,
};

describe("CellMaskV1", () => {
  it("sorts, de-duplicates, and maximally merges row spans", () => {
    const normalized = normalizeCellMask({
      encoding: "row-spans-v1",
      frame: ROOM_FRAME,
      spans: [
        { rowOffset: 2, startOffset: 2, endOffset: 4 },
        { rowOffset: 0, startOffset: 2, endOffset: 4 },
        { rowOffset: 0, startOffset: 1, endOffset: 2 },
        { rowOffset: 2, startOffset: 1, endOffset: 3 },
        { rowOffset: 2, startOffset: 1, endOffset: 2 },
      ],
    });

    expect(normalized).toEqual({
      encoding: "row-spans-v1",
      frame: ROOM_FRAME,
      spans: [
        { rowOffset: 0, startOffset: 1, endOffset: 4 },
        { rowOffset: 2, startOffset: 1, endOffset: 4 },
      ],
    });
    expect(() => assertCellMaskV1(normalized)).not.toThrow();
    expect(cellMaskCellCount(normalized)).toBe(6);
  });

  it("rejects adjacent, overlapping, and unsorted wire representations", () => {
    const base: CellMaskV1 = {
      encoding: "row-spans-v1",
      frame: ROOM_FRAME,
      spans: [],
    };

    expect(() =>
      assertCellMaskV1({
        ...base,
        spans: [
          { rowOffset: 0, startOffset: 0, endOffset: 1 },
          { rowOffset: 0, startOffset: 1, endOffset: 2 },
        ],
      }),
    ).toThrow(/maximally merged/);
    expect(() =>
      assertCellMaskV1({
        ...base,
        spans: [
          { rowOffset: 0, startOffset: 0, endOffset: 3 },
          { rowOffset: 0, startOffset: 2, endOffset: 4 },
        ],
      }),
    ).toThrow(/cannot overlap/);
    expect(() =>
      assertCellMaskV1({
        ...base,
        spans: [
          { rowOffset: 2, startOffset: 0, endOffset: 1 },
          { rowOffset: 1, startOffset: 0, endOffset: 1 },
        ],
      }),
    ).toThrow(/must be sorted/);
  });

  it("rejects spans outside the full frame or with non-safe coordinates", () => {
    expect(() =>
      createCellMask(ROOM_FRAME, [{ rowOffset: 4, startOffset: 0, endOffset: 1 }]),
    ).toThrow(/outside the complete frame/);
    expect(() =>
      createCellMask(ROOM_FRAME, [{ rowOffset: 0, startOffset: 2, endOffset: 2 }]),
    ).toThrow(/startOffset < endOffset/);
    expect(() =>
      createCellMask(ROOM_FRAME, [
        { rowOffset: 0, startOffset: 0, endOffset: Number.MAX_SAFE_INTEGER + 1 },
      ]),
    ).toThrow(/safe integer/);
  });

  it("enforces complete room, static-prefab, and transformed frame identities", () => {
    expect(() => emptyCellMask({ ...ROOM_FRAME, x: 1 })).toThrow(/room frames must begin/);
    expect(() => emptyCellMask({ ...ROOM_FRAME, frameId: "prefab/test-room" })).toThrow(
      /room frame IDs/,
    );
    expect(() =>
      emptyCellMask({
        ...ROOM_FRAME,
        coordinateSpace: "prefab-local",
        frameId: "room/test-room",
      }),
    ).toThrow(/prefab frame IDs/);
    expect(() =>
      emptyCellMask({
        ...ROOM_FRAME,
        coordinateSpace: "transformed-prefab-local",
        frameId: "prefab/test-room",
      }),
    ).toThrow(/prefab\/<prefabId>\/transform\/<supported-transform>/);
    expect(() =>
      emptyCellMask({
        ...ROOM_FRAME,
        coordinateSpace: "transformed-prefab-local",
        frameId: "prefab/test-room/transform/rotate-90",
      }),
    ).not.toThrow();
    expect(() =>
      emptyCellMask({
        ...ROOM_FRAME,
        coordinateSpace: "transformed-prefab-local",
        frameId: "prefab/test-room/transform/teleport",
      }),
    ).toThrow(/supported-transform/);
  });

  it("retains the complete frame for empty masks and gives distinct frames distinct digests", () => {
    const room = emptyCellMask(ROOM_FRAME);
    const largerRoom = emptyCellMask({ ...ROOM_FRAME, width: 6 });
    const local = emptyCellMask({
      coordinateSpace: "prefab-local",
      frameId: "prefab/test-room",
      x: -2,
      y: -1,
      width: 5,
      height: 4,
    });

    expect(room.spans).toEqual([]);
    expect(cellMaskSha256(room)).not.toBe(cellMaskSha256(largerRoom));
    expect(cellMaskSha256(room)).not.toBe(cellMaskSha256(local));
  });

  it("matches the locked framed-digest vector", () => {
    const mask = createCellMask(ROOM_FRAME, [
      { rowOffset: 0, startOffset: 1, endOffset: 4 },
      { rowOffset: 2, startOffset: 1, endOffset: 4 },
    ]);

    expect(cellMaskSha256(mask)).toBe(
      "4f57bd5e07a084d85aabe7a41583c00acd0b5feda9f2a4b9f553878a170b6131",
    );
  });

  it("builds maximal spans from absolute points in translated local frames", () => {
    const frame: CellMaskFrameV1 = {
      coordinateSpace: "prefab-local",
      frameId: "prefab/translated",
      x: -2,
      y: -1,
      width: 4,
      height: 3,
    };
    const mask = cellMaskFromPoints(frame, [
      { x: 0, y: 0 },
      { x: -1, y: 0 },
      { x: 0, y: 0 },
    ]);

    expect(mask.spans).toEqual([{ rowOffset: 1, startOffset: 1, endOffset: 3 }]);
    expect(cellMaskContains(mask, { x: -1, y: 0 })).toBe(true);
    expect(cellMaskContains(mask, { x: 1, y: 0 })).toBe(false);
    expect(cellMaskContains(mask, { x: 10, y: 10 })).toBe(false);
  });

  it("rejects points outside the supplied complete frame", () => {
    expect(() => cellMaskFromPoints(ROOM_FRAME, [{ x: 5, y: 0 }])).toThrow(
      /outside the complete frame/,
    );
  });

  it("asserts exact frame equality and compares canonical masks directly", () => {
    const left = createCellMask(ROOM_FRAME, [{ rowOffset: 0, startOffset: 0, endOffset: 2 }]);
    const same = createCellMask({ ...ROOM_FRAME }, [
      { rowOffset: 0, startOffset: 0, endOffset: 1 },
      { rowOffset: 0, startOffset: 1, endOffset: 2 },
    ]);
    const differentCells = createCellMask(ROOM_FRAME, [
      { rowOffset: 0, startOffset: 0, endOffset: 1 },
    ]);
    const differentFrame = emptyCellMask({
      ...ROOM_FRAME,
      frameId: "room/another-room",
    });

    expect(() => assertCellMaskFrameEqual(ROOM_FRAME, { ...ROOM_FRAME })).not.toThrow();
    expect(() => assertCellMaskFrameEqual(ROOM_FRAME, differentFrame.frame)).toThrow(
      /must exactly equal/,
    );
    expect(cellMaskEquals(left, same)).toBe(true);
    expect(cellMaskEquals(left, differentCells)).toBe(false);
    expect(cellMaskEquals(left, differentFrame)).toBe(false);
  });

  it("unions empty, disjoint, overlapping, and adjacent canonical spans", () => {
    const first = createCellMask(ROOM_FRAME, [
      { rowOffset: 0, startOffset: 0, endOffset: 2 },
      { rowOffset: 2, startOffset: 0, endOffset: 1 },
    ]);
    const second = createCellMask(ROOM_FRAME, [
      { rowOffset: 0, startOffset: 1, endOffset: 3 },
      { rowOffset: 2, startOffset: 1, endOffset: 2 },
      { rowOffset: 3, startOffset: 4, endOffset: 5 },
    ]);

    expect(cellMaskUnion(emptyCellMask(ROOM_FRAME), first, second).spans).toEqual([
      { rowOffset: 0, startOffset: 0, endOffset: 3 },
      { rowOffset: 2, startOffset: 0, endOffset: 2 },
      { rowOffset: 3, startOffset: 4, endOffset: 5 },
    ]);
  });

  it("merges many interleaved canonical streams without cumulative re-sorting", () => {
    const frame: CellMaskFrameV1 = {
      coordinateSpace: "room",
      frameId: "room/many-mask-union",
      x: 0,
      y: 0,
      width: 1024,
      height: 32,
    };
    const masks = Array.from({ length: 512 }, (_, maskIndex) =>
      cellMaskFromPoints(
        frame,
        Array.from({ length: frame.height }, (_, y) => ({ x: maskIndex * 2, y })),
      ),
    );

    const union = cellMaskUnion(masks[0]!, ...masks.slice(1));

    expect(union.spans).toHaveLength(16_384);
    expect(union.spans[0]).toEqual({ rowOffset: 0, startOffset: 0, endOffset: 1 });
    expect(union.spans.at(-1)).toEqual({
      rowOffset: 31,
      startOffset: 1022,
      endOffset: 1023,
    });
    expect(cellMaskCellCount(union)).toBe(16_384);
  });

  it("does not mutate or alias algebra and projection inputs", () => {
    const freezeMask = (mask: CellMaskV1): CellMaskV1 => {
      Object.freeze(mask.frame);
      for (const span of mask.spans) Object.freeze(span);
      Object.freeze(mask.spans);
      Object.freeze(mask);
      return mask;
    };
    const first = freezeMask(
      createCellMask(ROOM_FRAME, [{ rowOffset: 0, startOffset: 0, endOffset: 3 }]),
    );
    const second = freezeMask(
      createCellMask(ROOM_FRAME, [{ rowOffset: 0, startOffset: 1, endOffset: 4 }]),
    );
    const local = freezeMask(
      cellMaskFromPoints(
        {
          coordinateSpace: "prefab-local",
          frameId: "prefab/no-alias",
          x: 0,
          y: 0,
          width: 2,
          height: 1,
        },
        [{ x: 0, y: 0 }],
      ),
    );

    const union = cellMaskUnion(first, second);
    const intersection = cellMaskIntersection(first, second);
    const difference = cellMaskDifference(first, second);
    const projection = projectCellMaskToRoomFrame(local, ROOM_FRAME, { x: 2, y: 2 });

    expect(union.frame).not.toBe(first.frame);
    expect(union.spans[0]).not.toBe(first.spans[0]);
    expect(intersection.frame).not.toBe(first.frame);
    expect(intersection.spans[0]).not.toBe(first.spans[0]);
    expect(difference.frame).not.toBe(first.frame);
    expect(difference.spans[0]).not.toBe(first.spans[0]);
    expect(projection.frame).not.toBe(ROOM_FRAME);
    expect(projection.spans[0]).not.toBe(local.spans[0]);
  });

  it("intersects canonical spans without expanding cells", () => {
    const first = createCellMask(ROOM_FRAME, [
      { rowOffset: 0, startOffset: 0, endOffset: 4 },
      { rowOffset: 2, startOffset: 0, endOffset: 2 },
    ]);
    const second = createCellMask(ROOM_FRAME, [
      { rowOffset: 0, startOffset: 2, endOffset: 5 },
      { rowOffset: 2, startOffset: 3, endOffset: 4 },
    ]);

    expect(cellMaskIntersection(first, second).spans).toEqual([
      { rowOffset: 0, startOffset: 2, endOffset: 4 },
    ]);
    expect(cellMaskIntersection(first, second, emptyCellMask(ROOM_FRAME)).spans).toEqual([]);
  });

  it("subtracts one or more canonical masks and maximally merges the result", () => {
    const minuend = createCellMask(ROOM_FRAME, [
      { rowOffset: 0, startOffset: 0, endOffset: 5 },
      { rowOffset: 1, startOffset: 0, endOffset: 5 },
    ]);
    const first = createCellMask(ROOM_FRAME, [
      { rowOffset: 0, startOffset: 1, endOffset: 2 },
      { rowOffset: 0, startOffset: 3, endOffset: 5 },
      { rowOffset: 1, startOffset: 0, endOffset: 1 },
    ]);
    const second = createCellMask(ROOM_FRAME, [{ rowOffset: 1, startOffset: 3, endOffset: 4 }]);

    expect(cellMaskDifference(minuend, emptyCellMask(ROOM_FRAME), first, second).spans).toEqual([
      { rowOffset: 0, startOffset: 0, endOffset: 1 },
      { rowOffset: 0, startOffset: 2, endOffset: 3 },
      { rowOffset: 1, startOffset: 1, endOffset: 3 },
      { rowOffset: 1, startOffset: 4, endOffset: 5 },
    ]);
  });

  it("rejects frame mismatches and non-canonical algebra inputs deterministically", () => {
    const mask = createCellMask(ROOM_FRAME, [{ rowOffset: 0, startOffset: 0, endOffset: 1 }]);
    const otherFrame = emptyCellMask({
      ...ROOM_FRAME,
      frameId: "room/another-room",
    });
    const nonCanonical: CellMaskV1 = {
      encoding: "row-spans-v1",
      frame: ROOM_FRAME,
      spans: [
        { rowOffset: 0, startOffset: 0, endOffset: 1 },
        { rowOffset: 0, startOffset: 1, endOffset: 2 },
      ],
    };

    expect(() => cellMaskUnion(mask, otherFrame)).toThrow(/must exactly equal/);
    expect(() => cellMaskIntersection(mask, otherFrame)).toThrow(/must exactly equal/);
    expect(() => cellMaskDifference(mask, otherFrame)).toThrow(/must exactly equal/);
    expect(() => cellMaskUnion(mask, nonCanonical)).toThrow(/maximally merged/);
  });

  it("projects prefab semantic coordinates into a supplied room frame", () => {
    const localFrame: CellMaskFrameV1 = {
      coordinateSpace: "prefab-local",
      frameId: "prefab/translated",
      x: -2,
      y: -1,
      width: 4,
      height: 3,
    };
    const localMask = cellMaskFromPoints(localFrame, [
      { x: -2, y: -1 },
      { x: -1, y: 0 },
      { x: 0, y: 0 },
    ]);

    expect(projectCellMaskToRoomFrame(localMask, ROOM_FRAME, { x: 3, y: 2 })).toEqual({
      encoding: "row-spans-v1",
      frame: ROOM_FRAME,
      spans: [
        { rowOffset: 1, startOffset: 1, endOffset: 2 },
        { rowOffset: 2, startOffset: 2, endOffset: 4 },
      ],
    });

    const transformedMask = cellMaskFromPoints(
      {
        ...localFrame,
        coordinateSpace: "transformed-prefab-local",
        frameId: "prefab/translated/transform/rotate-90",
      },
      [{ x: 0, y: 0 }],
    );
    expect(projectCellMaskToRoomFrame(transformedMask, ROOM_FRAME, { x: 3, y: 2 }).spans).toEqual([
      { rowOffset: 2, startOffset: 3, endOffset: 4 },
    ]);
  });

  it("rejects invalid projection spaces, origins, and occupied cells outside the room", () => {
    const localFrame: CellMaskFrameV1 = {
      coordinateSpace: "prefab-local",
      frameId: "prefab/translated",
      x: -2,
      y: -1,
      width: 4,
      height: 3,
    };
    const localMask = cellMaskFromPoints(localFrame, [{ x: -2, y: -1 }]);

    expect(() => projectCellMaskToRoomFrame(localMask, ROOM_FRAME, { x: 1, y: 1 })).toThrow(
      /projected cells lie outside/,
    );
    expect(() => projectCellMaskToRoomFrame(localMask, ROOM_FRAME, { x: 0.5, y: 1 })).toThrow(
      /safe integer/,
    );
    expect(() =>
      projectCellMaskToRoomFrame(emptyCellMask(ROOM_FRAME), ROOM_FRAME, { x: 0, y: 0 }),
    ).toThrow(/must be prefab-local or transformed-prefab-local/);
    expect(() => projectCellMaskToRoomFrame(localMask, localFrame, { x: 0, y: 0 })).toThrow(
      /must be room/,
    );
  });

  it("rejects unknown fields and provides a boolean type guard", () => {
    const valid = emptyCellMask(ROOM_FRAME);
    expect(isCellMaskV1(valid)).toBe(true);
    expect(
      isCellMaskV1({
        ...valid,
        minimalBounds: { x: 0, y: 0, width: 1, height: 1 },
      }),
    ).toBe(false);
  });

  it("refuses to digest a non-canonical mask", () => {
    expect(() =>
      cellMaskSha256({
        encoding: "row-spans-v1",
        frame: ROOM_FRAME,
        spans: [
          { rowOffset: 0, startOffset: 0, endOffset: 1 },
          { rowOffset: 0, startOffset: 1, endOffset: 2 },
        ],
      }),
    ).toThrow(/maximally merged/);
  });
});
