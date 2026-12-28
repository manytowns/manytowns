import type { CellMaskV1 } from "./cell-mask.ts";

/** Maximum number of fixed structural placements in one authored or materialized room. */
export const MAX_STRUCTURAL_PLACEMENTS_V1 = 16;

/** Maximum number of required ground routes in one authored or materialized room. */
export const MAX_REQUIRED_GROUND_ROUTES_V1 = 16;

/** Maximum number of structure-owned foundations in one authored or materialized room. */
export const MAX_STRUCTURE_FOUNDATIONS_V1 = 16;

/**
 * Return whether two disjoint physical masks leave fewer than the required
 * number of empty tiles under Chebyshev distance. Adjacent cells have an empty
 * gap of zero, so one required empty tile rejects a minimum cell distance of
 * one and admits a minimum distance of two.
 *
 * RoomSpec and MapIR deliberately share this exact predicate so a forged IR
 * cannot weaken prefab placement rules after materialization.
 */
export function violatesMinimumChebyshevGapV1(
  left: CellMaskV1,
  right: CellMaskV1,
  minimumEmptyGapTiles: number,
): boolean {
  if (minimumEmptyGapTiles <= 0) return false;
  for (const leftSpan of left.spans) {
    for (const rightSpan of right.spans) {
      const rowDistance = Math.abs(leftSpan.rowOffset - rightSpan.rowOffset);
      if (rowDistance > minimumEmptyGapTiles) continue;
      const columnDistance =
        leftSpan.endOffset <= rightSpan.startOffset
          ? rightSpan.startOffset - leftSpan.endOffset + 1
          : rightSpan.endOffset <= leftSpan.startOffset
            ? leftSpan.startOffset - rightSpan.endOffset + 1
            : 0;
      if (Math.max(rowDistance, columnDistance) <= minimumEmptyGapTiles) return true;
    }
  }
  return false;
}
