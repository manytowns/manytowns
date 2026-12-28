import { Buffer } from "node:buffer";
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  assertCellMaskV1,
  cellMaskCellCount,
  cellMaskDifference,
  cellMaskEquals,
  cellMaskFromPoints,
  cellMaskIntersection,
  cellMaskUnion,
  createCellMask,
  emptyCellMask,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "./cell-mask.ts";
import { planImpassableCliffMassV1 } from "./elevation-planner.ts";
import { semanticSchemaErrors } from "./json-schema.ts";
import { planImpassableWaterBodyV1 } from "./hydrology-planner.ts";
import { resolvePaneledHouseExteriorPrefab } from "./paneled-house-exterior-prefab.ts";
import { RECT_ROOM_SHELL_PREFAB_V1 } from "./rect-room-shell-prefab.ts";
import { MAX_ROUTE_PLANNER_STATE_BUDGET_V1 } from "./route-planner.ts";
import { materializeRoomBoundaryV1, type MaterializedRoomBoundaryV1 } from "./room-boundary.ts";
import type {
  MaterializedEndpointArrivalV1,
  MaterializedEndpointTriggerV1,
  MaterializedExternalConnectionV1,
  MaterializedGroundRouteV1,
  MaterializedImpassableCliffMassV1,
  MaterializedImpassableWaterBodyV1,
  MaterializedStructureFoundationV1,
  MaterializedRoomEndpointV1,
  MaterializedGroundCornerSurfacePatchV1,
  MapStorageWamPathV1,
  PlacementInstanceRefV1,
  PlacedStructuralPrefabV1,
  FurnishAnchorV1,
  FurnishDensityV1,
  FurnishFunctionV1,
  FurnishingZoneIntentV1,
  RenderBandV1,
  StableIdV1,
  StructuralPortV1,
} from "./schema-types.ts";
import { validateGroundSurfacePatchesV1 } from "./surface-patches.ts";
import type {
  RoomDependencySetV1,
  RoomEndpointAreaPropertyV1,
  RoomMetadataV1,
  RoomOutputMetadataV1,
  RoomStartSpecV1,
} from "./room-spec.ts";
import {
  deriveSitePropAuthorityEdgeMaskV1,
  materializeAnchoredSitePropClusterV1,
  type AnchoredSitePropClusterV1,
  type MaterializedAnchoredSitePropClusterV1,
} from "./site-prop-placement.ts";
import {
  MAX_REQUIRED_GROUND_ROUTES_V1,
  MAX_STRUCTURAL_PLACEMENTS_V1,
  MAX_STRUCTURE_FOUNDATIONS_V1,
  violatesMinimumChebyshevGapV1,
} from "./semantic-limits.ts";
import {
  assertMapStorageWamPath,
  assertNfc,
  assertSortedUniqueStrings,
  assertStableId,
  compareUtf8,
} from "./validate-inputs.ts";

// CellMaskV1 intentionally admits up to 100,000 canonical row spans. More
// specific schema/runtime validators retain lower limits for other arrays.
const MAX_COLLECTION_ENTRIES = 100_000;
const MAX_JSON_TREE_NODE_VISITS = 1_000_000;
const MAX_JSON_TREE_DEPTH = 512;
const MAX_GROUND_ROUTE_ID_UTF8_BYTES = 152;
const MAX_FOUNDATION_ID_UTF8_BYTES = 152;
const MAX_WATER_BODY_ID_UTF8_BYTES = 152;
const MAX_CLIFF_MASS_ID_UTF8_BYTES = 152;
const CONTROL_CHARACTERS_RE = /[\u0000-\u001f\u007f]/u;

export interface MaterializedStructuralPortInstanceV1 extends Omit<StructuralPortV1, "id"> {
  id: StableIdV1;
  placementId: StableIdV1;
  localPortId: StableIdV1;
}

export interface MapIRMaterializedEndpointTriggerV1 extends Omit<
  MaterializedEndpointTriggerV1,
  "wamProperties"
> {
  wamProperties: RoomEndpointAreaPropertyV1[];
}

type NamedMaterializedEndpointArrivalV1 = Extract<
  MaterializedEndpointArrivalV1,
  { kind: "named-wam-start" }
>;

export interface MapIRNamedMaterializedEndpointArrivalV1 extends Omit<
  NamedMaterializedEndpointArrivalV1,
  "wamProperties"
> {
  /** Absent preserves the legacy threshold arrival bytes. */
  sourcePart?: "approach";
  wamProperties: RoomEndpointAreaPropertyV1[];
}

export type MapIRDefaultStartEndpointArrivalV1 = Extract<
  MaterializedEndpointArrivalV1,
  { kind: "default-start" }
>;

export type MapIRMaterializedEndpointArrivalV1 =
  MapIRNamedMaterializedEndpointArrivalV1 | MapIRDefaultStartEndpointArrivalV1;

export interface MapIRPlacementPortRoomEndpointV1 extends Omit<
  MaterializedRoomEndpointV1,
  "sourcePortInstanceId" | "sourceBoundaryGateId" | "trigger" | "arrival"
> {
  sourcePortInstanceId: StableIdV1;
  trigger: MapIRMaterializedEndpointTriggerV1 | null;
  arrival: MapIRNamedMaterializedEndpointArrivalV1 | null;
}

export interface MapIRDefaultStartRoomEndpointV1 extends Omit<
  MaterializedRoomEndpointV1,
  "role" | "sourcePortInstanceId" | "sourceBoundaryGateId" | "trigger" | "arrival"
> {
  role: "entry";
  sourcePortInstanceId: null;
  trigger: null;
  arrival: MapIRDefaultStartEndpointArrivalV1;
}

export interface MapIRBoundaryGateRoomEndpointV1 extends Omit<
  MaterializedRoomEndpointV1,
  "role" | "sourcePortInstanceId" | "sourceBoundaryGateId" | "trigger" | "arrival"
> {
  role: "exit";
  sourcePortInstanceId: null;
  sourceBoundaryGateId: StableIdV1;
  trigger: MapIRMaterializedEndpointTriggerV1;
  arrival: null;
}

export type MapIRMaterializedRoomEndpointV1 =
  | MapIRPlacementPortRoomEndpointV1
  | MapIRDefaultStartRoomEndpointV1
  | MapIRBoundaryGateRoomEndpointV1;

export type MaterializedRenderDepthV1 =
  { kind: "static" } | { kind: "room-row"; row: number } | { kind: "each-cell-row" };

export interface MapIRProjectedFaceV1 {
  kind: "south-facing-wall-v1";
  placement: "overhang" | "in-band";
  rowCount: number;
  mask: CellMaskV1;
}

/**
 * One renderer-independent visual write. The material family remains semantic;
 * the lowering backend resolves it to atlas/Wang/GID details. Source placement
 * and component IDs retain the structural bounds needed by wall assemblers.
 */
export interface MapIRRenderContributionV1 {
  id: StableIdV1;
  sourcePlacementId: StableIdV1;
  sourceComponentId: StableIdV1;
  materialFamilyId: StableIdV1;
  band: RenderBandV1;
  depth: MaterializedRenderDepthV1;
  order: number;
  mask: CellMaskV1;
  /** Additional wall-face writes derived by the semantic geometry planner. */
  projectedFace: MapIRProjectedFaceV1 | null;
}

export interface MapIRCirculationSpineV1 {
  id: StableIdV1;
  mask: CellMaskV1;
  startIds: StableIdV1[];
  endpointIds: StableIdV1[];
}

export interface MapIRFurnishingSupportV1 {
  id: StableIdV1;
  sourcePlacementId: StableIdV1;
  /** Omission is the canonical legacy spelling for the outer wall component. */
  sourceComponentId?: "shell-partitions";
  side: "north";
  wallMask: CellMaskV1;
  mountRow: number;
}

export interface MapIRFurnishingPlacementV1 {
  id: StableIdV1;
  propKey: string;
  x: number;
  yBase: number;
  anchor: FurnishAnchorV1;
  hostPlacementId: StableIdV1 | null;
  collisionMask: CellMaskV1;
  visualMask: CellMaskV1;
}

export interface MapIRFurnishingZoneV1 {
  id: StableIdV1;
  planningOrder: number;
  rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  navigationDomain: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  function: FurnishFunctionV1;
  density: FurnishDensityV1;
  seed: string;
  wallProjectionMode?: FurnishingZoneIntentV1["wallProjectionMode"];
  overrides: FurnishingZoneIntentV1["overrides"];
  supports: MapIRFurnishingSupportV1[];
  placements: MapIRFurnishingPlacementV1[];
  skipped: Array<{ key: string; reason: string }>;
  collisionMask: CellMaskV1;
  visualMask: CellMaskV1;
}

export type MapIRAnchoredSitePropClusterV1 = MaterializedAnchoredSitePropClusterV1;

export interface MapIRSpatialMasksV1 {
  occupancy: CellMaskV1;
  collision: CellMaskV1;
  clearance: CellMaskV1;
  visualOccupancy: CellMaskV1;
}

/**
 * Closed materialized IR for the structural-shell plus ground-surface slice.
 *
 * Backend pack order, tileset coordinates, Wang color numbers, and GIDs are
 * intentionally absent. The lowering profile owns those compatibility details.
 */
export interface MapIRV1 {
  schemaVersion: "map-ir@1";
  roomId: StableIdV1;
  wamPath: MapStorageWamPathV1;
  metadata: RoomMetadataV1;
  tileSizePx: 32;
  frame: CellMaskFrameV1;
  boundary: MaterializedRoomBoundaryV1;
  dependencies: RoomDependencySetV1;
  placedStructures: PlacedStructuralPrefabV1[];
  ports: MaterializedStructuralPortInstanceV1[];
  starts: RoomStartSpecV1[];
  endpoints: MapIRMaterializedRoomEndpointV1[];
  externalConnections: MaterializedExternalConnectionV1[];
  renderContributions: MapIRRenderContributionV1[];
  circulationSpines: MapIRCirculationSpineV1[];
  furnishingZones: MapIRFurnishingZoneV1[];
  sitePropClusters: MapIRAnchoredSitePropClusterV1[];
  spatial: MapIRSpatialMasksV1;
  terrain: MaterializedGroundCornerSurfacePatchV1[];
  hydrology: MaterializedImpassableWaterBodyV1[];
  elevation: MaterializedImpassableCliffMassV1[];
  routes: MaterializedGroundRouteV1[];
  foundations: MaterializedStructureFoundationV1[];
}

export function materializedPlacementIdV1(
  requestId: StableIdV1,
  instanceKey: StableIdV1,
): StableIdV1 {
  return `${requestId}/${instanceKey}`;
}

export function materializedPortIdV1(placementId: StableIdV1, localPortId: StableIdV1): StableIdV1 {
  return `${placementId}/port/${localPortId}`;
}

/**
 * A named arrival sourced from a port approach uses only approach cells that
 * are not immediately adjacent to the exit threshold. This preserves the
 * authored approach authority while keeping avatar feet off the exit trigger.
 */
export function approachArrivalMaskV1(
  port: Pick<MaterializedStructuralPortInstanceV1, "thresholdMask" | "approachMask">,
): CellMaskV1 {
  const adjacentPoints: Array<{ x: number; y: number }> = [];
  for (const span of port.thresholdMask.spans) {
    const y = port.thresholdMask.frame.y + span.rowOffset;
    for (
      let x = port.thresholdMask.frame.x + span.startOffset;
      x < port.thresholdMask.frame.x + span.endOffset;
      x += 1
    ) {
      for (const point of [
        { x: x - 1, y },
        { x: x + 1, y },
        { x, y: y - 1 },
        { x, y: y + 1 },
      ]) {
        if (
          point.x >= port.thresholdMask.frame.x &&
          point.y >= port.thresholdMask.frame.y &&
          point.x < port.thresholdMask.frame.x + port.thresholdMask.frame.width &&
          point.y < port.thresholdMask.frame.y + port.thresholdMask.frame.height
        ) {
          adjacentPoints.push(point);
        }
      }
    }
  }
  const adjacent = cellMaskFromPoints(port.thresholdMask.frame, adjacentPoints);
  const safe = cellMaskDifference(port.approachMask, adjacent);
  if (cellMaskCellCount(safe) === 0) {
    throw new MapIRValidationError(
      "endpoint.arrival",
      "an approach-sourced arrival requires at least one approach cell beyond the exit-adjacent row",
    );
  }
  return safe;
}

export function renderContributionIdV1(
  sourcePlacementId: StableIdV1,
  sourceComponentId: StableIdV1,
): StableIdV1 {
  return `${sourcePlacementId}/render/${sourceComponentId}`;
}

export function materializedGroundRouteSurfaceIdV1(routeId: StableIdV1): StableIdV1 {
  return `${routeId}/surface`;
}

export function materializedWaterBodySurfaceIdV1(waterBodyId: StableIdV1): StableIdV1 {
  return `${waterBodyId}/surface`;
}

export function materializedCliffMassSurfaceIdV1(cliffMassId: StableIdV1): StableIdV1 {
  return `${cliffMassId}/surface`;
}

export function materializedFoundationSurfaceIdV1(foundationId: StableIdV1): StableIdV1 {
  return `${foundationId}/surface`;
}

export class MapIRValidationError extends TypeError {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`Invalid MapIRV1 at ${path}: ${message}`);
    this.name = "MapIRValidationError";
    this.path = path;
  }
}

type PlainJsonTraversalFrame =
  | { kind: "visit"; value: unknown; path: string; depth: number }
  | { kind: "array"; value: unknown[]; path: string; depth: number; index: number }
  | {
      kind: "object";
      value: object;
      path: string;
      depth: number;
      keys: PropertyKey[];
      index: number;
    };

function assertPlainJsonTree(value: unknown, path: string): void {
  const ancestors = new WeakSet<object>();
  const stack: PlainJsonTraversalFrame[] = [{ kind: "visit", value, path, depth: 0 }];
  let visited = 0;

  while (stack.length > 0) {
    const frame = stack.pop()!;

    if (frame.kind === "array") {
      if (frame.index < frame.value.length) {
        const index = frame.index;
        if (!Object.hasOwn(frame.value, index)) {
          throw new MapIRValidationError(
            `${frame.path}[${index}]`,
            "sparse entries are not allowed",
          );
        }
        const descriptor = Object.getOwnPropertyDescriptor(frame.value, String(index));
        if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
          throw new MapIRValidationError(
            `${frame.path}[${index}]`,
            "must be an enumerable data property",
          );
        }
        stack.push({ ...frame, index: index + 1 });
        stack.push({
          kind: "visit",
          value: descriptor.value,
          path: `${frame.path}[${index}]`,
          depth: frame.depth + 1,
        });
        continue;
      }

      for (const key of Reflect.ownKeys(frame.value)) {
        if (typeof key === "symbol") {
          throw new MapIRValidationError(frame.path, "symbol members are not allowed");
        }
        if (key === "length") continue;
        const index = Number(key);
        if (
          !/^(0|[1-9][0-9]*)$/.test(key) ||
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= frame.value.length
        ) {
          throw new MapIRValidationError(frame.path, `non-index member ${key} is not allowed`);
        }
      }
      ancestors.delete(frame.value);
      continue;
    }

    if (frame.kind === "object") {
      if (frame.index < frame.keys.length) {
        const key = frame.keys[frame.index]!;
        if (typeof key === "symbol") {
          throw new MapIRValidationError(frame.path, "symbol members are not allowed");
        }
        const descriptor = Object.getOwnPropertyDescriptor(frame.value, key);
        if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
          throw new MapIRValidationError(
            `${frame.path}.${key}`,
            "must be an enumerable data property",
          );
        }
        stack.push({ ...frame, index: frame.index + 1 });
        stack.push({
          kind: "visit",
          value: descriptor.value,
          path: `${frame.path}.${key}`,
          depth: frame.depth + 1,
        });
        continue;
      }

      ancestors.delete(frame.value);
      continue;
    }

    visited += 1;
    if (visited > MAX_JSON_TREE_NODE_VISITS) {
      throw new MapIRValidationError(
        frame.path,
        `plain JSON traversal cannot exceed ${MAX_JSON_TREE_NODE_VISITS.toLocaleString("en-US")} node visits`,
      );
    }
    if (frame.depth > MAX_JSON_TREE_DEPTH) {
      throw new MapIRValidationError(
        frame.path,
        `plain JSON traversal cannot exceed ${MAX_JSON_TREE_DEPTH} levels below ${path}`,
      );
    }
    if (
      frame.value === null ||
      typeof frame.value === "string" ||
      typeof frame.value === "boolean" ||
      (typeof frame.value === "number" && Number.isFinite(frame.value))
    ) {
      continue;
    }
    if (typeof frame.value !== "object") {
      throw new MapIRValidationError(frame.path, "must contain only JSON data");
    }
    if (ancestors.has(frame.value)) {
      throw new MapIRValidationError(frame.path, "must not contain a reference cycle");
    }
    ancestors.add(frame.value);

    if (Array.isArray(frame.value)) {
      if (Object.getPrototypeOf(frame.value) !== Array.prototype) {
        throw new MapIRValidationError(frame.path, "must be a plain array");
      }
      if (frame.value.length > MAX_COLLECTION_ENTRIES) {
        throw new MapIRValidationError(
          frame.path,
          `cannot contain more than ${MAX_COLLECTION_ENTRIES} entries`,
        );
      }
      stack.push({
        kind: "array",
        value: frame.value,
        path: frame.path,
        depth: frame.depth,
        index: 0,
      });
      continue;
    }

    const prototype = Object.getPrototypeOf(frame.value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new MapIRValidationError(frame.path, "must be a plain object");
    }
    stack.push({
      kind: "object",
      value: frame.value,
      path: frame.path,
      depth: frame.depth,
      keys: Reflect.ownKeys(frame.value),
      index: 0,
    });
  }
}

function assertDisplayText(
  value: string,
  path: string,
  minimumBytes: number,
  maximumBytes: number,
): void {
  assertNfc(value, path);
  const byteLength = Buffer.byteLength(value, "utf8");
  if (
    byteLength < minimumBytes ||
    byteLength > maximumBytes ||
    value !== value.trim() ||
    CONTROL_CHARACTERS_RE.test(value)
  ) {
    throw new MapIRValidationError(
      path,
      `must be trimmed, contain no controls, and contain ${minimumBytes}..${maximumBytes} UTF-8 bytes`,
    );
  }
}

function assertOutputMetadata(metadata: RoomOutputMetadataV1, path: string): void {
  assertDisplayText(metadata.name, `${path}.name`, 1, 200);
  assertDisplayText(metadata.description, `${path}.description`, 1, 4_000);
  if (metadata.copyright !== null) {
    assertDisplayText(metadata.copyright, `${path}.copyright`, 1, 1_000);
  }
}

function assertAreaName(value: string, path: string, allowEmpty = false): void {
  assertNfc(value, path);
  const byteLength = Buffer.byteLength(value, "utf8");
  if (
    byteLength > 400 ||
    (!allowEmpty && byteLength === 0) ||
    value !== value.trim() ||
    CONTROL_CHARACTERS_RE.test(value)
  ) {
    throw new MapIRValidationError(
      path,
      `${allowEmpty ? "must be empty or " : "must "}contain 1..400 trimmed UTF-8 bytes and no controls`,
    );
  }
}

function assertSameRoomFrame(mask: CellMaskV1, frame: CellMaskFrameV1, path: string): void {
  assertCellMaskV1(mask);
  const actual = mask.frame;
  if (
    actual.coordinateSpace !== "room" ||
    actual.frameId !== frame.frameId ||
    actual.x !== frame.x ||
    actual.y !== frame.y ||
    actual.width !== frame.width ||
    actual.height !== frame.height
  ) {
    throw new MapIRValidationError(path, "must use the complete MapIR room frame");
  }
}

function maskBoundingDimensions(mask: CellMaskV1): { width: number; height: number } {
  let minimumRowOffset = Number.POSITIVE_INFINITY;
  let maximumRowOffset = Number.NEGATIVE_INFINITY;
  let minimumColumnOffset = Number.POSITIVE_INFINITY;
  let maximumColumnOffset = Number.NEGATIVE_INFINITY;
  for (const span of mask.spans) {
    minimumRowOffset = Math.min(minimumRowOffset, span.rowOffset);
    maximumRowOffset = Math.max(maximumRowOffset, span.rowOffset);
    minimumColumnOffset = Math.min(minimumColumnOffset, span.startOffset);
    maximumColumnOffset = Math.max(maximumColumnOffset, span.endOffset - 1);
  }
  return {
    width: maximumColumnOffset - minimumColumnOffset + 1,
    height: maximumRowOffset - minimumRowOffset + 1,
  };
}

function assertSortedById<T extends { id: string }>(values: readonly T[], path: string): void {
  for (let index = 0; index < values.length; index += 1) {
    assertStableId(values[index]!.id, `${path}[${index}].id`);
    if (index > 0 && compareUtf8(values[index - 1]!.id, values[index]!.id) >= 0) {
      throw new MapIRValidationError(path, "IDs must be unique and sorted by unsigned UTF-8");
    }
  }
}

function assertPropKey(value: string, path: string): void {
  assertNfc(value, path);
  const byteLength = Buffer.byteLength(value, "utf8");
  if (
    byteLength < 1 ||
    byteLength > 160 ||
    value !== value.trim() ||
    CONTROL_CHARACTERS_RE.test(value)
  ) {
    throw new MapIRValidationError(path, "must contain 1..160 trimmed UTF-8 bytes and no controls");
  }
}

function assertSortedUniquePropKeys(values: readonly string[], path: string): void {
  for (let index = 0; index < values.length; index += 1) {
    assertPropKey(values[index]!, `${path}[${index}]`);
    if (index > 0 && compareUtf8(values[index - 1]!, values[index]!) >= 0) {
      throw new MapIRValidationError(path, "keys must be unique and sorted by unsigned UTF-8");
    }
  }
}

function assertRectInsideFrame(
  rect: { x: number; y: number; width: number; height: number },
  frame: CellMaskFrameV1,
  path: string,
): void {
  for (const [name, value] of Object.entries(rect)) {
    if (!Number.isSafeInteger(value)) {
      throw new MapIRValidationError(`${path}.${name}`, "must be a safe integer");
    }
  }
  if (
    rect.width < 1 ||
    rect.height < 1 ||
    rect.x < frame.x ||
    rect.y < frame.y ||
    rect.x + rect.width > frame.x + frame.width ||
    rect.y + rect.height > frame.y + frame.height
  ) {
    throw new MapIRValidationError(path, "must be a positive rectangle inside the room frame");
  }
}

function unionMasks(frame: CellMaskFrameV1, masks: readonly CellMaskV1[]): CellMaskV1 {
  if (masks.length === 0) return emptyCellMask(frame);
  return cellMaskUnion(masks[0]!, ...masks.slice(1));
}

function placementBoundsMask(
  frame: CellMaskFrameV1,
  bounds: PlacedStructuralPrefabV1["bounds"],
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

function assertSortedBindings(
  bindings: readonly PlacedStructuralPrefabV1["resolvedBindings"][number][],
  path: string,
): void {
  for (let index = 0; index < bindings.length; index += 1) {
    assertStableId(bindings[index]!.slotId, `${path}[${index}].slotId`);
    if (index > 0 && compareUtf8(bindings[index - 1]!.slotId, bindings[index]!.slotId) >= 0) {
      throw new MapIRValidationError(path, "must be unique and sorted by slotId");
    }
  }
}

function assertEndpointRoleClosure(endpoint: MapIRMaterializedRoomEndpointV1, path: string): void {
  if (endpoint.role === "entry" && (endpoint.trigger !== null || endpoint.arrival === null)) {
    throw new MapIRValidationError(path, "entry endpoints require arrival and forbid trigger");
  }
  if (endpoint.role === "exit" && (endpoint.trigger === null || endpoint.arrival !== null)) {
    throw new MapIRValidationError(path, "exit endpoints require trigger and forbid arrival");
  }
  if (
    endpoint.role === "bidirectional" &&
    (endpoint.trigger === null || endpoint.arrival === null)
  ) {
    throw new MapIRValidationError(
      path,
      "bidirectional endpoints require both trigger and arrival",
    );
  }
}

/** Derive the only valid renderer-facing relative link from semantic WAM paths. */
export function deriveRelativeExitUrlV1(
  sourceWamPath: MapStorageWamPathV1,
  targetWamPath: MapStorageWamPathV1,
): string {
  assertMapStorageWamPath(sourceWamPath, "sourceWamPath");
  assertMapStorageWamPath(targetWamPath, "targetWamPath");
  const sourceRelative = sourceWamPath.slice("maps/".length);
  const targetRelative = targetWamPath.slice("maps/".length);
  const relative = posix.relative(posix.dirname(sourceRelative), targetRelative);
  if (relative === "" || relative.startsWith("/") || !relative.endsWith(".wam")) {
    throw new MapIRValidationError("targetWamPath", "cannot derive a relative WAM link");
  }
  return relative;
}

function assertExactDependencyClosure(ir: MapIRV1): void {
  assertSortedUniqueStrings(
    ir.dependencies.structuralPrefabIds,
    "$.dependencies.structuralPrefabIds",
  );
  assertSortedUniqueStrings(ir.dependencies.materialFamilyIds, "$.dependencies.materialFamilyIds");
  assertSortedUniquePropKeys(ir.dependencies.propPrefabKeys, "$.dependencies.propPrefabKeys");
  const usedPrefabs = [...new Set(ir.placedStructures.map((placement) => placement.prefabId))].sort(
    compareUtf8,
  );
  const usedMaterials = [
    ...new Set([
      ...ir.renderContributions.map((contribution) => contribution.materialFamilyId),
      ...ir.terrain.map((patch) => patch.materialFamilyId),
      ...ir.hydrology.map((body) => body.materialFamilyId),
      ...ir.elevation.map((mass) => mass.materialFamilyId),
      ...ir.routes.map((route) => route.materialFamilyId),
      ...ir.foundations.map((foundation) => foundation.materialFamilyId),
      ...ir.placedStructures.flatMap((placement) =>
        placement.resolvedBindings.flatMap((binding) =>
          binding.value.kind === "resource-id" ? [binding.value.value] : [],
        ),
      ),
      ...(ir.boundary.kind === "materialized-sealed-perimeter-with-gates-v1"
        ? [ir.boundary.materialFamilyId]
        : []),
    ]),
  ].sort(compareUtf8);
  const usedPropKeys = [
    ...new Set([
      ...ir.sitePropClusters.flatMap((cluster) =>
        cluster.placements.map((placement) => placement.propKey),
      ),
      ...ir.furnishingZones.flatMap((zone) =>
        zone.placements.map((placement) => placement.propKey),
      ),
    ]),
  ].sort(compareUtf8);
  if (
    usedPrefabs.length !== ir.dependencies.structuralPrefabIds.length ||
    usedPrefabs.some((id, index) => id !== ir.dependencies.structuralPrefabIds[index])
  ) {
    throw new MapIRValidationError(
      "$.dependencies.structuralPrefabIds",
      "must exactly equal the placed structural prefab IDs",
    );
  }
  if (
    usedMaterials.length !== ir.dependencies.materialFamilyIds.length ||
    usedMaterials.some((id, index) => id !== ir.dependencies.materialFamilyIds[index])
  ) {
    throw new MapIRValidationError(
      "$.dependencies.materialFamilyIds",
      "must exactly equal the resolved/rendered material-family IDs",
    );
  }
  if (
    usedPropKeys.length !== ir.dependencies.propPrefabKeys.length ||
    usedPropKeys.some((key, index) => key !== ir.dependencies.propPrefabKeys[index])
  ) {
    throw new MapIRValidationError(
      "$.dependencies.propPrefabKeys",
      "must exactly equal the materialized furnishing prop keys plus site prop keys",
    );
  }
}

/** Validate the closed materialized IR without normalizing or resolving assets. */
export function parseMapIRV1(value: unknown): MapIRV1 {
  assertPlainJsonTree(value, "$");
  const schemaErrors = semanticSchemaErrors("map-ir", value);
  if (schemaErrors.length > 0) {
    throw new MapIRValidationError("$", schemaErrors.join("; "));
  }
  const ir = value as MapIRV1;

  assertStableId(ir.roomId, "$.roomId");
  assertMapStorageWamPath(ir.wamPath, "$.wamPath");
  if (ir.wamPath !== `maps/${ir.roomId}.wam`) {
    throw new MapIRValidationError("$.wamPath", 'must equal "maps/<room id>.wam"');
  }
  assertOutputMetadata(ir.metadata.tmj, "$.metadata.tmj");
  assertOutputMetadata(ir.metadata.wam, "$.metadata.wam");
  if (
    ir.frame.coordinateSpace !== "room" ||
    ir.frame.frameId !== `room/${ir.roomId}` ||
    ir.frame.x !== 0 ||
    ir.frame.y !== 0
  ) {
    throw new MapIRValidationError(
      "$.frame",
      'must be the complete origin-zero "room/<room id>" frame',
    );
  }
  assertSameRoomFrame(
    { encoding: "row-spans-v1", frame: ir.frame, spans: [] },
    ir.frame,
    "$.frame",
  );
  assertSameRoomFrame(ir.boundary.collisionMask, ir.frame, "$.boundary.collisionMask.frame");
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
  if (!isDeepStrictEqual(ir.boundary, expectedBoundary)) {
    throw new MapIRValidationError(
      "$.boundary",
      "must exactly replay from its authored source fields and the complete room frame",
    );
  }
  const boundaryGateById =
    ir.boundary.kind === "materialized-sealed-perimeter-with-gates-v1"
      ? new Map(ir.boundary.gates.map((gate) => [gate.id, gate]))
      : new Map();

  if (ir.placedStructures.length < 1 || ir.placedStructures.length > MAX_STRUCTURAL_PLACEMENTS_V1) {
    throw new MapIRValidationError(
      "$.placedStructures",
      `must contain 1..${MAX_STRUCTURAL_PLACEMENTS_V1} structural placements`,
    );
  }
  assertSortedById(ir.placedStructures, "$.placedStructures");
  const placementById = new Map(ir.placedStructures.map((placement) => [placement.id, placement]));
  const materializedPlacementIds = new Set<string>();
  const seenUniquePrefabIds = new Set<string>();
  const priorStructuralOccupancies: Array<{
    index: number;
    mask: CellMaskV1;
    minimumSpacingTiles: number;
  }> = [];
  let fullFramePlacementCount = 0;
  let rectangularShellCount = 0;
  for (let index = 0; index < ir.placedStructures.length; index += 1) {
    const placement = ir.placedStructures[index]!;
    const path = `$.placedStructures[${index}]`;
    assertStableId(placement.requestId, `${path}.requestId`);
    assertStableId(placement.instanceKey, `${path}.instanceKey`);
    assertStableId(placement.prefabId, `${path}.prefabId`);
    const canonicalPrefab =
      placement.prefabId === RECT_ROOM_SHELL_PREFAB_V1.id
        ? RECT_ROOM_SHELL_PREFAB_V1
        : resolvePaneledHouseExteriorPrefab(placement.prefabId);
    if (
      canonicalPrefab?.placementRules.uniquePerRoom === true &&
      seenUniquePrefabIds.has(canonicalPrefab.id)
    ) {
      throw new MapIRValidationError(
        `${path}.prefabId`,
        `prefab ${JSON.stringify(canonicalPrefab.id)} is unique per room`,
      );
    }
    if (canonicalPrefab?.placementRules.uniquePerRoom === true) {
      seenUniquePrefabIds.add(canonicalPrefab.id);
    }
    const expectedPlacementId = materializedPlacementIdV1(
      placement.requestId,
      placement.instanceKey,
    );
    if (placement.id !== expectedPlacementId) {
      throw new MapIRValidationError(
        `${path}.id`,
        `must equal the materialized request/instance ID ${JSON.stringify(expectedPlacementId)}`,
      );
    }
    if (materializedPlacementIds.has(expectedPlacementId)) {
      throw new MapIRValidationError(`${path}.id`, "materialized placement IDs must be unique");
    }
    materializedPlacementIds.add(expectedPlacementId);
    if (
      placement.bounds.width < 1 ||
      placement.bounds.height < 1 ||
      placement.bounds.x < 0 ||
      placement.bounds.y < 0 ||
      placement.bounds.x + placement.bounds.width > ir.frame.width ||
      placement.bounds.y + placement.bounds.height > ir.frame.height
    ) {
      throw new MapIRValidationError(`${path}.bounds`, "must lie inside the complete room frame");
    }
    if (
      placement.bounds.x === ir.frame.x &&
      placement.bounds.y === ir.frame.y &&
      placement.bounds.width === ir.frame.width &&
      placement.bounds.height === ir.frame.height
    ) {
      fullFramePlacementCount += 1;
    }
    if (placement.prefabId === RECT_ROOM_SHELL_PREFAB_V1.id) rectangularShellCount += 1;
    if (placement.selectedVariant !== null) {
      throw new MapIRValidationError(
        `${path}.selectedVariant`,
        "must be null while variant planning is deferred",
      );
    }
    assertSortedBindings(placement.resolvedBindings, `${path}.resolvedBindings`);
    for (
      let bindingIndex = 0;
      bindingIndex < placement.resolvedBindings.length;
      bindingIndex += 1
    ) {
      const binding = placement.resolvedBindings[bindingIndex]!;
      if (binding.value.kind === "rect-shell-openings") {
        assertSortedById(
          binding.value.value,
          `${path}.resolvedBindings[${bindingIndex}].value.value`,
        );
      }
    }
    assertSortedUniqueStrings(placement.componentIds, `${path}.componentIds`);
    assertSortedUniqueStrings(placement.portInstanceIds, `${path}.portInstanceIds`);
    assertSortedUniqueStrings(
      placement.interactionAnchorInstanceIds,
      `${path}.interactionAnchorInstanceIds`,
    );
    for (const [name, mask] of Object.entries(placement.masks)) {
      if (name === "collisionOnlyReason") continue;
      assertSameRoomFrame(mask, ir.frame, `${path}.masks.${name}.frame`);
    }
    for (const prior of priorStructuralOccupancies) {
      if (cellMaskCellCount(cellMaskIntersection(placement.masks.occupancy, prior.mask)) !== 0) {
        throw new MapIRValidationError(
          `${path}.masks.occupancy`,
          `must be physically disjoint from $.placedStructures[${prior.index}].masks.occupancy`,
        );
      }
      if (canonicalPrefab !== undefined) {
        const minimumSpacingTiles = Math.max(
          canonicalPrefab.placementRules.minimumSpacingTiles,
          prior.minimumSpacingTiles,
        );
        if (
          violatesMinimumChebyshevGapV1(placement.masks.occupancy, prior.mask, minimumSpacingTiles)
        ) {
          throw new MapIRValidationError(
            `${path}.masks.occupancy`,
            `must leave at least ${minimumSpacingTiles} empty tile${minimumSpacingTiles === 1 ? "" : "s"} from $.placedStructures[${prior.index}] under Chebyshev spacing`,
          );
        }
      }
    }
    priorStructuralOccupancies.push({
      index,
      mask: placement.masks.occupancy,
      minimumSpacingTiles: canonicalPrefab?.placementRules.minimumSpacingTiles ?? 0,
    });
    if (
      cellMaskCellCount(placement.masks.collisionOnly) > 0 &&
      !placement.masks.collisionOnlyReason
    ) {
      throw new MapIRValidationError(
        `${path}.masks.collisionOnlyReason`,
        "is required for collision-only cells",
      );
    }
  }

  assertSortedById(ir.ports, "$.ports");
  const portById = new Map(ir.ports.map((port) => [port.id, port]));
  const portsByPlacement = new Map<string, string[]>();
  const priorPortThresholds: Array<{ index: number; mask: CellMaskV1 }> = [];
  for (let index = 0; index < ir.ports.length; index += 1) {
    const port = ir.ports[index]!;
    const path = `$.ports[${index}]`;
    assertStableId(port.placementId, `${path}.placementId`);
    assertStableId(port.localPortId, `${path}.localPortId`);
    const placement = placementById.get(port.placementId);
    if (!placement) {
      throw new MapIRValidationError(`${path}.placementId`, "references an unknown placement");
    }
    assertSameRoomFrame(port.thresholdMask, ir.frame, `${path}.thresholdMask.frame`);
    assertSameRoomFrame(port.passageMask, ir.frame, `${path}.passageMask.frame`);
    assertSameRoomFrame(port.approachMask, ir.frame, `${path}.approachMask.frame`);
    if (cellMaskCellCount(port.thresholdMask) !== port.widthTiles) {
      throw new MapIRValidationError(`${path}.thresholdMask`, "cell count must equal widthTiles");
    }
    for (const prior of priorPortThresholds) {
      if (cellMaskCellCount(cellMaskIntersection(port.thresholdMask, prior.mask)) !== 0) {
        throw new MapIRValidationError(
          `${path}.thresholdMask`,
          `must be disjoint from $.ports[${prior.index}].thresholdMask`,
        );
      }
    }
    priorPortThresholds.push({ index, mask: port.thresholdMask });
    if (
      cellMaskCellCount(port.passageMask) < port.widthTiles ||
      cellMaskCellCount(cellMaskDifference(port.thresholdMask, port.passageMask)) !== 0
    ) {
      throw new MapIRValidationError(
        `${path}.passageMask`,
        "must contain the complete threshold and at least widthTiles cells",
      );
    }
    const ids = portsByPlacement.get(port.placementId) ?? [];
    ids.push(port.id);
    portsByPlacement.set(port.placementId, ids);
  }
  for (const [index, placement] of ir.placedStructures.entries()) {
    const actual = portsByPlacement.get(placement.id) ?? [];
    if (
      actual.length !== placement.portInstanceIds.length ||
      actual.some((id, portIndex) => id !== placement.portInstanceIds[portIndex])
    ) {
      throw new MapIRValidationError(
        `$.placedStructures[${index}].portInstanceIds`,
        "must exactly name the materialized ports for this placement",
      );
    }
  }

  if (ir.starts.length !== 1 || ir.starts[0]?.isDefault !== true) {
    throw new MapIRValidationError("$.starts", "must contain exactly one default start");
  }
  assertSortedById(ir.starts, "$.starts");
  const startById = new Map(ir.starts.map((start) => [start.id, start]));
  for (let index = 0; index < ir.starts.length; index += 1) {
    const start = ir.starts[index]!;
    assertSameRoomFrame(start.mask, ir.frame, `$.starts[${index}].mask.frame`);
    if (cellMaskCellCount(start.mask) === 0) {
      throw new MapIRValidationError(`$.starts[${index}].mask`, "must not be empty");
    }
  }

  assertSortedById(ir.endpoints, "$.endpoints");
  const endpointById = new Map(ir.endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const endpointIdByBoundaryGateId = new Map<string, string>();
  for (let index = 0; index < ir.endpoints.length; index += 1) {
    const endpoint = ir.endpoints[index]!;
    const path = `$.endpoints[${index}]`;
    assertEndpointRoleClosure(endpoint, path);
    if (endpoint.trigger !== null) {
      assertAreaName(endpoint.trigger.triggerName, `${path}.trigger.triggerName`);
      if (
        endpoint.trigger.emissionTargets.wam === null &&
        endpoint.trigger.emissionTargets.tmj === null
      ) {
        throw new MapIRValidationError(
          `${path}.trigger.emissionTargets`,
          "must select at least one output target",
        );
      }
      if (
        endpoint.trigger.wamProperties.length !== 1 ||
        endpoint.trigger.wamProperties[0]?.kind !== "external-exit"
      ) {
        throw new MapIRValidationError(
          `${path}.trigger.wamProperties`,
          "trigger-bearing endpoints require exactly one external-exit property",
        );
      }
    }
    if (endpoint.arrival?.kind === "named-wam-start") {
      assertAreaName(endpoint.arrival.arrivalTargetName, `${path}.arrival.arrivalTargetName`);
      if (
        endpoint.arrival.wamProperties.length !== 1 ||
        endpoint.arrival.wamProperties[0]?.kind !== "start" ||
        endpoint.arrival.wamProperties[0].isDefault !== false
      ) {
        throw new MapIRValidationError(
          `${path}.arrival.wamProperties`,
          "named WAM arrivals require exactly one non-default start property",
        );
      }
    } else if (endpoint.arrival?.kind === "default-start") {
      assertStableId(endpoint.arrival.startId, `${path}.arrival.startId`);
      const start = startById.get(endpoint.arrival.startId);
      if (!start?.isDefault) {
        throw new MapIRValidationError(
          `${path}.arrival.startId`,
          "must reference the room's default start",
        );
      }
    }
    if (endpoint.sourcePortInstanceId === null) {
      if ("sourceBoundaryGateId" in endpoint) {
        const gate = boundaryGateById.get(endpoint.sourceBoundaryGateId);
        if (!gate) {
          throw new MapIRValidationError(
            `${path}.sourceBoundaryGateId`,
            "references an unknown materialized boundary gate",
          );
        }
        if (
          endpoint.role !== "exit" ||
          endpoint.arrival !== null ||
          endpoint.trigger === null ||
          !cellMaskEquals(endpoint.trigger.triggerMask, gate.thresholdMask) ||
          !cellMaskEquals(endpoint.trigger.approachMask, gate.approachMask)
        ) {
          throw new MapIRValidationError(
            path,
            "must exactly use its boundary gate threshold and approach as an exit trigger",
          );
        }
        if (
          !Number.isSafeInteger(endpoint.minimumWidthTiles) ||
          endpoint.minimumWidthTiles < 1 ||
          endpoint.minimumWidthTiles > gate.widthTiles
        ) {
          throw new MapIRValidationError(
            `${path}.minimumWidthTiles`,
            "must be an integer no larger than its source boundary gate width",
          );
        }
        if (endpointIdByBoundaryGateId.has(gate.id)) {
          throw new MapIRValidationError(
            `${path}.sourceBoundaryGateId`,
            "a materialized boundary gate may own only one endpoint",
          );
        }
        endpointIdByBoundaryGateId.set(gate.id, endpoint.id);
        continue;
      }
      if (
        endpoint.role !== "entry" ||
        endpoint.trigger !== null ||
        endpoint.arrival?.kind !== "default-start"
      ) {
        throw new MapIRValidationError(
          path,
          "only a default-start entry endpoint may omit sourcePortInstanceId",
        );
      }
      if (
        !Number.isSafeInteger(endpoint.minimumWidthTiles) ||
        endpoint.minimumWidthTiles < 1 ||
        endpoint.minimumWidthTiles > 16
      ) {
        throw new MapIRValidationError(`${path}.minimumWidthTiles`, "must be an integer in 1..16");
      }
      continue;
    }
    const port = portById.get(endpoint.sourcePortInstanceId);
    if (!port) {
      throw new MapIRValidationError(
        `${path}.sourcePortInstanceId`,
        "references an unknown materialized port",
      );
    }
    if (
      !Number.isSafeInteger(endpoint.minimumWidthTiles) ||
      endpoint.minimumWidthTiles < 1 ||
      endpoint.minimumWidthTiles > port.widthTiles
    ) {
      throw new MapIRValidationError(
        `${path}.minimumWidthTiles`,
        "must be an integer no larger than its source port width",
      );
    }
    if (endpoint.trigger !== null) {
      assertSameRoomFrame(endpoint.trigger.triggerMask, ir.frame, `${path}.trigger.triggerMask`);
      assertSameRoomFrame(endpoint.trigger.approachMask, ir.frame, `${path}.trigger.approachMask`);
      if (
        !cellMaskEquals(endpoint.trigger.triggerMask, port.thresholdMask) ||
        !cellMaskEquals(endpoint.trigger.approachMask, port.approachMask)
      ) {
        throw new MapIRValidationError(
          `${path}.trigger`,
          "must use the authoritative source-port threshold and approach masks",
        );
      }
    }
    if (endpoint.arrival?.kind === "named-wam-start") {
      assertSameRoomFrame(endpoint.arrival.arrivalMask, ir.frame, `${path}.arrival.arrivalMask`);
      assertSameRoomFrame(endpoint.arrival.approachMask, ir.frame, `${path}.arrival.approachMask`);
      if (
        !cellMaskEquals(
          endpoint.arrival.arrivalMask,
          endpoint.arrival.sourcePart === "approach"
            ? approachArrivalMaskV1(port)
            : port.thresholdMask,
        ) ||
        !cellMaskEquals(endpoint.arrival.approachMask, port.approachMask)
      ) {
        throw new MapIRValidationError(
          `${path}.arrival`,
          "must use the authoritative source-port threshold and approach masks",
        );
      }
    }
  }

  assertSortedById(ir.externalConnections, "$.externalConnections");
  const connectedEndpoints = new Set<string>();
  for (let index = 0; index < ir.externalConnections.length; index += 1) {
    const connection = ir.externalConnections[index]!;
    const path = `$.externalConnections[${index}]`;
    if (connection.fromRoomId !== ir.roomId) {
      throw new MapIRValidationError(`${path}.fromRoomId`, "must equal the MapIR roomId");
    }
    assertAreaName(connection.fromTriggerName, `${path}.fromTriggerName`);
    assertAreaName(connection.targetArrivalName, `${path}.targetArrivalName`, true);
    const endpoint = endpointById.get(connection.fromEndpointId);
    if (!endpoint?.trigger) {
      throw new MapIRValidationError(
        `${path}.fromEndpointId`,
        "must reference a trigger-bearing materialized endpoint",
      );
    }
    if (connection.fromTriggerName !== endpoint.trigger.triggerName) {
      throw new MapIRValidationError(
        `${path}.fromTriggerName`,
        "must equal the referenced endpoint triggerName",
      );
    }
    if (
      endpoint.trigger.emissionTargets.wam === null ||
      endpoint.trigger.wamProperties.length !== 1 ||
      endpoint.trigger.wamProperties[0]?.kind !== "external-exit"
    ) {
      throw new MapIRValidationError(
        `${path}.fromEndpointId`,
        "must reference a trigger emitting one WAM area with exactly one external-exit property",
      );
    }
    if (connectedEndpoints.has(connection.fromEndpointId)) {
      throw new MapIRValidationError(
        `${path}.fromEndpointId`,
        "may have only one external connection in this slice",
      );
    }
    connectedEndpoints.add(connection.fromEndpointId);
    assertMapStorageWamPath(connection.targetWamPath, `${path}.targetWamPath`);
    if (connection.targetWamPath !== `maps/${connection.toRoomId}.wam`) {
      throw new MapIRValidationError(
        `${path}.targetWamPath`,
        'must equal "maps/<target room id>.wam"',
      );
    }
    const expectedRelativeUrl = deriveRelativeExitUrlV1(ir.wamPath, connection.targetWamPath);
    if (connection.relativeExitUrl !== expectedRelativeUrl) {
      throw new MapIRValidationError(
        `${path}.relativeExitUrl`,
        `must be the derived relative WAM link ${JSON.stringify(expectedRelativeUrl)}`,
      );
    }
  }
  for (const endpoint of ir.endpoints) {
    if (
      endpoint.trigger?.wamProperties.some((property) => property.kind === "external-exit") &&
      !connectedEndpoints.has(endpoint.id)
    ) {
      throw new MapIRValidationError(
        "$.externalConnections",
        `must materialize external-exit endpoint ${JSON.stringify(endpoint.id)}`,
      );
    }
  }
  for (const gate of boundaryGateById.values()) {
    const endpointId = endpointIdByBoundaryGateId.get(gate.id);
    if (gate.requiredConnection && endpointId === undefined) {
      throw new MapIRValidationError(
        "$.endpoints",
        `required boundary gate ${JSON.stringify(gate.id)} must own exactly one exit endpoint`,
      );
    }
    if (
      gate.requiredConnection &&
      endpointId !== undefined &&
      !connectedEndpoints.has(endpointId)
    ) {
      throw new MapIRValidationError(
        "$.externalConnections",
        `required boundary gate ${JSON.stringify(gate.id)} must own exactly one external connection`,
      );
    }
  }

  const renderIds = new Set<string>();
  let previousRender: MapIRRenderContributionV1 | undefined;
  for (let index = 0; index < ir.renderContributions.length; index += 1) {
    const contribution = ir.renderContributions[index]!;
    const path = `$.renderContributions[${index}]`;
    assertStableId(contribution.id, `${path}.id`);
    if (renderIds.has(contribution.id)) {
      throw new MapIRValidationError(`${path}.id`, "must be unique");
    }
    renderIds.add(contribution.id);
    if (
      previousRender &&
      (previousRender.order > contribution.order ||
        (previousRender.order === contribution.order &&
          compareUtf8(previousRender.id, contribution.id) >= 0))
    ) {
      throw new MapIRValidationError(
        "$.renderContributions",
        "must be sorted by order then unsigned UTF-8 ID",
      );
    }
    previousRender = contribution;
    const placement = placementById.get(contribution.sourcePlacementId);
    if (!placement) {
      throw new MapIRValidationError(
        `${path}.sourcePlacementId`,
        "references an unknown placement",
      );
    }
    if (!placement.componentIds.includes(contribution.sourceComponentId)) {
      throw new MapIRValidationError(
        `${path}.sourceComponentId`,
        "does not name a component on the source placement",
      );
    }
    if (
      contribution.depth.kind === "room-row" &&
      (contribution.depth.row < 0 || contribution.depth.row >= ir.frame.height)
    ) {
      throw new MapIRValidationError(`${path}.depth.row`, "must lie inside the room frame");
    }
    assertSameRoomFrame(contribution.mask, ir.frame, `${path}.mask.frame`);
    if (contribution.projectedFace !== null) {
      if (
        contribution.projectedFace.kind !== "south-facing-wall-v1" ||
        (contribution.projectedFace.placement !== "in-band" &&
          contribution.projectedFace.placement !== "overhang") ||
        !Number.isSafeInteger(contribution.projectedFace.rowCount) ||
        contribution.projectedFace.rowCount < 1
      ) {
        throw new MapIRValidationError(
          `${path}.projectedFace`,
          "must carry a valid south-facing wall projection descriptor",
        );
      }
      if (contribution.band !== "structures") {
        throw new MapIRValidationError(
          `${path}.projectedFace`,
          "is supported only on structures-band contributions",
        );
      }
      assertSameRoomFrame(
        contribution.projectedFace.mask,
        ir.frame,
        `${path}.projectedFace.mask.frame`,
      );
      if (
        cellMaskCellCount(
          cellMaskIntersection(contribution.mask, contribution.projectedFace.mask),
        ) !== 0
      ) {
        throw new MapIRValidationError(
          `${path}.projectedFace.mask`,
          "must be disjoint from the primary render mask",
        );
      }
    }
  }

  assertSortedById(ir.circulationSpines, "$.circulationSpines");
  for (let index = 0; index < ir.circulationSpines.length; index += 1) {
    const spine = ir.circulationSpines[index]!;
    const path = `$.circulationSpines[${index}]`;
    assertSameRoomFrame(spine.mask, ir.frame, `${path}.mask.frame`);
    if (cellMaskCellCount(spine.mask) === 0) {
      throw new MapIRValidationError(`${path}.mask`, "must not be empty");
    }
    assertSortedUniqueStrings(spine.startIds, `${path}.startIds`);
    assertSortedUniqueStrings(spine.endpointIds, `${path}.endpointIds`);
    if (spine.startIds.length === 0 || spine.endpointIds.length === 0) {
      throw new MapIRValidationError(
        path,
        "must name at least one start and one materialized endpoint",
      );
    }
    for (const [startIndex, startId] of spine.startIds.entries()) {
      if (!startById.has(startId)) {
        throw new MapIRValidationError(
          `${path}.startIds[${startIndex}]`,
          "references an unknown room start",
        );
      }
    }
    for (const [endpointIndex, endpointId] of spine.endpointIds.entries()) {
      if (!endpointById.get(endpointId)?.sourcePortInstanceId) {
        throw new MapIRValidationError(
          `${path}.endpointIds[${endpointIndex}]`,
          "must reference a placement-port endpoint",
        );
      }
    }
  }

  const zoneIds = new Set<string>();
  const zonePlanningOrders = new Set<number>();
  const zonePlacementIds = new Set<string>();
  const priorZones: MapIRFurnishingZoneV1[] = [];
  let previousZone: MapIRFurnishingZoneV1 | undefined;
  if (
    ir.furnishingZones.length > 0 &&
    (ir.placedStructures.length !== 1 || rectangularShellCount !== 1)
  ) {
    throw new MapIRValidationError(
      "$.furnishingZones",
      "furnishing requires the room's sole structural placement to be a rectangular shell",
    );
  }
  for (let index = 0; index < ir.furnishingZones.length; index += 1) {
    const zone = ir.furnishingZones[index]!;
    const path = `$.furnishingZones[${index}]`;
    assertStableId(zone.id, `${path}.id`);
    if (zoneIds.has(zone.id)) {
      throw new MapIRValidationError(`${path}.id`, "must be unique");
    }
    zoneIds.add(zone.id);
    if (
      !Number.isSafeInteger(zone.planningOrder) ||
      zone.planningOrder < 0 ||
      zonePlanningOrders.has(zone.planningOrder)
    ) {
      throw new MapIRValidationError(
        `${path}.planningOrder`,
        "must be a unique non-negative safe integer",
      );
    }
    zonePlanningOrders.add(zone.planningOrder);
    if (
      previousZone &&
      (previousZone.planningOrder > zone.planningOrder ||
        (previousZone.planningOrder === zone.planningOrder &&
          compareUtf8(previousZone.id, zone.id) >= 0))
    ) {
      throw new MapIRValidationError(
        "$.furnishingZones",
        "must be sorted by planningOrder then unsigned UTF-8 ID",
      );
    }
    previousZone = zone;
    assertRectInsideFrame(zone.rect, ir.frame, `${path}.rect`);
    assertRectInsideFrame(zone.navigationDomain, ir.frame, `${path}.navigationDomain`);
    if (
      zone.rect.x < zone.navigationDomain.x ||
      zone.rect.y < zone.navigationDomain.y ||
      zone.rect.x + zone.rect.width > zone.navigationDomain.x + zone.navigationDomain.width ||
      zone.rect.y + zone.rect.height > zone.navigationDomain.y + zone.navigationDomain.height
    ) {
      throw new MapIRValidationError(
        `${path}.rect`,
        "must lie inside the whole-room navigation domain",
      );
    }
    for (const prior of priorZones) {
      const overlaps =
        zone.rect.x < prior.rect.x + prior.rect.width &&
        prior.rect.x < zone.rect.x + zone.rect.width &&
        zone.rect.y < prior.rect.y + prior.rect.height &&
        prior.rect.y < zone.rect.y + zone.rect.height;
      if (overlaps) {
        throw new MapIRValidationError(
          `${path}.rect`,
          `must not overlap furnishing zone ${JSON.stringify(prior.id)}`,
        );
      }
    }
    priorZones.push(zone);
    assertDisplayText(zone.seed, `${path}.seed`, 1, 400);
    if (zone.wallProjectionMode !== undefined && zone.wallProjectionMode !== "curated-overlap-v1") {
      throw new MapIRValidationError(
        `${path}.wallProjectionMode`,
        'when present, must equal "curated-overlap-v1"',
      );
    }
    const overrideMode = zone.overrides.mode ?? "augment";
    if (overrideMode !== "augment" && overrideMode !== "exact") {
      throw new MapIRValidationError(`${path}.overrides.mode`, 'must equal "augment" or "exact"');
    }
    assertSortedUniquePropKeys(zone.overrides.include, `${path}.overrides.include`);
    assertSortedUniquePropKeys(zone.overrides.exclude, `${path}.overrides.exclude`);
    if (
      overrideMode === "exact" &&
      (zone.overrides.include.length > 0 || zone.overrides.exclude.length > 0)
    ) {
      throw new MapIRValidationError(
        `${path}.overrides`,
        "exact furnishing mode requires empty include and exclude overrides",
      );
    }
    const authoredPlacementIds = new Set<string>();
    for (let placeIndex = 0; placeIndex < zone.overrides.place.length; placeIndex += 1) {
      const placement = zone.overrides.place[placeIndex]!;
      const placePath = `${path}.overrides.place[${placeIndex}]`;
      if (overrideMode === "exact" && placement.id === undefined) {
        throw new MapIRValidationError(`${placePath}.id`, "is required in exact furnishing mode");
      }
      if (placement.id !== undefined) {
        assertStableId(placement.id, `${placePath}.id`);
        if (authoredPlacementIds.has(placement.id)) {
          throw new MapIRValidationError(`${placePath}.id`, "must be unique in the zone");
        }
      }
      if (overrideMode === "exact" && placement.hostPlacementId === undefined) {
        throw new MapIRValidationError(
          `${placePath}.hostPlacementId`,
          "must explicitly name an earlier host or be null in exact furnishing mode",
        );
      }
      if (typeof placement.hostPlacementId === "string") {
        assertStableId(placement.hostPlacementId, `${placePath}.hostPlacementId`);
        if (!authoredPlacementIds.has(placement.hostPlacementId)) {
          throw new MapIRValidationError(
            `${placePath}.hostPlacementId`,
            "must reference an earlier authored placement in the same zone",
          );
        }
      }
      assertPropKey(placement.propKey, `${placePath}.propKey`);
      if (!Number.isSafeInteger(placement.x) || !Number.isSafeInteger(placement.yBase)) {
        throw new MapIRValidationError(placePath, "x and yBase must be safe integers");
      }
      if (placement.id !== undefined) authoredPlacementIds.add(placement.id);
    }
    assertSortedById(zone.supports, `${path}.supports`);
    for (let supportIndex = 0; supportIndex < zone.supports.length; supportIndex += 1) {
      const support = zone.supports[supportIndex]!;
      const supportPath = `${path}.supports[${supportIndex}]`;
      const sourcePlacement = placementById.get(support.sourcePlacementId);
      if (sourcePlacement === undefined) {
        throw new MapIRValidationError(
          `${supportPath}.sourcePlacementId`,
          "references an unknown structural placement",
        );
      }
      if (
        support.sourceComponentId !== undefined &&
        support.sourceComponentId !== "shell-partitions"
      ) {
        throw new MapIRValidationError(
          `${supportPath}.sourceComponentId`,
          'when present, must equal "shell-partitions"; omission means "wall"',
        );
      }
      const sourceComponentId = support.sourceComponentId ?? "wall";
      if (!sourcePlacement.componentIds.includes(sourceComponentId)) {
        throw new MapIRValidationError(
          `${supportPath}.sourceComponentId`,
          `references missing source component ${JSON.stringify(sourceComponentId)}`,
        );
      }
      if (support.side !== "north") {
        throw new MapIRValidationError(`${supportPath}.side`, 'must equal "north"');
      }
      if (!Number.isSafeInteger(support.mountRow) || support.mountRow < 0) {
        throw new MapIRValidationError(
          `${supportPath}.mountRow`,
          "must be a non-negative safe integer",
        );
      }
      assertSameRoomFrame(support.wallMask, ir.frame, `${supportPath}.wallMask.frame`);
    }
    if (authoredPlacementIds.size === 0) {
      assertSortedById(zone.placements, `${path}.placements`);
    }
    const currentZonePlacementIds = new Set<string>();
    for (let placementIndex = 0; placementIndex < zone.placements.length; placementIndex += 1) {
      const placement = zone.placements[placementIndex]!;
      const placementPath = `${path}.placements[${placementIndex}]`;
      assertStableId(placement.id, `${placementPath}.id`);
      if (zonePlacementIds.has(placement.id)) {
        throw new MapIRValidationError(`${placementPath}.id`, "must be globally unique");
      }
      zonePlacementIds.add(placement.id);
      assertPropKey(placement.propKey, `${placementPath}.propKey`);
      if (!Number.isSafeInteger(placement.x) || !Number.isSafeInteger(placement.yBase)) {
        throw new MapIRValidationError(
          placementPath,
          "x and yBase must be safe integer room coordinates",
        );
      }
      if (
        placement.hostPlacementId !== null &&
        !currentZonePlacementIds.has(placement.hostPlacementId)
      ) {
        throw new MapIRValidationError(
          `${placementPath}.hostPlacementId`,
          "must reference an earlier placement in the same zone",
        );
      }
      currentZonePlacementIds.add(placement.id);
      assertSameRoomFrame(
        placement.collisionMask,
        ir.frame,
        `${placementPath}.collisionMask.frame`,
      );
      assertSameRoomFrame(placement.visualMask, ir.frame, `${placementPath}.visualMask.frame`);
      if (cellMaskCellCount(placement.visualMask) === 0) {
        throw new MapIRValidationError(
          `${placementPath}.visualMask`,
          "must claim at least one rendered cell",
        );
      }
    }
    for (let skippedIndex = 0; skippedIndex < zone.skipped.length; skippedIndex += 1) {
      const skipped = zone.skipped[skippedIndex]!;
      assertDisplayText(skipped.key, `${path}.skipped[${skippedIndex}].key`, 1, 160);
      assertDisplayText(skipped.reason, `${path}.skipped[${skippedIndex}].reason`, 1, 400);
    }
    assertSameRoomFrame(zone.collisionMask, ir.frame, `${path}.collisionMask.frame`);
    assertSameRoomFrame(zone.visualMask, ir.frame, `${path}.visualMask.frame`);
    const placementCollision = unionMasks(
      ir.frame,
      zone.placements.map((placement) => placement.collisionMask),
    );
    const placementVisual = unionMasks(
      ir.frame,
      zone.placements.map((placement) => placement.visualMask),
    );
    if (
      !cellMaskEquals(zone.collisionMask, placementCollision) ||
      !cellMaskEquals(zone.visualMask, placementVisual)
    ) {
      throw new MapIRValidationError(
        path,
        "zone collision and visual masks must exactly union their placement claims",
      );
    }
  }
  for (const [name, mask] of Object.entries(ir.spatial)) {
    assertSameRoomFrame(mask, ir.frame, `$.spatial.${name}.frame`);
  }
  try {
    validateGroundSurfacePatchesV1(ir.terrain, ir.frame, "$.terrain");
  } catch (error) {
    throw new MapIRValidationError(
      "$.terrain",
      error instanceof Error ? error.message : String(error),
    );
  }
  if (ir.routes.length > 0 && ir.terrain.length === 0) {
    throw new MapIRValidationError(
      "$.routes",
      "a materialized ground route requires a complete authored terrain surface",
    );
  }
  if (ir.terrain.length === 0) {
    if (
      ir.placedStructures.length !== 1 ||
      rectangularShellCount !== 1 ||
      fullFramePlacementCount !== 1
    ) {
      throw new MapIRValidationError(
        "$.placedStructures",
        "terrain-free rooms require exactly one full-frame rectangular shell",
      );
    }
  } else if (fullFramePlacementCount !== 0) {
    throw new MapIRValidationError(
      "$.placedStructures",
      "terrain-backed rooms prohibit full-frame structural placements",
    );
  }
  if (ir.hydrology.length > 1) {
    throw new MapIRValidationError(
      "$.hydrology",
      "T4 supports at most one materialized impassable water body",
    );
  }
  if (ir.hydrology.length > 0 && ir.terrain.length === 0) {
    throw new MapIRValidationError(
      "$.hydrology",
      "a materialized water body requires complete authored ground beneath it",
    );
  }
  assertSortedById(ir.hydrology, "$.hydrology");
  const hydrologySurfaceOwnerById = new Map<string, string>();
  for (let index = 0; index < ir.hydrology.length; index += 1) {
    const body = ir.hydrology[index]!;
    const path = `$.hydrology[${index}]`;
    if (body.kind !== "materialized-impassable-water-body-v1") {
      throw new MapIRValidationError(
        `${path}.kind`,
        'must equal "materialized-impassable-water-body-v1"',
      );
    }
    if (Buffer.byteLength(body.id, "utf8") > MAX_WATER_BODY_ID_UTF8_BYTES) {
      throw new MapIRValidationError(
        `${path}.id`,
        `must contain 1..${MAX_WATER_BODY_ID_UTF8_BYTES} UTF-8 bytes so its generated surface ID remains stable-ID-valid`,
      );
    }
    assertStableId(body.materialFamilyId, `${path}.materialFamilyId`);
    if (!Number.isSafeInteger(body.priority)) {
      throw new MapIRValidationError(`${path}.priority`, "must be a safe integer");
    }
    assertSameRoomFrame(body.waterMask, ir.frame, `${path}.waterMask.frame`);
    assertSameRoomFrame(body.collisionMask, ir.frame, `${path}.collisionMask.frame`);
    assertSameRoomFrame(
      body.surfacePatch.renderMask,
      ir.frame,
      `${path}.surfacePatch.renderMask.frame`,
    );
    let plan: ReturnType<typeof planImpassableWaterBodyV1>;
    try {
      plan = planImpassableWaterBodyV1({
        frame: ir.frame,
        waterMask: body.waterMask,
      });
    } catch (error) {
      throw new MapIRValidationError(
        `${path}.waterMask`,
        error instanceof Error ? error.message : String(error),
      );
    }
    if (
      !cellMaskEquals(body.collisionMask, plan.collisionMask) ||
      !cellMaskEquals(body.surfacePatch.renderMask, plan.renderMask) ||
      !isDeepStrictEqual(body.surfacePatch.geometry, {
        kind: "corner-vertex-mask",
        vertices: plan.surfaceVertices,
      })
    ) {
      throw new MapIRValidationError(
        path,
        "collision and water-surface geometry must exactly derive from the authored water mask",
      );
    }
    if (
      body.surfacePatch.id !== materializedWaterBodySurfaceIdV1(body.id) ||
      body.surfacePatch.band !== "water" ||
      body.surfacePatch.materialFamilyId !== body.materialFamilyId ||
      body.surfacePatch.priority !== body.priority
    ) {
      throw new MapIRValidationError(
        `${path}.surfacePatch`,
        "must retain the generated ID, water band, material family, and priority",
      );
    }
    for (const [placementIndex, placement] of ir.placedStructures.entries()) {
      const boundsMask = placementBoundsMask(ir.frame, placement.bounds);
      if (cellMaskCellCount(cellMaskIntersection(body.surfacePatch.renderMask, boundsMask)) !== 0) {
        throw new MapIRValidationError(
          `${path}.waterMask`,
          `must leave its complete transition render mask outside structural placement at $.placedStructures[${placementIndex}]`,
        );
      }
    }
    const generatedSurfaceId = materializedWaterBodySurfaceIdV1(body.id);
    const conflictingTerrainIndex = ir.terrain.findIndex(
      (patch) => patch.id === generatedSurfaceId,
    );
    if (conflictingTerrainIndex !== -1) {
      throw new MapIRValidationError(
        `$.terrain[${conflictingTerrainIndex}].id`,
        `must not equal generated hydrology surface ID ${JSON.stringify(generatedSurfaceId)}`,
      );
    }
    hydrologySurfaceOwnerById.set(generatedSurfaceId, `hydrology body ${JSON.stringify(body.id)}`);
  }

  if (ir.elevation.length > 1) {
    throw new MapIRValidationError(
      "$.elevation",
      "T5 supports at most one materialized impassable cliff mass",
    );
  }
  assertSortedById(ir.elevation, "$.elevation");
  const elevationSurfaceOwnerById = new Map<string, string>();
  for (let index = 0; index < ir.elevation.length; index += 1) {
    const mass = ir.elevation[index]!;
    const path = `$.elevation[${index}]`;
    if (mass.kind !== "materialized-impassable-cliff-mass-v1") {
      throw new MapIRValidationError(
        `${path}.kind`,
        'must equal "materialized-impassable-cliff-mass-v1"',
      );
    }
    if (Buffer.byteLength(mass.id, "utf8") > MAX_CLIFF_MASS_ID_UTF8_BYTES) {
      throw new MapIRValidationError(
        `${path}.id`,
        `must contain 1..${MAX_CLIFF_MASS_ID_UTF8_BYTES} UTF-8 bytes so its generated surface ID remains stable-ID-valid`,
      );
    }
    assertStableId(mass.materialFamilyId, `${path}.materialFamilyId`);
    if (!Number.isSafeInteger(mass.priority)) {
      throw new MapIRValidationError(`${path}.priority`, "must be a safe integer");
    }
    assertSameRoomFrame(mass.cliffMask, ir.frame, `${path}.cliffMask.frame`);
    assertSameRoomFrame(mass.collisionMask, ir.frame, `${path}.collisionMask.frame`);
    assertSameRoomFrame(
      mass.surfacePatch.renderMask,
      ir.frame,
      `${path}.surfacePatch.renderMask.frame`,
    );
    let plan: ReturnType<typeof planImpassableCliffMassV1>;
    try {
      plan = planImpassableCliffMassV1({
        frame: ir.frame,
        cliffMask: mass.cliffMask,
        ...(mass.faceProjection === undefined
          ? {}
          : {
              faceProjection: {
                kind: mass.faceProjection.kind,
                placement: mass.faceProjection.placement,
                rowCount: mass.faceProjection.rowCount,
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
    } catch (error) {
      throw new MapIRValidationError(
        `${path}.cliffMask`,
        error instanceof Error ? error.message : String(error),
      );
    }
    if (
      !cellMaskEquals(mass.collisionMask, plan.collisionMask) ||
      !cellMaskEquals(mass.surfacePatch.renderMask, plan.renderMask) ||
      !isDeepStrictEqual(mass.surfacePatch.geometry, {
        kind: "corner-vertex-mask",
        vertices: plan.surfaceVertices,
      }) ||
      !isDeepStrictEqual(mass.faceProjection, plan.faceProjection)
    ) {
      throw new MapIRValidationError(
        path,
        "collision and cliff-surface geometry must exactly derive from the authored cliff mask, including any optional face projection",
      );
    }
    if (
      mass.surfacePatch.id !== materializedCliffMassSurfaceIdV1(mass.id) ||
      mass.surfacePatch.band !== "paths" ||
      mass.surfacePatch.materialFamilyId !== mass.materialFamilyId ||
      mass.surfacePatch.priority !== mass.priority
    ) {
      throw new MapIRValidationError(
        `${path}.surfacePatch`,
        "must retain the generated ID, paths band, material family, and priority",
      );
    }
    for (const [placementIndex, placement] of ir.placedStructures.entries()) {
      const boundsMask = placementBoundsMask(ir.frame, placement.bounds);
      if (cellMaskCellCount(cellMaskIntersection(mass.surfacePatch.renderMask, boundsMask)) !== 0) {
        throw new MapIRValidationError(
          `${path}.cliffMask`,
          `must leave its complete transition render mask outside structural placement at $.placedStructures[${placementIndex}]`,
        );
      }
      if (
        cellMaskCellCount(cellMaskIntersection(mass.collisionMask, placement.masks.clearance)) !== 0
      ) {
        throw new MapIRValidationError(
          `${path}.cliffMask`,
          `collision must remain outside structural clearance at $.placedStructures[${placementIndex}]`,
        );
      }
    }
    for (const [bodyIndex, body] of ir.hydrology.entries()) {
      if (
        cellMaskCellCount(cellMaskIntersection(mass.cliffMask, body.waterMask)) !== 0 ||
        cellMaskCellCount(cellMaskIntersection(mass.cliffMask, body.surfacePatch.renderMask)) !==
          0 ||
        cellMaskCellCount(cellMaskIntersection(mass.surfacePatch.renderMask, body.waterMask)) !==
          0 ||
        cellMaskCellCount(
          cellMaskIntersection(mass.surfacePatch.renderMask, body.surfacePatch.renderMask),
        ) !== 0
      ) {
        throw new MapIRValidationError(
          `${path}.cliffMask`,
          `physical and render authority must be disjoint from hydrology at $.hydrology[${bodyIndex}]`,
        );
      }
    }
    for (const [startIndex, start] of ir.starts.entries()) {
      if (cellMaskCellCount(cellMaskIntersection(mass.collisionMask, start.mask)) !== 0) {
        throw new MapIRValidationError(
          `${path}.cliffMask`,
          `collision must remain outside room start at $.starts[${startIndex}]`,
        );
      }
    }
    for (const [portIndex, port] of ir.ports.entries()) {
      if (cellMaskCellCount(cellMaskIntersection(mass.collisionMask, port.approachMask)) !== 0) {
        throw new MapIRValidationError(
          `${path}.cliffMask`,
          `collision must remain outside port approach at $.ports[${portIndex}]`,
        );
      }
    }
    for (const [spineIndex, spine] of ir.circulationSpines.entries()) {
      if (cellMaskCellCount(cellMaskIntersection(mass.collisionMask, spine.mask)) !== 0) {
        throw new MapIRValidationError(
          `${path}.cliffMask`,
          `collision must remain outside circulation clearance at $.circulationSpines[${spineIndex}]`,
        );
      }
    }
    const generatedSurfaceId = materializedCliffMassSurfaceIdV1(mass.id);
    const conflictingTerrainIndex = ir.terrain.findIndex(
      (patch) => patch.id === generatedSurfaceId,
    );
    if (conflictingTerrainIndex !== -1) {
      throw new MapIRValidationError(
        `$.terrain[${conflictingTerrainIndex}].id`,
        `must not equal generated elevation surface ID ${JSON.stringify(generatedSurfaceId)}`,
      );
    }
    const conflictingHydrologyOwner = hydrologySurfaceOwnerById.get(generatedSurfaceId);
    if (conflictingHydrologyOwner !== undefined) {
      throw new MapIRValidationError(
        `${path}.surfacePatch.id`,
        `must not conflict with ${conflictingHydrologyOwner}`,
      );
    }
    elevationSurfaceOwnerById.set(generatedSurfaceId, `elevation mass ${JSON.stringify(mass.id)}`);
  }

  assertSortedById(ir.sitePropClusters, "$.sitePropClusters");
  const priorSitePropVisuals: Array<{ id: string; mask: CellMaskV1 }> = [];
  const sitePropPlacementIds = new Set<string>();
  for (let clusterIndex = 0; clusterIndex < ir.sitePropClusters.length; clusterIndex += 1) {
    const cluster = ir.sitePropClusters[clusterIndex]!;
    const path = `$.sitePropClusters[${clusterIndex}]`;
    if (cluster.kind !== "materialized-anchored-site-prop-cluster-v1") {
      throw new MapIRValidationError(
        `${path}.kind`,
        'must equal "materialized-anchored-site-prop-cluster-v1"',
      );
    }
    assertSortedById(cluster.placements, `${path}.placements`);
    assertSameRoomFrame(
      cluster.anchor.authorityMask,
      ir.frame,
      `${path}.anchor.authorityMask.frame`,
    );
    assertSameRoomFrame(cluster.collisionMask, ir.frame, `${path}.collisionMask.frame`);
    assertSameRoomFrame(cluster.visualMask, ir.frame, `${path}.visualMask.frame`);
    for (const [placementIndex, placement] of cluster.placements.entries()) {
      assertPropKey(placement.propKey, `${path}.placements[${placementIndex}].propKey`);
      if (sitePropPlacementIds.has(placement.id)) {
        throw new MapIRValidationError(
          `${path}.placements[${placementIndex}].id`,
          "must be globally unique across materialized site-prop clusters",
        );
      }
      sitePropPlacementIds.add(placement.id);
    }

    const placementIdForAnchor = (placement: PlacementInstanceRefV1): string =>
      materializedPlacementIdV1(placement.placementRequestId, placement.instanceKey);
    const anchor = cluster.anchor;
    let authorityMask: CellMaskV1;
    try {
      switch (anchor.kind) {
        case "structural-placement-proximity-v1": {
          const placementId = placementIdForAnchor(anchor.placement);
          const structure = ir.placedStructures.find((candidate) => candidate.id === placementId);
          if (!structure) throw new TypeError("references an unknown structural placement");
          authorityMask = structure.masks.occupancy;
          break;
        }
        case "structural-wall-render-v1": {
          if (anchor.sourceComponentId !== "wall") {
            throw new TypeError('sourceComponentId must equal "wall" in the current slice');
          }
          const placementId = placementIdForAnchor(anchor.placement);
          const contribution = ir.renderContributions.find(
            (candidate) =>
              candidate.sourcePlacementId === placementId &&
              candidate.sourceComponentId === anchor.sourceComponentId,
          );
          if (!contribution) throw new TypeError("references an unknown structural wall render");
          authorityMask =
            contribution.projectedFace === null
              ? contribution.mask
              : cellMaskUnion(contribution.mask, contribution.projectedFace.mask);
          break;
        }
        case "placement-port-proximity-v1": {
          const placementId = placementIdForAnchor(anchor.placement);
          const port = ir.ports.find(
            (candidate) =>
              candidate.placementId === placementId && candidate.localPortId === anchor.localPortId,
          );
          if (!port) throw new TypeError("references an unknown placement port");
          authorityMask = anchor.part === "threshold" ? port.thresholdMask : port.approachMask;
          break;
        }
        case "hydrology-edge-v1": {
          const body = ir.hydrology.find((candidate) => candidate.id === anchor.hydrologyId);
          if (!body) throw new TypeError("references an unknown hydrology body");
          authorityMask = deriveSitePropAuthorityEdgeMaskV1(body.waterMask);
          break;
        }
        case "elevation-edge-v1": {
          const mass = ir.elevation.find((candidate) => candidate.id === anchor.elevationId);
          if (!mass) throw new TypeError("references an unknown elevation mass");
          authorityMask = deriveSitePropAuthorityEdgeMaskV1(mass.cliffMask);
          break;
        }
      }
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
      const expected = materializeAnchoredSitePropClusterV1(
        ir.frame,
        authoredCluster,
        authorityMask,
      );
      if (!isDeepStrictEqual(cluster, expected)) {
        throw new TypeError(
          "cluster anchor authority, placement provenance, and aggregate masks must exactly replay",
        );
      }
      for (const placement of expected.placements) {
        for (const prior of priorSitePropVisuals) {
          if (cellMaskCellCount(cellMaskIntersection(placement.visualMask, prior.mask)) !== 0) {
            throw new TypeError(
              `full sprite extent for ${JSON.stringify(placement.id)} must not overlap site prop ${JSON.stringify(prior.id)}`,
            );
          }
        }
        priorSitePropVisuals.push({ id: placement.id, mask: placement.visualMask });
        for (const [placementIndex, structure] of ir.placedStructures.entries()) {
          if (
            cellMaskCellCount(
              cellMaskIntersection(placement.collisionMask, structure.masks.collision),
            ) !== 0
          ) {
            throw new TypeError(
              `collision footprint for ${JSON.stringify(placement.id)} must not overlap structural collision at $.placedStructures[${placementIndex}]`,
            );
          }
        }
        for (const [bodyIndex, body] of ir.hydrology.entries()) {
          if (
            cellMaskCellCount(cellMaskIntersection(placement.collisionMask, body.collisionMask)) !==
            0
          ) {
            throw new TypeError(
              `collision footprint for ${JSON.stringify(placement.id)} must not overlap environmental collision at $.hydrology[${bodyIndex}]`,
            );
          }
        }
        for (const [massIndex, mass] of ir.elevation.entries()) {
          if (
            cellMaskCellCount(cellMaskIntersection(placement.collisionMask, mass.collisionMask)) !==
            0
          ) {
            throw new TypeError(
              `collision footprint for ${JSON.stringify(placement.id)} must not overlap environmental collision at $.elevation[${massIndex}]`,
            );
          }
          if (
            mass.faceProjection?.kind === "south-hanging-cliff-v2" &&
            cellMaskCellCount(
              cellMaskIntersection(placement.visualMask, mass.surfacePatch.renderMask),
            ) !== 0
          ) {
            throw new TypeError(
              `full sprite extent for ${JSON.stringify(placement.id)} must not overlap sealed plateau rendering at $.elevation[${massIndex}]`,
            );
          }
        }
        for (const [startIndex, start] of ir.starts.entries()) {
          if (cellMaskCellCount(cellMaskIntersection(placement.collisionMask, start.mask)) !== 0) {
            throw new TypeError(
              `collision footprint for ${JSON.stringify(placement.id)} must not overlap $.starts[${startIndex}].mask`,
            );
          }
        }
        for (const [spineIndex, spine] of ir.circulationSpines.entries()) {
          if (cellMaskCellCount(cellMaskIntersection(placement.collisionMask, spine.mask)) !== 0) {
            throw new TypeError(
              `collision footprint for ${JSON.stringify(placement.id)} must not overlap $.circulationSpines[${spineIndex}].mask`,
            );
          }
        }
      }
    } catch (error) {
      throw new MapIRValidationError(path, error instanceof Error ? error.message : String(error));
    }
  }

  if (ir.routes.length > MAX_REQUIRED_GROUND_ROUTES_V1) {
    throw new MapIRValidationError(
      "$.routes",
      `supports at most ${MAX_REQUIRED_GROUND_ROUTES_V1} materialized ground routes`,
    );
  }
  if (ir.routes.length > 0 && ir.terrain.length === 0) {
    throw new MapIRValidationError(
      "$.routes",
      "a materialized ground route requires a complete authored terrain surface",
    );
  }
  assertSortedById(ir.routes, "$.routes");
  const routedSourceEndpointIds = new Set<string>();
  const routedTargetEndpointIds = new Set<string>();
  const directedRoutePairs = new Set<string>();
  const routePriorities = new Set<number>();
  let aggregateRouteStateSpace = 0;
  const maximumTerrainPriority =
    ir.terrain.length === 0
      ? Number.NEGATIVE_INFINITY
      : Math.max(...ir.terrain.map((patch) => patch.priority));
  for (let index = 0; index < ir.routes.length; index += 1) {
    const route = ir.routes[index]!;
    const path = `$.routes[${index}]`;
    if (route.kind !== "materialized-ground-route-v1") {
      throw new MapIRValidationError(`${path}.kind`, 'must equal "materialized-ground-route-v1"');
    }
    if (Buffer.byteLength(route.id, "utf8") > MAX_GROUND_ROUTE_ID_UTF8_BYTES) {
      throw new MapIRValidationError(
        `${path}.id`,
        `must contain 1..${MAX_GROUND_ROUTE_ID_UTF8_BYTES} UTF-8 bytes so its generated surface ID remains stable-ID-valid`,
      );
    }
    assertStableId(route.fromEndpointId, `${path}.fromEndpointId`);
    assertStableId(route.toEndpointId, `${path}.toEndpointId`);
    assertStableId(route.materialFamilyId, `${path}.materialFamilyId`);
    if (route.fromEndpointId === route.toEndpointId) {
      throw new MapIRValidationError(path, "route endpoints must be distinct");
    }
    const source = endpointById.get(route.fromEndpointId);
    const target = endpointById.get(route.toEndpointId);
    if (
      source?.role !== "entry" ||
      source.sourcePortInstanceId !== null ||
      source.trigger !== null ||
      source.arrival?.kind !== "default-start"
    ) {
      throw new MapIRValidationError(
        `${path}.fromEndpointId`,
        "must reference a default-start entry endpoint",
      );
    }
    if (
      (target?.role !== "exit" && target?.role !== "bidirectional") ||
      target.sourcePortInstanceId === null ||
      target.trigger === null
    ) {
      throw new MapIRValidationError(
        `${path}.toEndpointId`,
        "must reference a trigger-bearing placement-port exit-capable endpoint",
      );
    }
    if (
      !Number.isSafeInteger(route.widthTiles) ||
      route.widthTiles < 1 ||
      route.widthTiles > 16 ||
      route.widthTiles < source.minimumWidthTiles ||
      route.widthTiles < target.minimumWidthTiles
    ) {
      throw new MapIRValidationError(
        `${path}.widthTiles`,
        "must be an integer in 1..16 meeting both endpoint minimum widths",
      );
    }
    if (route.widthTiles > ir.frame.width || route.widthTiles > ir.frame.height) {
      throw new MapIRValidationError(
        `${path}.widthTiles`,
        "must fit a square route-planner footprint inside the complete room frame",
      );
    }
    const routeStateSpace =
      (ir.frame.width - route.widthTiles + 1) * (ir.frame.height - route.widthTiles + 1);
    aggregateRouteStateSpace += routeStateSpace;
    if (aggregateRouteStateSpace > MAX_ROUTE_PLANNER_STATE_BUDGET_V1) {
      throw new MapIRValidationError(
        "$.routes",
        `aggregate route-planner state space must not exceed ${MAX_ROUTE_PLANNER_STATE_BUDGET_V1.toLocaleString("en-US")}`,
      );
    }
    const sourceStart = startById.get(source.arrival.startId)!;
    const sourceBounds = maskBoundingDimensions(sourceStart.mask);
    if (sourceBounds.width > route.widthTiles || sourceBounds.height > route.widthTiles) {
      throw new MapIRValidationError(
        `${path}.widthTiles`,
        `must contain the source default-start mask's ${sourceBounds.width}x${sourceBounds.height} bounding box`,
      );
    }
    const targetBounds = maskBoundingDimensions(target.trigger.triggerMask);
    if (targetBounds.width > route.widthTiles || targetBounds.height > route.widthTiles) {
      throw new MapIRValidationError(
        `${path}.widthTiles`,
        `must contain the target threshold's ${targetBounds.width}x${targetBounds.height} bounding box`,
      );
    }
    if (!Number.isSafeInteger(route.priority) || route.priority <= maximumTerrainPriority) {
      throw new MapIRValidationError(
        `${path}.priority`,
        "must be a safe integer greater than every authored terrain priority",
      );
    }
    const directedPair = `${route.fromEndpointId}\0${route.toEndpointId}`;
    if (directedRoutePairs.has(directedPair)) {
      throw new MapIRValidationError(path, "directed endpoint pair must be unique");
    }
    directedRoutePairs.add(directedPair);
    if (routedTargetEndpointIds.has(route.toEndpointId)) {
      throw new MapIRValidationError(
        `${path}.toEndpointId`,
        "must be unique across materialized ground routes",
      );
    }
    routedTargetEndpointIds.add(route.toEndpointId);
    if (routePriorities.has(route.priority)) {
      throw new MapIRValidationError(
        `${path}.priority`,
        "must be unique across materialized ground routes",
      );
    }
    routePriorities.add(route.priority);
    assertSameRoomFrame(route.routeMask, ir.frame, `${path}.routeMask.frame`);
    if (cellMaskCellCount(route.routeMask) === 0) {
      throw new MapIRValidationError(`${path}.routeMask`, "must not be empty");
    }
    for (const [bodyIndex, body] of ir.hydrology.entries()) {
      if (cellMaskCellCount(cellMaskIntersection(route.routeMask, body.waterMask)) !== 0) {
        throw new MapIRValidationError(
          `${path}.routeMask`,
          `must not cross impassable water at $.hydrology[${bodyIndex}]`,
        );
      }
    }
    for (const [massIndex, mass] of ir.elevation.entries()) {
      if (
        cellMaskCellCount(cellMaskIntersection(route.routeMask, mass.surfacePatch.renderMask)) !== 0
      ) {
        throw new MapIRValidationError(
          `${path}.routeMask`,
          `must remain outside impassable cliff rendering at $.elevation[${massIndex}]`,
        );
      }
    }
    if (route.surfacePatch.id !== materializedGroundRouteSurfaceIdV1(route.id)) {
      throw new MapIRValidationError(
        `${path}.surfacePatch.id`,
        `must equal ${JSON.stringify(materializedGroundRouteSurfaceIdV1(route.id))}`,
      );
    }
    const conflictingTerrainIndex = ir.terrain.findIndex(
      (patch) => patch.id === route.surfacePatch.id,
    );
    if (conflictingTerrainIndex !== -1) {
      throw new MapIRValidationError(
        `$.terrain[${conflictingTerrainIndex}].id`,
        `must not equal generated route surface ID ${JSON.stringify(route.surfacePatch.id)}`,
      );
    }
    const conflictingHydrologyOwner = hydrologySurfaceOwnerById.get(route.surfacePatch.id);
    if (conflictingHydrologyOwner !== undefined) {
      throw new MapIRValidationError(
        `${path}.surfacePatch.id`,
        `must not conflict with ${conflictingHydrologyOwner}`,
      );
    }
    const conflictingElevationOwner = elevationSurfaceOwnerById.get(route.surfacePatch.id);
    if (conflictingElevationOwner !== undefined) {
      throw new MapIRValidationError(
        `${path}.surfacePatch.id`,
        `must not conflict with ${conflictingElevationOwner}`,
      );
    }
    if (
      route.surfacePatch.materialFamilyId !== route.materialFamilyId ||
      route.surfacePatch.priority !== route.priority
    ) {
      throw new MapIRValidationError(
        `${path}.surfacePatch`,
        "must retain the route material family and priority",
      );
    }
    routedSourceEndpointIds.add(route.fromEndpointId);
  }
  for (const endpoint of ir.endpoints) {
    if (endpoint.arrival?.kind === "default-start" && !routedSourceEndpointIds.has(endpoint.id)) {
      throw new MapIRValidationError(
        "$.routes",
        `must materialize default-start entry endpoint ${JSON.stringify(endpoint.id)}`,
      );
    }
  }

  if (ir.foundations.length > MAX_STRUCTURE_FOUNDATIONS_V1) {
    throw new MapIRValidationError(
      "$.foundations",
      `supports at most ${MAX_STRUCTURE_FOUNDATIONS_V1} materialized structure foundations`,
    );
  }
  if (ir.foundations.length > 0 && ir.routes.length === 0) {
    throw new MapIRValidationError(
      "$.foundations",
      "a materialized structure foundation requires its source route",
    );
  }
  assertSortedById(ir.foundations, "$.foundations");
  const routeById = new Map(ir.routes.map((route) => [route.id, route]));
  const maximumRoutePriority =
    ir.routes.length === 0
      ? maximumTerrainPriority
      : Math.max(maximumTerrainPriority, ...ir.routes.map((route) => route.priority));
  const foundationSourcePlacementIds = new Set<string>();
  const foundationSourceRouteIds = new Set<string>();
  const foundationPriorities = new Set<number>();
  const priorFoundationMasks: Array<{ index: number; mask: CellMaskV1 }> = [];
  for (let index = 0; index < ir.foundations.length; index += 1) {
    const foundation = ir.foundations[index]!;
    const path = `$.foundations[${index}]`;
    if (foundation.kind !== "materialized-structure-foundation-v1") {
      throw new MapIRValidationError(
        `${path}.kind`,
        'must equal "materialized-structure-foundation-v1"',
      );
    }
    if (Buffer.byteLength(foundation.id, "utf8") > MAX_FOUNDATION_ID_UTF8_BYTES) {
      throw new MapIRValidationError(
        `${path}.id`,
        `must contain 1..${MAX_FOUNDATION_ID_UTF8_BYTES} UTF-8 bytes so its generated surface ID remains stable-ID-valid`,
      );
    }
    assertStableId(foundation.sourcePlacementId, `${path}.sourcePlacementId`);
    const placement = placementById.get(foundation.sourcePlacementId);
    if (!placement) {
      throw new MapIRValidationError(
        `${path}.sourcePlacementId`,
        "must reference a materialized structural placement",
      );
    }
    if (foundationSourcePlacementIds.has(foundation.sourcePlacementId)) {
      throw new MapIRValidationError(
        `${path}.sourcePlacementId`,
        "must be unique across materialized structure foundations",
      );
    }
    foundationSourcePlacementIds.add(foundation.sourcePlacementId);
    assertStableId(foundation.sourceRouteId, `${path}.sourceRouteId`);
    const route = routeById.get(foundation.sourceRouteId);
    if (!route) {
      throw new MapIRValidationError(
        `${path}.sourceRouteId`,
        "must reference a materialized ground route",
      );
    }
    if (foundationSourceRouteIds.has(foundation.sourceRouteId)) {
      throw new MapIRValidationError(
        `${path}.sourceRouteId`,
        "must be unique across materialized structure foundations",
      );
    }
    foundationSourceRouteIds.add(foundation.sourceRouteId);
    const targetEndpoint = endpointById.get(route.toEndpointId);
    const targetPort =
      targetEndpoint?.sourcePortInstanceId === null || targetEndpoint === undefined
        ? undefined
        : portById.get(targetEndpoint.sourcePortInstanceId);
    if (!targetEndpoint?.trigger || targetPort?.placementId !== placement.id) {
      throw new MapIRValidationError(
        `${path}.sourcePlacementId`,
        "must own the placement-port threshold targeted by sourceRouteId",
      );
    }
    assertStableId(foundation.materialFamilyId, `${path}.materialFamilyId`);
    if (!Number.isSafeInteger(foundation.priority) || foundation.priority <= maximumRoutePriority) {
      throw new MapIRValidationError(
        `${path}.priority`,
        "must be a safe integer greater than every terrain and route priority",
      );
    }
    if (foundationPriorities.has(foundation.priority)) {
      throw new MapIRValidationError(
        `${path}.priority`,
        "must be unique across materialized structure foundations",
      );
    }
    foundationPriorities.add(foundation.priority);
    assertSameRoomFrame(foundation.foundationMask, ir.frame, `${path}.foundationMask.frame`);
    if (cellMaskCellCount(foundation.foundationMask) === 0) {
      throw new MapIRValidationError(`${path}.foundationMask`, "must not be empty");
    }
    for (const prior of priorFoundationMasks) {
      if (cellMaskCellCount(cellMaskIntersection(foundation.foundationMask, prior.mask)) !== 0) {
        throw new MapIRValidationError(
          `${path}.foundationMask`,
          `must be disjoint from $.foundations[${prior.index}].foundationMask`,
        );
      }
    }
    priorFoundationMasks.push({ index, mask: foundation.foundationMask });
    assertSameRoomFrame(
      foundation.routeConnectionMask,
      ir.frame,
      `${path}.routeConnectionMask.frame`,
    );
    if (cellMaskCellCount(foundation.routeConnectionMask) === 0) {
      throw new MapIRValidationError(`${path}.routeConnectionMask`, "must not be empty");
    }
    if (
      cellMaskCellCount(
        cellMaskDifference(foundation.routeConnectionMask, foundation.foundationMask),
      ) !== 0 ||
      cellMaskCellCount(cellMaskDifference(foundation.routeConnectionMask, route.routeMask)) !== 0
    ) {
      throw new MapIRValidationError(
        `${path}.routeConnectionMask`,
        "must be contained by both the foundation and its source route",
      );
    }
    if (!cellMaskEquals(foundation.routeConnectionMask, targetEndpoint.trigger.triggerMask)) {
      throw new MapIRValidationError(
        `${path}.routeConnectionMask`,
        "must exactly equal the source route target threshold",
      );
    }
    if (
      cellMaskCellCount(
        cellMaskDifference(placement.masks.occupancy, foundation.foundationMask),
      ) !== 0
    ) {
      throw new MapIRValidationError(
        `${path}.foundationMask`,
        "must contain the complete source placement physical occupancy",
      );
    }
    for (const [bodyIndex, body] of ir.hydrology.entries()) {
      if (
        cellMaskCellCount(cellMaskIntersection(foundation.foundationMask, body.waterMask)) !== 0 ||
        cellMaskCellCount(cellMaskIntersection(foundation.routeConnectionMask, body.waterMask)) !==
          0
      ) {
        throw new MapIRValidationError(
          path,
          `foundation and route connection must not cross impassable water at $.hydrology[${bodyIndex}]`,
        );
      }
    }
    for (const [massIndex, mass] of ir.elevation.entries()) {
      if (
        cellMaskCellCount(
          cellMaskIntersection(foundation.foundationMask, mass.surfacePatch.renderMask),
        ) !== 0 ||
        cellMaskCellCount(
          cellMaskIntersection(foundation.routeConnectionMask, mass.surfacePatch.renderMask),
        ) !== 0
      ) {
        throw new MapIRValidationError(
          path,
          `foundation and route connection must remain outside impassable cliff rendering at $.elevation[${massIndex}]`,
        );
      }
    }
    if (foundation.surfacePatch.id !== materializedFoundationSurfaceIdV1(foundation.id)) {
      throw new MapIRValidationError(
        `${path}.surfacePatch.id`,
        `must equal ${JSON.stringify(materializedFoundationSurfaceIdV1(foundation.id))}`,
      );
    }
    const conflictingTerrainIndex = ir.terrain.findIndex(
      (patch) => patch.id === foundation.surfacePatch.id,
    );
    if (conflictingTerrainIndex !== -1) {
      throw new MapIRValidationError(
        `$.terrain[${conflictingTerrainIndex}].id`,
        `must not equal generated foundation surface ID ${JSON.stringify(foundation.surfacePatch.id)}`,
      );
    }
    const conflictingRouteIndex = ir.routes.findIndex(
      (candidate) => candidate.surfacePatch.id === foundation.surfacePatch.id,
    );
    if (conflictingRouteIndex !== -1) {
      throw new MapIRValidationError(
        `${path}.surfacePatch.id`,
        `must not equal generated route surface ID at $.routes[${conflictingRouteIndex}]`,
      );
    }
    const conflictingHydrologyOwner = hydrologySurfaceOwnerById.get(foundation.surfacePatch.id);
    if (conflictingHydrologyOwner !== undefined) {
      throw new MapIRValidationError(
        `${path}.surfacePatch.id`,
        `must not conflict with ${conflictingHydrologyOwner}`,
      );
    }
    const conflictingElevationOwner = elevationSurfaceOwnerById.get(foundation.surfacePatch.id);
    if (conflictingElevationOwner !== undefined) {
      throw new MapIRValidationError(
        `${path}.surfacePatch.id`,
        `must not conflict with ${conflictingElevationOwner}`,
      );
    }
    if (
      foundation.surfacePatch.materialFamilyId !== foundation.materialFamilyId ||
      foundation.surfacePatch.priority !== foundation.priority
    ) {
      throw new MapIRValidationError(
        `${path}.surfacePatch`,
        "must retain the foundation material family and priority",
      );
    }
  }

  try {
    validateGroundSurfacePatchesV1(
      [
        ...ir.terrain,
        ...ir.routes.map((route) => route.surfacePatch),
        ...ir.foundations.map((foundation) => foundation.surfacePatch),
      ].sort((left, right) => compareUtf8(left.id, right.id)),
      ir.frame,
      "$.effectiveGroundSurface",
    );
  } catch (error) {
    throw new MapIRValidationError(
      ir.foundations.length === 0 ? "$.routes" : "$.foundations",
      error instanceof Error ? error.message : String(error),
    );
  }
  const furnishingCollisionMasks = ir.furnishingZones.map((zone) => zone.collisionMask);
  const furnishingVisualMasks = ir.furnishingZones.map((zone) => zone.visualMask);
  const sitePropCollisionMasks = ir.sitePropClusters.map((cluster) => cluster.collisionMask);
  const sitePropVisualMasks = ir.sitePropClusters.map((cluster) => cluster.visualMask);
  const expectedSpatial = {
    occupancy: unionMasks(ir.frame, [
      ...ir.placedStructures.map((placement) => placement.masks.occupancy),
      ...furnishingCollisionMasks,
      ...sitePropCollisionMasks,
    ]),
    collision: unionMasks(ir.frame, [
      ir.boundary.collisionMask,
      ...ir.placedStructures.map((placement) => placement.masks.collision),
      ...furnishingCollisionMasks,
      ...sitePropCollisionMasks,
      ...ir.hydrology.map((body) => body.collisionMask),
      ...ir.elevation.map((mass) => mass.collisionMask),
    ]),
    clearance: unionMasks(ir.frame, [
      ...(ir.boundary.kind === "materialized-sealed-perimeter-with-gates-v1"
        ? [ir.boundary.approachClearanceMask]
        : []),
      ...ir.placedStructures.map((placement) => placement.masks.clearance),
      ...ir.circulationSpines.map((spine) => spine.mask),
    ]),
    visualOccupancy: unionMasks(ir.frame, [
      ...(ir.boundary.kind === "materialized-sealed-perimeter-with-gates-v1"
        ? [ir.boundary.visualMask]
        : []),
      ...furnishingVisualMasks,
      ...sitePropVisualMasks,
    ]),
  };
  for (const name of ["occupancy", "collision", "clearance", "visualOccupancy"] as const) {
    if (!cellMaskEquals(ir.spatial[name], expectedSpatial[name])) {
      throw new MapIRValidationError(
        `$.spatial.${name}`,
        "must equal its room-boundary, placed-structure, hydrology, elevation, furnishing, site-prop, and circulation authority union",
      );
    }
  }

  assertExactDependencyClosure(ir);
  return ir;
}

export function assertMapIRV1(value: unknown): asserts value is MapIRV1 {
  parseMapIRV1(value);
}

export function isMapIRV1(value: unknown): value is MapIRV1 {
  try {
    assertMapIRV1(value);
    return true;
  } catch {
    return false;
  }
}
