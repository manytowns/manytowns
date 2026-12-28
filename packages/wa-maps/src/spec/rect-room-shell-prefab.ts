import type { RectRoomShellStructuralPrefabV1 } from "./schema-types.ts";

/**
 * The semantic rectangular room shell used by the first RoomSpec vertical
 * slice. Width, height, openings, masks, ports, and shell render geometry all
 * derive from this prefab's single rect-shell parameterization program.
 *
 * Material-family IDs remain semantic here. Pack names, wang colors, tile IDs,
 * and registration order belong to the RoomBuilder lowering profile.
 */
export const RECT_ROOM_SHELL_PREFAB_V1: RectRoomShellStructuralPrefabV1 = {
  schemaVersion: "structural-prefab@1",
  id: "structure.room-shell.rect",
  kind: "rect-room-shell-v1",
  semanticRoles: ["room-shell"],
  tags: [],
  origin: { x: 0, y: 0 },
  allowedTransforms: ["identity"],
  parameterSlots: [
    {
      id: "floor",
      kind: "material-family",
      required: true,
      semantic: false,
      allowedIds: [],
    },
    {
      id: "height",
      kind: "integer",
      required: true,
      semantic: true,
      minimum: 5,
      maximum: 64,
      step: 1,
    },
    {
      id: "north-wall-depth",
      kind: "integer",
      required: false,
      semantic: true,
      minimum: 1,
      maximum: 16,
      step: 1,
      defaultValue: 1,
    },
    {
      id: "openings",
      kind: "rect-shell-openings",
      required: true,
      semantic: true,
      minimumItems: 0,
      maximumItems: 16,
    },
    {
      id: "partitions",
      kind: "rect-shell-partitions",
      required: false,
      semantic: true,
      maximumDoorways: 16,
    },
    {
      id: "wall",
      kind: "material-family",
      required: true,
      semantic: false,
      allowedIds: [],
    },
    {
      id: "width",
      kind: "integer",
      required: true,
      semantic: true,
      minimum: 5,
      maximum: 64,
      step: 1,
    },
  ],
  parameterization: {
    kind: "rect-shell-v1",
    widthSlotId: "width",
    heightSlotId: "height",
    northWallDepthSlotId: "north-wall-depth",
    openingsSlotId: "openings",
    partitionsSlotId: "partitions",
    floorResourceSlotId: "floor",
    wallResourceSlotId: "wall",
    sizing: {
      minimumWidth: 5,
      maximumWidth: 64,
      widthStep: 1,
      minimumHeight: 5,
      maximumHeight: 64,
      heightStep: 1,
    },
    shell: {
      wallThicknessTiles: 1,
      forbidCornerOpenings: true,
      forbidOverlappingOpenings: true,
    },
  },
  placementRules: {
    allowedZoneTags: [],
    forbiddenZoneTags: [],
    allowedTerrainTags: [],
    forbiddenTerrainTags: [],
    minimumSpacingTiles: 0,
    uniquePerRoom: false,
    defaultWeight: 1,
  },
  visualComponents: [
    {
      id: "floor",
      componentOrder: 0,
      band: "ground",
      depthAnchor: { kind: "static" },
      resource: {
        kind: "parameter-slot",
        slotId: "floor",
        resourceKind: "material-family",
      },
      geometry: { kind: "shell-floor" },
    },
    {
      id: "wall",
      componentOrder: 1,
      band: "structures",
      depthAnchor: { kind: "static" },
      resource: {
        kind: "parameter-slot",
        slotId: "wall",
        resourceKind: "material-family",
      },
      geometry: { kind: "shell-wall-ring" },
    },
    {
      id: "shell-partitions",
      componentOrder: 2,
      band: "structures",
      depthAnchor: { kind: "static" },
      resource: {
        kind: "parameter-slot",
        slotId: "wall",
        resourceKind: "material-family",
      },
      geometry: { kind: "shell-partitions" },
    },
  ],
  interactionAnchors: [],
  variantFamilies: [],
  sourceRefs: [],
};
