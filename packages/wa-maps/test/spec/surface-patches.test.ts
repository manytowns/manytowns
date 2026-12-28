import { describe, expect, it } from "vitest";
import type { CellMaskFrameV1 } from "../../src/spec/cell-mask.ts";
import type { MaterializedGroundCornerSurfacePatchV1 } from "../../src/spec/schema-types.ts";
import {
  SurfacePatchValidationError,
  composeGroundSurfacePatchesV1,
  validateGroundSurfacePatchesV1,
} from "../../src/spec/surface-patches.ts";

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: "room/surface-test",
  x: 0,
  y: 0,
  width: 2,
  height: 1,
};

const ALL_POINTS = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 2, y: 0 },
  { x: 0, y: 1 },
  { x: 1, y: 1 },
  { x: 2, y: 1 },
];

function patch(
  id: string,
  materialFamilyId: string,
  priority: number,
  points = ALL_POINTS,
): MaterializedGroundCornerSurfacePatchV1 {
  return {
    id,
    band: "ground",
    materialFamilyId,
    priority,
    geometry: {
      kind: "corner-vertex-mask",
      vertices: {
        frameId: FRAME.frameId,
        roomWidth: FRAME.width,
        roomHeight: FRAME.height,
        points: points.map((point) => ({ ...point })),
      },
    },
  };
}

describe("first-slice ground surface patches", () => {
  it("composes a complete base plus higher-priority overlay in row-major order", () => {
    const composition = composeGroundSurfacePatchesV1(
      [
        patch("base", "terrain/dirt", 0),
        patch("path", "terrain/sand", 10, [
          { x: 1, y: 0 },
          { x: 1, y: 1 },
        ]),
      ],
      FRAME,
    );

    expect(composition).toEqual({
      width: 3,
      height: 2,
      materialFamilyIds: [
        "terrain/dirt",
        "terrain/sand",
        "terrain/dirt",
        "terrain/dirt",
        "terrain/sand",
        "terrain/dirt",
      ],
    });
  });

  it("selects the highest priority independently of canonical patch-ID order", () => {
    const composition = composeGroundSurfacePatchesV1(
      [patch("a-high", "terrain/rock", 20, [{ x: 2, y: 1 }]), patch("z-base", "terrain/dirt", -5)],
      FRAME,
    );

    expect(composition.materialFamilyIds.at(-1)).toBe("terrain/rock");
  });

  it("accepts an empty no-composition set but rejects incomplete nonempty coverage", () => {
    expect(() => validateGroundSurfacePatchesV1([], FRAME)).not.toThrow();
    expect(composeGroundSurfacePatchesV1([], FRAME)).toEqual({
      width: 3,
      height: 2,
      materialFamilyIds: [],
    });
    expect(() =>
      validateGroundSurfacePatchesV1(
        [patch("partial", "terrain/dirt", 0, [{ x: 0, y: 0 }])],
        FRAME,
      ),
    ).toThrow(/first uncovered vertex is \(1,0\)/);
  });

  it("rejects every equal-priority overlap, including one using the same material", () => {
    expect(() =>
      validateGroundSurfacePatchesV1(
        [patch("base", "terrain/dirt", 0), patch("overlay", "terrain/dirt", 0, [{ x: 0, y: 0 }])],
        FRAME,
      ),
    ).toThrow(/overlaps "base".*equal priority 0/);

    expect(() =>
      validateGroundSurfacePatchesV1(
        [
          patch("a-low", "terrain/dirt", 0),
          patch("b-high", "terrain/rock", 10, [{ x: 0, y: 0 }]),
          patch("c-low", "terrain/sand", 0, [{ x: 0, y: 0 }]),
        ],
        FRAME,
      ),
    ).toThrow(/overlaps "a-low".*equal priority 0/);
  });

  it("rejects wrong frame identity, band, geometry, priority, point order, and patch order", () => {
    const wrongFrame = patch("base", "terrain/dirt", 0);
    if (wrongFrame.geometry.kind !== "corner-vertex-mask") throw new Error("test fixture");
    wrongFrame.geometry.vertices.frameId = "room/other";
    expect(() => validateGroundSurfacePatchesV1([wrongFrame], FRAME)).toThrow(
      /must equal room frameId/,
    );

    const wrongBand = patch("base", "terrain/dirt", 0) as unknown as { band: string };
    wrongBand.band = "paths";
    expect(() =>
      validateGroundSurfacePatchesV1(
        [wrongBand as unknown as MaterializedGroundCornerSurfacePatchV1],
        FRAME,
      ),
    ).toThrow(/band.*must equal "ground"/);

    const wrongGeometry = patch("base", "terrain/dirt", 0) as unknown as {
      geometry: { kind: string; mask: unknown };
    };
    wrongGeometry.geometry = { kind: "cell-mask", mask: {} };
    expect(() =>
      validateGroundSurfacePatchesV1(
        [wrongGeometry as unknown as MaterializedGroundCornerSurfacePatchV1],
        FRAME,
      ),
    ).toThrow(/geometry.*unknown member mask|geometry.*corner-vertex-mask/);

    const unsafePriority = patch("base", "terrain/dirt", Number.MAX_SAFE_INTEGER + 1);
    expect(() => validateGroundSurfacePatchesV1([unsafePriority], FRAME)).toThrow(
      /priority.*safe integer/,
    );

    const unsortedPoints = patch("base", "terrain/dirt", 0, [
      { x: 1, y: 0 },
      { x: 0, y: 0 },
    ]);
    expect(() => validateGroundSurfacePatchesV1([unsortedPoints], FRAME)).toThrow(
      /sorted by \(y,x\)/,
    );

    expect(() =>
      validateGroundSurfacePatchesV1(
        [patch("z-base", "terrain/dirt", 0), patch("a-overlay", "terrain/sand", 1)],
        FRAME,
      ),
    ).toThrow(/unique and sorted by unsigned UTF-8 bytes/);
  });

  it("does not mutate deeply frozen authored patches or their frame", () => {
    const patches = [
      patch("base", "terrain/dirt", 0),
      patch("path", "terrain/sand", 1, [{ x: 1, y: 1 }]),
    ];
    const before = structuredClone(patches);
    for (const authoredPatch of patches) {
      if (authoredPatch.geometry.kind !== "corner-vertex-mask") throw new Error("test fixture");
      authoredPatch.geometry.vertices.points.forEach(Object.freeze);
      Object.freeze(authoredPatch.geometry.vertices.points);
      Object.freeze(authoredPatch.geometry.vertices);
      Object.freeze(authoredPatch.geometry);
      Object.freeze(authoredPatch);
    }
    Object.freeze(patches);
    Object.freeze(FRAME);

    expect(() => validateGroundSurfacePatchesV1(patches, FRAME)).not.toThrow();
    expect(composeGroundSurfacePatchesV1(patches, FRAME).materialFamilyIds[4]).toBe("terrain/sand");
    expect(patches).toEqual(before);
  });

  it("uses the dedicated error type and enforces collection and corner-grid limits", () => {
    expect(() =>
      validateGroundSurfacePatchesV1(
        new Array(10_001).fill(patch("base", "terrain/dirt", 0)),
        FRAME,
      ),
    ).toThrow(SurfacePatchValidationError);

    expect(() =>
      validateGroundSurfacePatchesV1([patch("base", "terrain/dirt", 0)], {
        ...FRAME,
        width: 316,
        height: 316,
      }),
    ).toThrow(/100,000 vertices/);

    const boundedFrame: CellMaskFrameV1 = {
      coordinateSpace: "room",
      frameId: "room/bounded-surface-test",
      x: 0,
      y: 0,
      width: 299,
      height: 299,
    };
    const sharedPoints = Array.from({ length: 90_000 }, (_, index) => ({
      x: index % 300,
      y: Math.floor(index / 300),
    }));
    const aliasedPatch = (
      id: string,
      priority: number,
    ): MaterializedGroundCornerSurfacePatchV1 => ({
      id,
      band: "ground",
      materialFamilyId: "terrain/dirt",
      priority,
      geometry: {
        kind: "corner-vertex-mask",
        vertices: {
          frameId: boundedFrame.frameId,
          roomWidth: boundedFrame.width,
          roomHeight: boundedFrame.height,
          points: sharedPoints,
        },
      },
    });
    expect(() =>
      validateGroundSurfacePatchesV1(
        [aliasedPatch("a-base", 0), aliasedPatch("b-overlay", 1), aliasedPatch("c-top", 2)],
        boundedFrame,
      ),
    ).toThrow(/250,000 authored point visits/);
  });
});
