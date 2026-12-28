import { describe, expect, it } from "vitest";
import {
  cellMaskCellCount,
  cellMaskContains,
  cellMaskEquals,
  cellMaskIntersection,
  cellMaskUnion,
  type CellMaskFrameV1,
} from "../../src/spec/cell-mask.ts";
import {
  planSealedPerimeterWithGatesV1,
  RoomBoundaryGatePlanError,
  type RoomBoundaryGateIntentV1,
} from "../../src/spec/room-boundary-gates.ts";

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: "room/validation/boundary-gates",
  x: 0,
  y: 0,
  width: 10,
  height: 8,
};

function gate(
  id: string,
  overrides: Partial<Omit<RoomBoundaryGateIntentV1, "id">> = {},
): RoomBoundaryGateIntentV1 {
  return {
    id,
    side: "south",
    offsetTiles: 4,
    widthTiles: 2,
    approachDepthTiles: 2,
    requiredConnection: true,
    ...overrides,
  };
}

function plan(gates: RoomBoundaryGateIntentV1[] = [gate("south-main")]) {
  return planSealedPerimeterWithGatesV1({
    frame: FRAME,
    materialFamilyId: "boundary.fence.picket",
    gates,
  });
}

function bytes(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value, null, 1));
}

describe("sealed perimeter with gates planner", () => {
  it("derives exact physical and visual authority from the full perimeter minus thresholds", () => {
    const result = plan([
      gate("east-service", {
        side: "east",
        offsetTiles: 2,
        widthTiles: 2,
        approachDepthTiles: 2,
        requiredConnection: false,
      }),
      gate("south-main", { approachDepthTiles: 3 }),
    ]);

    expect(result.kind).toBe("materialized-sealed-perimeter-with-gates-v1");
    expect(result.materialFamilyId).toBe("boundary.fence.picket");
    expect(cellMaskCellCount(result.fullPerimeterMask)).toBe(32);
    expect(cellMaskCellCount(result.gateThresholdMask)).toBe(4);
    expect(cellMaskCellCount(result.boundaryMask)).toBe(28);
    expect(cellMaskEquals(result.collisionMask, result.boundaryMask)).toBe(true);
    expect(cellMaskEquals(result.visualMask, result.boundaryMask)).toBe(true);
    expect(
      cellMaskEquals(
        cellMaskUnion(result.boundaryMask, result.gateThresholdMask),
        result.fullPerimeterMask,
      ),
    ).toBe(true);
    expect(
      cellMaskCellCount(cellMaskIntersection(result.boundaryMask, result.gateThresholdMask)),
    ).toBe(0);
    expect(
      cellMaskCellCount(cellMaskIntersection(result.collisionMask, result.approachClearanceMask)),
    ).toBe(0);
    expect(result.gates.map(({ id, requiredConnection }) => ({ id, requiredConnection }))).toEqual([
      { id: "east-service", requiredConnection: false },
      { id: "south-main", requiredConnection: true },
    ]);

    for (const corner of [
      { x: 0, y: 0 },
      { x: 9, y: 0 },
      { x: 0, y: 7 },
      { x: 9, y: 7 },
    ]) {
      expect(cellMaskContains(result.boundaryMask, corner)).toBe(true);
    }
  });

  it("projects threshold and inward approach geometry correctly on all four sides", () => {
    const squareFrame = { ...FRAME, width: 9, height: 9 };
    const result = planSealedPerimeterWithGatesV1({
      frame: squareFrame,
      materialFamilyId: "boundary.fence.picket",
      gates: [
        gate("east", {
          side: "east",
          offsetTiles: 3,
          widthTiles: 2,
          approachDepthTiles: 2,
        }),
        gate("north", {
          side: "north",
          offsetTiles: 3,
          widthTiles: 2,
          approachDepthTiles: 2,
        }),
        gate("south", {
          side: "south",
          offsetTiles: 3,
          widthTiles: 2,
          approachDepthTiles: 2,
        }),
        gate("west", {
          side: "west",
          offsetTiles: 3,
          widthTiles: 2,
          approachDepthTiles: 2,
        }),
      ],
    });
    const byId = new Map(result.gates.map((item) => [item.id, item]));

    for (const point of [
      { x: 8, y: 3 },
      { x: 8, y: 4 },
      { x: 3, y: 0 },
      { x: 4, y: 0 },
      { x: 3, y: 8 },
      { x: 4, y: 8 },
      { x: 0, y: 3 },
      { x: 0, y: 4 },
    ]) {
      expect(cellMaskContains(result.gateThresholdMask, point), JSON.stringify(point)).toBe(true);
    }
    for (const point of [
      { x: 6, y: 3 },
      { x: 7, y: 4 },
      { x: 3, y: 1 },
      { x: 4, y: 2 },
      { x: 3, y: 6 },
      { x: 4, y: 7 },
      { x: 1, y: 3 },
      { x: 2, y: 4 },
    ]) {
      expect(cellMaskContains(result.approachClearanceMask, point), JSON.stringify(point)).toBe(
        true,
      );
    }
    expect(cellMaskCellCount(byId.get("east")!.thresholdMask)).toBe(2);
    expect(cellMaskCellCount(byId.get("east")!.approachMask)).toBe(4);
    expect(cellMaskCellCount(result.gateThresholdMask)).toBe(8);
    expect(cellMaskCellCount(result.approachClearanceMask)).toBe(16);
  });

  it("supports a fully sealed perimeter with no gates and returns deterministic isolated bytes", () => {
    const input = {
      frame: { ...FRAME },
      materialFamilyId: "boundary.fence.picket",
      gates: [] as RoomBoundaryGateIntentV1[],
    };
    const first = planSealedPerimeterWithGatesV1(input);
    const second = planSealedPerimeterWithGatesV1(structuredClone(input));

    expect(bytes(second)).toEqual(bytes(first));
    expect(cellMaskCellCount(first.fullPerimeterMask)).toBe(32);
    expect(cellMaskEquals(first.boundaryMask, first.fullPerimeterMask)).toBe(true);
    expect(first.gateThresholdMask.spans).toEqual([]);
    expect(first.approachClearanceMask.spans).toEqual([]);
    expect(Object.keys(first).sort()).toEqual([
      "approachClearanceMask",
      "boundaryMask",
      "collisionMask",
      "frame",
      "fullPerimeterMask",
      "gateThresholdMask",
      "gates",
      "kind",
      "materialFamilyId",
      "visualMask",
    ]);

    input.frame.width = 20;
    first.collisionMask.spans[0]!.endOffset = 1;
    expect(first.frame.width).toBe(10);
    expect(first.visualMask.spans[0]!.endOffset).toBe(10);
    expect(first.boundaryMask.spans[0]!.endOffset).toBe(10);
  });

  it("requires unique unsigned-UTF-8 gate ordering", () => {
    expect(() => plan([gate("z-gate"), gate("a-gate", { offsetTiles: 1 })])).toThrow(
      /unique and sorted by unsigned UTF-8/,
    );
    expect(() => plan([gate("same"), gate("same", { offsetTiles: 1 })])).toThrow(
      /unique and sorted by unsigned UTF-8/,
    );
  });

  it("rejects overlapping thresholds but permits adjacent distinct gates", () => {
    expect(() =>
      plan([
        gate("alpha", { offsetTiles: 2, widthTiles: 3 }),
        gate("beta", { offsetTiles: 4, widthTiles: 2 }),
      ]),
    ).toThrow(/threshold overlaps gate "alpha"/);

    const adjacent = plan([
      gate("alpha", { offsetTiles: 2, widthTiles: 2 }),
      gate("beta", { offsetTiles: 4, widthTiles: 2 }),
    ]);
    expect(cellMaskCellCount(adjacent.gateThresholdMask)).toBe(4);
  });

  it("keeps both side corners sealed and bounds the inward approach", () => {
    for (const invalid of [
      gate("corner-left", { offsetTiles: 0, widthTiles: 2 }),
      gate("corner-right", { offsetTiles: 8, widthTiles: 2 }),
      gate("zero-width", { widthTiles: 0 }),
    ]) {
      expect(() => plan([invalid])).toThrow(/between the two sealed 10-tile side corners/);
    }
    expect(() => plan([gate("zero-depth", { approachDepthTiles: 0 })])).toThrow(
      /approachDepthTiles.*1\.\.6/,
    );
    expect(() => plan([gate("too-deep", { approachDepthTiles: 7 })])).toThrow(
      /approachDepthTiles.*1\.\.6/,
    );
    expect(() =>
      plan([
        gate("unsafe", {
          offsetTiles: Number.MAX_SAFE_INTEGER,
          widthTiles: 2,
        }),
      ]),
    ).toThrow(/between the two sealed/);
  });

  it("strictly validates room frames, material identity, booleans, and wire members", () => {
    expect(() =>
      planSealedPerimeterWithGatesV1({
        frame: {
          coordinateSpace: "prefab-local",
          frameId: "prefab/boundary",
          x: 0,
          y: 0,
          width: 10,
          height: 8,
        },
        materialFamilyId: "boundary.fence.picket",
        gates: [],
      }),
    ).toThrow(/coordinateSpace.*room/);
    expect(() =>
      planSealedPerimeterWithGatesV1({
        frame: { ...FRAME, width: 2 },
        materialFamilyId: "boundary.fence.picket",
        gates: [],
      }),
    ).toThrow(/at least 3x3/);
    expect(() =>
      planSealedPerimeterWithGatesV1({
        frame: { ...FRAME, x: 1 },
        materialFamilyId: "boundary.fence.picket",
        gates: [],
      }),
    ).toThrow(/room frames must begin at/);
    expect(() =>
      planSealedPerimeterWithGatesV1({
        frame: FRAME,
        materialFamilyId: "Picket Fence",
        gates: [],
      }),
    ).toThrow(/materialFamilyId/);
    expect(() =>
      planSealedPerimeterWithGatesV1({
        frame: FRAME,
        materialFamilyId: "boundary.fence.picket",
        gates: [{ ...gate("bad-boolean"), requiredConnection: 1 }],
      }),
    ).toThrow(/requiredConnection.*boolean/);
    expect(() =>
      planSealedPerimeterWithGatesV1({
        frame: FRAME,
        materialFamilyId: "boundary.fence.picket",
        gates: [{ ...gate("extra"), gid: 42 }],
      }),
    ).toThrow(/unknown member gid/);
    expect(() =>
      planSealedPerimeterWithGatesV1({
        frame: FRAME,
        materialFamilyId: "boundary.fence.picket",
        gates: [gate("valid")],
        layerName: "structures",
      }),
    ).toThrow(/unknown member layerName/);
  });

  it("rejects sparse or oversized gate arrays and non-safe integer geometry", () => {
    const sparse = Array<RoomBoundaryGateIntentV1>(1);
    expect(() =>
      planSealedPerimeterWithGatesV1({
        frame: FRAME,
        materialFamilyId: "boundary.fence.picket",
        gates: sparse,
      }),
    ).toThrow(/sparse entries/);
    expect(() =>
      planSealedPerimeterWithGatesV1({
        frame: FRAME,
        materialFamilyId: "boundary.fence.picket",
        gates: Array.from({ length: 65 }, (_, index) => gate(`gate-${index}`)),
      }),
    ).toThrow(/more than 64 gates/);
    const decorated = [gate("valid")] as RoomBoundaryGateIntentV1[] & {
      note?: string;
    };
    decorated.note = "not canonical";
    expect(() =>
      planSealedPerimeterWithGatesV1({
        frame: FRAME,
        materialFamilyId: "boundary.fence.picket",
        gates: decorated,
      }),
    ).toThrow(/non-index member note/);
    expect(() => plan([gate("fractional", { widthTiles: 1.5 })])).toThrow(
      /widthTiles.*safe integer/,
    );
    expect(() => plan([gate("nan", { offsetTiles: Number.NaN })])).toThrow(
      /offsetTiles.*safe integer/,
    );
  });

  it("uses a dedicated error type with a stable failing path", () => {
    try {
      plan([gate("bad", { approachDepthTiles: 0 })]);
      throw new Error("expected gate validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(RoomBoundaryGatePlanError);
      expect((error as RoomBoundaryGatePlanError).path).toBe("$.gates[0].approachDepthTiles");
    }
  });
});
