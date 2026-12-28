import { Buffer } from "node:buffer";
import {
  assertCellMaskV1,
  cellMaskCellCount,
  cellMaskIntersection,
  cellMaskUnion,
  createCellMask,
  emptyCellMask,
  projectCellMaskToRoomFrame,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "./cell-mask.ts";
import { planImpassableCliffMassV1 } from "./elevation-planner.ts";
import { planImpassableWaterBodyV1 } from "./hydrology-planner.ts";
import { semanticSchemaErrors } from "./json-schema.ts";
import {
  PANELED_HOUSE_EXTERIOR_MATERIAL_ID_V1,
  resolvePaneledHouseExteriorPrefab,
} from "./paneled-house-exterior-prefab.ts";
import { RECT_ROOM_SHELL_PREFAB_V1 } from "./rect-room-shell-prefab.ts";
import { materializeRectShell } from "./rect-shell.ts";
import { MAX_ROUTE_PLANNER_STATE_BUDGET_V1 } from "./route-planner.ts";
import {
  materializeRoomBoundaryV1,
  type MaterializedGatedRoomBoundaryV1,
  type RoomBoundaryIntentV1,
} from "./room-boundary.ts";
import {
  deriveSitePropAuthorityEdgeMaskV1,
  materializeAnchoredSitePropClusterV1,
  type AnchoredSitePropClusterV1,
} from "./site-prop-placement.ts";
import {
  MAX_REQUIRED_GROUND_ROUTES_V1,
  MAX_STRUCTURAL_PLACEMENTS_V1,
  MAX_STRUCTURE_FOUNDATIONS_V1,
  violatesMinimumChebyshevGapV1,
} from "./semantic-limits.ts";
import {
  deriveSouthAdjacentSiblingSolidWallMaskV1,
  materializeExactLpcWallContributionV1,
  materializeSouthFacingWallProjectionV1,
} from "./wall-face-projection.ts";
import type {
  AreaEmissionTargetsV1,
  AreaGeometrySourceV1,
  CirculationSpineIntentV1,
  EndpointArrivalSpecV1,
  EndpointTriggerSpecV1,
  FixedStructuralPlacementRequestV1,
  FurnishingZoneIntentV1,
  ImpassableCliffMassIntentV1,
  ImpassableWaterBodyIntentV1,
  MaterializedGroundCornerSurfacePatchV1,
  MapStorageWamPathV1,
  PlacementInstanceRefV1,
  RequiredGroundRouteIntentV1,
  RoomEndpointRoleV1,
  RoomEndpointSpecV1,
  StableIdV1,
  StructuralPrefabMasksV1,
  StructuralPortV1,
  StructureFoundationIntentV1,
  WallFaceProjectionIntentV1,
  WamAreaPropertyTemplateV1,
} from "./schema-types.ts";
import { validateGroundSurfacePatchesV1 } from "./surface-patches.ts";
import {
  assertMapStorageWamPath,
  assertNfc,
  assertSortedUniqueStrings,
  assertStableId,
  compareUtf8,
  validateStructuralPrefab,
  validatePlacementRequest,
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

export interface RoomOutputMetadataV1 {
  name: string;
  description: string;
  copyright: string | null;
}

/**
 * The legacy compatibility slice intentionally carries the distinct TMJ and
 * WAM metadata values. A lowerer must not silently copy one profile into the
 * other or invent Shelter-specific overrides.
 */
export interface RoomMetadataV1 {
  tmj: RoomOutputMetadataV1;
  wam: RoomOutputMetadataV1;
}

export interface RoomDependencySetV1 {
  structuralPrefabIds: StableIdV1[];
  materialFamilyIds: StableIdV1[];
  /** Exact reviewed prop keys selected by deterministic furnishing plans. */
  propPrefabKeys: string[];
}

export interface RoomStartSpecV1 {
  id: StableIdV1;
  isDefault: boolean;
  mask: CellMaskV1;
}

export type PlacementPortGeometrySourceV1 = Extract<
  AreaGeometrySourceV1,
  { kind: "placement-port" }
>;

export type BoundaryGateGeometrySourceV1 = Extract<AreaGeometrySourceV1, { kind: "boundary-gate" }>;

export type RoomEndpointAreaPropertyV1 = Extract<
  WamAreaPropertyTemplateV1,
  { kind: "external-exit" | "start" }
>;

export interface PlacementPortEndpointTriggerV1 extends Omit<
  EndpointTriggerSpecV1,
  "sources" | "wamProperties"
> {
  sources: {
    trigger: PlacementPortGeometrySourceV1;
    approach: PlacementPortGeometrySourceV1;
  };
  emissionTargets: AreaEmissionTargetsV1;
  wamProperties: RoomEndpointAreaPropertyV1[];
}

export interface BoundaryGateEndpointTriggerV1 extends Omit<
  EndpointTriggerSpecV1,
  "sources" | "wamProperties"
> {
  sources: {
    trigger: BoundaryGateGeometrySourceV1;
    approach: BoundaryGateGeometrySourceV1;
  };
  emissionTargets: AreaEmissionTargetsV1;
  wamProperties: RoomEndpointAreaPropertyV1[];
}

type NamedEndpointArrivalV1 = Extract<EndpointArrivalSpecV1, { kind: "named-wam-start" }>;

export interface PlacementPortNamedEndpointArrivalV1 extends Omit<
  NamedEndpointArrivalV1,
  "sources" | "wamProperties"
> {
  sources: {
    arrival: PlacementPortGeometrySourceV1;
    approach: PlacementPortGeometrySourceV1;
  };
  wamProperties: RoomEndpointAreaPropertyV1[];
}

export type PlacementPortEndpointArrivalV1 = PlacementPortNamedEndpointArrivalV1;

export type DefaultStartEndpointArrivalV1 = Extract<
  EndpointArrivalSpecV1,
  { kind: "default-start" }
>;

/**
 * The first materializable structural slice has no variant resolver. Keeping the
 * authored request type closed to `none` prevents a valid RoomSpec from asking
 * the materializer to silently discard a fixed or weighted selection.
 */
export interface FirstSliceFixedStructuralPlacementRequestV1 extends Omit<
  FixedStructuralPlacementRequestV1,
  "variantSelection"
> {
  variantSelection: { kind: "none" };
}

/**
 * The current materializable endpoint subset is deliberately placement-port
 * sourced. Fixed masks, zones, and interaction anchors remain unavailable
 * until their planner and ownership rules land.
 */
export interface PlacementPortRoomEndpointSpecV1 extends Omit<
  RoomEndpointSpecV1,
  "trigger" | "arrival"
> {
  id: StableIdV1;
  role: RoomEndpointRoleV1;
  trigger: PlacementPortEndpointTriggerV1 | null;
  arrival: PlacementPortEndpointArrivalV1 | null;
}

/** A room-frame gate owns exit geometry without inventing a structural port. */
export interface BoundaryGateRoomEndpointSpecV1 extends Omit<
  RoomEndpointSpecV1,
  "role" | "trigger" | "arrival"
> {
  id: StableIdV1;
  role: "exit";
  trigger: BoundaryGateEndpointTriggerV1;
  arrival: null;
}

/**
 * T2 activates the dormant default-start endpoint shape only as a route
 * source. It emits no WAM/TMJ area and owns no structural placement port.
 */
export interface DefaultStartRoomEndpointSpecV1 extends Omit<
  RoomEndpointSpecV1,
  "role" | "trigger" | "arrival"
> {
  id: StableIdV1;
  role: "entry";
  trigger: null;
  arrival: DefaultStartEndpointArrivalV1;
}

export type MaterializableRoomEndpointSpecV1 =
  PlacementPortRoomEndpointSpecV1 | DefaultStartRoomEndpointSpecV1 | BoundaryGateRoomEndpointSpecV1;

export interface RoomExternalConnectionIntentV1 {
  id: StableIdV1;
  worldPortalId: StableIdV1;
  fromEndpointId: StableIdV1;
  toRoomId: StableIdV1;
  toEndpointId: StableIdV1;
  targetWamPath: MapStorageWamPathV1;
  /** Empty string selects the destination room's default start. */
  targetArrivalName: string;
}

export type { AnchoredSitePropClusterV1 } from "./site-prop-placement.ts";

/**
 * Closed authored room contract for the structural-shell plus layered-surface slice.
 *
 * Ground surface patches, one optional impassable water body, one required
 * endpoint route, and one structure-owned foundation are the active planner
 * families. Collision and renderer geometry for hydrology derive from the
 * authored water mask rather than a parallel layer authority.
 */
export interface RoomSpecV1 {
  schemaVersion: "room-spec@1";
  id: StableIdV1;
  wamPath: MapStorageWamPathV1;
  metadata: RoomMetadataV1;
  tileSizePx: 32;
  frame: CellMaskFrameV1;
  boundary: RoomBoundaryIntentV1;
  dependencies: RoomDependencySetV1;
  structuralPlacements: FirstSliceFixedStructuralPlacementRequestV1[];
  wallFaceProjections: WallFaceProjectionIntentV1[];
  starts: [RoomStartSpecV1];
  endpoints: MaterializableRoomEndpointSpecV1[];
  externalConnections: RoomExternalConnectionIntentV1[];
  circulationSpines: CirculationSpineIntentV1[];
  furnishingZones: FurnishingZoneIntentV1[];
  sitePropClusters: AnchoredSitePropClusterV1[];
  terrain: MaterializedGroundCornerSurfacePatchV1[];
  hydrology: ImpassableWaterBodyIntentV1[];
  elevation: ImpassableCliffMassIntentV1[];
  routes: RequiredGroundRouteIntentV1[];
  foundations: StructureFoundationIntentV1[];
}

export class RoomSpecValidationError extends TypeError {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`Invalid RoomSpecV1 at ${path}: ${message}`);
    this.name = "RoomSpecValidationError";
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
          throw new RoomSpecValidationError(
            `${frame.path}[${index}]`,
            "sparse entries are not allowed",
          );
        }
        const descriptor = Object.getOwnPropertyDescriptor(frame.value, String(index));
        if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
          throw new RoomSpecValidationError(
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
          throw new RoomSpecValidationError(frame.path, "symbol members are not allowed");
        }
        if (key === "length") continue;
        const index = Number(key);
        if (
          !/^(0|[1-9][0-9]*)$/.test(key) ||
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= frame.value.length
        ) {
          throw new RoomSpecValidationError(frame.path, `non-index member ${key} is not allowed`);
        }
      }
      ancestors.delete(frame.value);
      continue;
    }

    if (frame.kind === "object") {
      if (frame.index < frame.keys.length) {
        const key = frame.keys[frame.index]!;
        if (typeof key === "symbol") {
          throw new RoomSpecValidationError(frame.path, "symbol members are not allowed");
        }
        const descriptor = Object.getOwnPropertyDescriptor(frame.value, key);
        if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
          throw new RoomSpecValidationError(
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
      throw new RoomSpecValidationError(
        frame.path,
        `plain JSON traversal cannot exceed ${MAX_JSON_TREE_NODE_VISITS.toLocaleString("en-US")} node visits`,
      );
    }
    if (frame.depth > MAX_JSON_TREE_DEPTH) {
      throw new RoomSpecValidationError(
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
      throw new RoomSpecValidationError(frame.path, "must contain only JSON data");
    }
    if (ancestors.has(frame.value)) {
      throw new RoomSpecValidationError(frame.path, "must not contain a reference cycle");
    }
    ancestors.add(frame.value);

    if (Array.isArray(frame.value)) {
      if (Object.getPrototypeOf(frame.value) !== Array.prototype) {
        throw new RoomSpecValidationError(frame.path, "must be a plain array");
      }
      if (frame.value.length > MAX_COLLECTION_ENTRIES) {
        throw new RoomSpecValidationError(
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
      throw new RoomSpecValidationError(frame.path, "must be a plain object");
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
    throw new RoomSpecValidationError(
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
    throw new RoomSpecValidationError(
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
    throw new RoomSpecValidationError(path, "must use the complete RoomSpec room frame");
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
      throw new RoomSpecValidationError(path, "IDs must be unique and sorted by unsigned UTF-8");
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
    throw new RoomSpecValidationError(
      path,
      "must contain 1..160 trimmed UTF-8 bytes and no controls",
    );
  }
}

function assertSortedUniquePropKeys(values: readonly string[], path: string): void {
  for (let index = 0; index < values.length; index += 1) {
    assertPropKey(values[index]!, `${path}[${index}]`);
    if (index > 0 && compareUtf8(values[index - 1]!, values[index]!) >= 0) {
      throw new RoomSpecValidationError(path, "keys must be unique and sorted by unsigned UTF-8");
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
      throw new RoomSpecValidationError(`${path}.${name}`, "must be a safe integer");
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
    throw new RoomSpecValidationError(path, "must be a positive rectangle inside the room frame");
  }
}

function placementKey(placement: PlacementInstanceRefV1): string {
  return `${placement.placementRequestId}\0${placement.instanceKey}`;
}

function materializedPlacementId(requestId: string, instanceKey: string): string {
  return `${requestId}/${instanceKey}`;
}

type MaterializableEndpointGeometrySourceV1 =
  PlacementPortGeometrySourceV1 | BoundaryGateGeometrySourceV1;

function endpointGeometrySources(
  endpoint: MaterializableRoomEndpointSpecV1,
  path: string,
): MaterializableEndpointGeometrySourceV1[] {
  const sources: MaterializableEndpointGeometrySourceV1[] = [];
  if (endpoint.trigger !== null) {
    const { trigger, approach } = endpoint.trigger.sources;
    if (trigger.part !== "threshold") {
      throw new RoomSpecValidationError(
        `${path}.trigger.sources.trigger.part`,
        'must equal "threshold"',
      );
    }
    if (approach.part !== "approach") {
      throw new RoomSpecValidationError(
        `${path}.trigger.sources.approach.part`,
        'must equal "approach"',
      );
    }
    sources.push(trigger, approach);
  }
  if (endpoint.arrival?.kind === "named-wam-start") {
    const { arrival, approach } = endpoint.arrival.sources;
    if (arrival.part !== "threshold" && arrival.part !== "approach") {
      throw new RoomSpecValidationError(
        `${path}.arrival.sources.arrival.part`,
        'must equal "threshold" or "approach"',
      );
    }
    if (approach.part !== "approach") {
      throw new RoomSpecValidationError(
        `${path}.arrival.sources.approach.part`,
        'must equal "approach"',
      );
    }
    sources.push(arrival, approach);
  }
  return sources;
}

function endpointPortSources(
  endpoint: MaterializableRoomEndpointSpecV1,
  path: string,
): PlacementPortGeometrySourceV1[] {
  return endpointGeometrySources(endpoint, path).filter(
    (source): source is PlacementPortGeometrySourceV1 => source.kind === "placement-port",
  );
}

function endpointBoundaryGateSources(
  endpoint: MaterializableRoomEndpointSpecV1,
  path: string,
): BoundaryGateGeometrySourceV1[] {
  return endpointGeometrySources(endpoint, path).filter(
    (source): source is BoundaryGateGeometrySourceV1 => source.kind === "boundary-gate",
  );
}

function assertEndpointRoleClosure(endpoint: MaterializableRoomEndpointSpecV1, path: string): void {
  if (endpoint.role === "entry" && (endpoint.trigger !== null || endpoint.arrival === null)) {
    throw new RoomSpecValidationError(path, "entry endpoints require arrival and forbid trigger");
  }
  if (endpoint.role === "exit" && (endpoint.trigger === null || endpoint.arrival !== null)) {
    throw new RoomSpecValidationError(path, "exit endpoints require trigger and forbid arrival");
  }
  if (
    endpoint.role === "bidirectional" &&
    (endpoint.trigger === null || endpoint.arrival === null)
  ) {
    throw new RoomSpecValidationError(
      path,
      "bidirectional endpoints require both trigger and arrival",
    );
  }
}

function assertExactDependencyClosure(spec: RoomSpecV1): void {
  assertSortedUniqueStrings(
    spec.dependencies.structuralPrefabIds,
    "$.dependencies.structuralPrefabIds",
  );
  assertSortedUniqueStrings(
    spec.dependencies.materialFamilyIds,
    "$.dependencies.materialFamilyIds",
  );
  assertSortedUniquePropKeys(spec.dependencies.propPrefabKeys, "$.dependencies.propPrefabKeys");

  const usedPrefabs = [
    ...new Set(spec.structuralPlacements.map((placement) => placement.prefabId)),
  ].sort(compareUtf8);
  const usedSitePropKeys = [
    ...new Set(
      spec.sitePropClusters.flatMap((cluster) =>
        cluster.placements.map((placement) => placement.propKey),
      ),
    ),
  ].sort(compareUtf8);
  const usedMaterials = [
    ...new Set([
      ...spec.structuralPlacements.flatMap((placement) =>
        placement.bindings.flatMap((binding) =>
          binding.value.kind === "resource-id" ? [binding.value.value] : [],
        ),
      ),
      ...spec.structuralPlacements.flatMap((placement) =>
        resolvePaneledHouseExteriorPrefab(placement.prefabId) !== undefined
          ? [PANELED_HOUSE_EXTERIOR_MATERIAL_ID_V1]
          : [],
      ),
      ...spec.terrain.map((patch) => patch.materialFamilyId),
      ...spec.hydrology.map((body) => body.materialFamilyId),
      ...spec.elevation.map((mass) => mass.materialFamilyId),
      ...spec.routes.map((route) => route.materialFamilyId),
      ...spec.foundations.map((foundation) => foundation.materialFamilyId),
      ...(spec.boundary.kind === "sealed-perimeter-with-gates-v1"
        ? [spec.boundary.materialFamilyId]
        : []),
    ]),
  ].sort(compareUtf8);
  if (
    usedPrefabs.length !== spec.dependencies.structuralPrefabIds.length ||
    usedPrefabs.some((id, index) => id !== spec.dependencies.structuralPrefabIds[index])
  ) {
    throw new RoomSpecValidationError(
      "$.dependencies.structuralPrefabIds",
      "must exactly equal the referenced structural prefab IDs",
    );
  }
  if (
    usedMaterials.length !== spec.dependencies.materialFamilyIds.length ||
    usedMaterials.some((id, index) => id !== spec.dependencies.materialFamilyIds[index])
  ) {
    throw new RoomSpecValidationError(
      "$.dependencies.materialFamilyIds",
      "must exactly equal the current material-family resource bindings",
    );
  }
  if (
    usedSitePropKeys.some(
      (propKey) =>
        !spec.dependencies.propPrefabKeys.some((dependencyKey) => dependencyKey === propKey),
    )
  ) {
    throw new RoomSpecValidationError(
      "$.dependencies.propPrefabKeys",
      "must include every referenced site prop key",
    );
  }
  if (
    spec.furnishingZones.length === 0 &&
    (usedSitePropKeys.length !== spec.dependencies.propPrefabKeys.length ||
      usedSitePropKeys.some(
        (propKey, index) => propKey !== spec.dependencies.propPrefabKeys[index],
      ))
  ) {
    throw new RoomSpecValidationError(
      "$.dependencies.propPrefabKeys",
      "must exactly equal the referenced site prop keys when no furnishing plan is authored",
    );
  }
}

/**
 * Validate and return the same immutable wire value. No normalization occurs:
 * canonical ordering is required at the boundary.
 */
export function parseRoomSpecV1(value: unknown): RoomSpecV1 {
  assertPlainJsonTree(value, "$");
  const schemaErrors = semanticSchemaErrors("room-spec", value);
  if (schemaErrors.length > 0) {
    throw new RoomSpecValidationError("$", schemaErrors.join("; "));
  }
  const spec = value as RoomSpecV1;

  assertStableId(spec.id, "$.id");
  assertMapStorageWamPath(spec.wamPath, "$.wamPath");
  if (spec.wamPath !== `maps/${spec.id}.wam`) {
    throw new RoomSpecValidationError("$.wamPath", 'must equal "maps/<room id>.wam"');
  }
  assertOutputMetadata(spec.metadata.tmj, "$.metadata.tmj");
  assertOutputMetadata(spec.metadata.wam, "$.metadata.wam");
  if (
    spec.frame.coordinateSpace !== "room" ||
    spec.frame.frameId !== `room/${spec.id}` ||
    spec.frame.x !== 0 ||
    spec.frame.y !== 0
  ) {
    throw new RoomSpecValidationError(
      "$.frame",
      'must be the complete origin-zero "room/<room id>" frame',
    );
  }
  assertSameRoomFrame(
    { encoding: "row-spans-v1", frame: spec.frame, spans: [] },
    spec.frame,
    "$.frame",
  );
  let materializedBoundary: ReturnType<typeof materializeRoomBoundaryV1>;
  try {
    materializedBoundary = materializeRoomBoundaryV1(spec.frame, spec.boundary);
  } catch (error) {
    throw new RoomSpecValidationError(
      "$.boundary",
      error instanceof Error ? error.message : String(error),
    );
  }
  const gatedBoundary =
    materializedBoundary.kind === "materialized-sealed-perimeter-with-gates-v1"
      ? (materializedBoundary as MaterializedGatedRoomBoundaryV1)
      : null;
  const boundaryGateById = new Map(gatedBoundary?.gates.map((gate) => [gate.id, gate]) ?? []);

  if (
    spec.structuralPlacements.length < 1 ||
    spec.structuralPlacements.length > MAX_STRUCTURAL_PLACEMENTS_V1
  ) {
    throw new RoomSpecValidationError(
      "$.structuralPlacements",
      `must contain 1..${MAX_STRUCTURAL_PLACEMENTS_V1} fixed structural placements`,
    );
  }
  assertSortedById(spec.structuralPlacements, "$.structuralPlacements");
  const placementInstances = new Set<string>();
  const materializedPlacementIds = new Set<string>();
  const seenUniquePrefabIds = new Set<string>();
  const placementPortWidthByKey = new Map<string, number>();
  const projectedPortThresholds: Array<{ path: string; mask: CellMaskV1 }> = [];
  type StructuralAuthority = {
    kind: "rect-room-shell-v1" | "static";
    frame: CellMaskFrameV1;
    width: number;
    height: number;
    northWallDepth: number;
    masks: StructuralPrefabMasksV1;
    ports: StructuralPortV1[];
    wallVisualMask: CellMaskV1;
    partitionWallVisualMask: CellMaskV1;
  };
  const shellByPlacementKey = new Map<
    string,
    {
      placement: FirstSliceFixedStructuralPlacementRequestV1;
      shell: StructuralAuthority;
    }
  >();
  const structuralAuthorities: Array<{
    index: number;
    placement: FirstSliceFixedStructuralPlacementRequestV1;
    prefabId: string;
    minimumSpacingTiles: number;
    occupancyMask: CellMaskV1;
    shell: StructuralAuthority;
  }> = [];
  let fullFramePlacementCount = 0;
  let rectangularShellCount = 0;
  for (let index = 0; index < spec.structuralPlacements.length; index += 1) {
    const placement = spec.structuralPlacements[index]!;
    validatePlacementRequest(placement);
    for (let bindingIndex = 0; bindingIndex < placement.bindings.length; bindingIndex += 1) {
      const binding = placement.bindings[bindingIndex]!;
      if (binding.value.kind === "rect-shell-openings") {
        assertSortedById(
          binding.value.value,
          `$.structuralPlacements[${index}].bindings[${bindingIndex}].value.value`,
        );
      } else if (binding.value.kind === "rect-shell-partitions") {
        assertSortedById(
          binding.value.value.doorways,
          `$.structuralPlacements[${index}].bindings[${bindingIndex}].value.value.doorways`,
        );
      }
    }
    if (placement.mode !== "fixed") {
      throw new RoomSpecValidationError(
        `$.structuralPlacements[${index}].mode`,
        'must equal "fixed" in this slice',
      );
    }
    const prefab =
      placement.prefabId === RECT_ROOM_SHELL_PREFAB_V1.id
        ? RECT_ROOM_SHELL_PREFAB_V1
        : resolvePaneledHouseExteriorPrefab(placement.prefabId);
    if (prefab === undefined) {
      throw new RoomSpecValidationError(
        `$.structuralPlacements[${index}].prefabId`,
        "must name a supported first-slice structural prefab",
      );
    }
    validateStructuralPrefab(prefab);
    if (prefab.placementRules.uniquePerRoom && seenUniquePrefabIds.has(prefab.id)) {
      throw new RoomSpecValidationError(
        `$.structuralPlacements[${index}].prefabId`,
        `prefab ${JSON.stringify(prefab.id)} is unique per room`,
      );
    }
    if (prefab.placementRules.uniquePerRoom) seenUniquePrefabIds.add(prefab.id);
    if (
      placement.roleIds.length !== prefab.semanticRoles.length ||
      placement.roleIds.some((roleId, roleIndex) => roleId !== prefab.semanticRoles[roleIndex])
    ) {
      throw new RoomSpecValidationError(
        `$.structuralPlacements[${index}].roleIds`,
        "must exactly equal the selected prefab's semantic roles",
      );
    }
    if (placement.transform !== "identity") {
      throw new RoomSpecValidationError(
        `$.structuralPlacements[${index}].transform`,
        'must equal "identity" in this slice',
      );
    }
    let shell: StructuralAuthority;
    if (prefab.kind === "rect-room-shell-v1") {
      try {
        const rectShell = materializeRectShell(prefab, placement.bindings);
        shell = { kind: "rect-room-shell-v1", ...rectShell };
      } catch (error) {
        throw new RoomSpecValidationError(
          `$.structuralPlacements[${index}].bindings`,
          `cannot materialize the canonical rectangular shell: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    } else {
      if (placement.bindings.length !== 0) {
        throw new RoomSpecValidationError(
          `$.structuralPlacements[${index}].bindings`,
          "a fixed static prefab must not declare parameter bindings",
        );
      }
      const wall = prefab.visualComponents.find((component) => component.id === "wall");
      if (wall?.geometry.kind !== "local-mask") {
        throw new RoomSpecValidationError(
          `$.structuralPlacements[${index}].prefabId`,
          'the static exterior must expose its reviewed "wall" local-mask component',
        );
      }
      shell = {
        kind: "static",
        frame: wall.geometry.mask.frame,
        width: prefab.size.width,
        height: prefab.size.height,
        northWallDepth: 0,
        masks: prefab.masks,
        ports: prefab.ports,
        wallVisualMask: wall.geometry.mask,
        partitionWallVisualMask: emptyCellMask(wall.geometry.mask.frame),
      };
    }
    const shellFillsFrame =
      placement.origin.x === spec.frame.x &&
      placement.origin.y === spec.frame.y &&
      shell.width === spec.frame.width &&
      shell.height === spec.frame.height;
    if (shellFillsFrame) fullFramePlacementCount += 1;
    if (shell.kind === "rect-room-shell-v1") rectangularShellCount += 1;
    const instanceKey = placement.instanceKeys[0]!;
    const materializedPlacementKey = placementKey({
      placementRequestId: placement.id,
      instanceKey,
    });
    const placementId = materializedPlacementId(placement.id, instanceKey);
    if (materializedPlacementIds.has(placementId)) {
      throw new RoomSpecValidationError(
        `$.structuralPlacements[${index}].instanceKeys[0]`,
        `materialized placement ID ${JSON.stringify(placementId)} must be unique`,
      );
    }
    materializedPlacementIds.add(placementId);
    placementInstances.add(materializedPlacementKey);
    shellByPlacementKey.set(materializedPlacementKey, { placement, shell });
    for (const port of shell.ports) {
      placementPortWidthByKey.set(`${materializedPlacementKey}\0${port.id}`, port.widthTiles);
    }
    if (
      placement.origin.x < spec.frame.x ||
      placement.origin.y < spec.frame.y ||
      placement.origin.x + shell.width > spec.frame.x + spec.frame.width ||
      placement.origin.y + shell.height > spec.frame.y + spec.frame.height
    ) {
      throw new RoomSpecValidationError(
        `$.structuralPlacements[${index}].origin`,
        "the complete materialized shell must lie inside the room frame",
      );
    }
    const occupancyMask = projectCellMaskToRoomFrame(
      shell.masks.occupancy,
      spec.frame,
      placement.origin,
    );
    for (const prior of structuralAuthorities) {
      if (cellMaskCellCount(cellMaskIntersection(occupancyMask, prior.occupancyMask)) !== 0) {
        throw new RoomSpecValidationError(
          `$.structuralPlacements[${index}].origin`,
          `projected physical occupancy must be disjoint from $.structuralPlacements[${prior.index}]`,
        );
      }
      const minimumSpacingTiles = Math.max(
        prefab.placementRules.minimumSpacingTiles,
        prior.minimumSpacingTiles,
      );
      if (violatesMinimumChebyshevGapV1(occupancyMask, prior.occupancyMask, minimumSpacingTiles)) {
        throw new RoomSpecValidationError(
          `$.structuralPlacements[${index}].origin`,
          `must leave at least ${minimumSpacingTiles} empty tile${minimumSpacingTiles === 1 ? "" : "s"} from $.structuralPlacements[${prior.index}] under Chebyshev spacing`,
        );
      }
    }
    structuralAuthorities.push({
      index,
      placement,
      prefabId: prefab.id,
      minimumSpacingTiles: prefab.placementRules.minimumSpacingTiles,
      occupancyMask,
      shell,
    });
    for (let portIndex = 0; portIndex < shell.ports.length; portIndex += 1) {
      const port = shell.ports[portIndex]!;
      const thresholdMask = projectCellMaskToRoomFrame(
        port.thresholdMask,
        spec.frame,
        placement.origin,
      );
      for (const prior of projectedPortThresholds) {
        if (cellMaskCellCount(cellMaskIntersection(thresholdMask, prior.mask)) !== 0) {
          throw new RoomSpecValidationError(
            `$.structuralPlacements[${index}].ports[${portIndex}].thresholdMask`,
            `must be disjoint from ${prior.path}`,
          );
        }
      }
      projectedPortThresholds.push({
        path: `$.structuralPlacements[${index}].ports[${portIndex}].thresholdMask`,
        mask: thresholdMask,
      });
    }
  }

  assertSortedById(spec.wallFaceProjections, "$.wallFaceProjections");
  const projectedComponents = new Set<string>();
  for (let index = 0; index < spec.wallFaceProjections.length; index += 1) {
    const projection = spec.wallFaceProjections[index]!;
    const path = `$.wallFaceProjections[${index}]`;
    assertStableId(
      projection.sourcePlacement.placementRequestId,
      `${path}.sourcePlacement.placementRequestId`,
    );
    assertStableId(projection.sourcePlacement.instanceKey, `${path}.sourcePlacement.instanceKey`);
    const sourceKey = placementKey(projection.sourcePlacement);
    if (!placementInstances.has(sourceKey)) {
      throw new RoomSpecValidationError(
        `${path}.sourcePlacement`,
        "must reference a known structural placement instance",
      );
    }
    assertStableId(projection.sourceComponentId, `${path}.sourceComponentId`);
    if (
      projection.sourceComponentId !== "wall" &&
      projection.sourceComponentId !== "shell-partitions"
    ) {
      throw new RoomSpecValidationError(
        `${path}.sourceComponentId`,
        'the current slice supports projected geometry only for "wall" or "shell-partitions"',
      );
    }
    if (projection.kind !== "south-facing-wall-v1") {
      throw new RoomSpecValidationError(`${path}.kind`, 'must equal "south-facing-wall-v1"');
    }
    if (!Number.isSafeInteger(projection.rowCount) || projection.rowCount < 1) {
      throw new RoomSpecValidationError(`${path}.rowCount`, "must be a positive safe integer");
    }
    if (projection.placement !== "in-band" && projection.placement !== "overhang") {
      throw new RoomSpecValidationError(`${path}.placement`, 'must equal "in-band" or "overhang"');
    }
    const shell = shellByPlacementKey.get(sourceKey)!.shell;
    if (shell.kind !== "rect-room-shell-v1") {
      throw new RoomSpecValidationError(
        `${path}.sourcePlacement`,
        "projected wall faces are supported only for rectangular-shell placements",
      );
    }
    const sourceWallMask =
      projection.sourceComponentId === "wall"
        ? shell.wallVisualMask
        : shell.partitionWallVisualMask;
    if (projection.sourceComponentId === "shell-partitions" && sourceWallMask.spans.length === 0) {
      throw new RoomSpecValidationError(
        `${path}.sourceComponentId`,
        "requires an authored rect-shell-partitions binding",
      );
    }
    if (
      projection.sourceComponentId === "wall" &&
      projection.placement === "in-band" &&
      projection.rowCount >= shell.northWallDepth
    ) {
      throw new RoomSpecValidationError(
        `${path}.rowCount`,
        "in-band faces must leave at least one north-wall ceiling row",
      );
    }
    try {
      const materializeProjection =
        projection.sourceComponentId === "shell-partitions"
          ? materializeExactLpcWallContributionV1
          : materializeSouthFacingWallProjectionV1;
      materializeProjection({
        frame: shell.frame,
        bounds: { x: 0, y: 0, width: shell.width, height: shell.height },
        wallVisualMask: sourceWallMask,
        ...(projection.sourceComponentId === "shell-partitions"
          ? { solidWallMask: shell.wallVisualMask }
          : shell.partitionWallVisualMask.spans.length === 0
            ? {}
            : {
                solidWallMask: deriveSouthAdjacentSiblingSolidWallMaskV1({
                  ownerWallMask: shell.wallVisualMask,
                  siblingWallMask: shell.partitionWallVisualMask,
                }),
              }),
        projection: {
          kind: projection.kind,
          placement: projection.placement,
          rowCount: projection.rowCount,
        },
      });
    } catch (error) {
      throw new RoomSpecValidationError(
        `${path}.rowCount`,
        `cannot materialize the declared wall-face projection: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const componentKey = `${sourceKey}\0${projection.sourceComponentId}`;
    if (projectedComponents.has(componentKey)) {
      throw new RoomSpecValidationError(
        path,
        "a structural visual component may own only one projected-face intent",
      );
    }
    projectedComponents.add(componentKey);
  }
  for (const [sourceKey, { placement, shell }] of shellByPlacementKey) {
    if (shell.kind !== "rect-room-shell-v1" || shell.partitionWallVisualMask.spans.length === 0) {
      continue;
    }
    if (projectedComponents.has(`${sourceKey}\0shell-partitions`)) continue;
    try {
      materializeExactLpcWallContributionV1({
        frame: shell.frame,
        bounds: { x: 0, y: 0, width: shell.width, height: shell.height },
        wallVisualMask: shell.partitionWallVisualMask,
        solidWallMask: shell.wallVisualMask,
        projection: null,
      });
    } catch (error) {
      throw new RoomSpecValidationError(
        "$.wallFaceProjections",
        `partition component for placement ${JSON.stringify(placement.id)} cannot materialize ` +
          `without a matching wall-face projection: ${
            error instanceof Error ? error.message : String(error)
          }`,
      );
    }
  }

  try {
    validateGroundSurfacePatchesV1(spec.terrain, spec.frame, "$.terrain");
  } catch (error) {
    throw new RoomSpecValidationError(
      "$.terrain",
      error instanceof Error ? error.message : String(error),
    );
  }
  if (spec.terrain.length === 0) {
    if (
      spec.structuralPlacements.length !== 1 ||
      rectangularShellCount !== 1 ||
      fullFramePlacementCount !== 1
    ) {
      throw new RoomSpecValidationError(
        "$.structuralPlacements",
        "terrain-free rooms require exactly one full-frame rectangular shell",
      );
    }
  } else if (fullFramePlacementCount !== 0) {
    throw new RoomSpecValidationError(
      "$.structuralPlacements",
      "terrain-backed rooms prohibit full-frame structural placements",
    );
  }

  if (spec.hydrology.length > 1) {
    throw new RoomSpecValidationError(
      "$.hydrology",
      "T4 supports at most one impassable water body",
    );
  }
  if (spec.hydrology.length > 0 && spec.terrain.length === 0) {
    throw new RoomSpecValidationError(
      "$.hydrology",
      "an impassable water body requires complete authored ground beneath it",
    );
  }
  assertSortedById(spec.hydrology, "$.hydrology");
  const hydrologySurfaceOwnerById = new Map<string, string>();
  const hydrologyPlans: Array<{
    path: string;
    plan: ReturnType<typeof planImpassableWaterBodyV1>;
  }> = [];
  for (let index = 0; index < spec.hydrology.length; index += 1) {
    const body = spec.hydrology[index]!;
    const path = `$.hydrology[${index}]`;
    if (body.kind !== "impassable-water-body-v1") {
      throw new RoomSpecValidationError(`${path}.kind`, 'must equal "impassable-water-body-v1"');
    }
    if (Buffer.byteLength(body.id, "utf8") > MAX_WATER_BODY_ID_UTF8_BYTES) {
      throw new RoomSpecValidationError(
        `${path}.id`,
        `must contain 1..${MAX_WATER_BODY_ID_UTF8_BYTES} UTF-8 bytes so its generated surface ID remains stable-ID-valid`,
      );
    }
    assertStableId(body.materialFamilyId, `${path}.materialFamilyId`);
    if (!Number.isSafeInteger(body.priority)) {
      throw new RoomSpecValidationError(`${path}.priority`, "must be a safe integer");
    }
    let plan: ReturnType<typeof planImpassableWaterBodyV1>;
    try {
      plan = planImpassableWaterBodyV1({
        frame: spec.frame,
        waterMask: body.waterMask,
      });
    } catch (error) {
      throw new RoomSpecValidationError(
        `${path}.waterMask`,
        error instanceof Error ? error.message : String(error),
      );
    }
    for (const { placement, shell } of shellByPlacementKey.values()) {
      const boundsMask = createCellMask(
        spec.frame,
        Array.from({ length: shell.height }, (_, rowOffset) => ({
          rowOffset: placement.origin.y + rowOffset - spec.frame.y,
          startOffset: placement.origin.x - spec.frame.x,
          endOffset: placement.origin.x + shell.width - spec.frame.x,
        })),
      );
      if (cellMaskCellCount(cellMaskIntersection(plan.renderMask, boundsMask)) !== 0) {
        throw new RoomSpecValidationError(
          `${path}.waterMask`,
          `must leave its complete transition render mask outside structural placement ${JSON.stringify(placement.id)}`,
        );
      }
    }
    const generatedSurfaceId = `${body.id}/surface`;
    const conflictingTerrainIndex = spec.terrain.findIndex(
      (patch) => patch.id === generatedSurfaceId,
    );
    if (conflictingTerrainIndex !== -1) {
      throw new RoomSpecValidationError(
        `$.terrain[${conflictingTerrainIndex}].id`,
        `must not equal generated hydrology surface ID ${JSON.stringify(generatedSurfaceId)}`,
      );
    }
    hydrologySurfaceOwnerById.set(generatedSurfaceId, `hydrology body ${JSON.stringify(body.id)}`);
    hydrologyPlans.push({ path, plan });
  }

  if (spec.elevation.length > 1) {
    throw new RoomSpecValidationError(
      "$.elevation",
      "T5 supports at most one impassable cliff mass",
    );
  }
  assertSortedById(spec.elevation, "$.elevation");
  const elevationSurfaceOwnerById = new Map<string, string>();
  const elevationPlans: Array<{
    path: string;
    plan: ReturnType<typeof planImpassableCliffMassV1>;
  }> = [];
  for (let index = 0; index < spec.elevation.length; index += 1) {
    const mass = spec.elevation[index]!;
    const path = `$.elevation[${index}]`;
    if (mass.kind !== "impassable-cliff-mass-v1") {
      throw new RoomSpecValidationError(`${path}.kind`, 'must equal "impassable-cliff-mass-v1"');
    }
    if (Buffer.byteLength(mass.id, "utf8") > MAX_CLIFF_MASS_ID_UTF8_BYTES) {
      throw new RoomSpecValidationError(
        `${path}.id`,
        `must contain 1..${MAX_CLIFF_MASS_ID_UTF8_BYTES} UTF-8 bytes so its generated surface ID remains stable-ID-valid`,
      );
    }
    assertStableId(mass.materialFamilyId, `${path}.materialFamilyId`);
    if (!Number.isSafeInteger(mass.priority)) {
      throw new RoomSpecValidationError(`${path}.priority`, "must be a safe integer");
    }
    let plan: ReturnType<typeof planImpassableCliffMassV1>;
    try {
      plan = planImpassableCliffMassV1({
        frame: spec.frame,
        cliffMask: mass.cliffMask,
        ...(mass.faceProjection === undefined ? {} : { faceProjection: mass.faceProjection }),
      });
    } catch (error) {
      throw new RoomSpecValidationError(
        `${path}.cliffMask`,
        error instanceof Error ? error.message : String(error),
      );
    }
    for (const { placement, shell } of shellByPlacementKey.values()) {
      const boundsMask = createCellMask(
        spec.frame,
        Array.from({ length: shell.height }, (_, rowOffset) => ({
          rowOffset: placement.origin.y + rowOffset - spec.frame.y,
          startOffset: placement.origin.x - spec.frame.x,
          endOffset: placement.origin.x + shell.width - spec.frame.x,
        })),
      );
      if (cellMaskCellCount(cellMaskIntersection(plan.renderMask, boundsMask)) !== 0) {
        throw new RoomSpecValidationError(
          `${path}.cliffMask`,
          `must leave its complete transition render mask outside structural placement ${JSON.stringify(placement.id)}`,
        );
      }
    }
    for (const hydrology of hydrologyPlans) {
      if (
        cellMaskCellCount(cellMaskIntersection(plan.cliffMask, hydrology.plan.waterMask)) !== 0 ||
        cellMaskCellCount(cellMaskIntersection(plan.cliffMask, hydrology.plan.renderMask)) !== 0 ||
        cellMaskCellCount(cellMaskIntersection(plan.renderMask, hydrology.plan.waterMask)) !== 0 ||
        cellMaskCellCount(cellMaskIntersection(plan.renderMask, hydrology.plan.renderMask)) !== 0
      ) {
        throw new RoomSpecValidationError(
          `${path}.cliffMask`,
          `physical and render authority must be disjoint from ${hydrology.path}`,
        );
      }
    }
    const generatedSurfaceId = `${mass.id}/surface`;
    const conflictingTerrainIndex = spec.terrain.findIndex(
      (patch) => patch.id === generatedSurfaceId,
    );
    if (conflictingTerrainIndex !== -1) {
      throw new RoomSpecValidationError(
        `$.terrain[${conflictingTerrainIndex}].id`,
        `must not equal generated elevation surface ID ${JSON.stringify(generatedSurfaceId)}`,
      );
    }
    const conflictingHydrologyOwner = hydrologySurfaceOwnerById.get(generatedSurfaceId);
    if (conflictingHydrologyOwner !== undefined) {
      throw new RoomSpecValidationError(
        `${path}.id`,
        `generated elevation surface ID ${JSON.stringify(generatedSurfaceId)} conflicts with ${conflictingHydrologyOwner}`,
      );
    }
    elevationSurfaceOwnerById.set(generatedSurfaceId, `elevation mass ${JSON.stringify(mass.id)}`);
    elevationPlans.push({ path, plan });
  }

  if (spec.starts.length !== 1 || spec.starts[0]?.isDefault !== true) {
    throw new RoomSpecValidationError("$.starts", "must contain exactly one default start");
  }
  assertSortedById(spec.starts, "$.starts");
  const startById = new Map(spec.starts.map((start) => [start.id, start]));
  for (let index = 0; index < spec.starts.length; index += 1) {
    const start = spec.starts[index]!;
    assertSameRoomFrame(start.mask, spec.frame, `$.starts[${index}].mask.frame`);
    if (cellMaskCellCount(start.mask) === 0) {
      throw new RoomSpecValidationError(`$.starts[${index}].mask`, "must not be empty");
    }
    if (
      cellMaskCellCount(cellMaskIntersection(start.mask, materializedBoundary.collisionMask)) !== 0
    ) {
      throw new RoomSpecValidationError(
        `$.starts[${index}].mask`,
        "must remain outside room-boundary collision",
      );
    }
    for (const elevation of elevationPlans) {
      if (cellMaskCellCount(cellMaskIntersection(start.mask, elevation.plan.collisionMask)) !== 0) {
        throw new RoomSpecValidationError(
          `$.starts[${index}].mask`,
          `must remain outside impassable cliff collision at ${elevation.path}`,
        );
      }
    }
  }
  assertSortedById(spec.endpoints, "$.endpoints");
  const endpointById = new Map(spec.endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const endpointPortKeys = new Map<string, string>();
  const endpointIdByBoundaryGateId = new Map<string, string>();
  let placementSourcedEndpointCount = 0;
  for (let index = 0; index < spec.endpoints.length; index += 1) {
    const endpoint = spec.endpoints[index]!;
    const path = `$.endpoints[${index}]`;
    assertEndpointRoleClosure(endpoint, path);
    if (endpoint.trigger !== null) {
      assertAreaName(endpoint.trigger.triggerName, `${path}.trigger.triggerName`);
      if (
        endpoint.trigger.emissionTargets.wam === null &&
        endpoint.trigger.emissionTargets.tmj === null
      ) {
        throw new RoomSpecValidationError(
          `${path}.trigger.emissionTargets`,
          "must select at least one output target",
        );
      }
      if (
        endpoint.trigger.wamProperties.length !== 1 ||
        endpoint.trigger.wamProperties[0]?.kind !== "external-exit"
      ) {
        throw new RoomSpecValidationError(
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
        throw new RoomSpecValidationError(
          `${path}.arrival.wamProperties`,
          "named WAM arrivals require exactly one non-default start property",
        );
      }
    } else if (endpoint.arrival?.kind === "default-start") {
      assertStableId(endpoint.arrival.startId, `${path}.arrival.startId`);
      const start = startById.get(endpoint.arrival.startId);
      if (!start?.isDefault) {
        throw new RoomSpecValidationError(
          `${path}.arrival.startId`,
          "must reference the room's default start",
        );
      }
    }
    if (
      !Number.isSafeInteger(endpoint.minimumWidthTiles) ||
      endpoint.minimumWidthTiles < 1 ||
      endpoint.minimumWidthTiles > 16
    ) {
      throw new RoomSpecValidationError(`${path}.minimumWidthTiles`, "must be an integer in 1..16");
    }
    const sources = endpointGeometrySources(endpoint, path);
    if (endpoint.arrival?.kind === "default-start") {
      if (sources.length !== 0) {
        throw new RoomSpecValidationError(
          path,
          "a default-start entry cannot also own sourced geometry",
        );
      }
      continue;
    }
    if (sources.length === 0) {
      throw new RoomSpecValidationError(path, "must resolve at least one authoritative source");
    }
    const sourceKind = sources[0]!.kind;
    if (sources.some((source) => source.kind !== sourceKind)) {
      throw new RoomSpecValidationError(
        path,
        "all trigger/arrival geometry must use one authority kind",
      );
    }
    if (sourceKind === "placement-port") {
      const portSources = sources as PlacementPortGeometrySourceV1[];
      const first = portSources[0]!;
      assertStableId(first.localPortId, `${path}.source.localPortId`);
      const firstPlacementKey = placementKey(first.placement);
      if (!placementInstances.has(firstPlacementKey)) {
        throw new RoomSpecValidationError(path, "references an unknown placement instance");
      }
      if (
        portSources.some(
          (source) =>
            placementKey(source.placement) !== firstPlacementKey ||
            source.localPortId !== first.localPortId,
        )
      ) {
        throw new RoomSpecValidationError(
          path,
          "all trigger/arrival geometry must use one placement port",
        );
      }
      endpointPortKeys.set(endpoint.id, `${firstPlacementKey}\0${first.localPortId}`);
      placementSourcedEndpointCount += 1;
      continue;
    }
    const gateSources = sources as BoundaryGateGeometrySourceV1[];
    const gateId = gateSources[0]!.gateId;
    assertStableId(gateId, `${path}.source.gateId`);
    if (gateSources.some((source) => source.gateId !== gateId)) {
      throw new RoomSpecValidationError(path, "all trigger geometry must use one boundary gate");
    }
    const gate = boundaryGateById.get(gateId);
    if (!gate) {
      throw new RoomSpecValidationError(path, "references an unknown boundary gate");
    }
    if (endpoint.minimumWidthTiles > gate.widthTiles) {
      throw new RoomSpecValidationError(
        `${path}.minimumWidthTiles`,
        "must not exceed the source boundary gate width",
      );
    }
    if (endpointIdByBoundaryGateId.has(gateId)) {
      throw new RoomSpecValidationError(
        path,
        `boundary gate ${JSON.stringify(gateId)} may own only one endpoint`,
      );
    }
    endpointIdByBoundaryGateId.set(gateId, endpoint.id);
  }

  assertSortedById(spec.circulationSpines, "$.circulationSpines");
  for (let index = 0; index < spec.circulationSpines.length; index += 1) {
    const spine = spec.circulationSpines[index]!;
    const path = `$.circulationSpines[${index}]`;
    assertSameRoomFrame(spine.mask, spec.frame, `${path}.mask.frame`);
    if (cellMaskCellCount(spine.mask) === 0) {
      throw new RoomSpecValidationError(`${path}.mask`, "must not be empty");
    }
    if (
      cellMaskCellCount(cellMaskIntersection(spine.mask, materializedBoundary.collisionMask)) !== 0
    ) {
      throw new RoomSpecValidationError(
        `${path}.mask`,
        "must remain outside room-boundary collision",
      );
    }
    for (const elevation of elevationPlans) {
      if (cellMaskCellCount(cellMaskIntersection(spine.mask, elevation.plan.collisionMask)) !== 0) {
        throw new RoomSpecValidationError(
          `${path}.mask`,
          `must remain outside impassable cliff collision at ${elevation.path}`,
        );
      }
    }
    assertSortedUniqueStrings(spine.startIds, `${path}.startIds`);
    assertSortedUniqueStrings(spine.endpointIds, `${path}.endpointIds`);
    if (spine.startIds.length === 0 || spine.endpointIds.length === 0) {
      throw new RoomSpecValidationError(
        path,
        "must name at least one start and one placement-port endpoint",
      );
    }
    for (const [startIndex, startId] of spine.startIds.entries()) {
      if (!startById.has(startId)) {
        throw new RoomSpecValidationError(
          `${path}.startIds[${startIndex}]`,
          "references an unknown room start",
        );
      }
    }
    for (const [endpointIndex, endpointId] of spine.endpointIds.entries()) {
      const endpoint = endpointById.get(endpointId);
      if (!endpoint || endpointPortSources(endpoint, `${path}.endpointIds`).length === 0) {
        throw new RoomSpecValidationError(
          `${path}.endpointIds[${endpointIndex}]`,
          "must reference a placement-port room endpoint",
        );
      }
    }
  }

  assertSortedById(spec.sitePropClusters, "$.sitePropClusters");
  const priorSitePropVisuals: Array<{ id: string; mask: CellMaskV1 }> = [];
  const sitePropPlacementIds = new Set<string>();
  for (let clusterIndex = 0; clusterIndex < spec.sitePropClusters.length; clusterIndex += 1) {
    const cluster = spec.sitePropClusters[clusterIndex]!;
    const path = `$.sitePropClusters[${clusterIndex}]`;
    if (cluster.kind !== "anchored-site-prop-cluster-v1") {
      throw new RoomSpecValidationError(
        `${path}.kind`,
        'must equal "anchored-site-prop-cluster-v1"',
      );
    }
    assertSortedById(cluster.placements, `${path}.placements`);
    for (const [placementIndex, placement] of cluster.placements.entries()) {
      assertPropKey(placement.propKey, `${path}.placements[${placementIndex}].propKey`);
      if (sitePropPlacementIds.has(placement.id)) {
        throw new RoomSpecValidationError(
          `${path}.placements[${placementIndex}].id`,
          "must be globally unique across anchored site-prop clusters",
        );
      }
      sitePropPlacementIds.add(placement.id);
    }

    const sourceForAnchor = (
      placement: PlacementInstanceRefV1,
      anchorPath: string,
    ): {
      placement: FirstSliceFixedStructuralPlacementRequestV1;
      shell: StructuralAuthority;
    } => {
      const source = shellByPlacementKey.get(placementKey(placement));
      if (!source) {
        throw new RoomSpecValidationError(
          anchorPath,
          "references an unknown structural placement instance",
        );
      }
      return source;
    };
    const anchor = cluster.anchor;
    let authorityMask: CellMaskV1;
    try {
      switch (anchor.kind) {
        case "structural-placement-proximity-v1": {
          const source = sourceForAnchor(anchor.placement, `${path}.anchor.placement`);
          authorityMask = projectCellMaskToRoomFrame(
            source.shell.masks.occupancy,
            spec.frame,
            source.placement.origin,
          );
          break;
        }
        case "structural-wall-render-v1": {
          const source = sourceForAnchor(anchor.placement, `${path}.anchor.placement`);
          if (anchor.sourceComponentId !== "wall") {
            throw new TypeError('sourceComponentId must equal "wall" in the current slice');
          }
          const wallMask = projectCellMaskToRoomFrame(
            source.shell.wallVisualMask,
            spec.frame,
            source.placement.origin,
          );
          const projection = spec.wallFaceProjections.find(
            (candidate) =>
              placementKey(candidate.sourcePlacement) === placementKey(anchor.placement) &&
              candidate.sourceComponentId === anchor.sourceComponentId,
          );
          const visible = materializeSouthFacingWallProjectionV1({
            frame: spec.frame,
            bounds: {
              x: source.placement.origin.x,
              y: source.placement.origin.y,
              width: source.shell.width,
              height: source.shell.height,
            },
            wallVisualMask: wallMask,
            projection:
              projection === undefined
                ? null
                : {
                    kind: projection.kind,
                    placement: projection.placement,
                    rowCount: projection.rowCount,
                  },
          });
          authorityMask =
            visible.projectedFace === null
              ? visible.primaryMask
              : cellMaskUnion(visible.primaryMask, visible.projectedFace.mask);
          break;
        }
        case "placement-port-proximity-v1": {
          const source = sourceForAnchor(anchor.placement, `${path}.anchor.placement`);
          const port = source.shell.ports.find((candidate) => candidate.id === anchor.localPortId);
          if (!port) {
            throw new TypeError(
              `references unknown placement port ${JSON.stringify(anchor.localPortId)}`,
            );
          }
          authorityMask = projectCellMaskToRoomFrame(
            anchor.part === "threshold" ? port.thresholdMask : port.approachMask,
            spec.frame,
            source.placement.origin,
          );
          break;
        }
        case "hydrology-edge-v1": {
          const bodyIndex = spec.hydrology.findIndex((body) => body.id === anchor.hydrologyId);
          if (bodyIndex === -1) {
            throw new TypeError(
              `references unknown hydrology body ${JSON.stringify(anchor.hydrologyId)}`,
            );
          }
          authorityMask = deriveSitePropAuthorityEdgeMaskV1(
            hydrologyPlans[bodyIndex]!.plan.waterMask,
          );
          break;
        }
        case "elevation-edge-v1": {
          const massIndex = spec.elevation.findIndex((mass) => mass.id === anchor.elevationId);
          if (massIndex === -1) {
            throw new TypeError(
              `references unknown elevation mass ${JSON.stringify(anchor.elevationId)}`,
            );
          }
          authorityMask = deriveSitePropAuthorityEdgeMaskV1(
            elevationPlans[massIndex]!.plan.cliffMask,
          );
          break;
        }
      }
      const materialized = materializeAnchoredSitePropClusterV1(spec.frame, cluster, authorityMask);
      for (const placement of materialized.placements) {
        for (const prior of priorSitePropVisuals) {
          if (cellMaskCellCount(cellMaskIntersection(placement.visualMask, prior.mask)) !== 0) {
            throw new TypeError(
              `full sprite extent for ${JSON.stringify(placement.id)} must not overlap site prop ${JSON.stringify(prior.id)}`,
            );
          }
        }
        priorSitePropVisuals.push({ id: placement.id, mask: placement.visualMask });
        for (const { placement: shellPlacement, shell } of shellByPlacementKey.values()) {
          const structuralCollision = projectCellMaskToRoomFrame(
            shell.masks.collision,
            spec.frame,
            shellPlacement.origin,
          );
          if (
            cellMaskCellCount(
              cellMaskIntersection(placement.collisionMask, structuralCollision),
            ) !== 0
          ) {
            throw new TypeError(
              `collision footprint for ${JSON.stringify(placement.id)} must not overlap structural placement ${JSON.stringify(shellPlacement.id)}`,
            );
          }
        }
        for (const hydrology of hydrologyPlans) {
          if (
            cellMaskCellCount(
              cellMaskIntersection(placement.collisionMask, hydrology.plan.collisionMask),
            ) !== 0
          ) {
            throw new TypeError(
              `collision footprint for ${JSON.stringify(placement.id)} must not overlap environmental collision at ${hydrology.path}`,
            );
          }
        }
        for (const elevation of elevationPlans) {
          if (
            cellMaskCellCount(
              cellMaskIntersection(placement.collisionMask, elevation.plan.collisionMask),
            ) !== 0
          ) {
            throw new TypeError(
              `collision footprint for ${JSON.stringify(placement.id)} must not overlap environmental collision at ${elevation.path}`,
            );
          }
          if (
            elevation.plan.faceProjection?.kind === "south-hanging-cliff-v2" &&
            cellMaskCellCount(
              cellMaskIntersection(placement.visualMask, elevation.plan.renderMask),
            ) !== 0
          ) {
            throw new TypeError(
              `full sprite extent for ${JSON.stringify(placement.id)} must not overlap sealed plateau rendering at ${elevation.path}`,
            );
          }
        }
        for (const [startIndex, start] of spec.starts.entries()) {
          if (cellMaskCellCount(cellMaskIntersection(placement.collisionMask, start.mask)) !== 0) {
            throw new TypeError(
              `collision footprint for ${JSON.stringify(placement.id)} must not overlap $.starts[${startIndex}].mask`,
            );
          }
        }
        for (const [spineIndex, spine] of spec.circulationSpines.entries()) {
          if (cellMaskCellCount(cellMaskIntersection(placement.collisionMask, spine.mask)) !== 0) {
            throw new TypeError(
              `collision footprint for ${JSON.stringify(placement.id)} must not overlap $.circulationSpines[${spineIndex}].mask`,
            );
          }
        }
      }
    } catch (error) {
      throw new RoomSpecValidationError(
        path,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  const zoneIds = new Set<string>();
  const planningOrders = new Set<number>();
  let previousZone: FurnishingZoneIntentV1 | undefined;
  const zoneRects: FurnishingZoneIntentV1[] = [];
  const soleShell =
    shellByPlacementKey.size === 1
      ? [...shellByPlacementKey.values()].find(({ shell }) => shell.kind === "rect-room-shell-v1")
      : undefined;
  if (spec.furnishingZones.length > 0 && soleShell === undefined) {
    throw new RoomSpecValidationError(
      "$.furnishingZones",
      "furnishing requires the room's sole structural placement to be a rectangular shell",
    );
  }
  for (let index = 0; index < spec.furnishingZones.length; index += 1) {
    const zone = spec.furnishingZones[index]!;
    const path = `$.furnishingZones[${index}]`;
    assertStableId(zone.id, `${path}.id`);
    if (zoneIds.has(zone.id)) {
      throw new RoomSpecValidationError(`${path}.id`, "must be unique");
    }
    zoneIds.add(zone.id);
    if (
      !Number.isSafeInteger(zone.planningOrder) ||
      zone.planningOrder < 0 ||
      planningOrders.has(zone.planningOrder)
    ) {
      throw new RoomSpecValidationError(
        `${path}.planningOrder`,
        "must be a unique non-negative safe integer",
      );
    }
    planningOrders.add(zone.planningOrder);
    if (
      previousZone &&
      (previousZone.planningOrder > zone.planningOrder ||
        (previousZone.planningOrder === zone.planningOrder &&
          compareUtf8(previousZone.id, zone.id) >= 0))
    ) {
      throw new RoomSpecValidationError(
        "$.furnishingZones",
        "must be sorted by planningOrder then unsigned UTF-8 ID",
      );
    }
    previousZone = zone;
    assertRectInsideFrame(zone.rect, spec.frame, `${path}.rect`);
    if (soleShell) {
      const interior = {
        x: soleShell.placement.origin.x + 1,
        y: soleShell.placement.origin.y + soleShell.shell.northWallDepth,
        width: soleShell.shell.width - 2,
        height: soleShell.shell.height - soleShell.shell.northWallDepth - 1,
      };
      if (
        zone.rect.x < interior.x ||
        zone.rect.y < interior.y ||
        zone.rect.x + zone.rect.width > interior.x + interior.width ||
        zone.rect.y + zone.rect.height > interior.y + interior.height
      ) {
        throw new RoomSpecValidationError(
          `${path}.rect`,
          "must lie inside the materialized shell's walkable interior",
        );
      }
    }
    for (const previous of zoneRects) {
      const overlaps =
        zone.rect.x < previous.rect.x + previous.rect.width &&
        previous.rect.x < zone.rect.x + zone.rect.width &&
        zone.rect.y < previous.rect.y + previous.rect.height &&
        previous.rect.y < zone.rect.y + zone.rect.height;
      if (overlaps) {
        throw new RoomSpecValidationError(
          `${path}.rect`,
          `must not overlap furnishing zone ${JSON.stringify(previous.id)}`,
        );
      }
    }
    zoneRects.push(zone);
    assertDisplayText(zone.seed, `${path}.seed`, 1, 400);
    if (zone.wallProjectionMode !== undefined && zone.wallProjectionMode !== "curated-overlap-v1") {
      throw new RoomSpecValidationError(
        `${path}.wallProjectionMode`,
        'when present, must equal "curated-overlap-v1"',
      );
    }
    assertSortedById(zone.supports, `${path}.supports`);
    for (let supportIndex = 0; supportIndex < zone.supports.length; supportIndex += 1) {
      const support = zone.supports[supportIndex]!;
      const supportPath = `${path}.supports[${supportIndex}]`;
      assertStableId(
        support.placement.placementRequestId,
        `${supportPath}.placement.placementRequestId`,
      );
      assertStableId(support.placement.instanceKey, `${supportPath}.placement.instanceKey`);
      const sourceKey = placementKey(support.placement);
      const source = shellByPlacementKey.get(sourceKey);
      if (!source) {
        throw new RoomSpecValidationError(
          `${supportPath}.placement`,
          "must reference a known structural placement instance",
        );
      }
      if (support.side !== "north") {
        throw new RoomSpecValidationError(
          `${supportPath}.side`,
          'the current furnisher supports only the "north" structural face',
        );
      }
      const sourceComponentId = support.sourceComponentId ?? "wall";
      if (sourceComponentId !== "wall" && sourceComponentId !== "shell-partitions") {
        throw new RoomSpecValidationError(
          `${supportPath}.sourceComponentId`,
          'must equal "wall" or "shell-partitions"',
        );
      }
      if (source.shell.kind !== "rect-room-shell-v1") {
        throw new RoomSpecValidationError(
          `${supportPath}.placement`,
          "furnishing support requires a rectangular structural shell",
        );
      }
      const sourceComponentMask =
        sourceComponentId === "wall"
          ? source.shell.wallVisualMask
          : source.shell.partitionWallVisualMask;
      if (sourceComponentMask.spans.length === 0) {
        throw new RoomSpecValidationError(
          `${supportPath}.sourceComponentId`,
          `source component ${JSON.stringify(sourceComponentId)} has no visible geometry`,
        );
      }
      const projection = spec.wallFaceProjections.find(
        (candidate) =>
          candidate.sourcePlacement.placementRequestId === support.placement.placementRequestId &&
          candidate.sourcePlacement.instanceKey === support.placement.instanceKey &&
          candidate.sourceComponentId === sourceComponentId,
      );
      const projected = materializeSouthFacingWallProjectionV1({
        frame: source.shell.frame,
        bounds: {
          x: 0,
          y: 0,
          width: source.shell.width,
          height: source.shell.height,
        },
        wallVisualMask: sourceComponentMask,
        ...(sourceComponentId === "shell-partitions"
          ? { solidWallMask: source.shell.wallVisualMask }
          : {}),
        projection:
          projection === undefined
            ? null
            : {
                kind: projection.kind,
                placement: projection.placement,
                rowCount: projection.rowCount,
              },
      });
      const visibleLocalMask =
        projected.projectedFace === null
          ? projected.primaryMask
          : cellMaskUnion(projected.primaryMask, projected.projectedFace.mask);
      const visibleRoomMask = projectCellMaskToRoomFrame(
        visibleLocalMask,
        spec.frame,
        source.placement.origin,
      );
      const mountRow = zone.rect.y - 1;
      const hasAdjacentBacking = visibleRoomMask.spans.some((span) => {
        const y = visibleRoomMask.frame.y + span.rowOffset;
        const startX = visibleRoomMask.frame.x + span.startOffset;
        const endX = visibleRoomMask.frame.x + span.endOffset;
        return y === mountRow && startX < zone.rect.x + zone.rect.width && zone.rect.x < endX;
      });
      if (!hasAdjacentBacking) {
        throw new RoomSpecValidationError(
          supportPath,
          `north support requires the zone to touch visible ${JSON.stringify(sourceComponentId)} geometry`,
        );
      }
    }
    const overrideMode = zone.overrides.mode ?? "augment";
    if (overrideMode !== "augment" && overrideMode !== "exact") {
      throw new RoomSpecValidationError(
        `${path}.overrides.mode`,
        'must equal "augment" or "exact"',
      );
    }
    assertSortedUniquePropKeys(zone.overrides.include, `${path}.overrides.include`);
    assertSortedUniquePropKeys(zone.overrides.exclude, `${path}.overrides.exclude`);
    if (
      overrideMode === "exact" &&
      (zone.overrides.include.length > 0 || zone.overrides.exclude.length > 0)
    ) {
      throw new RoomSpecValidationError(
        `${path}.overrides`,
        "exact furnishing mode requires empty include and exclude overrides",
      );
    }
    const authoredPlacementIds = new Set<string>();
    for (let placeIndex = 0; placeIndex < zone.overrides.place.length; placeIndex += 1) {
      const placement = zone.overrides.place[placeIndex]!;
      const placePath = `${path}.overrides.place[${placeIndex}]`;
      if (overrideMode === "exact" && placement.id === undefined) {
        throw new RoomSpecValidationError(
          `${placePath}.id`,
          "is required in exact furnishing mode",
        );
      }
      if (placement.id !== undefined) {
        assertStableId(placement.id, `${placePath}.id`);
        if (authoredPlacementIds.has(placement.id)) {
          throw new RoomSpecValidationError(`${placePath}.id`, "must be unique in the zone");
        }
      }
      if (overrideMode === "exact" && placement.hostPlacementId === undefined) {
        throw new RoomSpecValidationError(
          `${placePath}.hostPlacementId`,
          "must explicitly name an earlier host or be null in exact furnishing mode",
        );
      }
      if (typeof placement.hostPlacementId === "string") {
        assertStableId(placement.hostPlacementId, `${placePath}.hostPlacementId`);
        if (!authoredPlacementIds.has(placement.hostPlacementId)) {
          throw new RoomSpecValidationError(
            `${placePath}.hostPlacementId`,
            "must reference an earlier authored placement in the same zone",
          );
        }
      }
      assertPropKey(placement.propKey, `${placePath}.propKey`);
      if (!Number.isSafeInteger(placement.x) || !Number.isSafeInteger(placement.yBase)) {
        throw new RoomSpecValidationError(
          placePath,
          "x and yBase must be safe integer room coordinates",
        );
      }
      if (placement.id !== undefined) authoredPlacementIds.add(placement.id);
    }
  }

  if (spec.routes.length > MAX_REQUIRED_GROUND_ROUTES_V1) {
    throw new RoomSpecValidationError(
      "$.routes",
      `supports at most ${MAX_REQUIRED_GROUND_ROUTES_V1} required ground routes`,
    );
  }
  if (spec.routes.length > 0 && spec.terrain.length === 0) {
    throw new RoomSpecValidationError(
      "$.routes",
      "a ground route requires a complete authored terrain surface",
    );
  }
  assertSortedById(spec.routes, "$.routes");
  const routeSourceEndpointIds = new Set<string>();
  const routeTargetEndpointIds = new Set<string>();
  const directedRoutePairs = new Set<string>();
  const routePriorities = new Set<number>();
  let aggregateRouteStateSpace = 0;
  const maximumTerrainPriority =
    spec.terrain.length === 0
      ? Number.NEGATIVE_INFINITY
      : Math.max(...spec.terrain.map((patch) => patch.priority));
  const terrainIndexById = new Map(spec.terrain.map((patch, index) => [patch.id, index]));
  for (let index = 0; index < spec.routes.length; index += 1) {
    const route = spec.routes[index]!;
    const path = `$.routes[${index}]`;
    if (route.kind !== "required-ground-route-v1") {
      throw new RoomSpecValidationError(`${path}.kind`, 'must equal "required-ground-route-v1"');
    }
    if (Buffer.byteLength(route.id, "utf8") > MAX_GROUND_ROUTE_ID_UTF8_BYTES) {
      throw new RoomSpecValidationError(
        `${path}.id`,
        `must contain 1..${MAX_GROUND_ROUTE_ID_UTF8_BYTES} UTF-8 bytes so its generated surface ID remains stable-ID-valid`,
      );
    }
    const generatedSurfaceId = `${route.id}/surface`;
    const conflictingTerrainIndex = terrainIndexById.get(generatedSurfaceId);
    if (conflictingTerrainIndex !== undefined) {
      throw new RoomSpecValidationError(
        `$.terrain[${conflictingTerrainIndex}].id`,
        `must not equal generated route surface ID ${JSON.stringify(generatedSurfaceId)}`,
      );
    }
    const conflictingHydrologyOwner = hydrologySurfaceOwnerById.get(generatedSurfaceId);
    if (conflictingHydrologyOwner !== undefined) {
      throw new RoomSpecValidationError(
        `${path}.id`,
        `generated route surface ID ${JSON.stringify(generatedSurfaceId)} conflicts with ${conflictingHydrologyOwner}`,
      );
    }
    const conflictingElevationOwner = elevationSurfaceOwnerById.get(generatedSurfaceId);
    if (conflictingElevationOwner !== undefined) {
      throw new RoomSpecValidationError(
        `${path}.id`,
        `generated route surface ID ${JSON.stringify(generatedSurfaceId)} conflicts with ${conflictingElevationOwner}`,
      );
    }
    assertStableId(route.fromEndpointId, `${path}.fromEndpointId`);
    assertStableId(route.toEndpointId, `${path}.toEndpointId`);
    assertStableId(route.materialFamilyId, `${path}.materialFamilyId`);
    if (route.fromEndpointId === route.toEndpointId) {
      throw new RoomSpecValidationError(path, "route endpoints must be distinct");
    }
    const source = endpointById.get(route.fromEndpointId);
    const target = endpointById.get(route.toEndpointId);
    if (
      source?.role !== "entry" ||
      source.trigger !== null ||
      source.arrival?.kind !== "default-start"
    ) {
      throw new RoomSpecValidationError(
        `${path}.fromEndpointId`,
        "must reference a default-start entry endpoint",
      );
    }
    if (
      (target?.role !== "exit" && target?.role !== "bidirectional") ||
      target.trigger === null ||
      endpointPortSources(target, `$.endpoints`).length === 0
    ) {
      throw new RoomSpecValidationError(
        `${path}.toEndpointId`,
        "must reference a trigger-bearing placement-port exit-capable endpoint",
      );
    }
    if (!Number.isSafeInteger(route.widthTiles) || route.widthTiles < 1 || route.widthTiles > 16) {
      throw new RoomSpecValidationError(`${path}.widthTiles`, "must be an integer in 1..16");
    }
    if (
      route.widthTiles < source.minimumWidthTiles ||
      route.widthTiles < target.minimumWidthTiles
    ) {
      throw new RoomSpecValidationError(
        `${path}.widthTiles`,
        "must meet both endpoint minimum widths",
      );
    }
    if (route.widthTiles > spec.frame.width || route.widthTiles > spec.frame.height) {
      throw new RoomSpecValidationError(
        `${path}.widthTiles`,
        "must fit a square route-planner footprint inside the complete room frame",
      );
    }
    const routeStateSpace =
      (spec.frame.width - route.widthTiles + 1) * (spec.frame.height - route.widthTiles + 1);
    aggregateRouteStateSpace += routeStateSpace;
    if (aggregateRouteStateSpace > MAX_ROUTE_PLANNER_STATE_BUDGET_V1) {
      throw new RoomSpecValidationError(
        "$.routes",
        `aggregate route-planner state space must not exceed ${MAX_ROUTE_PLANNER_STATE_BUDGET_V1.toLocaleString("en-US")}`,
      );
    }
    const sourceStart = startById.get(source.arrival.startId)!;
    const sourceBounds = maskBoundingDimensions(sourceStart.mask);
    if (sourceBounds.width > route.widthTiles || sourceBounds.height > route.widthTiles) {
      throw new RoomSpecValidationError(
        `${path}.widthTiles`,
        `must contain the source default-start mask's ${sourceBounds.width}x${sourceBounds.height} bounding box`,
      );
    }
    const targetPortKey = endpointPortKeys.get(target.id)!;
    const targetPortWidth = placementPortWidthByKey.get(targetPortKey);
    if (targetPortWidth === undefined) {
      throw new RoomSpecValidationError(
        `${path}.toEndpointId`,
        "must resolve a known placement-port exit endpoint",
      );
    }
    if (targetPortWidth > route.widthTiles) {
      throw new RoomSpecValidationError(
        `${path}.widthTiles`,
        `must contain the target threshold's ${targetPortWidth}-tile width`,
      );
    }
    if (!Number.isSafeInteger(route.priority) || route.priority <= maximumTerrainPriority) {
      throw new RoomSpecValidationError(
        `${path}.priority`,
        "must be a safe integer greater than every authored terrain priority",
      );
    }
    const directedPair = `${route.fromEndpointId}\0${route.toEndpointId}`;
    if (directedRoutePairs.has(directedPair)) {
      throw new RoomSpecValidationError(path, "directed endpoint pair must be unique");
    }
    directedRoutePairs.add(directedPair);
    if (routeTargetEndpointIds.has(route.toEndpointId)) {
      throw new RoomSpecValidationError(
        `${path}.toEndpointId`,
        "must be unique across required ground routes",
      );
    }
    routeTargetEndpointIds.add(route.toEndpointId);
    if (routePriorities.has(route.priority)) {
      throw new RoomSpecValidationError(
        `${path}.priority`,
        "must be unique across required ground routes",
      );
    }
    routePriorities.add(route.priority);
    routeSourceEndpointIds.add(route.fromEndpointId);
  }
  for (const endpoint of spec.endpoints) {
    if (endpoint.arrival?.kind === "default-start" && !routeSourceEndpointIds.has(endpoint.id)) {
      throw new RoomSpecValidationError(
        "$.routes",
        `must route default-start entry endpoint ${JSON.stringify(endpoint.id)}`,
      );
    }
  }

  if (spec.foundations.length > MAX_STRUCTURE_FOUNDATIONS_V1) {
    throw new RoomSpecValidationError(
      "$.foundations",
      `supports at most ${MAX_STRUCTURE_FOUNDATIONS_V1} structure foundations`,
    );
  }
  if (spec.foundations.length > 0 && spec.routes.length === 0) {
    throw new RoomSpecValidationError(
      "$.foundations",
      "a structure foundation requires its materialized ground route",
    );
  }
  assertSortedById(spec.foundations, "$.foundations");
  const routeById = new Map(spec.routes.map((route) => [route.id, route]));
  const generatedSurfaceOwnerById = new Map<string, string>();
  for (const route of spec.routes) {
    generatedSurfaceOwnerById.set(`${route.id}/surface`, `route ${JSON.stringify(route.id)}`);
  }
  for (const [index, patch] of spec.terrain.entries()) {
    generatedSurfaceOwnerById.set(patch.id, `terrain patch at $.terrain[${index}]`);
  }
  for (const [surfaceId, owner] of hydrologySurfaceOwnerById) {
    generatedSurfaceOwnerById.set(surfaceId, owner);
  }
  for (const [surfaceId, owner] of elevationSurfaceOwnerById) {
    generatedSurfaceOwnerById.set(surfaceId, owner);
  }
  const maximumRoutePriority =
    spec.routes.length === 0
      ? maximumTerrainPriority
      : Math.max(maximumTerrainPriority, ...spec.routes.map((route) => route.priority));
  const foundationSourcePlacementKeys = new Set<string>();
  const foundationSourceRouteIds = new Set<string>();
  const foundationPriorities = new Set<number>();
  for (let index = 0; index < spec.foundations.length; index += 1) {
    const foundation = spec.foundations[index]!;
    const path = `$.foundations[${index}]`;
    if (foundation.kind !== "structure-foundation-v1") {
      throw new RoomSpecValidationError(`${path}.kind`, 'must equal "structure-foundation-v1"');
    }
    if (Buffer.byteLength(foundation.id, "utf8") > MAX_FOUNDATION_ID_UTF8_BYTES) {
      throw new RoomSpecValidationError(
        `${path}.id`,
        `must contain 1..${MAX_FOUNDATION_ID_UTF8_BYTES} UTF-8 bytes so its generated surface ID remains stable-ID-valid`,
      );
    }
    assertStableId(
      foundation.sourcePlacement.placementRequestId,
      `${path}.sourcePlacement.placementRequestId`,
    );
    assertStableId(foundation.sourcePlacement.instanceKey, `${path}.sourcePlacement.instanceKey`);
    const sourcePlacementKey = placementKey(foundation.sourcePlacement);
    if (!placementInstances.has(sourcePlacementKey)) {
      throw new RoomSpecValidationError(
        `${path}.sourcePlacement`,
        "must reference a known structural placement instance",
      );
    }
    if (foundationSourcePlacementKeys.has(sourcePlacementKey)) {
      throw new RoomSpecValidationError(
        `${path}.sourcePlacement`,
        "must be unique across structure foundations",
      );
    }
    foundationSourcePlacementKeys.add(sourcePlacementKey);
    assertStableId(foundation.sourceRouteId, `${path}.sourceRouteId`);
    const route = routeById.get(foundation.sourceRouteId);
    if (!route) {
      throw new RoomSpecValidationError(
        `${path}.sourceRouteId`,
        "must reference the materialized required ground route",
      );
    }
    if (foundationSourceRouteIds.has(foundation.sourceRouteId)) {
      throw new RoomSpecValidationError(
        `${path}.sourceRouteId`,
        "must be unique across structure foundations",
      );
    }
    foundationSourceRouteIds.add(foundation.sourceRouteId);
    const routeTargetPlacementPortKey = endpointPortKeys.get(route.toEndpointId);
    if (!routeTargetPlacementPortKey?.startsWith(`${sourcePlacementKey}\0`)) {
      throw new RoomSpecValidationError(
        `${path}.sourcePlacement`,
        "must own the placement-port threshold targeted by sourceRouteId",
      );
    }
    assertStableId(foundation.materialFamilyId, `${path}.materialFamilyId`);
    if (!Number.isSafeInteger(foundation.priority) || foundation.priority <= maximumRoutePriority) {
      throw new RoomSpecValidationError(
        `${path}.priority`,
        "must be a safe integer greater than every authored terrain and route priority",
      );
    }
    if (foundationPriorities.has(foundation.priority)) {
      throw new RoomSpecValidationError(
        `${path}.priority`,
        "must be unique across structure foundations",
      );
    }
    foundationPriorities.add(foundation.priority);
    const generatedSurfaceId = `${foundation.id}/surface`;
    const conflictingOwner = generatedSurfaceOwnerById.get(generatedSurfaceId);
    if (conflictingOwner !== undefined) {
      throw new RoomSpecValidationError(
        `${path}.id`,
        `generated surface ID ${JSON.stringify(generatedSurfaceId)} conflicts with ${conflictingOwner}`,
      );
    }
    generatedSurfaceOwnerById.set(
      generatedSurfaceId,
      `foundation ${JSON.stringify(foundation.id)}`,
    );
  }

  assertSortedById(spec.externalConnections, "$.externalConnections");
  const connectedEndpoints = new Set<string>();
  for (let index = 0; index < spec.externalConnections.length; index += 1) {
    const connection = spec.externalConnections[index]!;
    const path = `$.externalConnections[${index}]`;
    assertStableId(connection.worldPortalId, `${path}.worldPortalId`);
    assertStableId(connection.fromEndpointId, `${path}.fromEndpointId`);
    assertStableId(connection.toRoomId, `${path}.toRoomId`);
    assertStableId(connection.toEndpointId, `${path}.toEndpointId`);
    assertMapStorageWamPath(connection.targetWamPath, `${path}.targetWamPath`);
    if (connection.targetWamPath !== `maps/${connection.toRoomId}.wam`) {
      throw new RoomSpecValidationError(
        `${path}.targetWamPath`,
        'must equal "maps/<target room id>.wam"',
      );
    }
    assertAreaName(connection.targetArrivalName, `${path}.targetArrivalName`, true);
    const endpoint = endpointById.get(connection.fromEndpointId);
    if (endpoint?.trigger === null || endpoint === undefined) {
      throw new RoomSpecValidationError(
        `${path}.fromEndpointId`,
        "must reference a trigger-bearing room endpoint",
      );
    }
    if (connectedEndpoints.has(connection.fromEndpointId)) {
      throw new RoomSpecValidationError(
        `${path}.fromEndpointId`,
        "may have only one external connection in this slice",
      );
    }
    connectedEndpoints.add(connection.fromEndpointId);
    if (
      endpoint.trigger.emissionTargets.wam === null ||
      endpoint.trigger.wamProperties.length !== 1 ||
      endpoint.trigger.wamProperties[0]?.kind !== "external-exit"
    ) {
      throw new RoomSpecValidationError(
        `${path}.fromEndpointId`,
        "endpoint trigger must emit one WAM area with exactly one external-exit property",
      );
    }
  }

  for (const endpoint of spec.endpoints) {
    if (
      endpoint.trigger?.wamProperties.some((property) => property.kind === "external-exit") &&
      !connectedEndpoints.has(endpoint.id)
    ) {
      throw new RoomSpecValidationError(
        "$.externalConnections",
        `must materialize external-exit endpoint ${JSON.stringify(endpoint.id)}`,
      );
    }
  }

  for (const gate of gatedBoundary?.gates ?? []) {
    const endpointId = endpointIdByBoundaryGateId.get(gate.id);
    if (gate.requiredConnection && endpointId === undefined) {
      throw new RoomSpecValidationError(
        "$.endpoints",
        `required boundary gate ${JSON.stringify(gate.id)} must own exactly one exit endpoint`,
      );
    }
    if (
      gate.requiredConnection &&
      endpointId !== undefined &&
      !connectedEndpoints.has(endpointId)
    ) {
      throw new RoomSpecValidationError(
        "$.externalConnections",
        `required boundary gate ${JSON.stringify(gate.id)} must own exactly one external connection`,
      );
    }
  }

  // This map is kept for the materializer contract: an endpoint names exactly
  // one authored port, while the port ID itself remains catalog-resolved.
  if (endpointPortKeys.size !== placementSourcedEndpointCount) {
    throw new RoomSpecValidationError("$.endpoints", "must have complete port-source closure");
  }
  assertExactDependencyClosure(spec);
  return spec;
}

export function assertRoomSpecV1(value: unknown): asserts value is RoomSpecV1 {
  parseRoomSpecV1(value);
}

export function isRoomSpecV1(value: unknown): value is RoomSpecV1 {
  try {
    assertRoomSpecV1(value);
    return true;
  } catch {
    return false;
  }
}
