import {
  cellMaskUnion,
  createCellMask,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "./cell-mask.ts";
import {
  ConnectedCellMassDerivationErrorV1,
  deriveConnectedCellMassV1,
  type ConnectedCellMassDerivationErrorCodeV1,
} from "./connected-cell-mass.ts";
import type {
  CliffFaceProjectionIntentV1,
  CornerVertexMaskV1,
  MaterializedCliffFaceProjectionV1,
  MaterializedSouthHangingCliffFaceProjectionV2,
  SouthFacingCliffFaceProjectionIntentV1,
} from "./schema-types.ts";

export const MAX_CLIFF_FACE_ROWS_V1 = 16;

export type ElevationPlanningErrorCodeV1 =
  | "elevation.invalid-frame"
  | "elevation.invalid-mask"
  | "elevation.frame-mismatch"
  | "elevation.empty-cliff-mass"
  | "elevation.disconnected-cliff-mass"
  | "elevation.renderer-full-cell-outside-cliff"
  | "elevation.invalid-face-projection"
  | "elevation.unsupported-face-geometry"
  | "elevation.result-too-complex";

export class ElevationPlanningErrorV1 extends TypeError {
  readonly code: ElevationPlanningErrorCodeV1;

  constructor(code: ElevationPlanningErrorCodeV1, message: string) {
    super(`${code}: ${message}`);
    this.name = "ElevationPlanningErrorV1";
    this.code = code;
  }
}

export interface ImpassableCliffMassPlanInputV1 {
  frame: CellMaskFrameV1;
  cliffMask: CellMaskV1;
  faceProjection?: CliffFaceProjectionIntentV1;
}

export interface ImpassableCliffMassPlanV1 {
  cliffMask: CellMaskV1;
  collisionMask: CellMaskV1;
  renderMask: CellMaskV1;
  surfaceVertices: CornerVertexMaskV1;
  faceProjection?: MaterializedCliffFaceProjectionV1;
}

const ELEVATION_ERROR_CODES: Record<
  ConnectedCellMassDerivationErrorCodeV1,
  ElevationPlanningErrorCodeV1
> = {
  "invalid-frame": "elevation.invalid-frame",
  "invalid-mask": "elevation.invalid-mask",
  "frame-mismatch": "elevation.frame-mismatch",
  "empty-mask": "elevation.empty-cliff-mass",
  "disconnected-mask": "elevation.disconnected-cliff-mass",
  "result-too-complex": "elevation.result-too-complex",
};

function elevationErrorDetail(error: ConnectedCellMassDerivationErrorV1): string {
  if (error.code === "empty-mask") {
    return "cliffMask must contain at least one cell";
  }
  if (error.code === "disconnected-mask") {
    return "cliffMask must form one four-neighbor-connected mass";
  }
  if (error.code === "result-too-complex") {
    return `derived cliff geometry exceeds the supported complexity: ${error.detail}`;
  }
  return error.detail;
}

function rendererFullNonCliffCell(
  cliffMask: CellMaskV1,
  surfaceVertices: CornerVertexMaskV1,
): { x: number; y: number } | null {
  const vertexKeys = new Set(surfaceVertices.points.map(({ x, y }) => `${x},${y}`));
  const spansByRow = Array.from(
    { length: cliffMask.frame.height },
    () => [] as CellMaskV1["spans"][number][],
  );
  for (const span of cliffMask.spans) spansByRow[span.rowOffset]!.push(span);

  const cliffContains = (x: number, y: number): boolean => {
    const spans = spansByRow[y]!;
    let low = 0;
    let high = spans.length;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if (spans[middle]!.endOffset <= x) low = middle + 1;
      else high = middle;
    }
    return low < spans.length && spans[low]!.startOffset <= x;
  };

  for (const { x, y } of surfaceVertices.points) {
    if (x >= cliffMask.frame.width || y >= cliffMask.frame.height) continue;
    if (
      vertexKeys.has(`${x + 1},${y}`) &&
      vertexKeys.has(`${x},${y + 1}`) &&
      vertexKeys.has(`${x + 1},${y + 1}`) &&
      !cliffContains(x, y)
    ) {
      return { x, y };
    }
  }
  return null;
}

function maskGeometry(mask: CellMaskV1): {
  cells: Set<string>;
  southByColumn: Map<number, number>;
} {
  const cells = new Set<string>();
  const southByColumn = new Map<number, number>();
  for (const span of mask.spans) {
    const y = mask.frame.y + span.rowOffset;
    for (
      let x = mask.frame.x + span.startOffset;
      x < mask.frame.x + span.endOffset;
      x += 1
    ) {
      cells.add(`${x},${y}`);
      const previousSouth = southByColumn.get(x);
      if (previousSouth === undefined || y > previousSouth) southByColumn.set(x, y);
    }
  }
  return { cells, southByColumn };
}

/**
 * Derive the bounded T5b face without expanding physical authority.
 *
 * The reviewed LPC face bank has west/fill/east columns and lip/strata/base
 * rows, not arbitrary concave junction roles. This first slice therefore
 * accepts one level, rectangular southern face with at least one complete top
 * row behind its lip. More complex stepped faces must gain their own reviewed
 * role grammar instead of being approximated.
 */
function materializeSouthFacingFaceV1(
  cliffMask: CellMaskV1,
  projection: SouthFacingCliffFaceProjectionIntentV1,
): Extract<MaterializedCliffFaceProjectionV1, { kind: "south-facing-cliff-v1" }> {
  if (
    projection.kind !== "south-facing-cliff-v1" ||
    projection.placement !== "in-band" ||
    !Number.isSafeInteger(projection.rowCount) ||
    projection.rowCount < 2 ||
    projection.rowCount > MAX_CLIFF_FACE_ROWS_V1
  ) {
    throw new ElevationPlanningErrorV1(
      "elevation.invalid-face-projection",
      `faceProjection must be south-facing-cliff-v1/in-band with rowCount 2..${MAX_CLIFF_FACE_ROWS_V1}`,
    );
  }

  const { cells, southByColumn } = maskGeometry(cliffMask);
  const xs = [...southByColumn.keys()].sort((left, right) => left - right);
  const minX = xs[0]!;
  const maxX = xs.at(-1)!;
  if (maxX - minX + 1 < 2) {
    throw new ElevationPlanningErrorV1(
      "elevation.unsupported-face-geometry",
      "a south-facing cliff face needs at least two contiguous columns",
    );
  }
  for (let x = minX; x <= maxX; x += 1) {
    if (!southByColumn.has(x)) {
      throw new ElevationPlanningErrorV1(
        "elevation.unsupported-face-geometry",
        `south-facing cliff support is discontinuous at column ${x}`,
      );
    }
  }

  let southY = Number.MIN_SAFE_INTEGER;
  for (const x of xs) southY = Math.max(southY, southByColumn.get(x)!);
  const faceStartY = southY - projection.rowCount + 1;
  const topBackingY = faceStartY - 1;
  for (let x = minX; x <= maxX; x += 1) {
    const columnSouthY = southByColumn.get(x)!;
    if (columnSouthY !== southY) {
      throw new ElevationPlanningErrorV1(
        "elevation.unsupported-face-geometry",
        `south-facing cliff edge must be level; column ${x} ends at row ${columnSouthY}, expected ${southY}`,
      );
    }
    if (!cells.has(`${x},${topBackingY}`)) {
      throw new ElevationPlanningErrorV1(
        "elevation.unsupported-face-geometry",
        `south-facing cliff column ${x} needs a complete top row above its ${projection.rowCount}-row face`,
      );
    }
    for (let y = faceStartY; y <= southY; y += 1) {
      if (!cells.has(`${x},${y}`)) {
        throw new ElevationPlanningErrorV1(
          "elevation.unsupported-face-geometry",
          `south-facing cliff face leaves physical authority at (${x},${y})`,
        );
      }
    }
  }

  return {
    kind: projection.kind,
    placement: projection.placement,
    rowCount: projection.rowCount,
    mask: createCellMask(
      cliffMask.frame,
      Array.from({ length: projection.rowCount }, (_, rowOffset) => ({
        rowOffset: faceStartY + rowOffset - cliffMask.frame.y,
        startOffset: minX - cliffMask.frame.x,
        endOffset: maxX + 1 - cliffMask.frame.x,
      })),
    ),
  };
}

/**
 * Materialize the source-pack/reference-model plateau grammar.
 *
 * The authored mask is deliberately constrained to one solid rectangle. That
 * lets every semantic role be exact: the top stays in-band, the face hangs
 * below it, and collision seals only the top perimeter plus the complete face.
 */
function materializeSouthHangingFaceV2(
  cliffMask: CellMaskV1,
  projection: Extract<CliffFaceProjectionIntentV1, { kind: "south-hanging-cliff-v2" }>,
): MaterializedSouthHangingCliffFaceProjectionV2 {
  if (
    projection.kind !== "south-hanging-cliff-v2" ||
    projection.placement !== "below-top" ||
    !Number.isSafeInteger(projection.rowCount) ||
    projection.rowCount < 2 ||
    projection.rowCount > MAX_CLIFF_FACE_ROWS_V1
  ) {
    throw new ElevationPlanningErrorV1(
      "elevation.invalid-face-projection",
      `faceProjection must be south-hanging-cliff-v2/below-top with rowCount 2..${MAX_CLIFF_FACE_ROWS_V1}`,
    );
  }

  const first = cliffMask.spans[0]!;
  const topWidth = first.endOffset - first.startOffset;
  const topHeight = cliffMask.spans.length;
  if (topWidth < 2 || topHeight < 2) {
    throw new ElevationPlanningErrorV1(
      "elevation.unsupported-face-geometry",
      "a south-hanging plateau needs a rectangular top at least two columns wide and two rows deep",
    );
  }
  for (let row = 0; row < topHeight; row += 1) {
    const span = cliffMask.spans[row]!;
    if (
      span.rowOffset !== first.rowOffset + row ||
      span.startOffset !== first.startOffset ||
      span.endOffset !== first.endOffset
    ) {
      throw new ElevationPlanningErrorV1(
        "elevation.unsupported-face-geometry",
        "a south-hanging plateau top must be one solid rectangle",
      );
    }
  }

  const faceStartRowOffset = first.rowOffset + topHeight;
  const faceEndRowOffset = faceStartRowOffset + projection.rowCount;
  if (faceEndRowOffset > cliffMask.frame.height) {
    throw new ElevationPlanningErrorV1(
      "elevation.unsupported-face-geometry",
      `south-hanging face rows ${faceStartRowOffset}..${faceEndRowOffset - 1} leave the room frame`,
    );
  }

  const topMask = structuredClone(cliffMask);
  const northRimMask = createCellMask(cliffMask.frame, [
    {
      rowOffset: first.rowOffset,
      startOffset: first.startOffset,
      endOffset: first.endOffset,
    },
  ]);
  const sideEdgeMask = createCellMask(
    cliffMask.frame,
    Array.from({ length: topHeight - 1 }, (_, row) => {
      const rowOffset = first.rowOffset + row + 1;
      return [
        {
          rowOffset,
          startOffset: first.startOffset,
          endOffset: first.startOffset + 1,
        },
        {
          rowOffset,
          startOffset: first.endOffset - 1,
          endOffset: first.endOffset,
        },
      ];
    }).flat(),
  );
  const mask = createCellMask(
    cliffMask.frame,
    Array.from({ length: projection.rowCount }, (_, row) => ({
      rowOffset: faceStartRowOffset + row,
      startOffset: first.startOffset,
      endOffset: first.endOffset,
    })),
  );

  return {
    kind: projection.kind,
    placement: projection.placement,
    rowCount: projection.rowCount,
    topMask,
    northRimMask,
    sideEdgeMask,
    mask,
  };
}

/**
 * Derive the bounded first elevation slice from authored cliff authority.
 *
 * This contract intentionally models only one impassable cliff mass. An
 * optional T5b projection may subdivide existing collision cells into one
 * reviewed south-facing visual face; it does not imply walkable tops, ramps,
 * shelves, mounds, or general numeric elevation.
 */
export function planImpassableCliffMassV1(
  input: ImpassableCliffMassPlanInputV1,
): ImpassableCliffMassPlanV1 {
  let derived: ReturnType<typeof deriveConnectedCellMassV1>;
  try {
    derived = deriveConnectedCellMassV1({
      frame: input.frame,
      mask: input.cliffMask,
    });
  } catch (error) {
    if (!(error instanceof ConnectedCellMassDerivationErrorV1)) throw error;
    throw new ElevationPlanningErrorV1(
      ELEVATION_ERROR_CODES[error.code],
      elevationErrorDetail(error),
    );
  }

  const faceProjection =
    input.faceProjection === undefined
      ? undefined
      : input.faceProjection.kind === "south-facing-cliff-v1"
        ? materializeSouthFacingFaceV1(derived.authoritativeMask, input.faceProjection)
        : materializeSouthHangingFaceV2(derived.authoritativeMask, input.faceProjection);

  if (faceProjection?.kind !== "south-hanging-cliff-v2") {
    const ambiguousCell = rendererFullNonCliffCell(
      derived.authoritativeMask,
      derived.surfaceVertices,
    );
    if (ambiguousCell !== null) {
      throw new ElevationPlanningErrorV1(
        "elevation.renderer-full-cell-outside-cliff",
        `non-cliff cell (${ambiguousCell.x},${ambiguousCell.y}) has all four surface vertices and would render as physically walkable cliff interior`,
      );
    }
  }

  const collisionMask =
    faceProjection?.kind === "south-hanging-cliff-v2"
      ? cellMaskUnion(
          faceProjection.northRimMask,
          faceProjection.sideEdgeMask,
          faceProjection.mask,
        )
      : derived.collisionMask;
  const renderMask =
    faceProjection?.kind === "south-hanging-cliff-v2"
      ? cellMaskUnion(faceProjection.topMask, faceProjection.mask)
      : derived.renderMask;

  return {
    cliffMask: derived.authoritativeMask,
    collisionMask,
    renderMask,
    surfaceVertices: derived.surfaceVertices,
    ...(faceProjection === undefined ? {} : { faceProjection }),
  };
}
