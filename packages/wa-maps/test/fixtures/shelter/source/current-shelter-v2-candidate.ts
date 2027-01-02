import { cellMaskFromPoints, type CellMaskFrameV1 } from "../../../../src/spec/cell-mask.ts";
import { parseRoomSpecV1, type RoomSpecV1 } from "../../../../src/spec/room-spec.ts";
import type { TilePointV1 } from "../../../../src/spec/schema-types.ts";

export const SHELTER_V2_CANDIDATE_ROOM_ID = "validation/shadow-shelter-v2" as const;
export const SHELTER_V2_CANDIDATE_WAM_PATH = "maps/validation/shadow-shelter-v2.wam" as const;

/** Exact deterministic planner closure for the reviewed three-zone recipe. */
export const SHELTER_V2_CANDIDATE_PROP_PREFAB_KEYS = [
  "ARCHED_WINDOW",
  "BAG_SHELF",
  "BOTTLE_A",
  "BRAZIER_LIT",
  "BRICK_HEARTH_BURNING_C",
  "BRICK_HEARTH_OUT",
  "HEARTH_FIXTURE_CHIMNEY_A",
  "HEARTH_FIXTURE_R",
  "HOME_FURNISHING_BLUE_BED",
  "HOME_FURNISHING_END_TABLE",
  "HOME_FURNISHING_HOME_ENDTABLE_2",
  "HOUSEHOLD_OBJECT_AZ",
  "HOUSEHOLD_OBJECT_PLATE",
  "HOUSEHOLD_OBJECT_WALLSWORD_B",
  "STOVETOP_POT",
  "TILE_FLOOR",
  "WOODEN_COUNTER",
  "WOODEN_SINK",
  "WOOD_CABINET_DRAWERS_1",
  "WOOD_OLD_TABLE",
  "WOOD_STANDING_WARDROBE",
] as const;

export const SHELTER_V2_CANDIDATE_LAYOUT = {
  roomSize: { width: 26, height: 18 },
  northWallDepth: 2,
  materialFamilyId: "wall.lpc.gray",
  openings: [
    { id: "east-door", side: "east" as const, offsetTiles: 8, widthTiles: 2 },
    { id: "south-door", side: "south" as const, offsetTiles: 12, widthTiles: 2 },
  ],
  start: { x: 12, y: 11 },
  zones: [
    {
      id: "dormitory",
      planningOrder: 0,
      rect: { x: 1, y: 2, width: 9, height: 9 },
      function: "bedroom" as const,
      density: "normal" as const,
      northSupport: true,
    },
    {
      id: "galley",
      planningOrder: 1,
      rect: { x: 14, y: 2, width: 11, height: 6 },
      function: "kitchen" as const,
      density: "dense" as const,
      northSupport: true,
    },
    {
      id: "commons",
      planningOrder: 2,
      rect: { x: 14, y: 11, width: 11, height: 6 },
      function: "social" as const,
      density: "normal" as const,
      northSupport: false,
    },
  ],
} as const;

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: `room/${SHELTER_V2_CANDIDATE_ROOM_ID}`,
  x: 0,
  y: 0,
  width: SHELTER_V2_CANDIDATE_LAYOUT.roomSize.width,
  height: SHELTER_V2_CANDIDATE_LAYOUT.roomSize.height,
};

function circulationSpinePoints(): TilePointV1[] {
  const points = new Map<string, TilePointV1>();
  for (let y = 8; y <= 16; y += 1) {
    for (let x = 11; x <= 13; x += 1) {
      points.set(`${x},${y}`, { x, y });
    }
  }
  for (let x = 11; x <= 24; x += 1) {
    for (let y = 8; y <= 10; y += 1) {
      points.set(`${x},${y}`, { x, y });
    }
  }
  return [...points.values()];
}

function exitEndpoint(
  id: string,
  localPortId: string,
  emissionOrder: number,
): Record<string, unknown> {
  const placement = { placementRequestId: "shell", instanceKey: "main" };
  return {
    id,
    role: "exit",
    trigger: {
      triggerName: id,
      emissionOrder,
      sources: {
        trigger: {
          kind: "placement-port",
          placement,
          localPortId,
          part: "threshold",
        },
        approach: {
          kind: "placement-port",
          placement,
          localPortId,
          part: "approach",
        },
      },
      emissionTargets: {
        wam: { kind: "wam-area", rectanglePolicy: "single", visible: true },
        tmj: null,
      },
      wamProperties: [{ kind: "external-exit" }],
    },
    arrival: null,
    minimumWidthTiles: 2,
  };
}

/**
 * Semantic, unpublished replacement candidate for Shelter.
 *
 * The candidate intentionally lives outside every build/catalog/registry
 * selection surface. It proves the shared shell, projected-face, circulation,
 * and zoned-furnishing contracts without granting publication authority.
 */
export function createShelterV2CandidateRoomSpecV1(
  options: {
    propPrefabKeys?: string[];
  } = {},
): RoomSpecV1 {
  const propPrefabKeys = options.propPrefabKeys ?? [...SHELTER_V2_CANDIDATE_PROP_PREFAB_KEYS];
  return parseRoomSpecV1({
    schemaVersion: "room-spec@1",
    id: SHELTER_V2_CANDIDATE_ROOM_ID,
    wamPath: SHELTER_V2_CANDIDATE_WAM_PATH,
    metadata: {
      tmj: {
        name: "Shelter v2 semantic candidate",
        description: "A shadow-only multi-zone interior proof for the semantic map compiler.",
        copyright: "Manytowns — generated interior; tiles: LPC (see ATTRIBUTION.md)",
      },
      wam: {
        name: "Shelter v2 semantic candidate",
        description: "A shadow-only semantic interior proof.",
        copyright: null,
      },
    },
    tileSizePx: 32,
    frame: { ...FRAME },
    boundary: { kind: "open-room-boundary-v1" },
    dependencies: {
      structuralPrefabIds: ["structure.room-shell.rect"],
      materialFamilyIds: ["floor.square-brick-grey", "wall.lpc.gray"],
      propPrefabKeys,
    },
    structuralPlacements: [
      {
        id: "shell",
        prefabId: "structure.room-shell.rect",
        roleIds: ["room-shell"],
        instanceKeys: ["main"],
        variantSelection: { kind: "none" },
        bindings: [
          {
            slotId: "floor",
            value: { kind: "resource-id", value: "floor.square-brick-grey" },
          },
          { slotId: "height", value: { kind: "integer", value: FRAME.height } },
          {
            slotId: "north-wall-depth",
            value: {
              kind: "integer",
              value: SHELTER_V2_CANDIDATE_LAYOUT.northWallDepth,
            },
          },
          {
            slotId: "openings",
            value: {
              kind: "rect-shell-openings",
              value: SHELTER_V2_CANDIDATE_LAYOUT.openings.map((opening) => ({
                ...opening,
                portType: "door",
                approachDepthTiles: 1,
                requiredConnection: true,
              })),
            },
          },
          {
            slotId: "wall",
            value: {
              kind: "resource-id",
              value: SHELTER_V2_CANDIDATE_LAYOUT.materialFamilyId,
            },
          },
          { slotId: "width", value: { kind: "integer", value: FRAME.width } },
        ],
        mode: "fixed",
        origin: { x: 0, y: 0 },
        transform: "identity",
      },
    ],
    wallFaceProjections: [
      {
        id: "shell-wall-faces",
        sourcePlacement: { placementRequestId: "shell", instanceKey: "main" },
        sourceComponentId: "wall",
        kind: "south-facing-wall-v1",
        placement: "in-band",
        rowCount: 1,
      },
    ],
    starts: [
      {
        id: "default",
        isDefault: true,
        mask: cellMaskFromPoints(FRAME, [SHELTER_V2_CANDIDATE_LAYOUT.start]),
      },
    ],
    endpoints: [
      exitEndpoint("east-door-to-module-lobby", "east-door", 0),
      exitEndpoint("south-door-to-module-lobby", "south-door", 1),
    ],
    externalConnections: [
      {
        id: "east-door-to-module-lobby",
        worldPortalId: "portal.shadow-shelter-v2-east-to-module-lobby",
        fromEndpointId: "east-door-to-module-lobby",
        toRoomId: "lobby/module-lobby",
        toEndpointId: "shadow-shelter-v2-east-door",
        targetWamPath: "maps/lobby/module-lobby.wam",
        targetArrivalName: "",
      },
      {
        id: "south-door-to-module-lobby",
        worldPortalId: "portal.shadow-shelter-v2-south-to-module-lobby",
        fromEndpointId: "south-door-to-module-lobby",
        toRoomId: "lobby/module-lobby",
        toEndpointId: "shadow-shelter-v2-south-door",
        targetWamPath: "maps/lobby/module-lobby.wam",
        targetArrivalName: "",
      },
    ],
    circulationSpines: [
      {
        id: "door-spine",
        mask: cellMaskFromPoints(FRAME, circulationSpinePoints()),
        startIds: ["default"],
        endpointIds: ["east-door-to-module-lobby", "south-door-to-module-lobby"],
      },
    ],
    furnishingZones: SHELTER_V2_CANDIDATE_LAYOUT.zones.map((zone) => ({
      id: zone.id,
      planningOrder: zone.planningOrder,
      rect: { ...zone.rect },
      function: zone.function,
      density: zone.density,
      seed: `shadow/shelter-v2:${zone.id}`,
      supports: zone.northSupport
        ? [
            {
              id: "north-shell",
              placement: { placementRequestId: "shell", instanceKey: "main" },
              side: "north",
            },
          ]
        : [],
      overrides: { include: [], exclude: [], place: [] },
    })),
    sitePropClusters: [],
    terrain: [],
    hydrology: [],
    elevation: [],
    routes: [],
    foundations: [],
  });
}
