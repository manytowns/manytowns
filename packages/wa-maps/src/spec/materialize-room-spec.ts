import {
  cellMaskCellCount,
  cellMaskEquals,
  cellMaskFromPoints,
  cellMaskIntersection,
  cellMaskUnion,
  emptyCellMask,
  projectCellMaskToRoomFrame,
  type CellMaskV1,
} from "./cell-mask.ts";
import {
  approachArrivalMaskV1,
  deriveRelativeExitUrlV1,
  materializedCliffMassSurfaceIdV1,
  materializedFoundationSurfaceIdV1,
  materializedGroundRouteSurfaceIdV1,
  materializedWaterBodySurfaceIdV1,
  materializedPlacementIdV1,
  materializedPortIdV1,
  parseMapIRV1,
  renderContributionIdV1,
  type MapIRMaterializedEndpointArrivalV1,
  type MapIRMaterializedRoomEndpointV1,
  type MapIRNamedMaterializedEndpointArrivalV1,
  type MapIRRenderContributionV1,
  type MapIRFurnishingZoneV1,
  type MapIRAnchoredSitePropClusterV1,
  type MapIRV1,
  type MaterializedRenderDepthV1,
  type MaterializedStructuralPortInstanceV1,
} from "./map-ir.ts";
import { planImpassableCliffMassV1 } from "./elevation-planner.ts";
import { planStructureFoundationV1 } from "./foundation-planner.ts";
import { planImpassableWaterBodyV1 } from "./hydrology-planner.ts";
import { materializeRectShell, type MaterializedRectShellV1 } from "./rect-shell.ts";
import { materializeRoomBoundaryV1 } from "./room-boundary.ts";
import {
  cornerVertexMaskFromCellMaskV1,
  planOrthogonalCorridorV1,
  preflightRoutePlannerStateBudgetsV1,
} from "./route-planner.ts";
import {
  parseRoomSpecV1,
  type PlacementPortGeometrySourceV1,
  type RoomSpecV1,
} from "./room-spec.ts";
import type {
  FixedStructuralPlacementRequestV1,
  MaterializedGroundRouteV1,
  MaterializedImpassableCliffMassV1,
  MaterializedImpassableWaterBodyV1,
  MaterializedStructureFoundationV1,
  PlacedStructuralPrefabV1,
  RectRoomShellStructuralPrefabV1,
  ResolvedPrefabBindingV1,
  StructuralPrefabMasksV1,
  StructuralPrefabV1,
  StructuralVisualComponentV1,
} from "./schema-types.ts";
import { compareUtf8 } from "./validate-inputs.ts";
import { assertFirstSliceMapIRSemantics } from "./validate-map-ir.ts";
import {
  deriveSouthAdjacentSiblingSolidWallMaskV1,
  materializeSouthFacingWallProjectionV1,
} from "./wall-face-projection.ts";
import {
  deriveSitePropAuthorityEdgeMaskV1,
  materializeAnchoredSitePropClusterV1,
  type AnchoredSitePropClusterAnchorV1,
} from "./site-prop-placement.ts";
import {
  deriveFurnishPlanCollisionCells,
  deriveFurnishPlanVisualCells,
  planFurnishings,
  type FurnishPlan,
} from "../furnish/planner.ts";
import { cellKey } from "../interiors/lpc-wall-plan.ts";

export interface StructuralPrefabCatalogV1 {
  get(id: string): StructuralPrefabV1 | undefined;
}

interface MaterializedPlacementContext {
  request: FixedStructuralPlacementRequestV1;
  placement: PlacedStructuralPrefabV1;
  prefab: StructuralPrefabV1;
  rectShell: MaterializedRectShellV1 | null;
  resolvedBindings: ResolvedPrefabBindingV1[];
  componentMasks: ReadonlyMap<string, CellMaskV1>;
  wallVisualMask: CellMaskV1;
  ports: MaterializedStructuralPortInstanceV1[];
}

function masksIntersect(left: CellMaskV1, right: CellMaskV1): boolean {
  return cellMaskCellCount(cellMaskIntersection(left, right)) !== 0;
}

function bindingBySlot(
  bindings: readonly ResolvedPrefabBindingV1[],
): ReadonlyMap<string, ResolvedPrefabBindingV1> {
  return new Map(bindings.map((binding) => [binding.slotId, binding]));
}

function resolveComponentMaterialFamilyId(
  component: StructuralVisualComponentV1,
  bindings: ReadonlyMap<string, ResolvedPrefabBindingV1>,
): string {
  if (component.resource.resourceKind !== "material-family") {
    throw new TypeError(
      `RoomSpecV1 first-slice component ${JSON.stringify(component.id)} must use a material family`,
    );
  }
  if (component.resource.kind === "catalog-resource") {
    return component.resource.resourceId;
  }
  const binding = bindings.get(component.resource.slotId);
  if (!binding || binding.value.kind !== "resource-id") {
    throw new TypeError(
      `RoomSpecV1 component ${JSON.stringify(component.id)} has no resolved material binding`,
    );
  }
  return binding.value.value;
}

function materializedDepth(
  component: StructuralVisualComponentV1,
  placement: PlacedStructuralPrefabV1,
): MaterializedRenderDepthV1 {
  switch (component.depthAnchor.kind) {
    case "static":
      return { kind: "static" };
    case "placement-row":
      return {
        kind: "room-row",
        row: placement.origin.y + component.depthAnchor.rowOffset,
      };
    case "each-cell-row":
      return { kind: "each-cell-row" };
  }
}

function projectMasks(
  masks: StructuralPrefabMasksV1,
  roomFrame: RoomSpecV1["frame"],
  origin: FixedStructuralPlacementRequestV1["origin"],
): StructuralPrefabMasksV1 {
  return {
    occupancy: projectCellMaskToRoomFrame(masks.occupancy, roomFrame, origin),
    collision: projectCellMaskToRoomFrame(masks.collision, roomFrame, origin),
    clearance: projectCellMaskToRoomFrame(masks.clearance, roomFrame, origin),
    collisionOnly: projectCellMaskToRoomFrame(masks.collisionOnly, roomFrame, origin),
    ...(masks.collisionOnlyReason === undefined
      ? {}
      : { collisionOnlyReason: masks.collisionOnlyReason }),
  };
}

function materializePlacement(
  spec: RoomSpecV1,
  request: FixedStructuralPlacementRequestV1,
  prefabs: StructuralPrefabCatalogV1,
): MaterializedPlacementContext {
  const prefab = prefabs.get(request.prefabId);
  if (!prefab) {
    throw new TypeError(
      `RoomSpecV1 placement ${JSON.stringify(request.id)} references unknown prefab ${JSON.stringify(request.prefabId)}`,
    );
  }
  if (request.transform !== "identity" || prefab.origin.x !== 0 || prefab.origin.y !== 0) {
    throw new TypeError(
      `RoomSpecV1 first-slice placement ${JSON.stringify(request.id)} requires identity transform and origin-zero prefab`,
    );
  }

  const instanceKey = request.instanceKeys[0]!;
  const placementId = materializedPlacementIdV1(request.id, instanceKey);
  const shell =
    prefab.kind === "rect-room-shell-v1" ? materializeRectShell(prefab, request.bindings) : null;
  if (prefab.kind === "static" && request.bindings.length !== 0) {
    throw new TypeError(
      `RoomSpecV1 static placement ${JSON.stringify(request.id)} must not declare bindings`,
    );
  }
  const width = shell?.width ?? (prefab.kind === "static" ? prefab.size.width : 0);
  const height = shell?.height ?? (prefab.kind === "static" ? prefab.size.height : 0);
  const localMasks = shell?.masks ?? (prefab.kind === "static" ? prefab.masks : null);
  const localPorts = shell?.ports ?? (prefab.kind === "static" ? prefab.ports : []);
  const resolvedBindings = shell?.resolvedBindings ?? [];
  if (localMasks === null) {
    throw new TypeError(
      `RoomSpecV1 placement ${JSON.stringify(request.id)} has no materialized mask authority`,
    );
  }
  const bounds = {
    x: request.origin.x,
    y: request.origin.y,
    width,
    height,
  };
  if (
    bounds.x < spec.frame.x ||
    bounds.y < spec.frame.y ||
    bounds.x + bounds.width > spec.frame.x + spec.frame.width ||
    bounds.y + bounds.height > spec.frame.y + spec.frame.height
  ) {
    throw new RangeError(
      `RoomSpecV1 placement ${JSON.stringify(request.id)} extends outside the room frame`,
    );
  }

  const masks = projectMasks(localMasks, spec.frame, request.origin);
  const ports = localPorts
    .map<MaterializedStructuralPortInstanceV1>((port) => ({
      ...port,
      id: materializedPortIdV1(placementId, port.id),
      placementId,
      localPortId: port.id,
      thresholdMask: projectCellMaskToRoomFrame(port.thresholdMask, spec.frame, request.origin),
      passageMask: projectCellMaskToRoomFrame(port.passageMask, spec.frame, request.origin),
      approachMask: projectCellMaskToRoomFrame(port.approachMask, spec.frame, request.origin),
    }))
    .sort((left, right) => compareUtf8(left.id, right.id));
  const activeComponents = prefab.visualComponents.filter(
    (component) =>
      component.geometry.kind !== "shell-partitions" ||
      (shell !== null && shell.partitionWallVisualMask.spans.length > 0),
  );
  const componentIds = activeComponents.map((component) => component.id).sort(compareUtf8);
  const placement: PlacedStructuralPrefabV1 = {
    id: placementId,
    requestId: request.id,
    instanceKey,
    prefabId: prefab.id,
    resolvedBindings: structuredClone(resolvedBindings),
    selectedVariant: null,
    origin: { ...request.origin },
    transform: request.transform,
    bounds,
    masks,
    componentIds,
    portInstanceIds: ports.map((port) => port.id),
    interactionAnchorInstanceIds: [],
  };
  const componentMasks = new Map<string, CellMaskV1>();
  for (const component of activeComponents) {
    if (component.geometry.kind === "local-mask") {
      componentMasks.set(
        component.id,
        projectCellMaskToRoomFrame(component.geometry.mask, spec.frame, request.origin),
      );
    } else if (component.geometry.kind === "shell-floor" && shell !== null) {
      componentMasks.set(
        component.id,
        projectCellMaskToRoomFrame(shell.floorVisualMask, spec.frame, request.origin),
      );
    } else if (component.geometry.kind === "shell-wall-ring" && shell !== null) {
      componentMasks.set(
        component.id,
        projectCellMaskToRoomFrame(shell.wallVisualMask, spec.frame, request.origin),
      );
    } else if (component.geometry.kind === "shell-partitions" && shell !== null) {
      componentMasks.set(
        component.id,
        projectCellMaskToRoomFrame(shell.partitionWallVisualMask, spec.frame, request.origin),
      );
    }
  }
  const wallVisualMask = componentMasks.get("wall");
  if (wallVisualMask === undefined) {
    throw new TypeError(
      `RoomSpecV1 placement ${JSON.stringify(request.id)} must expose a materialized wall component`,
    );
  }

  return {
    request,
    placement,
    prefab,
    rectShell: shell,
    resolvedBindings,
    componentMasks,
    wallVisualMask,
    ports,
  };
}

function geometryMask(
  component: StructuralVisualComponentV1,
  context: MaterializedPlacementContext,
): CellMaskV1 {
  switch (component.geometry.kind) {
    case "local-mask": {
      const mask = context.componentMasks.get(component.id);
      if (mask === undefined) {
        throw new TypeError(
          `RoomSpecV1 component ${JSON.stringify(component.id)} has no materialized local mask`,
        );
      }
      return mask;
    }
    case "shell-floor":
    case "shell-wall-ring":
    case "shell-partitions": {
      const mask = context.componentMasks.get(component.id);
      if (mask === undefined) {
        throw new TypeError(
          `RoomSpecV1 shell component ${JSON.stringify(component.id)} has no materialized mask`,
        );
      }
      return mask;
    }
    default:
      throw new TypeError(
        `RoomSpecV1 first-slice component ${JSON.stringify(component.id)} has unsupported geometry ${JSON.stringify(component.geometry.kind)}`,
      );
  }
}

function materializeRenderContributions(
  spec: RoomSpecV1,
  contexts: readonly MaterializedPlacementContext[],
): MapIRRenderContributionV1[] {
  const contributions = contexts.flatMap((context) => {
    const bindings = bindingBySlot(context.resolvedBindings);
    return context.prefab.visualComponents
      .filter((component) => context.componentMasks.has(component.id))
      .map<MapIRRenderContributionV1>((component) => {
        const projectionIntent = spec.wallFaceProjections.find(
          (candidate) =>
            candidate.sourcePlacement.placementRequestId === context.request.id &&
            candidate.sourcePlacement.instanceKey === context.placement.instanceKey &&
            candidate.sourceComponentId === component.id,
        );
        const geometry = geometryMask(component, context);
        const siblingSolidMask = (() => {
          if (component.geometry.kind === "shell-partitions") {
            return context.componentMasks.get("wall");
          }
          if (component.geometry.kind !== "shell-wall-ring") return undefined;
          const partitionMask = context.componentMasks.get("shell-partitions");
          return partitionMask === undefined
            ? undefined
            : deriveSouthAdjacentSiblingSolidWallMaskV1({
                ownerWallMask: geometry,
                siblingWallMask: partitionMask,
              });
        })();
        const projected =
          component.geometry.kind === "shell-wall-ring" ||
          component.geometry.kind === "shell-partitions"
            ? materializeSouthFacingWallProjectionV1({
                frame: spec.frame,
                bounds: context.placement.bounds,
                wallVisualMask: geometry,
                ...(siblingSolidMask === undefined ? {} : { solidWallMask: siblingSolidMask }),
                projection:
                  projectionIntent === undefined
                    ? null
                    : {
                        kind: projectionIntent.kind,
                        placement: projectionIntent.placement,
                        rowCount: projectionIntent.rowCount,
                      },
              })
            : { primaryMask: geometry, projectedFace: null };
        return {
          id: renderContributionIdV1(context.placement.id, component.id),
          sourcePlacementId: context.placement.id,
          sourceComponentId: component.id,
          materialFamilyId: resolveComponentMaterialFamilyId(component, bindings),
          band: component.band,
          depth: materializedDepth(component, context.placement),
          order: component.componentOrder,
          mask: projected.primaryMask,
          projectedFace: projected.projectedFace,
        };
      });
  });
  return contributions.sort(
    (left, right) => left.order - right.order || compareUtf8(left.id, right.id),
  );
}

function sourcePortInstanceId(
  source: PlacementPortGeometrySourceV1,
  contextsByRequestInstance: ReadonlyMap<string, MaterializedPlacementContext>,
): string {
  const key = `${source.placement.placementRequestId}\0${source.placement.instanceKey}`;
  const context = contextsByRequestInstance.get(key);
  const port = context?.ports.find((candidate) => candidate.localPortId === source.localPortId);
  if (!port) {
    throw new TypeError(
      `RoomSpecV1 endpoint references unknown materialized port ${JSON.stringify(source.localPortId)}`,
    );
  }
  return port.id;
}

function materializeEndpointArrival(
  endpoint: RoomSpecV1["endpoints"][number],
  port: MaterializedStructuralPortInstanceV1 | null,
): MapIRMaterializedEndpointArrivalV1 | null {
  const arrival = endpoint.arrival;
  if (arrival === null) return null;
  if (arrival.kind === "default-start") {
    return { kind: "default-start", startId: arrival.startId };
  }
  if (port === null) {
    throw new TypeError(
      `RoomSpecV1 endpoint ${JSON.stringify(endpoint.id)} has no port for its named arrival`,
    );
  }
  return {
    kind: "named-wam-start",
    arrivalTargetName: arrival.arrivalTargetName,
    emissionOrder: arrival.emissionOrder,
    arrivalMask:
      arrival.sources.arrival.part === "approach"
        ? approachArrivalMaskV1(port)
        : port.thresholdMask,
    approachMask: port.approachMask,
    ...(arrival.sources.arrival.part === "approach" ? { sourcePart: "approach" as const } : {}),
    emissionTargets: structuredClone(arrival.emissionTargets),
    wamProperties: structuredClone(arrival.wamProperties),
  };
}

function aggregateMasks(
  frame: RoomSpecV1["frame"],
  contexts: readonly MaterializedPlacementContext[],
  field: "occupancy" | "collision" | "clearance",
): CellMaskV1 {
  const masks = contexts.map((context) => context.placement.masks[field]);
  return masks.length === 0 ? emptyCellMask(frame) : cellMaskUnion(masks[0]!, ...masks.slice(1));
}

function cellsFromMask(mask: CellMaskV1): Set<string> {
  const cells = new Set<string>();
  for (const span of mask.spans) {
    const y = mask.frame.y + span.rowOffset;
    for (let x = mask.frame.x + span.startOffset; x < mask.frame.x + span.endOffset; x += 1) {
      cells.add(cellKey(x, y));
    }
  }
  return cells;
}

function pointsFromMask(mask: CellMaskV1): Array<{ x: number; y: number }> {
  return [...cellsFromMask(mask)].map((key) => {
    const comma = key.indexOf(",");
    return { x: Number(key.slice(0, comma)), y: Number(key.slice(comma + 1)) };
  });
}

function maskFromCellKeys(frame: RoomSpecV1["frame"], keys: readonly string[]): CellMaskV1 {
  return cellMaskFromPoints(
    frame,
    keys.map((key) => {
      const comma = key.indexOf(",");
      return { x: Number(key.slice(0, comma)), y: Number(key.slice(comma + 1)) };
    }),
  );
}

function visibleRenderContributionMask(contribution: MapIRRenderContributionV1): CellMaskV1 {
  return contribution.projectedFace === null
    ? contribution.mask
    : cellMaskUnion(contribution.mask, contribution.projectedFace.mask);
}

/**
 * Retain only visible wall columns that touch the zone's north edge, then
 * follow each column north while it remains contiguous. This excludes remote
 * wall fragments and lets authored doorway gaps remain genuine gaps.
 */
function northSupportCells(
  visibleMask: CellMaskV1,
  zoneRect: RoomSpecV1["furnishingZones"][number]["rect"],
): string[] {
  const visible = cellsFromMask(visibleMask);
  const mountRow = zoneRect.y - 1;
  const support = new Set<string>();
  for (let x = zoneRect.x; x < zoneRect.x + zoneRect.width; x += 1) {
    for (let y = mountRow; visible.has(cellKey(x, y)); y -= 1) {
      support.add(cellKey(x, y));
    }
  }
  return [...support];
}

function rectangleFromMask(mask: CellMaskV1): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  if (mask.spans.length === 0) throw new TypeError("materialized passage mask must not be empty");
  const first = mask.spans[0]!;
  if (
    !mask.spans.every(
      (span, index) =>
        span.rowOffset === first.rowOffset + index &&
        span.startOffset === first.startOffset &&
        span.endOffset === first.endOffset,
    )
  ) {
    throw new TypeError("materialized passage mask must be one solid rectangle");
  }
  return {
    x: mask.frame.x + first.startOffset,
    y: mask.frame.y + first.rowOffset,
    width: first.endOffset - first.startOffset,
    height: mask.spans.length,
  };
}

function materializeFurnishingZones(
  spec: RoomSpecV1,
  contexts: readonly MaterializedPlacementContext[],
  ports: readonly MaterializedStructuralPortInstanceV1[],
  renderContributions: readonly MapIRRenderContributionV1[],
  additionalCollision: CellMaskV1,
  additionalVisual: CellMaskV1,
): MapIRFurnishingZoneV1[] {
  if (spec.furnishingZones.length === 0) return [];
  if (contexts.length !== 1) {
    throw new TypeError("the current furnishing slice requires exactly one structural shell");
  }
  const shellContext = contexts[0]!;
  if (shellContext.rectShell === null) {
    throw new TypeError("the current furnishing slice requires a rectangular structural shell");
  }
  const navigationDomain = {
    x: shellContext.placement.origin.x + 1,
    y: shellContext.placement.origin.y + shellContext.rectShell.northWallDepth,
    width: shellContext.rectShell.width - 2,
    height: shellContext.rectShell.height - shellContext.rectShell.northWallDepth - 1,
  };
  const contextsByRequestInstance = new Map(
    contexts.map((context) => [`${context.request.id}\0${context.placement.instanceKey}`, context]),
  );
  const structuralCollision = cellsFromMask(
    cellMaskUnion(aggregateMasks(spec.frame, contexts, "collision"), additionalCollision),
  );
  const reservedCells = new Set<string>([
    ...spec.circulationSpines.flatMap((spine) => [...cellsFromMask(spine.mask)]),
    ...contexts.flatMap((context) =>
      context.rectShell === null
        ? []
        : [
            ...cellsFromMask(
              projectCellMaskToRoomFrame(
                context.rectShell.internalDoorwayClearanceMask,
                spec.frame,
                context.placement.origin,
              ),
            ),
          ],
    ),
  ]);
  const doorPassages = ports.map((port) => rectangleFromMask(port.passageMask));
  const starts = spec.starts.flatMap((start) => pointsFromMask(start.mask));
  const portApproaches = ports.flatMap((port) => pointsFromMask(port.approachMask));
  const accumulatedCollision = new Set(structuralCollision);
  const accumulatedVisual = cellsFromMask(additionalVisual);

  const materialized = spec.furnishingZones.map<MapIRFurnishingZoneV1>((zone) => {
    const supportWallCells = new Set<string>();
    const supports = zone.supports.map((support) => {
      const context = contextsByRequestInstance.get(
        `${support.placement.placementRequestId}\0${support.placement.instanceKey}`,
      )!;
      const sourceComponentId = support.sourceComponentId ?? "wall";
      const contribution = renderContributions.find(
        (candidate) =>
          candidate.sourcePlacementId === context.placement.id &&
          candidate.sourceComponentId === sourceComponentId,
      );
      if (contribution === undefined) {
        throw new TypeError(
          `furnishing support ${JSON.stringify(support.id)} references missing visible component ` +
            JSON.stringify(sourceComponentId),
        );
      }
      const mountRow = zone.rect.y - 1;
      const supportCells = northSupportCells(
        visibleRenderContributionMask(contribution),
        zone.rect,
      );
      if (!supportCells.some((key) => key.endsWith(`,${mountRow}`))) {
        throw new TypeError(
          `furnishing support ${JSON.stringify(support.id)} is not adjacent to visible ` +
            JSON.stringify(sourceComponentId) +
            " geometry",
        );
      }
      for (const key of supportCells) supportWallCells.add(key);
      return {
        id: support.id,
        sourcePlacementId: context.placement.id,
        ...(sourceComponentId === "shell-partitions"
          ? { sourceComponentId: "shell-partitions" as const }
          : {}),
        side: "north" as const,
        wallMask: maskFromCellKeys(spec.frame, supportCells),
        mountRow,
      };
    });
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
          x: navigationDomain.x,
          y: navigationDomain.y,
          w: navigationDomain.width,
          h: navigationDomain.height,
        },
        wallCells: supportWallCells,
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
    const placements = plan.placements.map((placement, index) => {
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
        collisionMask: maskFromCellKeys(spec.frame, single.collisionCells),
        visualMask: maskFromCellKeys(spec.frame, single.visualCells),
      };
    });
    for (const key of plan.collisionCells) accumulatedCollision.add(key);
    for (const key of plan.visualCells) accumulatedVisual.add(key);
    return {
      id: zone.id,
      planningOrder: zone.planningOrder,
      rect: { ...zone.rect },
      navigationDomain: { ...navigationDomain },
      function: zone.function,
      density: zone.density,
      seed: zone.seed,
      ...(zone.wallProjectionMode === undefined
        ? {}
        : { wallProjectionMode: zone.wallProjectionMode }),
      overrides: structuredClone(zone.overrides),
      supports,
      placements,
      skipped: structuredClone(plan.skipped),
      collisionMask: maskFromCellKeys(spec.frame, plan.collisionCells),
      visualMask: maskFromCellKeys(spec.frame, plan.visualCells),
    };
  });

  return materialized;
}

/**
 * Materialize the fixed rect-shell plus ground-surface RoomSpec slice into
 * renderer-neutral MapIR. All shell, opening, collision, port, endpoint,
 * terrain, and render authority derives before a backend sees the result.
 */
export function materializeRoomSpecV1(input: unknown, prefabs: StructuralPrefabCatalogV1): MapIRV1 {
  const spec = parseRoomSpecV1(input);
  const routeIntents = [...spec.routes].sort((left, right) => compareUtf8(left.id, right.id));
  const routePlannerStateBudgets = preflightRoutePlannerStateBudgetsV1(spec.frame, routeIntents);
  const contexts = spec.structuralPlacements
    .map((request) => materializePlacement(spec, request, prefabs))
    .sort((left, right) => compareUtf8(left.placement.id, right.placement.id));
  const contextsByRequestInstance = new Map(
    contexts.map((context) => [`${context.request.id}\0${context.placement.instanceKey}`, context]),
  );
  const ports = contexts
    .flatMap((context) => context.ports)
    .sort((left, right) => {
      return compareUtf8(left.id, right.id);
    });
  const portsById = new Map(ports.map((port) => [port.id, port]));
  const boundary = materializeRoomBoundaryV1(spec.frame, spec.boundary);
  const boundaryGatesById =
    boundary.kind === "materialized-sealed-perimeter-with-gates-v1"
      ? new Map(boundary.gates.map((gate) => [gate.id, gate]))
      : new Map();
  const endpoints = spec.endpoints.map<MapIRMaterializedRoomEndpointV1>((endpoint) => {
    const source =
      endpoint.trigger?.sources.trigger ??
      (endpoint.arrival?.kind === "named-wam-start" ? endpoint.arrival.sources.arrival : undefined);
    if (source?.kind === "boundary-gate") {
      const gate = boundaryGatesById.get(source.gateId);
      if (!gate || endpoint.trigger === null || endpoint.arrival !== null) {
        throw new TypeError(
          `RoomSpecV1 endpoint ${JSON.stringify(endpoint.id)} has invalid boundary-gate authority`,
        );
      }
      return {
        id: endpoint.id,
        role: "exit",
        sourcePortInstanceId: null,
        sourceBoundaryGateId: gate.id,
        trigger: {
          triggerName: endpoint.trigger.triggerName,
          emissionOrder: endpoint.trigger.emissionOrder,
          triggerMask: gate.thresholdMask,
          approachMask: gate.approachMask,
          emissionTargets: structuredClone(endpoint.trigger.emissionTargets),
          wamProperties: structuredClone(endpoint.trigger.wamProperties),
        },
        arrival: null,
        minimumWidthTiles: endpoint.minimumWidthTiles,
      };
    }
    const port =
      source === undefined
        ? null
        : portsById.get(sourcePortInstanceId(source, contextsByRequestInstance))!;
    if (port === null) {
      if (endpoint.role !== "entry" || endpoint.arrival?.kind !== "default-start") {
        throw new TypeError(
          `RoomSpecV1 endpoint ${JSON.stringify(endpoint.id)} has no placement-port geometry`,
        );
      }
      return {
        id: endpoint.id,
        role: "entry",
        sourcePortInstanceId: null,
        trigger: null,
        arrival: materializeEndpointArrival(endpoint, null) as {
          kind: "default-start";
          startId: string;
        },
        minimumWidthTiles: endpoint.minimumWidthTiles,
      };
    }
    if (endpoint.arrival?.kind === "default-start") {
      throw new TypeError(
        `RoomSpecV1 default-start endpoint ${JSON.stringify(endpoint.id)} unexpectedly resolved a placement port`,
      );
    }
    return {
      id: endpoint.id,
      role: endpoint.role,
      sourcePortInstanceId: port.id,
      trigger:
        endpoint.trigger === null
          ? null
          : {
              triggerName: endpoint.trigger.triggerName,
              emissionOrder: endpoint.trigger.emissionOrder,
              triggerMask: port.thresholdMask,
              approachMask: port.approachMask,
              emissionTargets: structuredClone(endpoint.trigger.emissionTargets),
              wamProperties: structuredClone(endpoint.trigger.wamProperties),
            },
      arrival: materializeEndpointArrival(
        endpoint,
        port,
      ) as MapIRNamedMaterializedEndpointArrivalV1 | null,
      minimumWidthTiles: endpoint.minimumWidthTiles,
    };
  });
  const endpointsById = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const externalConnections = spec.externalConnections.map((connection) => {
    const endpoint = endpointsById.get(connection.fromEndpointId)!;
    if (!endpoint.trigger) {
      throw new TypeError(
        `RoomSpecV1 external connection ${JSON.stringify(connection.id)} has no trigger`,
      );
    }
    return {
      id: connection.id,
      worldPortalId: connection.worldPortalId,
      fromRoomId: spec.id,
      fromEndpointId: connection.fromEndpointId,
      fromTriggerName: endpoint.trigger.triggerName,
      toRoomId: connection.toRoomId,
      toEndpointId: connection.toEndpointId,
      targetWamPath: connection.targetWamPath,
      targetArrivalName: connection.targetArrivalName,
      relativeExitUrl: deriveRelativeExitUrlV1(
        spec.wamPath,
        connection.targetWamPath as `maps/${string}.wam`,
      ),
    };
  });
  const circulationSpines = spec.circulationSpines.map((spine) => ({
    id: spine.id,
    mask: structuredClone(spine.mask),
    startIds: [...spine.startIds],
    endpointIds: [...spine.endpointIds],
  }));
  const structuralOccupancy = aggregateMasks(spec.frame, contexts, "occupancy");
  const structuralCollision = aggregateMasks(spec.frame, contexts, "collision");
  const structuralClearance = aggregateMasks(spec.frame, contexts, "clearance");
  const hydrology = spec.hydrology.map<MaterializedImpassableWaterBodyV1>((body) => {
    const plan = planImpassableWaterBodyV1({
      frame: spec.frame,
      waterMask: body.waterMask,
    });
    return {
      kind: "materialized-impassable-water-body-v1",
      id: body.id,
      waterMask: plan.waterMask,
      materialFamilyId: body.materialFamilyId,
      priority: body.priority,
      collisionMask: plan.collisionMask,
      surfacePatch: {
        id: materializedWaterBodySurfaceIdV1(body.id),
        band: "water",
        materialFamilyId: body.materialFamilyId,
        geometry: {
          kind: "corner-vertex-mask",
          vertices: plan.surfaceVertices,
        },
        priority: body.priority,
        renderMask: plan.renderMask,
      },
    };
  });
  const hydrologyCollision =
    hydrology.length === 0
      ? emptyCellMask(spec.frame)
      : cellMaskUnion(
          hydrology[0]!.collisionMask,
          ...hydrology.slice(1).map((body) => body.collisionMask),
        );
  const elevation = spec.elevation.map<MaterializedImpassableCliffMassV1>((cliffMass) => {
    const plan = planImpassableCliffMassV1({
      frame: spec.frame,
      cliffMask: cliffMass.cliffMask,
      ...(cliffMass.faceProjection === undefined
        ? {}
        : { faceProjection: cliffMass.faceProjection }),
    });
    return {
      kind: "materialized-impassable-cliff-mass-v1",
      id: cliffMass.id,
      cliffMask: plan.cliffMask,
      materialFamilyId: cliffMass.materialFamilyId,
      priority: cliffMass.priority,
      collisionMask: plan.collisionMask,
      surfacePatch: {
        id: materializedCliffMassSurfaceIdV1(cliffMass.id),
        band: "paths",
        materialFamilyId: cliffMass.materialFamilyId,
        geometry: {
          kind: "corner-vertex-mask",
          vertices: plan.surfaceVertices,
        },
        priority: cliffMass.priority,
        renderMask: plan.renderMask,
      },
      ...(plan.faceProjection === undefined ? {} : { faceProjection: plan.faceProjection }),
    };
  });
  const elevationCollision =
    elevation.length === 0
      ? emptyCellMask(spec.frame)
      : cellMaskUnion(
          elevation[0]!.collisionMask,
          ...elevation.slice(1).map((cliffMass) => cliffMass.collisionMask),
        );
  const environmentalCollision = cellMaskUnion(hydrologyCollision, elevationCollision);
  const renderContributions = materializeRenderContributions(spec, contexts);
  const resolveSitePropAnchorAuthority = (anchor: AnchoredSitePropClusterAnchorV1): CellMaskV1 => {
    switch (anchor.kind) {
      case "structural-placement-proximity-v1": {
        const context = contextsByRequestInstance.get(
          `${anchor.placement.placementRequestId}\0${anchor.placement.instanceKey}`,
        );
        if (!context) throw new TypeError("anchored site-prop cluster lost its structural anchor");
        return context.placement.masks.occupancy;
      }
      case "structural-wall-render-v1": {
        const context = contextsByRequestInstance.get(
          `${anchor.placement.placementRequestId}\0${anchor.placement.instanceKey}`,
        );
        const contribution = renderContributions.find(
          (candidate) =>
            candidate.sourcePlacementId === context?.placement.id &&
            candidate.sourceComponentId === anchor.sourceComponentId,
        );
        if (!contribution) {
          throw new TypeError("anchored site-prop cluster lost its structural wall authority");
        }
        return contribution.projectedFace === null
          ? contribution.mask
          : cellMaskUnion(contribution.mask, contribution.projectedFace.mask);
      }
      case "placement-port-proximity-v1": {
        const context = contextsByRequestInstance.get(
          `${anchor.placement.placementRequestId}\0${anchor.placement.instanceKey}`,
        );
        const port = context?.ports.find(
          (candidate) => candidate.localPortId === anchor.localPortId,
        );
        if (!port) throw new TypeError("anchored site-prop cluster lost its placement port");
        return anchor.part === "threshold" ? port.thresholdMask : port.approachMask;
      }
      case "hydrology-edge-v1": {
        const body = hydrology.find((candidate) => candidate.id === anchor.hydrologyId);
        if (!body) throw new TypeError("anchored site-prop cluster lost its hydrology body");
        return deriveSitePropAuthorityEdgeMaskV1(body.waterMask);
      }
      case "elevation-edge-v1": {
        const mass = elevation.find((candidate) => candidate.id === anchor.elevationId);
        if (!mass) throw new TypeError("anchored site-prop cluster lost its elevation mass");
        return deriveSitePropAuthorityEdgeMaskV1(mass.cliffMask);
      }
    }
  };
  const sitePropClusters = spec.sitePropClusters.map<MapIRAnchoredSitePropClusterV1>((cluster) =>
    materializeAnchoredSitePropClusterV1(
      spec.frame,
      cluster,
      resolveSitePropAnchorAuthority(cluster.anchor),
    ),
  );
  const siteProps = sitePropClusters.flatMap((cluster) => cluster.placements);
  const sitePropCollision =
    sitePropClusters.length === 0
      ? emptyCellMask(spec.frame)
      : cellMaskUnion(
          sitePropClusters[0]!.collisionMask,
          ...sitePropClusters.slice(1).map((cluster) => cluster.collisionMask),
        );
  const sitePropVisual =
    sitePropClusters.length === 0
      ? emptyCellMask(spec.frame)
      : cellMaskUnion(
          sitePropClusters[0]!.visualMask,
          ...sitePropClusters.slice(1).map((cluster) => cluster.visualMask),
        );
  const boundaryApproachClearance =
    boundary.kind === "materialized-sealed-perimeter-with-gates-v1"
      ? boundary.approachClearanceMask
      : emptyCellMask(spec.frame);
  const boundaryVisual =
    boundary.kind === "materialized-sealed-perimeter-with-gates-v1"
      ? boundary.visualMask
      : emptyCellMask(spec.frame);
  const furnishingZones = materializeFurnishingZones(
    spec,
    contexts,
    ports,
    renderContributions,
    cellMaskUnion(boundary.collisionMask, environmentalCollision, sitePropCollision),
    cellMaskUnion(boundaryVisual, sitePropVisual),
  );
  const furnishingCollision =
    furnishingZones.length === 0
      ? emptyCellMask(spec.frame)
      : cellMaskUnion(
          furnishingZones[0]!.collisionMask,
          ...furnishingZones.slice(1).map((zone) => zone.collisionMask),
        );
  const circulationClearance =
    circulationSpines.length === 0
      ? emptyCellMask(spec.frame)
      : cellMaskUnion(
          circulationSpines[0]!.mask,
          ...circulationSpines.slice(1).map((spine) => spine.mask),
        );
  const furnishingVisual =
    furnishingZones.length === 0
      ? emptyCellMask(spec.frame)
      : cellMaskUnion(
          furnishingZones[0]!.visualMask,
          ...furnishingZones.slice(1).map((zone) => zone.visualMask),
        );
  const visualOccupancy = cellMaskUnion(boundaryVisual, sitePropVisual, furnishingVisual);
  const spatial = {
    occupancy: cellMaskUnion(structuralOccupancy, sitePropCollision, furnishingCollision),
    collision: cellMaskUnion(
      boundary.collisionMask,
      structuralCollision,
      sitePropCollision,
      furnishingCollision,
      environmentalCollision,
    ),
    clearance: cellMaskUnion(boundaryApproachClearance, structuralClearance, circulationClearance),
    visualOccupancy,
  };
  const usedPropKeys = [
    ...new Set([
      ...siteProps.map((placement) => placement.propKey),
      ...furnishingZones.flatMap((zone) => zone.placements.map((placement) => placement.propKey)),
    ]),
  ].sort(compareUtf8);
  if (
    usedPropKeys.length !== spec.dependencies.propPrefabKeys.length ||
    usedPropKeys.some((key, index) => key !== spec.dependencies.propPrefabKeys[index])
  ) {
    throw new TypeError(
      "RoomSpecV1 dependencies.propPrefabKeys must exactly equal deterministic furnishing output plus authored site props: " +
        JSON.stringify(usedPropKeys),
    );
  }
  const startsById = new Map(spec.starts.map((start) => [start.id, start]));
  const elevationRenderMask =
    elevation.length === 0
      ? emptyCellMask(spec.frame)
      : cellMaskUnion(
          elevation[0]!.surfacePatch.renderMask,
          ...elevation.slice(1).map((cliffMass) => cliffMass.surfacePatch.renderMask),
        );
  const routes = routeIntents.map<MaterializedGroundRouteV1>((route) => {
    const sourceEndpoint = endpointsById.get(route.fromEndpointId);
    const targetEndpoint = endpointsById.get(route.toEndpointId);
    if (
      sourceEndpoint?.sourcePortInstanceId !== null ||
      sourceEndpoint.arrival?.kind !== "default-start"
    ) {
      throw new TypeError(
        `RoomSpecV1 route ${JSON.stringify(route.id)} has no default-start source`,
      );
    }
    if (targetEndpoint?.trigger === null || targetEndpoint === undefined) {
      throw new TypeError(
        `RoomSpecV1 route ${JSON.stringify(route.id)} has no trigger-bearing target`,
      );
    }
    const start = startsById.get(sourceEndpoint.arrival.startId);
    if (!start) {
      throw new TypeError(
        `RoomSpecV1 route ${JSON.stringify(route.id)} references an unknown start`,
      );
    }
    const blockingMask = cellMaskUnion(spatial.occupancy, spatial.collision, elevationRenderMask);
    const plan = planOrthogonalCorridorV1({
      frame: spec.frame,
      startTerminalMask: start.mask,
      targetTerminalMask: targetEndpoint.trigger.triggerMask,
      collisionMask: blockingMask,
      widthTiles: route.widthTiles,
      stateBudget: routePlannerStateBudgets.get(route.id)!,
    });
    return {
      kind: "materialized-ground-route-v1",
      id: route.id,
      fromEndpointId: route.fromEndpointId,
      toEndpointId: route.toEndpointId,
      widthTiles: route.widthTiles,
      materialFamilyId: route.materialFamilyId,
      priority: route.priority,
      routeMask: plan.routeMask,
      surfacePatch: {
        id: materializedGroundRouteSurfaceIdV1(route.id),
        band: "ground",
        materialFamilyId: route.materialFamilyId,
        geometry: {
          kind: "corner-vertex-mask",
          vertices: cornerVertexMaskFromCellMaskV1(plan.routeMask),
        },
        priority: route.priority,
      },
    };
  });
  for (let routeIndex = 0; routeIndex < routes.length; routeIndex += 1) {
    const route = routes[routeIndex]!;
    for (let priorIndex = 0; priorIndex < routeIndex; priorIndex += 1) {
      const prior = routes[priorIndex]!;
      if (
        route.materialFamilyId !== prior.materialFamilyId &&
        masksIntersect(route.routeMask, prior.routeMask)
      ) {
        throw new TypeError(
          `RoomSpecV1 routes ${JSON.stringify(prior.id)} and ${JSON.stringify(route.id)} share cells but use different material families`,
        );
      }
    }
  }
  const routesById = new Map(routes.map((route) => [route.id, route]));
  const foundationTargetThresholds = new Map<string, CellMaskV1>();
  const foundations = [...spec.foundations]
    .sort((left, right) => compareUtf8(left.id, right.id))
    .map<MaterializedStructureFoundationV1>((foundation) => {
      const context = contextsByRequestInstance.get(
        `${foundation.sourcePlacement.placementRequestId}\0${foundation.sourcePlacement.instanceKey}`,
      );
      if (!context) {
        throw new TypeError(
          `RoomSpecV1 foundation ${JSON.stringify(foundation.id)} references an unknown placement`,
        );
      }
      const route = routesById.get(foundation.sourceRouteId);
      if (!route) {
        throw new TypeError(
          `RoomSpecV1 foundation ${JSON.stringify(foundation.id)} references an unknown route`,
        );
      }
      const targetEndpoint = endpointsById.get(route.toEndpointId);
      const targetPort =
        targetEndpoint?.sourcePortInstanceId === null || targetEndpoint === undefined
          ? undefined
          : portsById.get(targetEndpoint.sourcePortInstanceId);
      if (!targetEndpoint?.trigger || targetPort?.placementId !== context.placement.id) {
        throw new TypeError(
          `RoomSpecV1 foundation ${JSON.stringify(foundation.id)} does not own its route target`,
        );
      }
      const plan = planStructureFoundationV1({
        frame: spec.frame,
        structuralOccupancyMask: context.placement.masks.occupancy,
        routeMask: route.routeMask,
        targetThresholdMask: targetEndpoint.trigger.triggerMask,
      });
      foundationTargetThresholds.set(foundation.id, targetEndpoint.trigger.triggerMask);
      return {
        kind: "materialized-structure-foundation-v1",
        id: foundation.id,
        sourcePlacementId: context.placement.id,
        sourceRouteId: route.id,
        materialFamilyId: foundation.materialFamilyId,
        priority: foundation.priority,
        foundationMask: plan.foundationMask,
        routeConnectionMask: plan.routeConnectionMask,
        surfacePatch: {
          id: materializedFoundationSurfaceIdV1(foundation.id),
          band: "ground",
          materialFamilyId: foundation.materialFamilyId,
          geometry: {
            kind: "corner-vertex-mask",
            vertices: cornerVertexMaskFromCellMaskV1(plan.foundationMask),
          },
          priority: foundation.priority,
        },
      };
    });

  for (let foundationIndex = 0; foundationIndex < foundations.length; foundationIndex += 1) {
    const foundation = foundations[foundationIndex]!;
    const sourceRoute = routesById.get(foundation.sourceRouteId)!;
    const targetThreshold = foundationTargetThresholds.get(foundation.id)!;
    if (
      !cellMaskEquals(
        cellMaskIntersection(sourceRoute.routeMask, foundation.foundationMask),
        targetThreshold,
      )
    ) {
      throw new TypeError(
        `RoomSpecV1 foundation ${JSON.stringify(foundation.id)} must intersect its source route at exactly the target threshold`,
      );
    }
    for (const route of routes) {
      if (route.id === foundation.sourceRouteId) continue;
      if (masksIntersect(route.routeMask, foundation.foundationMask)) {
        throw new TypeError(
          `RoomSpecV1 route ${JSON.stringify(route.id)} crosses unrelated foundation ${JSON.stringify(foundation.id)}`,
        );
      }
    }
    for (const context of contexts) {
      if (context.placement.id === foundation.sourcePlacementId) continue;
      if (
        masksIntersect(foundation.foundationMask, context.placement.masks.occupancy) ||
        masksIntersect(foundation.foundationMask, context.placement.masks.clearance) ||
        masksIntersect(foundation.routeConnectionMask, context.placement.masks.occupancy) ||
        masksIntersect(foundation.routeConnectionMask, context.placement.masks.clearance)
      ) {
        throw new TypeError(
          `RoomSpecV1 foundation ${JSON.stringify(foundation.id)} overlaps unrelated structure ${JSON.stringify(context.placement.id)}`,
        );
      }
    }
    for (let priorIndex = 0; priorIndex < foundationIndex; priorIndex += 1) {
      const prior = foundations[priorIndex]!;
      if (masksIntersect(foundation.foundationMask, prior.foundationMask)) {
        throw new TypeError(
          `RoomSpecV1 foundations ${JSON.stringify(prior.id)} and ${JSON.stringify(foundation.id)} overlap`,
        );
      }
    }
  }

  const mapIr = parseMapIRV1({
    schemaVersion: "map-ir@1",
    roomId: spec.id,
    wamPath: spec.wamPath,
    metadata: {
      tmj: { ...spec.metadata.tmj },
      wam: { ...spec.metadata.wam },
    },
    tileSizePx: spec.tileSizePx,
    frame: { ...spec.frame },
    boundary,
    dependencies: {
      structuralPrefabIds: [...spec.dependencies.structuralPrefabIds],
      materialFamilyIds: [...spec.dependencies.materialFamilyIds],
      propPrefabKeys: [...spec.dependencies.propPrefabKeys],
    },
    placedStructures: contexts.map((context) => context.placement),
    ports,
    starts: spec.starts.map((start) => ({
      id: start.id,
      isDefault: start.isDefault,
      mask: structuredClone(start.mask),
    })),
    endpoints,
    externalConnections,
    renderContributions,
    circulationSpines,
    furnishingZones,
    sitePropClusters,
    spatial,
    terrain: structuredClone(spec.terrain),
    hydrology,
    elevation,
    routes,
    foundations,
  });
  return assertFirstSliceMapIRSemantics(mapIr);
}
