import type { CanonicalJsonValueV1 } from "./canonical-json.ts";
import type { CellMaskV1 } from "./cell-mask.ts";
import type { ExternalModuleSnapshotV1, RolloutFlagsV1 } from "./rollout-flags.ts";

/** Normalized semantic identifier. Runtime validation is in validate-inputs.ts. */
export type StableIdV1 = string;
export type Sha256HexV1 = string;
export type MapStorageWamPathV1 = string;

export interface TilePointV1 {
  x: number;
  y: number;
}

export interface TileRectV1 extends TilePointV1 {
  width: number;
  height: number;
}

export type CardinalDirectionV1 = "north" | "east" | "south" | "west";

export const TILE_TRANSFORMS_V1 = [
  "identity",
  "rotate-90",
  "rotate-180",
  "rotate-270",
  "flip-x",
  "flip-y",
  "flip-diagonal",
  "flip-antidiagonal",
] as const;

export type TileTransformV1 = (typeof TILE_TRANSFORMS_V1)[number];

export type PortTypeV1 = "door" | "path" | "corridor" | "portal" | "bridge" | "water" | "stairs";

export type RenderBandV1 =
  | "ground"
  | "water"
  | "paths"
  | "decals"
  | "structures"
  | "flora"
  | "props"
  | "deco"
  | "above-props"
  | "above-flora";

export interface InputBlobRefV1 {
  path: string;
  mediaType: "application/json" | "image/png" | "text/plain";
  sha256: Sha256HexV1;
  byteLength: number;
}

export interface JsonGoldenArtifactV1 {
  path: string;
  sha256: Sha256HexV1;
  byteLength: number;
}

export interface OrderedJsonMemberV1 {
  key: string;
  value: OrderedJsonValueV1;
}

export type OrderedJsonValueV1 =
  null | boolean | number | string | OrderedJsonValueV1[] | OrderedJsonObjectV1;

export interface OrderedJsonObjectV1 {
  members: OrderedJsonMemberV1[];
}

export interface WamEntityCollectionSpecV1 {
  url: string;
  type: "file" | "marketplace";
}

/**
 * Compatibility profile for enumerable WAM output. This is deliberately
 * separate from canonical semantic JSON: property insertion order is part of
 * the current byte oracle.
 */
export interface WamCompatibilityProfileV1 {
  schemaVersion: "wam-compatibility-profile@1";
  topLevelKeyOrder: Array<
    | "version"
    | "mapUrl"
    | "entities"
    | "entityCollections"
    | "areas"
    | "lastCommandId"
    | "settings"
    | "vendor"
    | "metadata"
  >;
  entityCollections: WamEntityCollectionSpecV1[];
  vendorBeforeMetadata: true;
  goldenSource: JsonGoldenArtifactV1;
}

export interface SameWorldGoldenCaseV1 {
  id: StableIdV1;
  request: OrderedJsonObjectV1;
  response: JsonGoldenArtifactV1;
}

export interface LiveCompatibilityOracleV1<CompilerFingerprint = unknown> {
  schemaVersion: "live-compatibility-oracle@1";
  compiler: CompilerFingerprint;
  registry: JsonGoldenArtifactV1;
  sameWorldCases: SameWorldGoldenCaseV1[];
  wamProfile: WamCompatibilityProfileV1;
}

export interface PublicRuntimeSnapshotV1 {
  playBaseUrl: string;
  viewerCharactersUrl: string;
  /** The maps domain (map-storage) base; the prop collection is served here. */
  mapsBaseUrl: string;
  /** Exact absolute WAM strings; Furniture+Office are derived from playBaseUrl,
   *  the third (the prop collection) from mapsBaseUrl. Order is semantic. */
  entityCollections: [
    WamEntityCollectionSpecV1 & { type: "file" },
    WamEntityCollectionSpecV1 & { type: "file" },
    WamEntityCollectionSpecV1 & { type: "file" },
  ];
}

export type PrefabParameterSlotV1 =
  | ResourceParameterSlotV1
  | IntegerParameterSlotV1
  | BooleanParameterSlotV1
  | StringParameterSlotV1
  | OpeningListParameterSlotV1
  | RectShellPartitionsParameterSlotV1;

export interface ParameterSlotCommonV1 {
  id: StableIdV1;
  required: boolean;
  semantic: boolean;
}

export interface ResourceParameterSlotV1 extends ParameterSlotCommonV1 {
  kind: "material-family" | "sprite-family" | "feature-family";
  allowedIds: StableIdV1[];
  defaultValue?: StableIdV1;
}

export interface IntegerParameterSlotV1 extends ParameterSlotCommonV1 {
  kind: "integer";
  minimum: number;
  maximum: number;
  step: number;
  defaultValue?: number;
}

export interface BooleanParameterSlotV1 extends ParameterSlotCommonV1 {
  kind: "boolean";
  defaultValue?: boolean;
}

export interface StringParameterSlotV1 extends ParameterSlotCommonV1 {
  kind: "stable-id" | "display-string";
  maximumUtf8Bytes: number;
  defaultValue?: string;
}

export interface OpeningListParameterSlotV1 extends ParameterSlotCommonV1 {
  kind: "rect-shell-openings";
  minimumItems: number;
  maximumItems: number;
}

export interface RectShellPartitionsParameterSlotV1 extends ParameterSlotCommonV1 {
  kind: "rect-shell-partitions";
  maximumDoorways: number;
}

export interface RectRoomShellOpeningV1 {
  id: StableIdV1;
  side: CardinalDirectionV1;
  offsetTiles: number;
  widthTiles: number;
  portType: PortTypeV1;
  approachDepthTiles: number;
  requiredConnection: boolean;
}

export interface RectShellInternalDoorwayV1 {
  id: StableIdV1;
  /** Complete cut through the authored partition wall footprint. */
  passageMask: CellMaskV1;
  /**
   * Walkable reservations on opposite sides of the cut. Canonical order is
   * north then south for a vertical passage, or west then east for a
   * horizontal passage.
   */
  approachMasks: [CellMaskV1, CellMaskV1];
}

export interface RectShellPartitionsV1 {
  /** Uncut prefab-local partition footprint; doorway passages are subtracted. */
  wallMask: CellMaskV1;
  doorways: RectShellInternalDoorwayV1[];
}

export interface RectShellParameterizationV1 {
  kind: "rect-shell-v1";
  widthSlotId: StableIdV1;
  heightSlotId: StableIdV1;
  northWallDepthSlotId: StableIdV1;
  openingsSlotId: StableIdV1;
  partitionsSlotId: StableIdV1;
  floorResourceSlotId: StableIdV1;
  wallResourceSlotId: StableIdV1;
  sizing: {
    minimumWidth: number;
    maximumWidth: number;
    widthStep: number;
    minimumHeight: number;
    maximumHeight: number;
    heightStep: number;
  };
  shell: {
    wallThicknessTiles: 1;
    forbidCornerOpenings: true;
    forbidOverlappingOpenings: true;
  };
}

export type StructuralParameterizationV1 = { kind: "fixed" } | RectShellParameterizationV1;

export type PrefabParameterValueV1 =
  | { kind: "resource-id"; value: StableIdV1 }
  | { kind: "integer"; value: number }
  | { kind: "boolean"; value: boolean }
  | { kind: "string"; value: string }
  | { kind: "rect-shell-openings"; value: RectRoomShellOpeningV1[] }
  | { kind: "rect-shell-partitions"; value: RectShellPartitionsV1 };

export interface PrefabParameterBindingV1 {
  slotId: StableIdV1;
  value: PrefabParameterValueV1;
}

export interface ResolvedPrefabBindingV1 extends PrefabParameterBindingV1 {
  source: "authored" | "default";
}

export interface ResourceTransformCapabilitiesV1 {
  schemaVersion: "resource-transform-capabilities@1";
  allowed: readonly TileTransformV1[];
  directionalLighting: "invariant" | "north-west-authored";
  rectangularQuarterTurns: "allowed" | "forbidden";
}

export interface BoundStructuralResourceV1 {
  resourceKind: "material-family" | "sprite-family" | "feature-family";
  resourceId: StableIdV1;
  contentSha256: Sha256HexV1;
  transformCapabilities: ResourceTransformCapabilitiesV1;
}

export type StructuralResourceRefV1 =
  | {
      kind: "catalog-resource";
      resourceKind: BoundStructuralResourceV1["resourceKind"];
      resourceId: StableIdV1;
    }
  | {
      kind: "parameter-slot";
      resourceKind: BoundStructuralResourceV1["resourceKind"];
      slotId: StableIdV1;
    };

export interface StructuralVisualComponentV1 {
  id: StableIdV1;
  componentOrder: number;
  band: RenderBandV1;
  depthAnchor:
    { kind: "static" } | { kind: "placement-row"; rowOffset: number } | { kind: "each-cell-row" };
  resource: StructuralResourceRefV1;
  geometry:
    | { kind: "local-mask"; mask: CellMaskV1 }
    | { kind: "sprite-origin"; offset: TilePointV1 }
    | { kind: "shell-floor" }
    | { kind: "shell-wall-ring" }
    | { kind: "shell-partitions" };
}

export interface StructuralPrefabMasksV1 {
  occupancy: CellMaskV1;
  collision: CellMaskV1;
  clearance: CellMaskV1;
  collisionOnly: CellMaskV1;
  collisionOnlyReason?: string;
}

export interface StructuralPortV1 {
  id: StableIdV1;
  type: PortTypeV1;
  direction: CardinalDirectionV1;
  widthTiles: number;
  thresholdMask: CellMaskV1;
  /** Complete walkable cut through the structural wall depth. */
  passageMask: CellMaskV1;
  /** Walkable reservation immediately inside the passage. */
  approachMask: CellMaskV1;
  required: boolean;
  connectionCapacity: number;
  providesTags: StableIdV1[];
  requiresTags: StableIdV1[];
}

export type FurnishFunctionV1 = "bedroom" | "kitchen" | "study" | "workshop" | "parlor" | "social";

export type FurnishDensityV1 = "sparse" | "normal" | "dense";

/**
 * Versioned opt-in for projecting reviewed furniture overlap toward its
 * backing wall. Omission preserves the canonical legacy art-edge placement.
 */
export type FurnishingWallProjectionModeV1 = "curated-overlap-v1";

export type FurnishAnchorV1 =
  "against-wall" | "wall-mount" | "on-surface" | "floor-decal" | "freestanding" | "corner";

export interface FurnishingZoneSupportIntentV1 {
  id: StableIdV1;
  placement: PlacementInstanceRefV1;
  /**
   * Structural render component that supplies the visible backing surface.
   * Omission is the legacy/canonical spelling for the outer "wall" component.
   */
  sourceComponentId?: "wall" | "shell-partitions";
  /**
   * The current furnisher supports the north face only. Keeping direction in
   * the wire shape lets later planners extend this without inventing a second
   * support contract.
   */
  side: CardinalDirectionV1;
}

export interface FurnishingExplicitPlacementIntentV1 {
  /** Stable authored identity. Required by exact mode. */
  id?: StableIdV1;
  propKey: string;
  x: number;
  yBase: number;
  /**
   * Stable authored ID of an earlier placement in a reviewed host relation.
   * Exact-mode non-hosted placements spell the absence explicitly as null.
   */
  hostPlacementId?: StableIdV1 | null;
}

export interface FurnishingZoneIntentV1 {
  id: StableIdV1;
  planningOrder: number;
  rect: TileRectV1;
  function: FurnishFunctionV1;
  density: FurnishDensityV1;
  seed: string;
  wallProjectionMode?: FurnishingWallProjectionModeV1;
  supports: FurnishingZoneSupportIntentV1[];
  overrides: {
    mode?: "augment" | "exact";
    include: string[];
    exclude: string[];
    place: FurnishingExplicitPlacementIntentV1[];
  };
}

export interface CirculationSpineIntentV1 {
  id: StableIdV1;
  mask: CellMaskV1;
  startIds: StableIdV1[];
  endpointIds: StableIdV1[];
}

export interface WallFaceProjectionIntentV1 {
  id: StableIdV1;
  sourcePlacement: PlacementInstanceRefV1;
  sourceComponentId: StableIdV1;
  kind: "south-facing-wall-v1";
  placement: "overhang" | "in-band";
  rowCount: number;
}

export interface PrefabInteractionAnchorV1 {
  id: StableIdV1;
  triggerMask: CellMaskV1;
  approachMask: CellMaskV1;
  defaultTriggerName: string;
  allowedPropertyKinds: WamAreaPropertyTemplateV1["kind"][];
  defaultEmissionTargets: AreaEmissionTargetsV1;
}

export interface StructuralVariantMemberV1 {
  id: StableIdV1;
  weight: number;
  resourceOverrides: Array<{
    componentId: StableIdV1;
    replacementFamilyId: StableIdV1;
  }>;
}

export interface StructuralVariantFamilyV1 {
  id: StableIdV1;
  /** Signature of the normalized parameterization program, not one placement. */
  programSemanticSignatureSha256: Sha256HexV1;
  members: StructuralVariantMemberV1[];
}

export interface StructuralPrefabPlacementRulesV1 {
  allowedZoneTags: StableIdV1[];
  forbiddenZoneTags: StableIdV1[];
  allowedTerrainTags: StableIdV1[];
  forbiddenTerrainTags: StableIdV1[];
  minimumSpacingTiles: number;
  uniquePerRoom: boolean;
  defaultWeight: number;
}

export interface PrefabSourceRefV1 {
  catalogEntryId: StableIdV1;
  sourceAssetId: StableIdV1 | null;
  electedLicenseId: string;
  role: "visual" | "logic" | "derivative";
}

interface StructuralPrefabCommonV1 {
  schemaVersion: "structural-prefab@1";
  id: StableIdV1;
  semanticRoles: StableIdV1[];
  tags: StableIdV1[];
  origin: TilePointV1;
  allowedTransforms: TileTransformV1[];
  parameterSlots: PrefabParameterSlotV1[];
  placementRules: StructuralPrefabPlacementRulesV1;
  visualComponents: StructuralVisualComponentV1[];
  interactionAnchors: PrefabInteractionAnchorV1[];
  variantFamilies: StructuralVariantFamilyV1[];
  sourceRefs: PrefabSourceRefV1[];
}

export interface StaticStructuralPrefabV1 extends StructuralPrefabCommonV1 {
  kind: "static";
  parameterization: { kind: "fixed" };
  size: { width: number; height: number };
  masks: StructuralPrefabMasksV1;
  ports: StructuralPortV1[];
}

/**
 * Corrected shell type: parameterization is the sole sizing/mask/port program.
 * The superseded top-level sizing/maskRule/portRule fields are intentionally
 * absent, so TypeScript cannot represent conflicting authorities.
 */
export interface RectRoomShellStructuralPrefabV1 extends StructuralPrefabCommonV1 {
  kind: "rect-room-shell-v1";
  parameterization: RectShellParameterizationV1;
}

export type StructuralPrefabV1 = StaticStructuralPrefabV1 | RectRoomShellStructuralPrefabV1;

export type VariantSelectionV1 =
  | { kind: "none" }
  | { kind: "fixed"; familyId: StableIdV1; memberId: StableIdV1 }
  | { kind: "keyed-weighted"; familyId: StableIdV1; scopeId: StableIdV1 };

interface StructuralPlacementRequestCommonV1 {
  id: StableIdV1;
  prefabId: StableIdV1;
  roleIds: StableIdV1[];
  instanceKeys: StableIdV1[];
  variantSelection: VariantSelectionV1;
  bindings: PrefabParameterBindingV1[];
}

export interface FixedStructuralPlacementRequestV1 extends StructuralPlacementRequestCommonV1 {
  mode: "fixed";
  origin: TilePointV1;
  transform: TileTransformV1;
}

export interface PlannedStructuralPlacementRequestV1 extends StructuralPlacementRequestCommonV1 {
  mode: "planned";
  count: { min: number; preferred: number; max: number };
  priority: number;
  allowedZoneIds: StableIdV1[];
  allowedTransforms: TileTransformV1[];
  preferredZoneTags: StableIdV1[];
}

export type StructuralPlacementRequestV1 =
  FixedStructuralPlacementRequestV1 | PlannedStructuralPlacementRequestV1;

export interface SelectedStructuralVariantV1 {
  familyId: StableIdV1;
  memberId: StableIdV1;
  /** Hash of resolved semantic bindings plus derived frame/masks/ports. */
  semanticSignatureSha256: Sha256HexV1;
  memberSignatureSha256: Sha256HexV1;
  selectedBindingSignatureSha256: Sha256HexV1;
}

export interface PlacedStructuralPrefabV1 {
  id: StableIdV1;
  requestId: StableIdV1;
  instanceKey: StableIdV1;
  prefabId: StableIdV1;
  resolvedBindings: ResolvedPrefabBindingV1[];
  selectedVariant: SelectedStructuralVariantV1 | null;
  origin: TilePointV1;
  transform: TileTransformV1;
  bounds: TileRectV1;
  masks: StructuralPrefabMasksV1;
  componentIds: StableIdV1[];
  portInstanceIds: StableIdV1[];
  interactionAnchorInstanceIds: StableIdV1[];
}

export interface WamAreaEmissionTargetV1 {
  kind: "wam-area";
  rectanglePolicy: "single" | "decompose";
  visible: boolean;
}

export interface TmjAreaEmissionTargetV1 {
  kind: "tmj-object-area";
  layerName: "floorLayer";
  objectType: "area";
  rectanglePolicy: "single" | "decompose";
}

export interface AreaEmissionTargetsV1 {
  wam: WamAreaEmissionTargetV1 | null;
  tmj: TmjAreaEmissionTargetV1 | null;
}

export interface JitsiPropertyTemplateV1 {
  kind: "jitsi";
  roomName: string;
  widthPercent: number | null;
  closable: boolean | null;
  trigger: "onaction" | "onicon" | null;
  triggerMessage: string | null;
  noPrefix: boolean | null;
  jitsiRoomConfig: {
    startWithAudioMuted?: boolean;
    startWithVideoMuted?: boolean;
    jitsiRoomAdminTag?: string | null;
  };
}

export interface OpenWebsitePropertyTemplateV1 {
  kind: "open-website";
  url: string;
  trigger: "onaction" | "onicon" | null;
  triggerMessage: string | null;
  widthPercent: number | null;
  closable: boolean;
  allowAPI: boolean | null;
  policy: string | null;
  newTab: boolean | null;
  forceNewTab: boolean | null;
}

export interface SpatialAudioPropertyTemplateV1 {
  kind: "spatial-audio-point" | "spatial-audio-zone";
  audioUrl: string;
  volumeMilli: number | null;
  loop: boolean | null;
  nearRadiusPx: number | null;
  farRadiusPx: number | null;
  minGainMilli: number | null;
  sourcePointWorldPx: TilePointV1 | null;
}

export type WamAreaPropertyTemplateV1 =
  | { kind: "external-exit" }
  | { kind: "start"; isDefault: boolean | null }
  | { kind: "silent" }
  | { kind: "focusable"; zoomMarginMilli: number | null }
  | JitsiPropertyTemplateV1
  | OpenWebsitePropertyTemplateV1
  | { kind: "speaker-megaphone"; name: string; chatEnabled: boolean }
  | { kind: "listener-megaphone"; speakerZoneName: string; chatEnabled: boolean }
  | SpatialAudioPropertyTemplateV1
  | { kind: "extension"; subtype: StableIdV1; data: CanonicalJsonValueV1 };

export type RoomEndpointRoleV1 = "entry" | "exit" | "bidirectional";

export interface PlacementInstanceRefV1 {
  placementRequestId: StableIdV1;
  instanceKey: StableIdV1;
}

export type AreaGeometrySourceV1 =
  | { kind: "fixed-mask"; mask: CellMaskV1 }
  | { kind: "fixed-rect"; rect: TileRectV1 }
  | { kind: "zone"; zoneId: StableIdV1 }
  | {
      kind: "placement-port";
      placement: PlacementInstanceRefV1;
      localPortId: StableIdV1;
      part: "threshold" | "approach" | "threshold-and-approach";
    }
  | {
      kind: "boundary-gate";
      gateId: StableIdV1;
      part: "threshold" | "approach";
    }
  | {
      kind: "placement-interaction-anchor";
      placement: PlacementInstanceRefV1;
      localAnchorId: StableIdV1;
      part: "trigger" | "approach";
    };

export interface TriggerApproachSourcesV1 {
  trigger: AreaGeometrySourceV1;
  approach: AreaGeometrySourceV1;
}

export interface ArrivalApproachSourcesV1 {
  arrival: AreaGeometrySourceV1;
  approach: AreaGeometrySourceV1;
}

export interface TmjAreaEmissionSpecV1 {
  name: string;
  geometry: AreaGeometrySourceV1;
  target: TmjAreaEmissionTargetV1;
  emissionOrder: number;
}

export interface EndpointTriggerSpecV1 {
  triggerName: string;
  emissionOrder: number;
  sources: TriggerApproachSourcesV1;
  emissionTargets: AreaEmissionTargetsV1;
  wamProperties: WamAreaPropertyTemplateV1[];
}

export type EndpointArrivalSpecV1 =
  | { kind: "default-start"; startId: StableIdV1 }
  | {
      kind: "named-wam-start";
      arrivalTargetName: string;
      emissionOrder: number;
      sources: ArrivalApproachSourcesV1;
      emissionTargets: {
        wam: WamAreaEmissionTargetV1;
        tmj: TmjAreaEmissionTargetV1 | null;
      };
      wamProperties: WamAreaPropertyTemplateV1[];
    };

export interface RoomEndpointSpecV1 {
  id: StableIdV1;
  role: RoomEndpointRoleV1;
  trigger: EndpointTriggerSpecV1 | null;
  arrival: EndpointArrivalSpecV1 | null;
  minimumWidthTiles: number;
}

export interface MaterializedEndpointTriggerV1 {
  triggerName: string;
  emissionOrder: number;
  triggerMask: CellMaskV1;
  approachMask: CellMaskV1;
  emissionTargets: AreaEmissionTargetsV1;
  wamProperties: WamAreaPropertyTemplateV1[];
}

export type MaterializedEndpointArrivalV1 =
  | { kind: "default-start"; startId: StableIdV1 }
  | {
      kind: "named-wam-start";
      arrivalTargetName: string;
      emissionOrder: number;
      arrivalMask: CellMaskV1;
      approachMask: CellMaskV1;
      emissionTargets: {
        wam: WamAreaEmissionTargetV1;
        tmj: TmjAreaEmissionTargetV1 | null;
      };
      wamProperties: WamAreaPropertyTemplateV1[];
    };

export interface MaterializedRoomEndpointV1 {
  id: StableIdV1;
  role: RoomEndpointRoleV1;
  sourcePortInstanceId: StableIdV1 | null;
  sourceBoundaryGateId?: StableIdV1;
  trigger: MaterializedEndpointTriggerV1 | null;
  arrival: MaterializedEndpointArrivalV1 | null;
  minimumWidthTiles: number;
}

export interface MaterializedExternalConnectionV1 {
  id: StableIdV1;
  worldPortalId: StableIdV1;
  fromRoomId: StableIdV1;
  fromEndpointId: StableIdV1;
  fromTriggerName: string;
  toRoomId: StableIdV1;
  toEndpointId: StableIdV1;
  targetWamPath: MapStorageWamPathV1;
  /** Empty string means the destination endpoint uses its default start. */
  targetArrivalName: string;
  relativeExitUrl: string;
}

export interface RuntimeBindingSpecV1 {
  id: StableIdV1;
  scriptBindingId: StableIdV1;
  data: CanonicalJsonValueV1;
}

export interface CornerVertexMaskV1 {
  frameId: StableIdV1;
  roomWidth: number;
  roomHeight: number;
  /** Vertex coordinates: x may equal roomWidth and y may equal roomHeight. */
  points: TilePointV1[];
}

export type SurfacePatchGeometryV1 =
  | { kind: "cell-mask"; mask: CellMaskV1 }
  | { kind: "corner-vertex-mask"; vertices: CornerVertexMaskV1 };

/**
 * One renderer-independent surface write. Generic room terrain and
 * module-owned host patches share this vocabulary so they cannot drift into
 * parallel layer contracts.
 */
export interface MaterializedSurfacePatchV1 {
  id: StableIdV1;
  band: "ground" | "water" | "paths" | "decals";
  materialFamilyId: StableIdV1;
  geometry: SurfacePatchGeometryV1;
  priority: number;
}

/** Closed surface subset activated by the first room-terrain slice. */
export interface MaterializedGroundCornerSurfacePatchV1 extends Omit<
  MaterializedSurfacePatchV1,
  "band" | "geometry"
> {
  band: "ground";
  geometry: { kind: "corner-vertex-mask"; vertices: CornerVertexMaskV1 };
}

/** Closed corner-Wang water surface activated by the first hydrology slice. */
export interface MaterializedWaterCornerSurfacePatchV1 extends Omit<
  MaterializedSurfacePatchV1,
  "band" | "geometry"
> {
  band: "water";
  geometry: { kind: "corner-vertex-mask"; vertices: CornerVertexMaskV1 };
  /** Exact cells the transition renderer may write on the water band. */
  renderMask: CellMaskV1;
}

/** Closed corner-Wang cliff-face surface activated by the first elevation slice. */
export interface MaterializedCliffCornerSurfacePatchV1 extends Omit<
  MaterializedSurfacePatchV1,
  "band" | "geometry"
> {
  band: "paths";
  geometry: { kind: "corner-vertex-mask"; vertices: CornerVertexMaskV1 };
  /** Exact cells the transition renderer may write on the paths band. */
  renderMask: CellMaskV1;
}

/**
 * One authored impassable body of water.
 *
 * The cell mask is physical hydrology authority. Renderer-facing shoreline
 * geometry and collision are derived during MapIR materialization.
 */
export interface ImpassableWaterBodyIntentV1 {
  kind: "impassable-water-body-v1";
  id: StableIdV1;
  waterMask: CellMaskV1;
  materialFamilyId: StableIdV1;
  priority: number;
}

/** Deterministic first-slice materialization of an impassable water body. */
export interface MaterializedImpassableWaterBodyV1 extends Omit<
  ImpassableWaterBodyIntentV1,
  "kind"
> {
  kind: "materialized-impassable-water-body-v1";
  collisionMask: CellMaskV1;
  surfacePatch: MaterializedWaterCornerSurfacePatchV1;
}

/**
 * Optional renderer-neutral face treatment for one impassable cliff mass.
 *
 * The bounded T5b slice supports one level, south-facing, in-band face. The
 * planner derives its exact visual mask from `cliffMask`; this descriptor never
 * authors or extends collision.
 */
export interface SouthFacingCliffFaceProjectionIntentV1 {
  kind: "south-facing-cliff-v1";
  placement: "in-band";
  rowCount: number;
}

/** Planner-owned face geometry retained by MapIR for replay and lowering. */
export interface MaterializedSouthFacingCliffFaceProjectionV1
  extends SouthFacingCliffFaceProjectionIntentV1 {
  mask: CellMaskV1;
}

/**
 * Reference-model projection for one sealed, rectangular plateau.
 *
 * Unlike the legacy in-band treatment, this projection treats `cliffMask` as
 * the plateau top and hangs the complete face immediately south of that top.
 * The first slice intentionally has no ramp: the top interior is walkable but
 * enclosed by the north rim, east/west edges, and south face.
 */
export interface SouthHangingCliffFaceProjectionIntentV2 {
  kind: "south-hanging-cliff-v2";
  placement: "below-top";
  rowCount: number;
}

/** Explicit planner-owned visual and collision roles for the sealed plateau. */
export interface MaterializedSouthHangingCliffFaceProjectionV2
  extends SouthHangingCliffFaceProjectionIntentV2 {
  /** Exact rectangular plateau top; equal to the authored `cliffMask`. */
  topMask: CellMaskV1;
  /** Northern top row, which seals approach from behind. */
  northRimMask: CellMaskV1;
  /** East/west top edges below the north rim. */
  sideEdgeMask: CellMaskV1;
  /** Complete lip/strata/base face, disjoint from and south of `topMask`. */
  mask: CellMaskV1;
}

export type CliffFaceProjectionIntentV1 =
  | SouthFacingCliffFaceProjectionIntentV1
  | SouthHangingCliffFaceProjectionIntentV2;

export type MaterializedCliffFaceProjectionV1 =
  | MaterializedSouthFacingCliffFaceProjectionV1
  | MaterializedSouthHangingCliffFaceProjectionV2;

/**
 * One authored impassable cliff mass.
 *
 * Without a v2 projection, `cliffMask` remains the sole physical authority.
 * A `south-hanging-cliff-v2` projection instead treats it as the plateau-top
 * authority and derives a sealed perimeter plus the disjoint hanging face.
 * This remains a bounded plateau contract, not general numeric elevation.
 */
export interface ImpassableCliffMassIntentV1 {
  kind: "impassable-cliff-mass-v1";
  id: StableIdV1;
  cliffMask: CellMaskV1;
  materialFamilyId: StableIdV1;
  priority: number;
  faceProjection?: CliffFaceProjectionIntentV1;
}

/** Deterministic first-slice materialization of an impassable cliff mass. */
export interface MaterializedImpassableCliffMassV1 extends Omit<
  ImpassableCliffMassIntentV1,
  "kind"
> {
  kind: "materialized-impassable-cliff-mass-v1";
  collisionMask: CellMaskV1;
  surfacePatch: MaterializedCliffCornerSurfacePatchV1;
  faceProjection?: MaterializedCliffFaceProjectionV1;
}

/**
 * One required, walkable ground route between functional room endpoints.
 *
 * The authored contract names semantic terminals and a material only. Exact
 * geometry is planner-owned and therefore absent until MapIR materialization.
 */
export interface RequiredGroundRouteIntentV1 {
  kind: "required-ground-route-v1";
  id: StableIdV1;
  fromEndpointId: StableIdV1;
  toEndpointId: StableIdV1;
  widthTiles: number;
  materialFamilyId: StableIdV1;
  priority: number;
}

/**
 * Renderer-independent output of the bounded ground-route planner.
 *
 * `routeMask` is both the reserved walkable corridor and the sole source of
 * the materialized corner-vertex surface geometry.
 */
export interface MaterializedGroundRouteV1 extends Omit<RequiredGroundRouteIntentV1, "kind"> {
  kind: "materialized-ground-route-v1";
  routeMask: CellMaskV1;
  surfacePatch: MaterializedGroundCornerSurfacePatchV1;
}

/**
 * One structure-owned foundation tied to the route that reaches its placement.
 *
 * Geometry is planner-owned: the authored contract names semantic authorities
 * but cannot supply a mask that could drift from the materialized structure.
 */
export interface StructureFoundationIntentV1 {
  kind: "structure-foundation-v1";
  id: StableIdV1;
  sourcePlacement: PlacementInstanceRefV1;
  sourceRouteId: StableIdV1;
  materialFamilyId: StableIdV1;
  priority: number;
}

/**
 * Renderer-independent output of the foundation planner.
 *
 * `foundationMask` is the authoritative structure ground plan.
 * `routeConnectionMask` proves the source route enters that plan only through
 * its target placement-port threshold.
 */
export interface MaterializedStructureFoundationV1 extends Omit<
  StructureFoundationIntentV1,
  "kind" | "sourcePlacement"
> {
  kind: "materialized-structure-foundation-v1";
  sourcePlacementId: StableIdV1;
  foundationMask: CellMaskV1;
  routeConnectionMask: CellMaskV1;
  surfacePatch: MaterializedGroundCornerSurfacePatchV1;
}

/** Backward-compatible names for the existing module host-patch contract. */
export type HostSurfacePatchGeometryV1 = SurfacePatchGeometryV1;
export type MaterializedHostSurfacePatchV1 = MaterializedSurfacePatchV1;

export interface MaterializedHostCollisionPatchV1 {
  id: StableIdV1;
  operation: "set-blocked" | "clear-blocked";
  mask: CellMaskV1;
  reasonCode: StableIdV1;
}

export interface MaterializedHostRoomPatchV1 {
  id: StableIdV1;
  hostRoomId: StableIdV1;
  sourceModuleId: string;
  placement: FixedStructuralPlacementRequestV1;
  surfacePatches: MaterializedHostSurfacePatchV1[];
  collisionPatches: MaterializedHostCollisionPatchV1[];
  endpoint: RoomEndpointSpecV1;
  tmjArea: TmjAreaEmissionSpecV1;
  runtimeBinding: RuntimeBindingSpecV1;
}

export interface MaterializedInteractionV1 {
  id: StableIdV1;
  triggerName: string;
  emissionOrder: number;
  triggerMask: CellMaskV1;
  approachMask: CellMaskV1;
  emissionTargets: AreaEmissionTargetsV1;
  wamProperties: WamAreaPropertyTemplateV1[];
  mandatory: boolean;
  sourcePlacementId: StableIdV1 | null;
  sourceAnchorInstanceId: StableIdV1 | null;
}

export interface MaterializedCapacityResultV1 {
  requirementId: StableIdV1;
  targetMask: CellMaskV1;
  blockingOccupancyMask: CellMaskV1;
  routeReservationMask: CellMaskV1;
  approachReservationMask: CellMaskV1;
  usableWalkableMask: CellMaskV1;
  usableWalkableTileCount: number;
  usableWalkableTilesPerPerson: number;
  computedPersons: number;
  minimumPersons: number;
  status: "pass" | "fail";
}

export interface MaterializedTopologyEdgeV1 {
  id: StableIdV1;
  sourceSpecId: StableIdV1;
  fromNodeId: StableIdV1;
  toNodeId: StableIdV1;
  selectedFromPortId: StableIdV1;
  selectedToPortId: StableIdV1;
  /** Concrete selected connection; every selected edge must resolve one. */
  routeId: StableIdV1;
  required: boolean;
}

export interface MaterializedRegionV1 {
  id: StableIdV1;
  topologyNodeId: StableIdV1 | null;
  kind: "node-region" | "circulation" | "unassigned-allowed";
  mask: CellMaskV1;
  usableWalkableMask: CellMaskV1;
  reservedApproachMask: CellMaskV1;
  reservedRouteMask: CellMaskV1;
  capacityPersons: number;
  /** Sorted complete provenance even where lowest route ID owns overlap. */
  contributingRouteIds: StableIdV1[];
}

export interface FixtureValidationFailureV1 {
  checkId: StableIdV1;
  scopeId: StableIdV1;
  entityId: StableIdV1;
}

export type FixtureValidationExpectationV1 =
  { status: "pass" } | { status: "fail"; failures: FixtureValidationFailureV1[] };

export interface FixtureRoundTripExpectationV1 {
  rootRoomId: StableIdV1;
  result: FixtureValidationExpectationV1;
}

export interface FixtureGraphValidationV1 {
  exitResolution: FixtureValidationExpectationV1;
  roundTrips: FixtureRoundTripExpectationV1[];
}

export interface DevelopmentBlockoutFixtureV1 {
  spec: {
    width: number;
    height: number;
    columns: number;
    tileCount: number;
    imageWidth: number;
    imageHeight: number;
    grid: number[];
    source: string;
  };
  sourceImage: {
    generator: "solid-rgba-v1";
    widthPx: number;
    heightPx: number;
    rgba: [number, number, number, number];
  };
}

export interface ShelterOracleExpectationV1 {
  roomPath: "interiors/shelter";
  tmjPath: "interiors/shelter.tmj";
  wamPath: "interiors/shelter.wam";
  packNamesInOrder: ["lpcr-brick-edging", "lpct-bricks", "synthetic-test"];
  layerNamesInOrder: ["ground", "structures", "collisions", "start", "floorLayer"];
  layerIdsInOrder: [1, 2, 3, 4, 5];
  nextLayerId: 6;
  nextObjectId: 1;
  floorLayerObjectCount: 0;
  tmjAreaObjectCount: 0;
  startMarkers: [{ x: 7; y: 2 }, { x: 8; y: 2 }];
  collisionCellCount: 50;
  wamAreaNames: ["door-to-lobby"];
  exactAreaUuid: string;
  exactExitPropertyUuid: string;
}

export type FixtureBuildOutcomeV1 =
  | {
      kind: "success";
      expectedRoomOrder: StableIdV1[];
      graphValidation: FixtureGraphValidationV1;
    }
  | {
      kind: "expected-failure";
      stage: "room-construction" | "room-validation" | "world-validation";
      roomId: StableIdV1;
      code: StableIdV1;
      exactFailureGolden: JsonGoldenArtifactV1;
    };

interface MapgenFixtureBaseV1 {
  id: StableIdV1;
  purpose: string;
  rollout: RolloutFlagsV1;
  modules: ExternalModuleSnapshotV1[];
  developmentBlockout: DevelopmentBlockoutFixtureV1 | null;
}

/**
 * Rev 2.1.1 removes inventory/graph assertions from failed builds. The stale
 * `compatibility-defaults-v1` registry policy is intentionally absent because
 * the correction replaced it with exact registry/sameWorld goldens.
 */
export type MapgenFixtureV1 =
  | (MapgenFixtureBaseV1 & {
      expectedEntryPath: string;
      shelterOracle: ShelterOracleExpectationV1;
      expectedBuildOutcome: Extract<FixtureBuildOutcomeV1, { kind: "success" }>;
    })
  | (MapgenFixtureBaseV1 & {
      expectedBuildOutcome: Extract<FixtureBuildOutcomeV1, { kind: "expected-failure" }>;
    });

export interface MapgenFixtureManifestV1 {
  schemaVersion: "mapgen-fixture-manifest@1";
  sourceCommitSha: string;
  fixtures: MapgenFixtureV1[];
}
