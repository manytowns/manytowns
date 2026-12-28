import {
  createCellMask,
  emptyCellMask,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "./cell-mask.ts";
import {
  planSealedPerimeterWithGatesV1,
  type RoomBoundaryGateIntentV1,
  type SealedPerimeterWithGatesPlanV1,
} from "./room-boundary-gates.ts";

export type RoomBoundaryIntentV1 =
  | { kind: "open-room-boundary-v1" }
  | { kind: "sealed-perimeter-room-boundary-v1" }
  | {
      kind: "sealed-perimeter-with-gates-v1";
      materialFamilyId: string;
      gates: RoomBoundaryGateIntentV1[];
    };

export interface MaterializedLegacyRoomBoundaryV1 {
  kind: "materialized-room-boundary-v1";
  sourceKind: "open-room-boundary-v1" | "sealed-perimeter-room-boundary-v1";
  collisionMask: CellMaskV1;
}

export interface MaterializedGatedRoomBoundaryV1 extends SealedPerimeterWithGatesPlanV1 {
  sourceKind: "sealed-perimeter-with-gates-v1";
}

export type MaterializedRoomBoundaryV1 =
  | MaterializedLegacyRoomBoundaryV1
  | MaterializedGatedRoomBoundaryV1;

/** Derive the collision-only authority owned by the room frame itself. */
export function deriveRoomBoundaryCollisionMaskV1(
  frame: CellMaskFrameV1,
  sourceKind: MaterializedLegacyRoomBoundaryV1["sourceKind"],
): CellMaskV1 {
  switch (sourceKind) {
    case "open-room-boundary-v1":
      return emptyCellMask(frame);
    case "sealed-perimeter-room-boundary-v1": {
      const spans: Array<{ rowOffset: number; startOffset: number; endOffset: number }> = [
        { rowOffset: 0, startOffset: 0, endOffset: frame.width },
      ];
      for (let rowOffset = 1; rowOffset < frame.height - 1; rowOffset += 1) {
        spans.push({ rowOffset, startOffset: 0, endOffset: 1 });
        if (frame.width > 1) {
          spans.push({
            rowOffset,
            startOffset: frame.width - 1,
            endOffset: frame.width,
          });
        }
      }
      if (frame.height > 1) {
        spans.push({
          rowOffset: frame.height - 1,
          startOffset: 0,
          endOffset: frame.width,
        });
      }
      return createCellMask(frame, spans);
    }
    default:
      throw new TypeError(`Unsupported room boundary kind ${JSON.stringify(sourceKind)}`);
  }
}

export function materializeRoomBoundaryV1(
  frame: CellMaskFrameV1,
  intent: RoomBoundaryIntentV1,
): MaterializedRoomBoundaryV1 {
  if (intent.kind === "sealed-perimeter-with-gates-v1") {
    const plan = planSealedPerimeterWithGatesV1({
      frame,
      materialFamilyId: intent.materialFamilyId,
      gates: intent.gates,
    });
    return {
      kind: plan.kind,
      sourceKind: intent.kind,
      frame: plan.frame,
      materialFamilyId: plan.materialFamilyId,
      gates: plan.gates,
      fullPerimeterMask: plan.fullPerimeterMask,
      gateThresholdMask: plan.gateThresholdMask,
      boundaryMask: plan.boundaryMask,
      collisionMask: plan.collisionMask,
      visualMask: plan.visualMask,
      approachClearanceMask: plan.approachClearanceMask,
    };
  }
  return {
    kind: "materialized-room-boundary-v1",
    sourceKind: intent.kind,
    collisionMask: deriveRoomBoundaryCollisionMaskV1(frame, intent.kind),
  };
}
