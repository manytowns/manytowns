import { isDeepStrictEqual } from "node:util";
import {
  cellMaskCellCount,
  cellMaskDifference,
  cellMaskEquals,
  cellMaskFromPoints,
  cellMaskIntersection,
  cellMaskUnion,
  createCellMask,
  emptyCellMask,
  projectCellMaskToRoomFrame,
  type CellMaskV1,
} from "./cell-mask.ts";
import {
  materializedCliffMassSurfaceIdV1,
  materializedFoundationSurfaceIdV1,
  materializedGroundRouteSurfaceIdV1,
  materializedWaterBodySurfaceIdV1,
  materializedPlacementIdV1,
  materializedPortIdV1,
  parseMapIRV1,
  renderContributionIdV1,
  type MapIRV1,
} from "./map-ir.ts";
import { planImpassableCliffMassV1 } from "./elevation-planner.ts";
import { planStructureFoundationV1 } from "./foundation-planner.ts";
import { planImpassableWaterBodyV1 } from "./hydrology-planner.ts";
import {
  PANELED_HOUSE_EXTERIOR_MATERIAL_ID_V1,
  resolvePaneledHouseExteriorPrefab,
} from "./paneled-house-exterior-prefab.ts";
import { RECT_ROOM_SHELL_PREFAB_V1 } from "./rect-room-shell-prefab.ts";
import { materializeRectShell } from "./rect-shell.ts";
import { materializeRoomBoundaryV1 } from "./room-boundary.ts";
import {
  deriveSitePropAuthorityEdgeMaskV1,
  materializeAnchoredSitePropClusterV1,
  type AnchoredSitePropClusterV1,
} from "./site-prop-placement.ts";
import {
  cornerVertexMaskFromCellMaskV1,
  planOrthogonalCorridorV1,
  preflightRoutePlannerStateBudgetsV1,
} from "./route-planner.ts";
import { compareUtf8 } from "./validate-inputs.ts";
import {
  deriveSouthAdjacentSiblingSolidWallMaskV1,
  materializeExactLpcWallContributionV1,
  materializeSouthFacingWallProjectionV1,
} from "./wall-face-projection.ts";
import {
  deriveFurnishPlanCollisionCells,
  deriveFurnishPlanVisualCells,
  planFurnishings,
  type FurnishPlan,
} from "../furnish/planner.ts";
import { cellKey } from "../interiors/lpc-wall-plan.ts";

const MAX_FIRST_SLICE_CONNECTIVITY_CELLS = 1_048_576;

export interface MapIRSemanticIssueV1 {
  code: string;
  path: string;
  message: string;
}

export class MapIRSemanticValidationError extends TypeError {
  readonly issues: readonly MapIRSemanticIssueV1[];

  constructor(issues: readonly MapIRSemanticIssueV1[]) {
    super(
      `MapIRV1 semantic validation failed:\n${issues
        .map((issue) => `  - ${issue.code} ${issue.path}: ${issue.message}`)
        .join("\n")}`,
    );
    this.name = "MapIRSemanticValidationError";
    this.issues = issues;
  }
}

function pushMaskCells(mask: CellMaskV1, destination: number[], roomWidth: number): void {
  for (const span of mask.spans) {
    const y = mask.frame.y + span.rowOffset;
    for (let x = mask.frame.x + span.startOffset; x < mask.frame.x + span.endOffset; x += 1) {
      destination.push(y * roomWidth + x);
    }
  }
}

function intersectionIsEmpty(left: CellMaskV1, right: CellMaskV1): boolean {
  return cellMaskCellCount(cellMaskIntersection(left, right)) === 0;
}

function maskUnionOrEmpty(frame: MapIRV1["frame"], masks: readonly CellMaskV1[]): CellMaskV1 {
  return masks.length === 0 ? emptyCellMask(frame) : cellMaskUnion(masks[0]!, ...masks.slice(1));
}

function maskCellKeys(mask: CellMaskV1): Set<string> {
  const cells = new Set<string>();
  for (const span of mask.spans) {
    const y = mask.frame.y + span.rowOffset;
    for (let x = mask.frame.x + span.startOffset; x < mask.frame.x + span.endOffset; x += 1) {
      cells.add(cellKey(x, y));
    }
  }
  return cells;
}

function maskFromCellKeys(frame: MapIRV1["frame"], keys: readonly string[]): CellMaskV1 {
  return cellMaskFromPoints(
    frame,
    keys.map((key) => {
      const comma = key.indexOf(",");
      return { x: Number(key.slice(0, comma)), y: Number(key.slice(comma + 1)) };
    }),
  );
}

function northSupportCellKeys(
  visibleMask: CellMaskV1,
  zoneRect: MapIRV1["furnishingZones"][number]["rect"],
): string[] {
  const visible = maskCellKeys(visibleMask);
  const mountRow = zoneRect.y - 1;
  const support = new Set<string>();
  for (let x = zoneRect.x; x < zoneRect.x + zoneRect.width; x += 1) {
    for (let y = mountRow; visible.has(cellKey(x, y)); y -= 1) {
      support.add(cellKey(x, y));
    }
  }
  return [...support];
}

function maskPoints(mask: CellMaskV1): Array<{ x: number; y: number }> {
  return [...maskCellKeys(mask)].map((key) => {
    const comma = key.indexOf(",");
    return { x: Number(key.slice(0, comma)), y: Number(key.slice(comma + 1)) };
  });
}

function masksTouchOrOverlap(left: CellMaskV1, right: CellMaskV1): boolean {
  const rightCells = maskCellKeys(right);
  for (const key of maskCellKeys(left)) {
    if (rightCells.has(key)) return true;
    const comma = key.indexOf(",");
    const x = Number(key.slice(0, comma));
    const y = Number(key.slice(comma + 1));
    if (
      rightCells.has(cellKey(x + 1, y)) ||
      rightCells.has(cellKey(x - 1, y)) ||
      rightCells.has(cellKey(x, y + 1)) ||
      rightCells.has(cellKey(x, y - 1))
    ) {
      return true;
    }
  }
  return false;
}

function rectangularMask(
  frame: MapIRV1["frame"],
  bounds: MapIRV1["placedStructures"][number]["bounds"],
): CellMaskV1 {
  return createCellMask(
    frame,
    Array.from({ length: bounds.height }, (_, rowOffset) => ({
      rowOffset: bounds.y + rowOffset - frame.y,
      startOffset: bounds.x - frame.x,
      endOffset: bounds.x + bounds.width - frame.x,
    })),
  );
}

function perimeterMask(
  frame: MapIRV1["frame"],
  bounds: MapIRV1["placedStructures"][number]["bounds"],
): CellMaskV1 {
  const spans = [
    {
      rowOffset: bounds.y - frame.y,
      startOffset: bounds.x - frame.x,
      endOffset: bounds.x + bounds.width - frame.x,
    },
  ];
  for (let y = bounds.y + 1; y < bounds.y + bounds.height - 1; y += 1) {
    spans.push(
      {
        rowOffset: y - frame.y,
        startOffset: bounds.x - frame.x,
        endOffset: bounds.x + 1 - frame.x,
      },
      {
        rowOffset: y - frame.y,
        startOffset: bounds.x + bounds.width - 1 - frame.x,
        endOffset: bounds.x + bounds.width - frame.x,
      },
    );
  }
  if (bounds.height > 1) {
    spans.push({
      rowOffset: bounds.y + bounds.height - 1 - frame.y,
      startOffset: bounds.x - frame.x,
      endOffset: bounds.x + bounds.width - frame.x,
    });
  }
  return createCellMask(frame, spans);
}

function maskIsContainedBy(mask: CellMaskV1, container: CellMaskV1): boolean {
  return cellMaskCellCount(cellMaskDifference(mask, container)) === 0;
}

interface MaskRectangleV1 {
  x: number;
  y: number;
  width: number;
  height: number;
}

function singleRectangleBounds(mask: CellMaskV1): MaskRectangleV1 | null {
  if (mask.spans.length === 0) return null;
  const first = mask.spans[0]!;
  if (
    !mask.spans.every(
      (span, index) =>
        span.rowOffset === first.rowOffset + index &&
        span.startOffset === first.startOffset &&
        span.endOffset === first.endOffset,
    )
  ) {
    return null;
  }
  return {
    x: mask.frame.x + first.startOffset,
    y: mask.frame.y + first.rowOffset,
    width: first.endOffset - first.startOffset,
    height: mask.spans.length,
  };
}

function isOneAxisAlignedRectangle(mask: CellMaskV1): boolean {
  return singleRectangleBounds(mask) !== null;
}

function thresholdMatchesPortDirection(
  port: MapIRV1["ports"][number],
  bounds: MapIRV1["placedStructures"][number]["bounds"],
  threshold: MaskRectangleV1 | null,
): boolean {
  if (threshold === null) return false;
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  switch (port.direction) {
    case "north":
      return (
        threshold.y === bounds.y &&
        threshold.height === 1 &&
        threshold.width === port.widthTiles &&
        threshold.x > bounds.x &&
        threshold.x + threshold.width < right
      );
    case "south":
      return (
        threshold.y === bottom - 1 &&
        threshold.height === 1 &&
        threshold.width === port.widthTiles &&
        threshold.x > bounds.x &&
        threshold.x + threshold.width < right
      );
    case "west":
      return (
        threshold.x === bounds.x &&
        threshold.width === 1 &&
        threshold.height === port.widthTiles &&
        threshold.y > bounds.y &&
        threshold.y + threshold.height < bottom
      );
    case "east":
      return (
        threshold.x === right - 1 &&
        threshold.width === 1 &&
        threshold.height === port.widthTiles &&
        threshold.y > bounds.y &&
        threshold.y + threshold.height < bottom
      );
  }
}

function passageExtendsInward(
  direction: MapIRV1["ports"][number]["direction"],
  threshold: MaskRectangleV1 | null,
  passage: MaskRectangleV1 | null,
): boolean {
  if (threshold === null || passage === null) return false;
  switch (direction) {
    case "north":
      return (
        passage.x === threshold.x &&
        passage.width === threshold.width &&
        passage.y === threshold.y &&
        passage.height >= 1
      );
    case "south":
      return (
        passage.x === threshold.x &&
        passage.width === threshold.width &&
        passage.y + passage.height === threshold.y + threshold.height
      );
    case "west":
      return (
        passage.y === threshold.y &&
        passage.height === threshold.height &&
        passage.x === threshold.x &&
        passage.width >= 1
      );
    case "east":
      return (
        passage.y === threshold.y &&
        passage.height === threshold.height &&
        passage.x + passage.width === threshold.x + threshold.width
      );
  }
}

function approachExtendsInward(
  direction: MapIRV1["ports"][number]["direction"],
  passage: MaskRectangleV1 | null,
  approach: MaskRectangleV1 | null,
): boolean {
  if (passage === null || approach === null) return false;
  switch (direction) {
    case "north":
      return (
        approach.x === passage.x &&
        approach.width === passage.width &&
        approach.y === passage.y + passage.height
      );
    case "south":
      return (
        approach.x === passage.x &&
        approach.width === passage.width &&
        approach.y + approach.height === passage.y
      );
    case "west":
      return (
        approach.y === passage.y &&
        approach.height === passage.height &&
        approach.x === passage.x + passage.width
      );
    case "east":
      return (
        approach.y === passage.y &&
        approach.height === passage.height &&
        approach.x + approach.width === passage.x
      );
  }
}

function sortIssues(issues: MapIRSemanticIssueV1[]): MapIRSemanticIssueV1[] {
  return issues.sort(
    (left, right) =>
      compareUtf8(left.path, right.path) ||
      compareUtf8(left.code, right.code) ||
      compareUtf8(left.message, right.message),
  );
}

/**
 * Early semantic/navigation gate for the fixed structural-shell slice.
 *
 * It proves the authorities consumed by lowering agree before any
 * RoomBuilder/GID work begins: visible shell occupancy, collision, clearance,
 * required ports, starts, exits, and one connected walkable room.
 */
function semanticIssuesForParsedMapIR(ir: MapIRV1): MapIRSemanticIssueV1[] {
  const issues: MapIRSemanticIssueV1[] = [];
  const add = (code: string, path: string, message: string) => {
    issues.push({ code, path, message });
  };
  const expectedBoundary =
    ir.boundary.kind === "materialized-sealed-perimeter-with-gates-v1"
      ? materializeRoomBoundaryV1(ir.frame, {
          kind: ir.boundary.sourceKind,
          materialFamilyId: ir.boundary.materialFamilyId,
          gates: ir.boundary.gates.map((gate) => ({
            id: gate.id,
            side: gate.side,
            offsetTiles: gate.offsetTiles,
            widthTiles: gate.widthTiles,
            approachDepthTiles: gate.approachDepthTiles,
            requiredConnection: gate.requiredConnection,
          })),
        })
      : materializeRoomBoundaryV1(ir.frame, { kind: ir.boundary.sourceKind });

  const expectedHydrologyPlans: Array<ReturnType<typeof planImpassableWaterBodyV1> | null> = [];
  for (const [bodyIndex, body] of ir.hydrology.entries()) {
    const path = `$.hydrology[${bodyIndex}]`;
    try {
      const plan = planImpassableWaterBodyV1({
        frame: ir.frame,
        waterMask: body.waterMask,
      });
      expectedHydrologyPlans[bodyIndex] = plan;
      const expectedSurfacePatch = {
        id: materializedWaterBodySurfaceIdV1(body.id),
        band: "water" as const,
        materialFamilyId: body.materialFamilyId,
        geometry: {
          kind: "corner-vertex-mask" as const,
          vertices: plan.surfaceVertices,
        },
        priority: body.priority,
        renderMask: plan.renderMask,
      };
      if (
        !cellMaskEquals(body.collisionMask, plan.collisionMask) ||
        !isDeepStrictEqual(body.surfacePatch, expectedSurfacePatch)
      ) {
        add(
          "hydrology.planner-provenance-mismatch",
          path,
          "collision and water rendering must exactly derive from the authored water mask",
        );
      }
    } catch (error) {
      expectedHydrologyPlans[bodyIndex] = null;
      add(
        "hydrology.planning-failed",
        path,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  const expectedElevationPlans: Array<ReturnType<typeof planImpassableCliffMassV1> | null> = [];
  for (const [cliffIndex, cliffMass] of ir.elevation.entries()) {
    const path = `$.elevation[${cliffIndex}]`;
    try {
      const plan = planImpassableCliffMassV1({
        frame: ir.frame,
        cliffMask: cliffMass.cliffMask,
        ...(cliffMass.faceProjection === undefined
          ? {}
          : {
              faceProjection: {
                kind: cliffMass.faceProjection.kind,
                placement: cliffMass.faceProjection.placement,
                rowCount: cliffMass.faceProjection.rowCount,
              } as
                | {
                    kind: "south-facing-cliff-v1";
                    placement: "in-band";
                    rowCount: number;
                  }
                | {
                    kind: "south-hanging-cliff-v2";
                    placement: "below-top";
                    rowCount: number;
                  },
            }),
      });
      expectedElevationPlans[cliffIndex] = plan;
      const expectedSurfacePatch = {
        id: materializedCliffMassSurfaceIdV1(cliffMass.id),
        band: "paths" as const,
        materialFamilyId: cliffMass.materialFamilyId,
        geometry: {
          kind: "corner-vertex-mask" as const,
          vertices: plan.surfaceVertices,
        },
        priority: cliffMass.priority,
        renderMask: plan.renderMask,
      };
      if (
        !cellMaskEquals(cliffMass.collisionMask, plan.collisionMask) ||
        !isDeepStrictEqual(cliffMass.surfacePatch, expectedSurfacePatch) ||
        !isDeepStrictEqual(cliffMass.faceProjection, plan.faceProjection)
      ) {
        add(
          "elevation.planner-provenance-mismatch",
          path,
          "collision and cliff rendering must exactly derive from the authored cliff mask, including any optional face projection",
        );
      }
    } catch (error) {
      expectedElevationPlans[cliffIndex] = null;
      add(
        "elevation.planning-failed",
        path,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  const expectedEnvironmentalCollision = maskUnionOrEmpty(ir.frame, [
    ...expectedHydrologyPlans.flatMap((plan) => (plan === null ? [] : [plan.collisionMask])),
    ...expectedElevationPlans.flatMap((plan) => (plan === null ? [] : [plan.collisionMask])),
  ]);
  const expectedElevationRenderMask = maskUnionOrEmpty(
    ir.frame,
    expectedElevationPlans.flatMap((plan) => (plan === null ? [] : [plan.renderMask])),
  );
  if (
    !intersectionIsEmpty(ir.spatial.clearance, ir.spatial.occupancy) ||
    !intersectionIsEmpty(ir.spatial.clearance, ir.spatial.collision)
  ) {
    add(
      "spatial.blocked-clearance",
      "$.spatial.clearance",
      "clearance must not overlap occupancy or collision",
    );
  }

  const contributionsByPlacement = new Map<string, MapIRV1["renderContributions"][number][]>();
  for (const contribution of ir.renderContributions) {
    const contributions = contributionsByPlacement.get(contribution.sourcePlacementId) ?? [];
    contributions.push(contribution);
    contributionsByPlacement.set(contribution.sourcePlacementId, contributions);
  }
  const portsByPlacement = new Map<string, MapIRV1["ports"][number][]>();
  for (const port of ir.ports) {
    const ports = portsByPlacement.get(port.placementId) ?? [];
    ports.push(port);
    portsByPlacement.set(port.placementId, ports);
  }
  const placementById = new Map(ir.placedStructures.map((placement) => [placement.id, placement]));
  const portById = new Map(ir.ports.map((port) => [port.id, port]));
  const expectedPlacementBoundsById = new Map<
    string,
    MapIRV1["placedStructures"][number]["bounds"]
  >();
  const expectedPlacementOccupancyById = new Map<string, CellMaskV1>();
  const expectedPlacementCollisionById = new Map<string, CellMaskV1>();
  const expectedPlacementClearanceById = new Map<string, CellMaskV1>();
  const expectedInternalDoorwayClearanceByPlacementId = new Map<string, CellMaskV1>();
  const expectedNavigationDomainByPlacementId = new Map<
    string,
    { x: number; y: number; width: number; height: number }
  >();
  const expectedPortById = new Map<string, MapIRV1["ports"][number]>();
  const expectedRenderAuthorityByPlacementComponent = new Map<string, CellMaskV1>();

  for (const [index, placement] of ir.placedStructures.entries()) {
    const path = `$.placedStructures[${index}]`;
    const contributions = contributionsByPlacement.get(placement.id) ?? [];
    const placementPorts = portsByPlacement.get(placement.id) ?? [];

    if (placement.id !== materializedPlacementIdV1(placement.requestId, placement.instanceKey)) {
      add(
        "placement.identity-provenance-mismatch",
        `${path}.id`,
        "placement id must derive from requestId and instanceKey",
      );
    }
    const isRectShell = placement.prefabId === RECT_ROOM_SHELL_PREFAB_V1.id;
    const staticExteriorPrefab = resolvePaneledHouseExteriorPrefab(placement.prefabId);
    const isStaticExterior = staticExteriorPrefab !== undefined;
    if (!isRectShell && !isStaticExterior) {
      add(
        "placement.prefab-provenance-mismatch",
        `${path}.prefabId`,
        "the first structural slice requires a supported canonical prefab",
      );
    }
    const shellFillsFrame =
      placement.bounds.x === ir.frame.x &&
      placement.bounds.y === ir.frame.y &&
      placement.bounds.width === ir.frame.width &&
      placement.bounds.height === ir.frame.height;
    if (ir.terrain.length === 0 && !shellFillsFrame) {
      add(
        "placement.frame-coverage-mismatch",
        `${path}.bounds`,
        "the sole shell must fill the complete room frame when no terrain surface is authored",
      );
    }

    try {
      if (isStaticExterior) {
        const prefab = staticExteriorPrefab;
        const expectedBounds = {
          x: placement.origin.x,
          y: placement.origin.y,
          width: prefab.size.width,
          height: prefab.size.height,
        };
        expectedPlacementBoundsById.set(placement.id, expectedBounds);
        const expectedMasks = {
          occupancy: projectCellMaskToRoomFrame(prefab.masks.occupancy, ir.frame, placement.origin),
          collision: projectCellMaskToRoomFrame(prefab.masks.collision, ir.frame, placement.origin),
          clearance: projectCellMaskToRoomFrame(prefab.masks.clearance, ir.frame, placement.origin),
          collisionOnly: projectCellMaskToRoomFrame(
            prefab.masks.collisionOnly,
            ir.frame,
            placement.origin,
          ),
        };
        expectedPlacementOccupancyById.set(placement.id, expectedMasks.occupancy);
        expectedPlacementCollisionById.set(placement.id, expectedMasks.collision);
        expectedPlacementClearanceById.set(placement.id, expectedMasks.clearance);
        if (
          placement.resolvedBindings.length !== 0 ||
          !isDeepStrictEqual(expectedBounds, placement.bounds) ||
          !cellMaskEquals(expectedMasks.occupancy, placement.masks.occupancy) ||
          !cellMaskEquals(expectedMasks.collision, placement.masks.collision) ||
          !cellMaskEquals(expectedMasks.clearance, placement.masks.clearance) ||
          !cellMaskEquals(expectedMasks.collisionOnly, placement.masks.collisionOnly) ||
          placement.masks.collisionOnlyReason !== undefined
        ) {
          add(
            "placement.binding-geometry-mismatch",
            `${path}.resolvedBindings`,
            "the static prefab must reproduce its exact canonical bounds and masks without bindings",
          );
        }
        const expectedPorts = prefab.ports
          .map((port) => ({
            ...port,
            id: materializedPortIdV1(placement.id, port.id),
            placementId: placement.id,
            localPortId: port.id,
            thresholdMask: projectCellMaskToRoomFrame(
              port.thresholdMask,
              ir.frame,
              placement.origin,
            ),
            passageMask: projectCellMaskToRoomFrame(port.passageMask, ir.frame, placement.origin),
            approachMask: projectCellMaskToRoomFrame(port.approachMask, ir.frame, placement.origin),
          }))
          .sort((left, right) => compareUtf8(left.id, right.id));
        for (const expectedPort of expectedPorts) {
          expectedPortById.set(expectedPort.id, expectedPort);
        }
        if (
          !isDeepStrictEqual(placementPorts, expectedPorts) ||
          !isDeepStrictEqual(
            placement.portInstanceIds,
            expectedPorts.map((port) => port.id),
          )
        ) {
          add(
            "port.binding-provenance-mismatch",
            `${path}.portInstanceIds`,
            "materialized ports must exactly reproduce the static prefab port authority",
          );
        }
        const expectedContributions = prefab.visualComponents
          .map((component) => {
            if (
              component.geometry.kind !== "local-mask" ||
              component.resource.kind !== "catalog-resource"
            ) {
              throw new TypeError(
                `static exterior component ${JSON.stringify(component.id)} has unsupported authority`,
              );
            }
            const mask = projectCellMaskToRoomFrame(
              component.geometry.mask,
              ir.frame,
              placement.origin,
            );
            const depth =
              component.depthAnchor.kind === "placement-row"
                ? {
                    kind: "room-row" as const,
                    row: placement.origin.y + component.depthAnchor.rowOffset,
                  }
                : component.depthAnchor.kind === "each-cell-row"
                  ? { kind: "each-cell-row" as const }
                  : { kind: "static" as const };
            return {
              id: renderContributionIdV1(placement.id, component.id),
              sourcePlacementId: placement.id,
              sourceComponentId: component.id,
              materialFamilyId: PANELED_HOUSE_EXTERIOR_MATERIAL_ID_V1,
              band: component.band,
              depth,
              order: component.componentOrder,
              mask,
              projectedFace: null,
            };
          })
          .sort((left, right) => left.order - right.order || compareUtf8(left.id, right.id));
        for (const contribution of expectedContributions) {
          expectedRenderAuthorityByPlacementComponent.set(
            `${contribution.sourcePlacementId}\0${contribution.sourceComponentId}`,
            contribution.mask,
          );
        }
        if (
          !isDeepStrictEqual(
            placement.componentIds,
            prefab.visualComponents.map((component) => component.id).sort(compareUtf8),
          ) ||
          !isDeepStrictEqual(contributions, expectedContributions)
        ) {
          add(
            "placement.render-provenance-mismatch",
            `${path}.componentIds`,
            "render contributions must exactly reproduce the canonical static prefab components",
          );
        }
      } else if (isRectShell) {
        const shell = materializeRectShell(
          RECT_ROOM_SHELL_PREFAB_V1,
          placement.resolvedBindings
            .filter((binding) => binding.source === "authored")
            .map(({ slotId, value }) => ({ slotId, value })),
        );
        const expectedBounds = {
          x: placement.origin.x,
          y: placement.origin.y,
          width: shell.width,
          height: shell.height,
        };
        expectedPlacementBoundsById.set(placement.id, expectedBounds);
        expectedNavigationDomainByPlacementId.set(placement.id, {
          x: placement.origin.x + 1,
          y: placement.origin.y + shell.northWallDepth,
          width: shell.width - 2,
          height: shell.height - shell.northWallDepth - 1,
        });
        const expectedMasks = {
          occupancy: projectCellMaskToRoomFrame(shell.masks.occupancy, ir.frame, placement.origin),
          collision: projectCellMaskToRoomFrame(shell.masks.collision, ir.frame, placement.origin),
          clearance: projectCellMaskToRoomFrame(shell.masks.clearance, ir.frame, placement.origin),
          collisionOnly: projectCellMaskToRoomFrame(
            shell.masks.collisionOnly,
            ir.frame,
            placement.origin,
          ),
        };
        expectedPlacementOccupancyById.set(placement.id, expectedMasks.occupancy);
        expectedPlacementCollisionById.set(placement.id, expectedMasks.collision);
        expectedPlacementClearanceById.set(placement.id, expectedMasks.clearance);
        expectedInternalDoorwayClearanceByPlacementId.set(
          placement.id,
          projectCellMaskToRoomFrame(
            shell.internalDoorwayClearanceMask,
            ir.frame,
            placement.origin,
          ),
        );
        if (
          !isDeepStrictEqual(shell.resolvedBindings, placement.resolvedBindings) ||
          !isDeepStrictEqual(expectedBounds, placement.bounds) ||
          !cellMaskEquals(expectedMasks.occupancy, placement.masks.occupancy) ||
          !cellMaskEquals(expectedMasks.collision, placement.masks.collision) ||
          !cellMaskEquals(expectedMasks.clearance, placement.masks.clearance) ||
          !cellMaskEquals(expectedMasks.collisionOnly, placement.masks.collisionOnly) ||
          placement.masks.collisionOnlyReason !== undefined
        ) {
          add(
            "placement.binding-geometry-mismatch",
            `${path}.resolvedBindings`,
            "resolved shell bindings must reproduce the exact placement bounds and masks",
          );
        }

        const expectedPorts = shell.ports
          .map((port) => ({
            ...port,
            id: materializedPortIdV1(placement.id, port.id),
            placementId: placement.id,
            localPortId: port.id,
            thresholdMask: projectCellMaskToRoomFrame(
              port.thresholdMask,
              ir.frame,
              placement.origin,
            ),
            passageMask: projectCellMaskToRoomFrame(port.passageMask, ir.frame, placement.origin),
            approachMask: projectCellMaskToRoomFrame(port.approachMask, ir.frame, placement.origin),
          }))
          .sort((left, right) => compareUtf8(left.id, right.id));
        for (const expectedPort of expectedPorts) {
          expectedPortById.set(expectedPort.id, expectedPort);
        }
        if (
          !isDeepStrictEqual(placementPorts, expectedPorts) ||
          !isDeepStrictEqual(
            placement.portInstanceIds,
            expectedPorts.map((port) => port.id),
          )
        ) {
          add(
            "port.binding-provenance-mismatch",
            `${path}.portInstanceIds`,
            "materialized ports must exactly reproduce the resolved shell opening bindings",
          );
          add(
            "spatial.perimeter-port-mismatch",
            `${path}.masks.occupancy`,
            "shell wall-depth openings must exactly equal the owning materialized ports",
          );
        }

        const bindingsBySlot = new Map(
          shell.resolvedBindings.map((binding) => [binding.slotId, binding]),
        );
        const activeComponents = RECT_ROOM_SHELL_PREFAB_V1.visualComponents.filter(
          (component) =>
            component.geometry.kind !== "shell-partitions" ||
            shell.partitionWallVisualMask.spans.length > 0,
        );
        const expectedContributions = activeComponents
          .map((component) => {
            if (component.resource.kind !== "parameter-slot") {
              throw new TypeError(
                `first-slice component ${JSON.stringify(component.id)} must use a parameter slot`,
              );
            }
            const binding = bindingsBySlot.get(component.resource.slotId);
            if (!binding || binding.value.kind !== "resource-id") {
              throw new TypeError(
                `first-slice component ${JSON.stringify(component.id)} has no material binding`,
              );
            }
            const mask =
              component.geometry.kind === "shell-floor"
                ? shell.floorVisualMask
                : component.geometry.kind === "shell-wall-ring"
                  ? shell.wallVisualMask
                  : component.geometry.kind === "shell-partitions"
                    ? shell.partitionWallVisualMask
                    : null;
            if (mask === null) {
              throw new TypeError(
                `first-slice component ${JSON.stringify(component.id)} has unsupported geometry`,
              );
            }
            const roomMask = projectCellMaskToRoomFrame(mask, ir.frame, placement.origin);
            const siblingSolidLocalMask =
              component.geometry.kind === "shell-partitions"
                ? shell.wallVisualMask
                : component.geometry.kind === "shell-wall-ring" &&
                    shell.partitionWallVisualMask.spans.length > 0
                  ? deriveSouthAdjacentSiblingSolidWallMaskV1({
                      ownerWallMask: shell.wallVisualMask,
                      siblingWallMask: shell.partitionWallVisualMask,
                    })
                  : null;
            const siblingSolidMask =
              siblingSolidLocalMask === null
                ? undefined
                : projectCellMaskToRoomFrame(siblingSolidLocalMask, ir.frame, placement.origin);
            const actualContribution = contributions.find(
              (contribution) => contribution.sourceComponentId === component.id,
            );
            const materializeProjection =
              component.geometry.kind === "shell-partitions"
                ? materializeExactLpcWallContributionV1
                : materializeSouthFacingWallProjectionV1;
            const projected =
              component.geometry.kind === "shell-wall-ring" ||
              component.geometry.kind === "shell-partitions"
                ? materializeProjection({
                    frame: ir.frame,
                    bounds: placement.bounds,
                    wallVisualMask: roomMask,
                    ...(siblingSolidMask === undefined ? {} : { solidWallMask: siblingSolidMask }),
                    projection:
                      actualContribution?.projectedFace === null ||
                      actualContribution?.projectedFace === undefined
                        ? null
                        : {
                            kind: actualContribution.projectedFace.kind,
                            placement: actualContribution.projectedFace.placement,
                            rowCount: actualContribution.projectedFace.rowCount,
                          },
                  })
                : { primaryMask: roomMask, projectedFace: null };
            const depth = (() => {
              switch (component.depthAnchor.kind) {
                case "static":
                  return { kind: "static" as const };
                case "placement-row":
                  return {
                    kind: "room-row" as const,
                    row: placement.origin.y + component.depthAnchor.rowOffset,
                  };
                case "each-cell-row":
                  return { kind: "each-cell-row" as const };
              }
            })();
            return {
              id: renderContributionIdV1(placement.id, component.id),
              sourcePlacementId: placement.id,
              sourceComponentId: component.id,
              materialFamilyId: binding.value.value,
              band: component.band,
              depth,
              order: component.componentOrder,
              mask: projected.primaryMask,
              projectedFace: projected.projectedFace,
            };
          })
          .sort((left, right) => left.order - right.order || compareUtf8(left.id, right.id));
        for (const contribution of expectedContributions) {
          expectedRenderAuthorityByPlacementComponent.set(
            `${contribution.sourcePlacementId}\0${contribution.sourceComponentId}`,
            contribution.projectedFace === null
              ? contribution.mask
              : cellMaskUnion(contribution.mask, contribution.projectedFace.mask),
          );
        }
        if (
          !isDeepStrictEqual(
            placement.componentIds,
            activeComponents.map((component) => component.id).sort(compareUtf8),
          ) ||
          !isDeepStrictEqual(contributions, expectedContributions)
        ) {
          add(
            "placement.render-provenance-mismatch",
            `${path}.componentIds`,
            "render contributions must exactly reproduce the resolved shell components and materials",
          );
        }
      } else {
        throw new TypeError(`unsupported structural prefab ${JSON.stringify(placement.prefabId)}`);
      }
    } catch (error) {
      add(
        "placement.binding-materialization-failed",
        `${path}.resolvedBindings`,
        `resolved shell bindings cannot be materialized: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    if (isRectShell) {
      const structureMasks = contributions
        .filter((contribution) => contribution.band === "structures")
        .flatMap((contribution) => [
          contribution.mask,
          ...(contribution.projectedFace === null ? [] : [contribution.projectedFace.mask]),
        ]);
      const visibleStructure = maskUnionOrEmpty(ir.frame, structureMasks);
      const projectedOverhang = maskUnionOrEmpty(
        ir.frame,
        contributions.flatMap((contribution) =>
          contribution.projectedFace?.placement === "overhang"
            ? [contribution.projectedFace.mask]
            : [],
        ),
      );
      const expectedVisibleStructure = cellMaskUnion(placement.masks.occupancy, projectedOverhang);
      if (!cellMaskEquals(visibleStructure, expectedVisibleStructure)) {
        add(
          "spatial.visible-occupancy-mismatch",
          path,
          "structures-band render geometry must equal authoritative shell occupancy plus declared art-only overhangs",
        );
      }
      if (!cellMaskEquals(placement.masks.occupancy, placement.masks.collision)) {
        add(
          "spatial.placement-collision-mismatch",
          `${path}.masks`,
          "the rectangular-shell slice requires placement collision to equal occupancy",
        );
      }
    } else if (!maskIsContainedBy(placement.masks.collision, placement.masks.occupancy)) {
      add(
        "spatial.placement-collision-mismatch",
        `${path}.masks.collision`,
        "static exterior collision must be a subset of physical occupancy",
      );
    }
    if (cellMaskCellCount(placement.masks.collisionOnly) !== 0) {
      add(
        "spatial.collision-only-unsupported",
        `${path}.masks.collisionOnly`,
        "collision-only structure cells are deferred beyond this slice",
      );
    }

    if (placement.transform !== "identity") {
      add(
        "placement.identity-transform-required",
        `${path}.transform`,
        "the first structural-shell slice requires the identity transform",
      );
    }
    if (placement.origin.x !== placement.bounds.x || placement.origin.y !== placement.bounds.y) {
      add(
        "placement.origin-bounds-mismatch",
        `${path}.origin`,
        "placement origin must equal the materialized bounds origin",
      );
    }
    if (placement.interactionAnchorInstanceIds.length !== 0) {
      add(
        "placement.interaction-anchors-unsupported",
        `${path}.interactionAnchorInstanceIds`,
        "interaction anchors are deferred beyond the first structural-shell slice",
      );
    }

    const componentIds = [
      ...new Set(contributions.map((contribution) => contribution.sourceComponentId)),
    ].sort(compareUtf8);
    if (
      componentIds.length !== placement.componentIds.length ||
      componentIds.some((componentId, componentIndex) => {
        return componentId !== placement.componentIds[componentIndex];
      })
    ) {
      add(
        "placement.component-closure-mismatch",
        `${path}.componentIds`,
        "componentIds must exactly equal render-contribution source component IDs",
      );
    }

    const boundsMask = rectangularMask(ir.frame, placement.bounds);
    for (const name of ["occupancy", "collision", "clearance", "collisionOnly"] as const) {
      if (!maskIsContainedBy(placement.masks[name], boundsMask)) {
        add(
          "placement.mask-outside-bounds",
          `${path}.masks.${name}`,
          "placement masks must remain inside the materialized placement bounds",
        );
      }
    }
    for (const contribution of contributions) {
      if (!maskIsContainedBy(contribution.mask, boundsMask)) {
        const contributionIndex = ir.renderContributions.indexOf(contribution);
        add(
          "render.mask-outside-placement-bounds",
          `$.renderContributions[${contributionIndex}].mask`,
          "render contribution masks must remain inside their source placement bounds",
        );
      }
      if (
        contribution.projectedFace !== null &&
        !maskIsContainedBy(contribution.projectedFace.mask, boundsMask)
      ) {
        const contributionIndex = ir.renderContributions.indexOf(contribution);
        add(
          "render.projected-mask-outside-placement-bounds",
          `$.renderContributions[${contributionIndex}].projectedFace.mask`,
          "projected wall faces must remain inside their source placement bounds",
        );
      }
    }

    for (const port of placementPorts) {
      const portIndex = ir.ports.indexOf(port);
      for (const [name, mask] of [
        ["thresholdMask", port.thresholdMask],
        ["passageMask", port.passageMask],
        ["approachMask", port.approachMask],
      ] as const) {
        if (!maskIsContainedBy(mask, boundsMask)) {
          add(
            "port.mask-outside-placement-bounds",
            `$.ports[${portIndex}].${name}`,
            "port masks must remain inside their owning placement bounds",
          );
        }
      }
      const thresholdBounds = singleRectangleBounds(port.thresholdMask);
      const passageBounds = singleRectangleBounds(port.passageMask);
      const approachBounds = singleRectangleBounds(port.approachMask);
      if (isRectShell) {
        if (!thresholdMatchesPortDirection(port, placement.bounds, thresholdBounds)) {
          add(
            "port.direction-threshold-mismatch",
            `$.ports[${portIndex}].thresholdMask`,
            "the threshold must be one corner-free perimeter segment on the declared direction",
          );
        }
        if (!passageExtendsInward(port.direction, thresholdBounds, passageBounds)) {
          add(
            "port.passage-geometry-mismatch",
            `$.ports[${portIndex}].passageMask`,
            "the passage must be one solid rectangle extending inward from the threshold",
          );
        }
        if (!approachExtendsInward(port.direction, passageBounds, approachBounds)) {
          add(
            "port.approach-geometry-mismatch",
            `$.ports[${portIndex}].approachMask`,
            "the approach must be one solid rectangle extending inward from the threshold",
          );
        }
      }
    }

    const portClearance = maskUnionOrEmpty(
      ir.frame,
      placementPorts.flatMap((port) => [port.passageMask, port.approachMask]),
    );
    const expectedInternalDoorwayClearance =
      expectedInternalDoorwayClearanceByPlacementId.get(placement.id) ?? emptyCellMask(ir.frame);
    const expectedPlacementClearance = cellMaskUnion(
      portClearance,
      expectedInternalDoorwayClearance,
    );
    if (!cellMaskEquals(placement.masks.clearance, expectedPlacementClearance)) {
      add(
        "spatial.placement-clearance-mismatch",
        `${path}.masks.clearance`,
        "placement clearance must exactly equal its external-port and internal-doorway passage/approach masks",
      );
    }

    const expectedOccupancy = expectedPlacementOccupancyById.get(placement.id);
    if (
      expectedOccupancy === undefined ||
      !cellMaskEquals(placement.masks.occupancy, expectedOccupancy)
    ) {
      add(
        "spatial.perimeter-port-mismatch",
        `${path}.masks.occupancy`,
        "placement occupancy must exactly replay its canonical prefab authority",
      );
    }
  }

  for (const [bodyIndex, plan] of expectedHydrologyPlans.entries()) {
    if (plan === null) continue;
    for (const [placementIndex, placement] of ir.placedStructures.entries()) {
      const expectedBounds = expectedPlacementBoundsById.get(placement.id);
      if (
        expectedBounds !== undefined &&
        !intersectionIsEmpty(plan.renderMask, rectangularMask(ir.frame, expectedBounds))
      ) {
        add(
          "hydrology.structure-overlap",
          `$.hydrology[${bodyIndex}].waterMask`,
          `complete shoreline rendering must remain outside $.placedStructures[${placementIndex}] bounds`,
        );
      }
    }
  }
  for (const [cliffIndex, plan] of expectedElevationPlans.entries()) {
    if (plan === null) continue;
    for (const [placementIndex, placement] of ir.placedStructures.entries()) {
      const expectedBounds = expectedPlacementBoundsById.get(placement.id);
      if (
        expectedBounds !== undefined &&
        !intersectionIsEmpty(plan.renderMask, rectangularMask(ir.frame, expectedBounds))
      ) {
        add(
          "elevation.structure-overlap",
          `$.elevation[${cliffIndex}].cliffMask`,
          `complete cliff rendering must remain outside $.placedStructures[${placementIndex}] bounds`,
        );
      }
    }
  }

  const endpointPortIds = new Set(
    ir.endpoints.flatMap((endpoint) =>
      endpoint.sourcePortInstanceId === null ? [] : [endpoint.sourcePortInstanceId],
    ),
  );
  const endpointCountByPort = new Map<string, number>();
  const emittedAreaNames = new Map<string, string>();
  for (const [index, endpoint] of ir.endpoints.entries()) {
    if (endpoint.sourcePortInstanceId !== null) {
      endpointCountByPort.set(
        endpoint.sourcePortInstanceId,
        (endpointCountByPort.get(endpoint.sourcePortInstanceId) ?? 0) + 1,
      );
    }
    for (const [name, kind] of [
      [endpoint.trigger?.triggerName, "trigger"],
      [
        endpoint.arrival?.kind === "named-wam-start"
          ? endpoint.arrival.arrivalTargetName
          : undefined,
        "arrival",
      ],
    ] as const) {
      if (name === undefined) continue;
      const previous = emittedAreaNames.get(name);
      if (previous !== undefined) {
        add(
          "endpoint.duplicate-area-name",
          `$.endpoints[${index}]`,
          `${kind} name ${JSON.stringify(name)} duplicates ${previous}`,
        );
      } else {
        emittedAreaNames.set(name, `endpoint ${JSON.stringify(endpoint.id)}`);
      }
    }
  }
  for (const [index, port] of ir.ports.entries()) {
    if (port.required && !endpointPortIds.has(port.id)) {
      add(
        "port.required-unconnected",
        `$.ports[${index}]`,
        "required materialized ports must be owned by an endpoint",
      );
    }
    if ((endpointCountByPort.get(port.id) ?? 0) > port.connectionCapacity) {
      add(
        "port.connection-capacity-exceeded",
        `$.ports[${index}]`,
        "endpoint ownership exceeds the port connection capacity",
      );
    }
    const reserved = cellMaskUnion(port.passageMask, port.approachMask);
    if (cellMaskCellCount(cellMaskDifference(reserved, ir.spatial.clearance)) !== 0) {
      add(
        "port.clearance-unreserved",
        `$.ports[${index}]`,
        "port passage and approach cells must be present in spatial clearance",
      );
    }
    if (!intersectionIsEmpty(reserved, ir.spatial.collision)) {
      add(
        "port.blocked",
        `$.ports[${index}]`,
        "port passage and approach cells must remain walkable",
      );
    }
  }

  for (const [index, endpoint] of ir.endpoints.entries()) {
    if (
      endpoint.trigger !== null &&
      (endpoint.trigger.emissionTargets.wam?.rectanglePolicy === "single" ||
        endpoint.trigger.emissionTargets.tmj?.rectanglePolicy === "single") &&
      !isOneAxisAlignedRectangle(endpoint.trigger.triggerMask)
    ) {
      add(
        "endpoint.single-rectangle-required",
        `$.endpoints[${index}].trigger.triggerMask`,
        'rectanglePolicy "single" requires one solid axis-aligned rectangle',
      );
    }
    if (
      endpoint.arrival?.kind === "named-wam-start" &&
      (endpoint.arrival.emissionTargets.wam.rectanglePolicy === "single" ||
        endpoint.arrival.emissionTargets.tmj?.rectanglePolicy === "single") &&
      !isOneAxisAlignedRectangle(endpoint.arrival.arrivalMask)
    ) {
      add(
        "endpoint.single-rectangle-required",
        `$.endpoints[${index}].arrival.arrivalMask`,
        'rectanglePolicy "single" requires one solid axis-aligned rectangle',
      );
    }
  }

  const endpointById = new Map(ir.endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const startById = new Map(ir.starts.map((start) => [start.id, start]));

  const spineUnion = maskUnionOrEmpty(
    ir.frame,
    ir.circulationSpines.map((spine) => spine.mask),
  );
  if (ir.circulationSpines.length > 0) {
    const allSpineCells = maskCellKeys(spineUnion);
    const firstSpineCell = allSpineCells.values().next().value as string | undefined;
    if (firstSpineCell !== undefined) {
      const seen = new Set<string>([firstSpineCell]);
      const queue = [firstSpineCell];
      while (queue.length > 0) {
        const current = queue.pop()!;
        const comma = current.indexOf(",");
        const x = Number(current.slice(0, comma));
        const y = Number(current.slice(comma + 1));
        for (const next of [
          cellKey(x + 1, y),
          cellKey(x - 1, y),
          cellKey(x, y + 1),
          cellKey(x, y - 1),
        ]) {
          if (allSpineCells.has(next) && !seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      }
      if (seen.size !== allSpineCells.size) {
        add(
          "circulation.disconnected-spine",
          "$.circulationSpines",
          "the authored circulation-spine union must be one connected walkable reservation",
        );
      }
    }
    const referencedStarts = new Set(ir.circulationSpines.flatMap((spine) => spine.startIds));
    const referencedEndpoints = new Set(ir.circulationSpines.flatMap((spine) => spine.endpointIds));
    for (const [spineIndex, spine] of ir.circulationSpines.entries()) {
      for (const startId of spine.startIds) {
        const start = startById.get(startId);
        if (start && !masksTouchOrOverlap(start.mask, spine.mask)) {
          add(
            "circulation.start-not-connected",
            `$.circulationSpines[${spineIndex}].startIds`,
            `start ${JSON.stringify(startId)} must touch its declared spine`,
          );
        }
      }
      for (const endpointId of spine.endpointIds) {
        const endpoint = endpointById.get(endpointId);
        const port =
          endpoint?.sourcePortInstanceId === null || endpoint === undefined
            ? undefined
            : portById.get(endpoint.sourcePortInstanceId);
        if (port && !masksTouchOrOverlap(port.passageMask, spine.mask)) {
          add(
            "circulation.endpoint-not-connected",
            `$.circulationSpines[${spineIndex}].endpointIds`,
            `endpoint ${JSON.stringify(endpointId)} passage must touch its declared spine`,
          );
        }
      }
    }
    for (const start of ir.starts) {
      if (!referencedStarts.has(start.id)) {
        add(
          "circulation.start-unreserved",
          "$.circulationSpines",
          `must reference room start ${JSON.stringify(start.id)}`,
        );
      }
    }
    for (const endpoint of ir.endpoints) {
      const port =
        endpoint.sourcePortInstanceId === null
          ? undefined
          : portById.get(endpoint.sourcePortInstanceId);
      if (port?.required && !referencedEndpoints.has(endpoint.id)) {
        add(
          "circulation.endpoint-unreserved",
          "$.circulationSpines",
          `must reference required endpoint ${JSON.stringify(endpoint.id)}`,
        );
      }
    }
  }

  const expectedStructuralOccupancy = maskUnionOrEmpty(ir.frame, [
    ...expectedPlacementOccupancyById.values(),
  ]);
  const expectedStructuralCollision = maskUnionOrEmpty(ir.frame, [
    ...expectedPlacementCollisionById.values(),
  ]);
  const expectedStructuralClearance = maskUnionOrEmpty(ir.frame, [
    ...expectedPlacementClearanceById.values(),
  ]);
  const expectedSitePropCollisionMasks: CellMaskV1[] = [];
  const expectedSitePropVisualMasks: CellMaskV1[] = [];
  const priorSitePropVisuals: Array<{ id: string; mask: CellMaskV1 }> = [];
  for (const [clusterIndex, cluster] of ir.sitePropClusters.entries()) {
    const path = `$.sitePropClusters[${clusterIndex}]`;
    try {
      const placementId = (placement: {
        placementRequestId: string;
        instanceKey: string;
      }): string => materializedPlacementIdV1(placement.placementRequestId, placement.instanceKey);
      const anchor = cluster.anchor;
      const authorityMask = (() => {
        switch (anchor.kind) {
          case "structural-placement-proximity-v1": {
            const mask = expectedPlacementOccupancyById.get(placementId(anchor.placement));
            if (!mask) throw new TypeError("references an unknown replayed structural placement");
            return mask;
          }
          case "structural-wall-render-v1": {
            if (anchor.sourceComponentId !== "wall") {
              throw new TypeError('sourceComponentId must equal "wall" in the current slice');
            }
            const mask = expectedRenderAuthorityByPlacementComponent.get(
              `${placementId(anchor.placement)}\0${anchor.sourceComponentId}`,
            );
            if (!mask) throw new TypeError("references an unknown replayed wall render authority");
            return mask;
          }
          case "placement-port-proximity-v1": {
            const port = expectedPortById.get(
              materializedPortIdV1(placementId(anchor.placement), anchor.localPortId),
            );
            if (!port) throw new TypeError("references an unknown replayed placement port");
            return anchor.part === "threshold" ? port.thresholdMask : port.approachMask;
          }
          case "hydrology-edge-v1": {
            const bodyIndex = ir.hydrology.findIndex((body) => body.id === anchor.hydrologyId);
            const plan = bodyIndex === -1 ? null : expectedHydrologyPlans[bodyIndex];
            if (!plan) throw new TypeError("references an unknown replayed hydrology body");
            return deriveSitePropAuthorityEdgeMaskV1(plan.waterMask);
          }
          case "elevation-edge-v1": {
            const massIndex = ir.elevation.findIndex((mass) => mass.id === anchor.elevationId);
            const plan = massIndex === -1 ? null : expectedElevationPlans[massIndex];
            if (!plan) throw new TypeError("references an unknown replayed elevation mass");
            return deriveSitePropAuthorityEdgeMaskV1(plan.cliffMask);
          }
        }
      })();
      const { authorityMask: _ignoredAuthority, ...authoredAnchor } = cluster.anchor;
      const authoredCluster: AnchoredSitePropClusterV1 = {
        kind: "anchored-site-prop-cluster-v1",
        id: cluster.id,
        anchor: authoredAnchor,
        placements: cluster.placements.map(({ id, propKey, dx, dy }) => ({
          id,
          propKey,
          dx,
          dy,
        })),
      };
      const expectedCluster = materializeAnchoredSitePropClusterV1(
        ir.frame,
        authoredCluster,
        authorityMask,
      );
      expectedSitePropCollisionMasks.push(expectedCluster.collisionMask);
      expectedSitePropVisualMasks.push(expectedCluster.visualMask);
      if (!isDeepStrictEqual(cluster, expectedCluster)) {
        add(
          "site-prop.cluster-provenance-mismatch",
          path,
          "anchor authority, placement provenance, and aggregate masks must exactly replay",
        );
      }
      for (const placement of expectedCluster.placements) {
        for (const prior of priorSitePropVisuals) {
          if (intersectionIsEmpty(placement.visualMask, prior.mask)) continue;
          add(
            "site-prop.visual-overlap",
            `${path}.placements`,
            `full sprite extent for ${JSON.stringify(placement.id)} must not overlap site prop ${JSON.stringify(prior.id)}`,
          );
        }
        priorSitePropVisuals.push({ id: placement.id, mask: placement.visualMask });
        if (!intersectionIsEmpty(placement.collisionMask, expectedStructuralCollision)) {
          add(
            "site-prop.structure-overlap",
            `${path}.placements`,
            "collision footprint must not overlap independently replayed structural collision",
          );
        }
        if (!intersectionIsEmpty(placement.collisionMask, expectedEnvironmentalCollision)) {
          add(
            "site-prop.environment-overlap",
            `${path}.placements`,
            "collision footprint must not overlap independently replayed environmental collision",
          );
        }
        for (const [cliffIndex, plan] of expectedElevationPlans.entries()) {
          if (
            plan?.faceProjection?.kind === "south-hanging-cliff-v2" &&
            !intersectionIsEmpty(placement.visualMask, plan.renderMask)
          ) {
            add(
              "site-prop.elevation-render-overlap",
              `${path}.placements`,
              `full sprite extent must not overlap sealed plateau rendering at $.elevation[${cliffIndex}]`,
            );
          }
        }
        for (const [startIndex, start] of ir.starts.entries()) {
          if (!intersectionIsEmpty(placement.collisionMask, start.mask)) {
            add(
              "site-prop.start-overlap",
              `${path}.placements`,
              `collision footprint must not overlap $.starts[${startIndex}].mask`,
            );
          }
        }
        if (!intersectionIsEmpty(placement.collisionMask, spineUnion)) {
          add(
            "site-prop.circulation-overlap",
            `${path}.placements`,
            "collision footprint must not overlap circulation clearance",
          );
        }
      }
    } catch (error) {
      add(
        "site-prop.materialization-failed",
        path,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  const expectedSitePropCollision = maskUnionOrEmpty(ir.frame, expectedSitePropCollisionMasks);
  const expectedSitePropVisual = maskUnionOrEmpty(ir.frame, expectedSitePropVisualMasks);
  const accumulatedCollision = maskCellKeys(
    cellMaskUnion(
      expectedBoundary.collisionMask,
      expectedStructuralCollision,
      expectedEnvironmentalCollision,
      expectedSitePropCollision,
    ),
  );
  const accumulatedVisual = maskCellKeys(
    expectedBoundary.kind === "materialized-sealed-perimeter-with-gates-v1"
      ? cellMaskUnion(expectedBoundary.visualMask, expectedSitePropVisual)
      : expectedSitePropVisual,
  );
  const expectedFurnishingCollisionMasks: CellMaskV1[] = [];
  const expectedFurnishingVisualMasks: CellMaskV1[] = [];
  const reservedCells = maskCellKeys(
    expectedBoundary.kind === "materialized-sealed-perimeter-with-gates-v1"
      ? cellMaskUnion(expectedBoundary.approachClearanceMask, spineUnion)
      : spineUnion,
  );
  const doorPassages = ir.ports
    .map((port) => singleRectangleBounds(port.passageMask))
    .filter((rect): rect is MaskRectangleV1 => rect !== null);
  const starts = ir.starts.flatMap((start) => maskPoints(start.mask));
  const portApproaches = ir.ports.flatMap((port) => maskPoints(port.approachMask));
  const defaultNavigationDomain = expectedNavigationDomainByPlacementId.values().next().value as
    { x: number; y: number; width: number; height: number } | undefined;

  for (const [zoneIndex, zone] of ir.furnishingZones.entries()) {
    const path = `$.furnishingZones[${zoneIndex}]`;
    if (defaultNavigationDomain === undefined) {
      add(
        "furnishing.navigation-domain-mismatch",
        `${path}.navigationDomain`,
        "requires one replayable structural-shell interior",
      );
      continue;
    }
    const missingSupport = zone.supports.find((support) => {
      const sourceComponentId = support.sourceComponentId ?? "wall";
      return (
        !expectedPlacementOccupancyById.has(support.sourcePlacementId) ||
        !expectedPlacementBoundsById.has(support.sourcePlacementId) ||
        !expectedNavigationDomainByPlacementId.has(support.sourcePlacementId) ||
        !expectedRenderAuthorityByPlacementComponent.has(
          `${support.sourcePlacementId}\0${sourceComponentId}`,
        )
      );
    });
    if (missingSupport !== undefined) {
      add(
        "furnishing.support-provenance-mismatch",
        `${path}.supports`,
        `support ${JSON.stringify(missingSupport.id)} has no replayable structural component`,
      );
      continue;
    }
    const remoteSupport = zone.supports.find((support) => {
      const sourceComponentId = support.sourceComponentId ?? "wall";
      const visibleMask = expectedRenderAuthorityByPlacementComponent.get(
        `${support.sourcePlacementId}\0${sourceComponentId}`,
      )!;
      const mountRow = zone.rect.y - 1;
      return !northSupportCellKeys(visibleMask, zone.rect).some((key) =>
        key.endsWith(`,${mountRow}`),
      );
    });
    if (remoteSupport !== undefined) {
      add(
        "furnishing.support-not-adjacent",
        `${path}.supports`,
        `north support ${JSON.stringify(remoteSupport.id)} does not touch its selected visible structural component`,
      );
      continue;
    }
    const expectedSupports = zone.supports.map((support) => {
      const sourceComponentId = support.sourceComponentId ?? "wall";
      const visibleMask = expectedRenderAuthorityByPlacementComponent.get(
        `${support.sourcePlacementId}\0${sourceComponentId}`,
      )!;
      const mountRow = zone.rect.y - 1;
      const cells = northSupportCellKeys(visibleMask, zone.rect);
      return {
        id: support.id,
        sourcePlacementId: support.sourcePlacementId,
        ...(sourceComponentId === "shell-partitions"
          ? { sourceComponentId: "shell-partitions" as const }
          : {}),
        side: "north" as const,
        wallMask: maskFromCellKeys(ir.frame, cells),
        mountRow,
      };
    });
    const supportCells = new Set(
      expectedSupports.flatMap((support) => [...maskCellKeys(support.wallMask)]),
    );
    try {
      const plan = planFurnishings(
        {
          function: zone.function,
          density: zone.density,
          seed: zone.seed,
          overrides: {
            ...(zone.overrides.mode === undefined ? {} : { mode: zone.overrides.mode }),
            include: zone.overrides.include,
            exclude: zone.overrides.exclude,
            place: zone.overrides.place.map((placement) => ({
              ...(placement.id === undefined ? {} : { id: placement.id }),
              key: placement.propKey,
              x: placement.x,
              yBase: placement.yBase,
              ...(placement.hostPlacementId === undefined
                ? {}
                : { hostPlacementId: placement.hostPlacementId }),
            })),
          },
        },
        {
          interior: {
            x: zone.rect.x,
            y: zone.rect.y,
            w: zone.rect.width,
            h: zone.rect.height,
          },
          navigationDomain: {
            x: defaultNavigationDomain.x,
            y: defaultNavigationDomain.y,
            w: defaultNavigationDomain.width,
            h: defaultNavigationDomain.height,
          },
          wallCells: supportCells,
          northWallRow: zone.rect.y - 1,
          doors: doorPassages,
          starts,
          portApproaches,
          blockedCells: accumulatedCollision,
          reservedCells,
          blockedVisualCells: accumulatedVisual,
          ...(zone.wallProjectionMode === undefined
            ? {}
            : { wallProjectionMode: zone.wallProjectionMode }),
        },
      );
      const placementIds = plan.placements.map((placement, index) =>
        placement.id === undefined
          ? `${zone.id}/placement/p${index.toString().padStart(4, "0")}`
          : `${zone.id}/placement/authored/${placement.id}`,
      );
      const placementIdByAuthoredId = new Map(
        plan.placements.flatMap((placement, index) =>
          placement.id === undefined ? [] : [[placement.id, placementIds[index]!] as const],
        ),
      );
      const expectedPlacements = plan.placements.map((placement, index) => {
        const single: FurnishPlan = {
          placements: [placement],
          skipped: [],
          collisionCells: deriveFurnishPlanCollisionCells({ placements: [placement] }),
          visualCells: deriveFurnishPlanVisualCells({ placements: [placement] }),
        };
        return {
          id: placementIds[index]!,
          propKey: placement.key,
          x: placement.x,
          yBase: placement.yBase,
          anchor: placement.anchor,
          hostPlacementId:
            typeof placement.hostPlacementId === "string"
              ? placementIdByAuthoredId.get(placement.hostPlacementId)!
              : placement.hostIndex === undefined
                ? null
                : placementIds[placement.hostIndex]!,
          collisionMask: maskFromCellKeys(ir.frame, single.collisionCells),
          visualMask: maskFromCellKeys(ir.frame, single.visualCells),
        };
      });
      const expectedZone = {
        id: zone.id,
        planningOrder: zone.planningOrder,
        rect: { ...zone.rect },
        navigationDomain: { ...defaultNavigationDomain },
        function: zone.function,
        density: zone.density,
        seed: zone.seed,
        ...(zone.wallProjectionMode === undefined
          ? {}
          : { wallProjectionMode: zone.wallProjectionMode }),
        overrides: structuredClone(zone.overrides),
        supports: expectedSupports,
        placements: expectedPlacements,
        skipped: structuredClone(plan.skipped),
        collisionMask: maskFromCellKeys(ir.frame, plan.collisionCells),
        visualMask: maskFromCellKeys(ir.frame, plan.visualCells),
      };
      expectedFurnishingCollisionMasks.push(expectedZone.collisionMask);
      expectedFurnishingVisualMasks.push(expectedZone.visualMask);
      if (!isDeepStrictEqual(zone, expectedZone)) {
        add(
          "furnishing.planner-provenance-mismatch",
          path,
          "must exactly equal deterministic multi-zone furnishing replay",
        );
      }
      for (const key of plan.collisionCells) accumulatedCollision.add(key);
      for (const key of plan.visualCells) accumulatedVisual.add(key);
    } catch (error) {
      add(
        "furnishing.planning-failed",
        path,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  const expectedFurnishingCollision = maskUnionOrEmpty(ir.frame, expectedFurnishingCollisionMasks);
  const expectedFurnishingVisual = maskUnionOrEmpty(ir.frame, expectedFurnishingVisualMasks);
  const expectedSpatial = {
    occupancy: cellMaskUnion(
      expectedStructuralOccupancy,
      expectedSitePropCollision,
      expectedFurnishingCollision,
    ),
    collision: cellMaskUnion(
      expectedBoundary.collisionMask,
      expectedStructuralCollision,
      expectedSitePropCollision,
      expectedFurnishingCollision,
      expectedEnvironmentalCollision,
    ),
    clearance:
      expectedBoundary.kind === "materialized-sealed-perimeter-with-gates-v1"
        ? cellMaskUnion(
            expectedBoundary.approachClearanceMask,
            expectedStructuralClearance,
            spineUnion,
          )
        : cellMaskUnion(expectedStructuralClearance, spineUnion),
    visualOccupancy:
      expectedBoundary.kind === "materialized-sealed-perimeter-with-gates-v1"
        ? cellMaskUnion(
            expectedBoundary.visualMask,
            expectedSitePropVisual,
            expectedFurnishingVisual,
          )
        : cellMaskUnion(expectedSitePropVisual, expectedFurnishingVisual),
  };
  for (const name of ["occupancy", "collision", "clearance", "visualOccupancy"] as const) {
    if (cellMaskEquals(expectedSpatial[name], ir.spatial[name])) continue;
    const code =
      name === "visualOccupancy"
        ? "spatial.visual-occupancy-authority-mismatch"
        : `spatial.${name}-authority-mismatch`;
    add(
      code,
      `$.spatial.${name}`,
      `${name} must exactly equal independently replayed room-boundary, structural, furnishing, site-prop, environmental, and circulation authority`,
    );
  }

  const routeById = new Map(ir.routes.map((route) => [route.id, route]));
  const expectedRouteMaskById = new Map<string, CellMaskV1>();
  let routePlannerStateBudgets: ReadonlyMap<string, number> = new Map();
  try {
    routePlannerStateBudgets = preflightRoutePlannerStateBudgetsV1(ir.frame, ir.routes);
  } catch (error) {
    add(
      "route.planner-budget-exceeded",
      "$.routes",
      error instanceof Error ? error.message : String(error),
    );
  }
  const routeBlockingMask = cellMaskUnion(
    expectedSpatial.occupancy,
    expectedSpatial.collision,
    expectedElevationRenderMask,
  );
  for (const [routeIndex, route] of ir.routes.entries()) {
    const path = `$.routes[${routeIndex}]`;
    const source = endpointById.get(route.fromEndpointId);
    const target = endpointById.get(route.toEndpointId);
    const start =
      source?.arrival?.kind === "default-start" ? startById.get(source.arrival.startId) : undefined;
    if (!start || !target?.trigger) {
      add(
        "route.terminal-provenance-mismatch",
        path,
        "route terminals must resolve to the materialized default start and exit trigger",
      );
      continue;
    }
    for (const [bodyIndex, plan] of expectedHydrologyPlans.entries()) {
      if (plan !== null && !intersectionIsEmpty(route.routeMask, plan.waterMask)) {
        add(
          "route.hydrology-overlap",
          `${path}.routeMask`,
          `must not cross impassable water at $.hydrology[${bodyIndex}]`,
        );
      }
    }
    for (const [cliffIndex, plan] of expectedElevationPlans.entries()) {
      if (plan !== null && !intersectionIsEmpty(route.routeMask, plan.renderMask)) {
        add(
          "route.elevation-overlap",
          `${path}.routeMask`,
          `must not cross impassable cliff rendering at $.elevation[${cliffIndex}]`,
        );
      }
    }
    const stateBudget = routePlannerStateBudgets.get(route.id);
    if (stateBudget === undefined) continue;
    try {
      const plan = planOrthogonalCorridorV1({
        frame: ir.frame,
        startTerminalMask: start.mask,
        targetTerminalMask: target.trigger.triggerMask,
        collisionMask: routeBlockingMask,
        widthTiles: route.widthTiles,
        stateBudget,
      });
      expectedRouteMaskById.set(route.id, plan.routeMask);
      if (!cellMaskEquals(route.routeMask, plan.routeMask)) {
        add(
          "route.planner-provenance-mismatch",
          `${path}.routeMask`,
          "must exactly equal deterministic re-planning from its functional terminals",
        );
      }
      const expectedSurfacePatch = {
        id: materializedGroundRouteSurfaceIdV1(route.id),
        band: "ground" as const,
        materialFamilyId: route.materialFamilyId,
        geometry: {
          kind: "corner-vertex-mask" as const,
          vertices: cornerVertexMaskFromCellMaskV1(plan.routeMask),
        },
        priority: route.priority,
      };
      if (!isDeepStrictEqual(route.surfacePatch, expectedSurfacePatch)) {
        add(
          "route.surface-provenance-mismatch",
          `${path}.surfacePatch`,
          "must exactly derive from the deterministic route mask and authored material intent",
        );
      }
    } catch (error) {
      add("route.planning-failed", path, error instanceof Error ? error.message : String(error));
    }
  }

  for (let routeIndex = 0; routeIndex < ir.routes.length; routeIndex += 1) {
    const route = ir.routes[routeIndex]!;
    for (let priorIndex = 0; priorIndex < routeIndex; priorIndex += 1) {
      const prior = ir.routes[priorIndex]!;
      const routeMask = expectedRouteMaskById.get(route.id) ?? route.routeMask;
      const priorMask = expectedRouteMaskById.get(prior.id) ?? prior.routeMask;
      if (
        route.materialFamilyId !== prior.materialFamilyId &&
        !intersectionIsEmpty(routeMask, priorMask)
      ) {
        add(
          "route.material-overlap",
          `$.routes[${routeIndex}].routeMask`,
          `may share cells with $.routes[${priorIndex}] only when both routes use the same material family`,
        );
      }
    }
  }

  const expectedFoundationPlanById = new Map<
    string,
    ReturnType<typeof planStructureFoundationV1>
  >();
  const expectedFoundationThresholdById = new Map<string, CellMaskV1>();
  for (const [foundationIndex, foundation] of ir.foundations.entries()) {
    const path = `$.foundations[${foundationIndex}]`;
    const placement = placementById.get(foundation.sourcePlacementId);
    const route = routeById.get(foundation.sourceRouteId);
    const target = route === undefined ? undefined : endpointById.get(route.toEndpointId);
    const materializedTargetPort =
      target?.sourcePortInstanceId === null || target === undefined
        ? undefined
        : portById.get(target.sourcePortInstanceId);
    const expectedPlacementOccupancy =
      placement === undefined ? undefined : expectedPlacementOccupancyById.get(placement.id);
    const expectedRouteMask = route === undefined ? undefined : expectedRouteMaskById.get(route.id);
    const expectedTargetPort =
      target?.sourcePortInstanceId === null || target === undefined
        ? undefined
        : expectedPortById.get(target.sourcePortInstanceId);
    if (
      placement === undefined ||
      route === undefined ||
      !target?.trigger ||
      materializedTargetPort?.placementId !== placement.id ||
      expectedPlacementOccupancy === undefined ||
      expectedRouteMask === undefined ||
      expectedTargetPort?.placementId !== placement.id
    ) {
      add(
        "foundation.authority-provenance-mismatch",
        path,
        "foundation authority must resolve to the placement-port threshold targeted by its source route",
      );
      continue;
    }
    try {
      const plan = planStructureFoundationV1({
        frame: ir.frame,
        structuralOccupancyMask: expectedPlacementOccupancy,
        routeMask: expectedRouteMask,
        targetThresholdMask: expectedTargetPort.thresholdMask,
      });
      expectedFoundationPlanById.set(foundation.id, plan);
      expectedFoundationThresholdById.set(foundation.id, expectedTargetPort.thresholdMask);
      for (const [bodyIndex, hydrologyPlan] of expectedHydrologyPlans.entries()) {
        if (
          hydrologyPlan !== null &&
          (!intersectionIsEmpty(plan.foundationMask, hydrologyPlan.waterMask) ||
            !intersectionIsEmpty(plan.routeConnectionMask, hydrologyPlan.waterMask))
        ) {
          add(
            "foundation.hydrology-overlap",
            path,
            `foundation and route connection must not cross impassable water at $.hydrology[${bodyIndex}]`,
          );
        }
      }
      for (const [cliffIndex, elevationPlan] of expectedElevationPlans.entries()) {
        if (
          elevationPlan !== null &&
          (!intersectionIsEmpty(plan.foundationMask, elevationPlan.renderMask) ||
            !intersectionIsEmpty(plan.routeConnectionMask, elevationPlan.renderMask))
        ) {
          add(
            "foundation.elevation-overlap",
            path,
            `foundation and route connection must not cross impassable cliff rendering at $.elevation[${cliffIndex}]`,
          );
        }
      }
      if (
        !cellMaskEquals(foundation.foundationMask, plan.foundationMask) ||
        !cellMaskEquals(foundation.routeConnectionMask, plan.routeConnectionMask)
      ) {
        add(
          "foundation.planner-provenance-mismatch",
          path,
          "foundation and route-connection masks must exactly equal deterministic re-planning from placement bounds and the route target threshold",
        );
      }
      const expectedSurfacePatch = {
        id: materializedFoundationSurfaceIdV1(foundation.id),
        band: "ground" as const,
        materialFamilyId: foundation.materialFamilyId,
        geometry: {
          kind: "corner-vertex-mask" as const,
          vertices: cornerVertexMaskFromCellMaskV1(plan.foundationMask),
        },
        priority: foundation.priority,
      };
      if (!isDeepStrictEqual(foundation.surfacePatch, expectedSurfacePatch)) {
        add(
          "foundation.surface-provenance-mismatch",
          `${path}.surfacePatch`,
          "must exactly derive from the deterministic foundation mask and authored material intent",
        );
      }
    } catch (error) {
      add(
        "foundation.planning-failed",
        path,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  for (let foundationIndex = 0; foundationIndex < ir.foundations.length; foundationIndex += 1) {
    const foundation = ir.foundations[foundationIndex]!;
    const path = `$.foundations[${foundationIndex}]`;
    const plan = expectedFoundationPlanById.get(foundation.id);
    const targetThreshold = expectedFoundationThresholdById.get(foundation.id);
    const sourceRouteMask = expectedRouteMaskById.get(foundation.sourceRouteId);
    if (plan === undefined || targetThreshold === undefined || sourceRouteMask === undefined) {
      continue;
    }
    if (
      !cellMaskEquals(
        cellMaskIntersection(sourceRouteMask, plan.foundationMask),
        targetThreshold,
      ) ||
      !cellMaskEquals(
        cellMaskIntersection(
          routeById.get(foundation.sourceRouteId)!.routeMask,
          foundation.foundationMask,
        ),
        targetThreshold,
      )
    ) {
      add(
        "foundation.source-route-intersection-mismatch",
        path,
        "source route must intersect its independently replayed foundation at exactly the target threshold",
      );
    }
    for (const [routeIndex, route] of ir.routes.entries()) {
      if (route.id === foundation.sourceRouteId) continue;
      const routeMask = expectedRouteMaskById.get(route.id);
      if (
        (routeMask !== undefined && !intersectionIsEmpty(routeMask, plan.foundationMask)) ||
        !intersectionIsEmpty(route.routeMask, foundation.foundationMask)
      ) {
        add(
          "foundation.unrelated-route-overlap",
          `${path}.foundationMask`,
          `must not intersect unrelated route at $.routes[${routeIndex}]`,
        );
      }
    }
    for (const [placementIndex, placement] of ir.placedStructures.entries()) {
      if (placement.id === foundation.sourcePlacementId) continue;
      const occupancy = expectedPlacementOccupancyById.get(placement.id);
      const clearance = expectedPlacementClearanceById.get(placement.id);
      if (
        (occupancy !== undefined &&
          (!intersectionIsEmpty(plan.foundationMask, occupancy) ||
            !intersectionIsEmpty(plan.routeConnectionMask, occupancy) ||
            !intersectionIsEmpty(foundation.foundationMask, occupancy) ||
            !intersectionIsEmpty(foundation.routeConnectionMask, occupancy))) ||
        (clearance !== undefined &&
          (!intersectionIsEmpty(plan.foundationMask, clearance) ||
            !intersectionIsEmpty(plan.routeConnectionMask, clearance) ||
            !intersectionIsEmpty(foundation.foundationMask, clearance) ||
            !intersectionIsEmpty(foundation.routeConnectionMask, clearance)))
      ) {
        add(
          "foundation.unrelated-structure-overlap",
          `${path}.foundationMask`,
          `must remain disjoint from unrelated structure authority at $.placedStructures[${placementIndex}]`,
        );
      }
    }
    for (let priorIndex = 0; priorIndex < foundationIndex; priorIndex += 1) {
      const prior = ir.foundations[priorIndex]!;
      const priorPlan = expectedFoundationPlanById.get(prior.id);
      if (
        (priorPlan !== undefined &&
          !intersectionIsEmpty(plan.foundationMask, priorPlan.foundationMask)) ||
        !intersectionIsEmpty(foundation.foundationMask, prior.foundationMask)
      ) {
        add(
          "foundation.mask-overlap",
          `${path}.foundationMask`,
          `must remain disjoint from $.foundations[${priorIndex}].foundationMask`,
        );
      }
    }
  }

  const width = ir.frame.width;
  const height = ir.frame.height;
  const cellCount = width * height;
  if (cellCount > MAX_FIRST_SLICE_CONNECTIVITY_CELLS) {
    add(
      "navigation.frame-too-large",
      "$.frame",
      `first-slice connectivity is limited to ${MAX_FIRST_SLICE_CONNECTIVITY_CELLS} cells`,
    );
    return sortIssues(issues);
  }
  const blocked = new Uint8Array(cellCount);
  const blockedCells: number[] = [];
  pushMaskCells(ir.spatial.collision, blockedCells, width);
  // A sealed v2 plateau has physically walkable top-interior cells, but no
  // route from the room's ground plane until a future explicit ramp exists.
  // Exclude that intentional elevated component from first-slice ground-plane
  // connectivity without adding those cells to MapIR collision authority.
  for (const plan of expectedElevationPlans) {
    if (plan?.faceProjection?.kind !== "south-hanging-cliff-v2") continue;
    pushMaskCells(cellMaskDifference(plan.cliffMask, plan.collisionMask), blockedCells, width);
  }
  for (const index of blockedCells) blocked[index] = 1;

  const startCells: Array<{ path: string; index: number }> = [];
  const portReserved = maskUnionOrEmpty(
    ir.frame,
    ir.ports.flatMap((port) => [port.passageMask, port.approachMask]),
  );
  for (const [startIndex, start] of ir.starts.entries()) {
    const indices: number[] = [];
    pushMaskCells(start.mask, indices, width);
    for (const index of indices) {
      const path = `$.starts[${startIndex}].mask`;
      startCells.push({ path, index });
      if (blocked[index] !== 0) {
        add("navigation.blocked-start", path, "start cells must be walkable");
      }
    }
    if (!intersectionIsEmpty(start.mask, portReserved)) {
      add(
        "navigation.start-in-port-clearance",
        `$.starts[${startIndex}].mask`,
        "start cells must not overlap any port passage or approach reservation",
      );
    }
  }

  const firstWalkableStart = startCells.find(({ index }) => blocked[index] === 0);
  if (firstWalkableStart) {
    const visited = new Uint8Array(cellCount);
    const queue = new Int32Array(cellCount);
    let head = 0;
    let tail = 0;
    queue[tail++] = firstWalkableStart.index;
    visited[firstWalkableStart.index] = 1;
    while (head < tail) {
      const index = queue[head++]!;
      const x = index % width;
      const y = Math.floor(index / width);
      const visit = (neighbor: number) => {
        if (blocked[neighbor] === 0 && visited[neighbor] === 0) {
          visited[neighbor] = 1;
          queue[tail++] = neighbor;
        }
      };
      if (x > 0) visit(index - 1);
      if (x + 1 < width) visit(index + 1);
      if (y > 0) visit(index - width);
      if (y + 1 < height) visit(index + width);
    }

    const walkableCount = cellCount - blockedCells.length;
    if (tail !== walkableCount) {
      add(
        "navigation.walkable-island",
        "$.spatial.collision",
        `${walkableCount - tail} walkable cells are isolated from the default component`,
      );
    }
    for (const start of startCells) {
      if (blocked[start.index] === 0 && visited[start.index] === 0) {
        add(
          "navigation.disconnected-start",
          start.path,
          "every authored start cell must share the room's walkable component",
        );
      }
    }
    for (const [endpointIndex, endpoint] of ir.endpoints.entries()) {
      if (!endpoint.trigger) continue;
      const targetCells: number[] = [];
      pushMaskCells(endpoint.trigger.triggerMask, targetCells, width);
      if (targetCells.some((index) => blocked[index] !== 0 || visited[index] === 0)) {
        add(
          "navigation.unreachable-endpoint",
          `$.endpoints[${endpointIndex}].trigger.triggerMask`,
          "every trigger cell must be walkable and reachable from every start",
        );
      }
    }
  }

  return sortIssues(issues);
}

export function firstSliceMapIRSemanticIssues(input: unknown): MapIRSemanticIssueV1[] {
  return semanticIssuesForParsedMapIR(parseMapIRV1(input));
}

export function assertFirstSliceMapIRSemantics(input: unknown): MapIRV1 {
  const ir = parseMapIRV1(input);
  const issues = semanticIssuesForParsedMapIR(ir);
  if (issues.length > 0) throw new MapIRSemanticValidationError(issues);
  return ir;
}
