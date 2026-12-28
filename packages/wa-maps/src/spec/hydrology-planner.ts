import type { CellMaskFrameV1, CellMaskV1 } from "./cell-mask.ts";
import {
  ConnectedCellMassDerivationErrorV1,
  deriveConnectedCellMassV1,
  type ConnectedCellMassDerivationErrorCodeV1,
} from "./connected-cell-mass.ts";
import type { CornerVertexMaskV1 } from "./schema-types.ts";

export type HydrologyPlanningErrorCodeV1 =
  | "hydrology.invalid-frame"
  | "hydrology.invalid-mask"
  | "hydrology.frame-mismatch"
  | "hydrology.empty-water-body"
  | "hydrology.disconnected-water-body"
  | "hydrology.result-too-complex";

export class HydrologyPlanningErrorV1 extends TypeError {
  readonly code: HydrologyPlanningErrorCodeV1;

  constructor(code: HydrologyPlanningErrorCodeV1, message: string) {
    super(`${code}: ${message}`);
    this.name = "HydrologyPlanningErrorV1";
    this.code = code;
  }
}

export interface ImpassableWaterBodyPlanInputV1 {
  frame: CellMaskFrameV1;
  waterMask: CellMaskV1;
}

export interface ImpassableWaterBodyPlanV1 {
  waterMask: CellMaskV1;
  collisionMask: CellMaskV1;
  renderMask: CellMaskV1;
  surfaceVertices: CornerVertexMaskV1;
}

const HYDROLOGY_ERROR_CODES: Record<
  ConnectedCellMassDerivationErrorCodeV1,
  HydrologyPlanningErrorCodeV1
> = {
  "invalid-frame": "hydrology.invalid-frame",
  "invalid-mask": "hydrology.invalid-mask",
  "frame-mismatch": "hydrology.frame-mismatch",
  "empty-mask": "hydrology.empty-water-body",
  "disconnected-mask": "hydrology.disconnected-water-body",
  "result-too-complex": "hydrology.result-too-complex",
};

function hydrologyErrorDetail(error: ConnectedCellMassDerivationErrorV1): string {
  if (error.code === "empty-mask") {
    return "waterMask must contain at least one cell";
  }
  if (error.code === "disconnected-mask") {
    return "waterMask must form one four-neighbor-connected body";
  }
  if (error.code === "result-too-complex") {
    return `derived shoreline geometry exceeds the supported complexity: ${error.detail}`;
  }
  return error.detail;
}

/**
 * Derive the first hydrology geometry without consulting renderer data.
 *
 * Authored cells are semantic water/collision authority. Corner vertices and
 * the larger transition render mask are derived so a backend may resolve
 * shoreline art without inventing either physical geometry or write extent.
 */
export function planImpassableWaterBodyV1(
  input: ImpassableWaterBodyPlanInputV1,
): ImpassableWaterBodyPlanV1 {
  try {
    const derived = deriveConnectedCellMassV1({
      frame: input.frame,
      mask: input.waterMask,
    });
    return {
      waterMask: derived.authoritativeMask,
      collisionMask: derived.collisionMask,
      renderMask: derived.renderMask,
      surfaceVertices: derived.surfaceVertices,
    };
  } catch (error) {
    if (!(error instanceof ConnectedCellMassDerivationErrorV1)) throw error;
    throw new HydrologyPlanningErrorV1(
      HYDROLOGY_ERROR_CODES[error.code],
      hydrologyErrorDetail(error),
    );
  }
}
