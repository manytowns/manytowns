import {
  assertCellMaskV1,
  assertCellMaskFrameEqual,
  cellMaskCellCount,
  cellMaskEquals,
  cellMaskFromPoints,
  cellMaskIntersection,
  cellMaskUnion,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "./cell-mask.ts";
import { cellKey, planLpcWalls } from "../interiors/lpc-wall-plan.ts";
import type { MapIRProjectedFaceV1 } from "./map-ir.ts";

export interface SouthFacingWallProjectionV1 {
  kind: "south-facing-wall-v1";
  placement: "overhang" | "in-band";
  rowCount: number;
}

interface LpcWallGeometryInputV1 {
  frame: CellMaskFrameV1;
  bounds: { x: number; y: number; width: number; height: number };
  wallVisualMask: CellMaskV1;
  /** Sibling physical walls: solid for topology, never rendered by this component. */
  solidWallMask?: CellMaskV1;
}

interface LpcWallContributionInputV1 extends LpcWallGeometryInputV1 {
  projection: SouthFacingWallProjectionV1 | null;
}

function maskCellSet(mask: CellMaskV1): Set<string> {
  const cells = new Set<string>();
  for (const span of mask.spans) {
    const y = mask.frame.y + span.rowOffset;
    for (let x = mask.frame.x + span.startOffset; x < mask.frame.x + span.endOffset; x += 1) {
      cells.add(cellKey(x, y));
    }
  }
  return cells;
}

/**
 * Select only sibling wall cells that continue an owned wall directly toward
 * the south. LPC ceiling signatures need those cells to read as solid at a
 * north-wall T junction, but side- and south-wall joins must remain outside
 * this mask: treating every sibling cell as solid can hide all four
 * floor-facing corners and produce the unsupported 0000 signature.
 */
export function deriveSouthAdjacentSiblingSolidWallMaskV1(input: {
  ownerWallMask: CellMaskV1;
  siblingWallMask: CellMaskV1;
}): CellMaskV1 {
  const { ownerWallMask, siblingWallMask } = input;
  assertCellMaskV1(ownerWallMask);
  assertCellMaskV1(siblingWallMask);
  assertCellMaskFrameEqual(ownerWallMask.frame, siblingWallMask.frame);
  if (cellMaskCellCount(cellMaskIntersection(ownerWallMask, siblingWallMask)) !== 0) {
    throw new Error("owned and sibling wall masks must be disjoint");
  }

  const ownerCells = maskCellSet(ownerWallMask);
  const points: Array<{ x: number; y: number }> = [];
  for (const span of siblingWallMask.spans) {
    const y = siblingWallMask.frame.y + span.rowOffset;
    for (
      let x = siblingWallMask.frame.x + span.startOffset;
      x < siblingWallMask.frame.x + span.endOffset;
      x += 1
    ) {
      if (ownerCells.has(cellKey(x, y - 1))) points.push({ x, y });
    }
  }
  return cellMaskFromPoints(ownerWallMask.frame, points);
}

function planningCellSets(input: LpcWallGeometryInputV1): {
  wallCells: Set<string>;
  floorCells: Set<string>;
} {
  const { frame, bounds, wallVisualMask, solidWallMask } = input;
  assertCellMaskV1(wallVisualMask);
  assertCellMaskFrameEqual(wallVisualMask.frame, frame);
  if (solidWallMask !== undefined) {
    assertCellMaskV1(solidWallMask);
    assertCellMaskFrameEqual(solidWallMask.frame, frame);
    if (cellMaskCellCount(cellMaskIntersection(wallVisualMask, solidWallMask)) !== 0) {
      throw new Error("wall projection authority and sibling solidWallMask must be disjoint");
    }
  }
  const wallCells = maskCellSet(wallVisualMask);
  const solidWallCells =
    solidWallMask === undefined ? new Set<string>() : maskCellSet(solidWallMask);
  const floorCells = new Set<string>();
  for (let y = bounds.y; y < bounds.y + bounds.height; y += 1) {
    for (let x = bounds.x; x < bounds.x + bounds.width; x += 1) {
      const key = cellKey(x, y);
      if (!wallCells.has(key) && !solidWallCells.has(key)) floorCells.add(key);
    }
  }
  return { wallCells, floorCells };
}

function materializeLpcWallContribution(
  input: LpcWallContributionInputV1,
  validateUnprojected: boolean,
): {
  primaryMask: CellMaskV1;
  projectedFace: MapIRProjectedFaceV1 | null;
} {
  const { frame, wallVisualMask, projection } = input;
  const { wallCells, floorCells } = planningCellSets(input);
  if (projection === null) {
    if (validateUnprojected) {
      planLpcWalls({
        wallCells,
        floorCells,
        faceRows: 0,
        facePlacement: "overhang",
      });
    }
    return { primaryMask: wallVisualMask, projectedFace: null };
  }
  if (!Number.isSafeInteger(projection.rowCount) || projection.rowCount < 1) {
    throw new RangeError("wall projection rowCount must be a positive safe integer");
  }

  const plan = planLpcWalls({
    wallCells,
    floorCells,
    faceRows: projection.rowCount,
    facePlacement: projection.placement,
  });
  const primaryMask = cellMaskFromPoints(
    frame,
    plan.ceiling.map(({ x, y }) => ({ x, y })),
  );
  const faceMask = cellMaskFromPoints(
    frame,
    plan.faces.map(({ x, y }) => ({ x, y })),
  );
  if (cellMaskCellCount(cellMaskIntersection(primaryMask, faceMask)) !== 0) {
    throw new Error("wall projection primary and face masks must be disjoint");
  }
  const expectedVisible =
    projection.placement === "in-band"
      ? wallVisualMask
      : cellMaskUnion(wallVisualMask, faceMask);
  if (!cellMaskEquals(cellMaskUnion(primaryMask, faceMask), expectedVisible)) {
    throw new Error("wall projection did not preserve the complete declared visual footprint");
  }
  return {
    primaryMask,
    projectedFace: {
      ...projection,
      mask: faceMask,
    },
  };
}

/**
 * Structural binding gate: accept a physical wall only when at least one
 * supported no-face, in-band, or overhang mode can express it. The owning
 * RoomSpec/MapIR must still validate its exact declared mode separately.
 */
export function assertLpcWallGeometryProjectableV1(input: LpcWallGeometryInputV1): void {
  const { bounds } = input;
  const { wallCells, floorCells } = planningCellSets(input);
  let firstError: unknown;
  const attempt = (faceRows: number, facePlacement: "overhang" | "in-band"): boolean => {
    try {
      planLpcWalls({ wallCells, floorCells, faceRows, facePlacement });
      return true;
    } catch (error) {
      firstError ??= error;
      return false;
    }
  };
  if (attempt(0, "overhang")) return;
  for (let rowCount = 1; rowCount <= bounds.height; rowCount += 1) {
    if (attempt(rowCount, "in-band") || attempt(rowCount, "overhang")) return;
  }
  throw firstError instanceof Error
    ? firstError
    : new Error("wall geometry has no supported LPC projection");
}

/**
 * Derive the exact disjoint primary/ceiling and projected-face render masks
 * from physical wall authority. The descriptor carries technique, never art.
 */
export function materializeSouthFacingWallProjectionV1(input: LpcWallContributionInputV1): {
  primaryMask: CellMaskV1;
  projectedFace: MapIRProjectedFaceV1 | null;
} {
  return materializeLpcWallContribution(input, false);
}

/**
 * Contribution gate: unlike the generic projection helper, a null projection
 * is an explicit ceiling-only LPC mode and must plan successfully.
 */
export function materializeExactLpcWallContributionV1(
  input: LpcWallContributionInputV1,
): {
  primaryMask: CellMaskV1;
  projectedFace: MapIRProjectedFaceV1 | null;
} {
  return materializeLpcWallContribution(input, true);
}
