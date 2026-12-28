import {
  assertCellMaskFrameEqual,
  assertCellMaskV1,
  cellMaskCellCount,
  cellMaskFromPoints,
  emptyCellMask,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "./cell-mask.ts";
import { cornerVertexMaskFromCellMaskV1 } from "./route-planner.ts";
import type { CornerVertexMaskV1 } from "./schema-types.ts";

export type ConnectedCellMassDerivationErrorCodeV1 =
  | "invalid-frame"
  | "invalid-mask"
  | "frame-mismatch"
  | "empty-mask"
  | "disconnected-mask"
  | "result-too-complex";

export class ConnectedCellMassDerivationErrorV1 extends TypeError {
  readonly code: ConnectedCellMassDerivationErrorCodeV1;
  readonly detail: string;

  constructor(code: ConnectedCellMassDerivationErrorCodeV1, detail: string) {
    super(`Connected cell-mass derivation ${code}: ${detail}`);
    this.name = "ConnectedCellMassDerivationErrorV1";
    this.code = code;
    this.detail = detail;
  }
}

export interface ConnectedCellMassDerivationInputV1 {
  frame: CellMaskFrameV1;
  mask: CellMaskV1;
}

export interface ConnectedCellMassDerivationV1 {
  authoritativeMask: CellMaskV1;
  collisionMask: CellMaskV1;
  renderMask: CellMaskV1;
  surfaceVertices: CornerVertexMaskV1;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A canonical row span is one horizontally connected run. Union overlapping
 * runs on adjacent rows; one remaining disjoint-set root proves the complete
 * mask is one four-neighbor-connected body without expanding dense cells.
 */
function cellMaskIsFourConnected(mask: CellMaskV1): boolean {
  if (mask.spans.length <= 1) return true;
  const parents = Int32Array.from({ length: mask.spans.length }, (_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parents[root] !== root) root = parents[root]!;
    while (parents[index] !== index) {
      const parent = parents[index]!;
      parents[index] = root;
      index = parent;
    }
    return root;
  };
  const union = (left: number, right: number): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parents[rightRoot] = leftRoot;
  };

  let previousStart = 0;
  let previousEnd = 0;
  let currentStart = 0;
  while (currentStart < mask.spans.length) {
    const currentRow = mask.spans[currentStart]!.rowOffset;
    let currentEnd = currentStart + 1;
    while (currentEnd < mask.spans.length && mask.spans[currentEnd]!.rowOffset === currentRow) {
      currentEnd += 1;
    }
    if (currentStart > 0 && mask.spans[previousStart]!.rowOffset + 1 === currentRow) {
      let previousIndex = previousStart;
      let currentIndex = currentStart;
      while (previousIndex < previousEnd && currentIndex < currentEnd) {
        const previous = mask.spans[previousIndex]!;
        const current = mask.spans[currentIndex]!;
        if (previous.endOffset <= current.startOffset) {
          previousIndex += 1;
          continue;
        }
        if (current.endOffset <= previous.startOffset) {
          currentIndex += 1;
          continue;
        }
        union(previousIndex, currentIndex);
        if (previous.endOffset <= current.endOffset) previousIndex += 1;
        if (current.endOffset <= previous.endOffset) currentIndex += 1;
      }
    }
    previousStart = currentStart;
    previousEnd = currentEnd;
    currentStart = currentEnd;
  }

  const root = find(0);
  return parents.every((_, index) => find(index) === root);
}

/**
 * Derive the shared physical/render geometry for one connected impassable mass.
 *
 * The authored mask remains the sole physical authority. Collision is an exact
 * clone, corner vertices are canonical and unique, and the transition write
 * mask is clipped to the complete origin-zero room frame.
 */
export function deriveConnectedCellMassV1(
  input: ConnectedCellMassDerivationInputV1,
): ConnectedCellMassDerivationV1 {
  try {
    emptyCellMask(input.frame);
  } catch (error) {
    throw new ConnectedCellMassDerivationErrorV1("invalid-frame", errorDetail(error));
  }
  if (input.frame.coordinateSpace !== "room" || input.frame.x !== 0 || input.frame.y !== 0) {
    throw new ConnectedCellMassDerivationErrorV1(
      "invalid-frame",
      "frame must use room coordinates with origin (0,0)",
    );
  }
  try {
    assertCellMaskV1(input.mask);
  } catch (error) {
    throw new ConnectedCellMassDerivationErrorV1("invalid-mask", errorDetail(error));
  }
  try {
    assertCellMaskFrameEqual(input.mask.frame, input.frame);
  } catch (error) {
    throw new ConnectedCellMassDerivationErrorV1("frame-mismatch", errorDetail(error));
  }
  if (cellMaskCellCount(input.mask) === 0) {
    throw new ConnectedCellMassDerivationErrorV1(
      "empty-mask",
      "mask must contain at least one cell",
    );
  }
  if (!cellMaskIsFourConnected(input.mask)) {
    throw new ConnectedCellMassDerivationErrorV1(
      "disconnected-mask",
      "mask must form one four-neighbor-connected body",
    );
  }

  let surfaceVertices: CornerVertexMaskV1;
  try {
    surfaceVertices = cornerVertexMaskFromCellMaskV1(input.mask);
  } catch (error) {
    throw new ConnectedCellMassDerivationErrorV1("result-too-complex", errorDetail(error));
  }
  const renderPoints = new Map<string, { x: number; y: number }>();
  for (const vertex of surfaceVertices.points) {
    for (const point of [
      { x: vertex.x - 1, y: vertex.y - 1 },
      { x: vertex.x, y: vertex.y - 1 },
      { x: vertex.x - 1, y: vertex.y },
      { x: vertex.x, y: vertex.y },
    ]) {
      if (
        point.x < input.frame.x ||
        point.y < input.frame.y ||
        point.x >= input.frame.x + input.frame.width ||
        point.y >= input.frame.y + input.frame.height
      ) {
        continue;
      }
      renderPoints.set(`${point.x},${point.y}`, point);
    }
  }

  return {
    authoritativeMask: structuredClone(input.mask),
    collisionMask: structuredClone(input.mask),
    renderMask: cellMaskFromPoints(input.frame, [...renderPoints.values()]),
    surfaceVertices,
  };
}
