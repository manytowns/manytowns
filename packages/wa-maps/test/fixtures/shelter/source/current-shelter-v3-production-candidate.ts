import { cellMaskFromPoints, type CellMaskFrameV1 } from "../../../../src/spec/cell-mask.ts";
import { parseRoomSpecV1, type RoomSpecV1 } from "../../../../src/spec/room-spec.ts";
import type {
  FurnishingExplicitPlacementIntentV1,
  TilePointV1,
} from "../../../../src/spec/schema-types.ts";

export const SHELTER_V3_CANDIDATE_ROOM_ID = "validation/shelter-v3-production-candidate" as const;
export const SHELTER_V3_CANDIDATE_WAM_PATH =
  "maps/validation/shelter-v3-production-candidate.wam" as const;

export type ShelterV3CandidateFloorMaterial =
  "floor.square-brick-brown" | "floor.square-brick-grey" | "floor.square-brick-tan";

export type ShelterV3CandidateWallMaterial = "wall.lpc.cabin" | "wall.lpc.gray";

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: `room/${SHELTER_V3_CANDIDATE_ROOM_ID}`,
  x: 0,
  y: 0,
  width: 20,
  height: 18,
};

const PREFAB_FRAME: CellMaskFrameV1 = {
  coordinateSpace: "prefab-local",
  frameId: "prefab/structure.room-shell.rect",
  x: 0,
  y: 0,
  width: FRAME.width,
  height: FRAME.height,
};

function rectanglePoints(x: number, y: number, width: number, height: number): TilePointV1[] {
  return Array.from({ length: height }, (_, dy) =>
    Array.from({ length: width }, (_, dx) => ({ x: x + dx, y: y + dy })),
  ).flat();
}

function uniquePoints(...groups: readonly TilePointV1[][]): TilePointV1[] {
  const points = new Map<string, TilePointV1>();
  for (const point of groups.flat()) points.set(`${point.x},${point.y}`, point);
  return [...points.values()];
}

function exactPlacement(
  id: string,
  propKey: string,
  x: number,
  yBase: number,
  hostPlacementId: string | null = null,
): FurnishingExplicitPlacementIntentV1 {
  return { id, propKey, x, yBase, hostPlacementId };
}

/**
 * The LPC iron stove is a three-piece depth assembly, not three independent
 * kitchen props: closed pipe on the wall, range on the north floor row, and
 * the burning firebox directly in front.
 */
function ironStoveAssemblyPlacements(
  id: string,
  x: number,
  pipeYBase: number,
): FurnishingExplicitPlacementIntentV1[] {
  return [
    exactPlacement(`${id}-pipe`, "STOVE_PIPE_STRAIGHT_CLOSED", x, pipeYBase),
    exactPlacement(`${id}-range`, "IRON_STOVETOP", x, pipeYBase + 1),
    exactPlacement(`${id}-body`, "IRON_STOVE_BURNING_A", x, pipeYBase + 2, `${id}-range`),
  ];
}

const DORMITORY_PLACEMENTS = [
  exactPlacement("bed-west", "HOME_FURNISHING_BLUE_BED", 1, 3),
  exactPlacement("bed-center", "HOME_FURNISHING_WHITE_BED", 3, 3),
  exactPlacement("bed-east", "HOME_FURNISHING_BLUE_BED", 5, 3),
  exactPlacement("dresser", "HOME_FURNISHING_DRESSER", 6, 2),
  exactPlacement("window-west", "RECTANGULAR_WINDOW", 2, 1),
  exactPlacement("window-east", "RECTANGULAR_WINDOW", 5, 1),
  exactPlacement("end-table-west", "HOME_FURNISHING_END_TABLE", 1, 4),
  exactPlacement("end-table-east", "HOME_FURNISHING_HOME_ENDTABLE_2", 5, 4),
] as const;

const GALLEY_PLACEMENTS = [
  ...ironStoveAssemblyPlacements("stove", 11, 1),
  exactPlacement("counter-prep", "WOODEN_COUNTER", 12, 2),
  exactPlacement("sink", "WOODEN_SINK", 13, 2),
  exactPlacement("counter-service", "WOODEN_COUNTER", 14, 2),
  exactPlacement("counter-dry", "WOODEN_COUNTER", 15, 2),
  exactPlacement("cabinet", "HOME_FURNISHING_CABINET", 16, 2),
  exactPlacement("shelves", "HOME_FURNISHING_SHELVES", 17, 2),
  exactPlacement("pot", "STOVETOP_POT", 12, 1, "counter-prep"),
  exactPlacement("plates", "HOUSEHOLD_OBJECT_PLATESTACK", 14, 1, "counter-service"),
  exactPlacement("bowl", "HOUSEHOLD_OBJECT_AZ", 15, 1, "counter-dry"),
] as const;

const LOCKER_PLACEMENTS = [
  exactPlacement("barrel-stack", "HOUSEHOLD_OBJECT_BARRELSTACK", 1, 12),
  exactPlacement("sack-stack", "HOUSEHOLD_OBJECT_SACKSTACK", 3, 12),
  exactPlacement("toolbox", "HOUSEHOLD_OBJECT_TOOLBOX", 6, 11),
  exactPlacement("armor-shelf", "ARMOR_SHELF", 1, 10),
  exactPlacement("wall-axe", "HOUSEHOLD_OBJECT_WALL_AXE_A", 3, 10),
] as const;

const COMMONS_PLACEMENTS = [
  exactPlacement("bookcase", "HOME_FURNISHING_BOOKCASE1", 10, 11),
  exactPlacement("sideboard", "WOOD_MISC_COUNTER_SHELF", 12, 11),
  exactPlacement("cabinet", "HOME_FURNISHING_CABINET", 13, 11),
  exactPlacement("landmark-shield", "HOUSEHOLD_OBJECT_WALL_SHIELD", 17, 10),
  exactPlacement("table-west", "WOOD_OLD_TABLE", 11, 16),
  exactPlacement("end-table-west", "HOME_FURNISHING_END_TABLE", 12, 16),
  exactPlacement("bottle-west", "BOTTLE_B", 11, 16, "table-west"),
  exactPlacement("table-east", "TABLE_SMALL_ROUND", 17, 14),
  exactPlacement("end-table-east", "HOME_FURNISHING_HOME_ENDTABLE_2", 18, 14),
  exactPlacement("plate-east", "HOUSEHOLD_OBJECT_PLATE", 17, 14, "table-east"),
  exactPlacement("corner-brazier", "BRAZIER_LIT", 18, 16),
] as const;

const ZONES = [
  {
    id: "dormitory",
    planningOrder: 0,
    rect: { x: 1, y: 2, width: 7, height: 6 },
    function: "bedroom" as const,
    density: "normal" as const,
    wallProjectionMode: "curated-overlap-v1" as const,
    support: { id: "north-shell", sourceComponentId: "wall" },
    placements: DORMITORY_PLACEMENTS,
  },
  {
    id: "galley",
    planningOrder: 1,
    rect: { x: 10, y: 2, width: 9, height: 6 },
    function: "kitchen" as const,
    density: "normal" as const,
    wallProjectionMode: "curated-overlap-v1" as const,
    support: { id: "north-shell", sourceComponentId: "wall" },
    placements: GALLEY_PLACEMENTS,
  },
  {
    id: "locker",
    planningOrder: 2,
    rect: { x: 1, y: 11, width: 7, height: 6 },
    function: "workshop" as const,
    density: "sparse" as const,
    support: { id: "north-partition", sourceComponentId: "shell-partitions" },
    placements: LOCKER_PLACEMENTS,
  },
  {
    id: "commons",
    planningOrder: 3,
    rect: { x: 10, y: 11, width: 9, height: 6 },
    function: "social" as const,
    density: "normal" as const,
    wallProjectionMode: "curated-overlap-v1" as const,
    support: { id: "north-partition", sourceComponentId: "shell-partitions" },
    placements: COMMONS_PLACEMENTS,
  },
] as const;

export const SHELTER_V3_CANDIDATE_PROP_PREFAB_KEYS = [
  ...new Set(ZONES.flatMap((zone) => zone.placements.map((placement) => placement.propKey))),
].sort();

function partitionWallPoints(): TilePointV1[] {
  return uniquePoints(
    rectanglePoints(8, 2, 2, 6),
    rectanglePoints(1, 8, 18, 3),
    rectanglePoints(8, 11, 2, 6),
  );
}

function circulationSpinePoints(): TilePointV1[] {
  return uniquePoints(
    // Two-tile entrance/galley trunk: one 64-pixel avatar envelope, not a hall.
    rectanglePoints(14, 6, 2, 11),
    // Dormitory leg and the lower crossbar through the locker side door.
    rectanglePoints(4, 6, 2, 10),
    rectanglePoints(4, 14, 12, 2),
  );
}

function doorway(
  id: string,
  passage: { x: number; y: number; width: number; height: number },
  firstApproach: { x: number; y: number; width: number; height: number },
  secondApproach: { x: number; y: number; width: number; height: number },
) {
  return {
    id,
    passageMask: cellMaskFromPoints(
      PREFAB_FRAME,
      rectanglePoints(passage.x, passage.y, passage.width, passage.height),
    ),
    approachMasks: [
      cellMaskFromPoints(
        PREFAB_FRAME,
        rectanglePoints(
          firstApproach.x,
          firstApproach.y,
          firstApproach.width,
          firstApproach.height,
        ),
      ),
      cellMaskFromPoints(
        PREFAB_FRAME,
        rectanglePoints(
          secondApproach.x,
          secondApproach.y,
          secondApproach.width,
          secondApproach.height,
        ),
      ),
    ],
  };
}

/**
 * Owner-approved validation source for the production Shelter composition.
 *
 * Four avatar-scaled rooms share one authored shell. Internal doorway passages,
 * partition-backed support, circulation, and every furnishing relationship are
 * declarative. The validation identity remains absent from every operational
 * projection; the production adapter imports this composition and rewrites
 * only its reviewed canonical identity leaves.
 */
export function createShelterV3ProductionCandidateRoomSpecV1(
  options: {
    floorMaterialFamilyId?: ShelterV3CandidateFloorMaterial;
    wallMaterialFamilyId?: ShelterV3CandidateWallMaterial;
    propPrefabKeys?: string[];
  } = {},
): RoomSpecV1 {
  const floorMaterialFamilyId = options.floorMaterialFamilyId ?? "floor.square-brick-grey";
  const wallMaterialFamilyId = options.wallMaterialFamilyId ?? "wall.lpc.cabin";
  const propPrefabKeys = options.propPrefabKeys ?? [...SHELTER_V3_CANDIDATE_PROP_PREFAB_KEYS];

  return parseRoomSpecV1({
    schemaVersion: "room-spec@1",
    id: SHELTER_V3_CANDIDATE_ROOM_ID,
    wamPath: SHELTER_V3_CANDIDATE_WAM_PATH,
    metadata: {
      tmj: {
        name: "Shelter v3 production candidate",
        description:
          "A review-only four-room survivor shelter with semantic furnishing and circulation.",
        copyright: "Manytowns — generated interior; tiles: LPC (see ATTRIBUTION.md)",
      },
      wam: {
        name: "Shelter v3 production candidate",
        description: "A review-only four-room survivor shelter.",
        copyright: null,
      },
    },
    tileSizePx: 32,
    frame: { ...FRAME },
    boundary: { kind: "open-room-boundary-v1" },
    dependencies: {
      structuralPrefabIds: ["structure.room-shell.rect"],
      materialFamilyIds: [floorMaterialFamilyId, wallMaterialFamilyId].sort(),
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
            value: { kind: "resource-id", value: floorMaterialFamilyId },
          },
          { slotId: "height", value: { kind: "integer", value: FRAME.height } },
          { slotId: "north-wall-depth", value: { kind: "integer", value: 2 } },
          {
            slotId: "openings",
            value: {
              kind: "rect-shell-openings",
              value: [
                {
                  id: "south-door",
                  side: "south",
                  offsetTiles: 14,
                  widthTiles: 2,
                  portType: "door",
                  approachDepthTiles: 1,
                  requiredConnection: true,
                },
              ],
            },
          },
          {
            slotId: "partitions",
            value: {
              kind: "rect-shell-partitions",
              value: {
                wallMask: cellMaskFromPoints(PREFAB_FRAME, partitionWallPoints()),
                doorways: [
                  doorway(
                    "dormitory-door",
                    { x: 4, y: 8, width: 2, height: 3 },
                    { x: 4, y: 6, width: 2, height: 2 },
                    { x: 4, y: 11, width: 2, height: 2 },
                  ),
                  doorway(
                    "galley-door",
                    { x: 14, y: 8, width: 2, height: 3 },
                    { x: 14, y: 6, width: 2, height: 2 },
                    { x: 14, y: 11, width: 2, height: 2 },
                  ),
                  doorway(
                    "locker-door",
                    { x: 8, y: 14, width: 2, height: 2 },
                    { x: 6, y: 14, width: 2, height: 2 },
                    { x: 10, y: 14, width: 2, height: 2 },
                  ),
                ],
              },
            },
          },
          {
            slotId: "wall",
            value: { kind: "resource-id", value: wallMaterialFamilyId },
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
        id: "shell-partition-faces",
        sourcePlacement: { placementRequestId: "shell", instanceKey: "main" },
        sourceComponentId: "shell-partitions",
        kind: "south-facing-wall-v1",
        placement: "in-band",
        rowCount: 1,
      },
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
        mask: cellMaskFromPoints(FRAME, [
          { x: 14, y: 15 },
          { x: 15, y: 15 },
        ]),
      },
    ],
    endpoints: [
      {
        id: "door-to-lobby",
        role: "exit",
        trigger: {
          triggerName: "door-to-lobby",
          emissionOrder: 0,
          sources: {
            trigger: {
              kind: "placement-port",
              placement: { placementRequestId: "shell", instanceKey: "main" },
              localPortId: "south-door",
              part: "threshold",
            },
            approach: {
              kind: "placement-port",
              placement: { placementRequestId: "shell", instanceKey: "main" },
              localPortId: "south-door",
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
      },
    ],
    externalConnections: [
      {
        id: "door-to-lobby",
        worldPortalId: "portal.shelter-to-module-lobby",
        fromEndpointId: "door-to-lobby",
        toRoomId: "lobby/module-lobby",
        toEndpointId: "shelter-door",
        targetWamPath: "maps/lobby/module-lobby.wam",
        targetArrivalName: "",
      },
    ],
    circulationSpines: [
      {
        id: "room-circulation",
        mask: cellMaskFromPoints(FRAME, circulationSpinePoints()),
        startIds: ["default"],
        endpointIds: ["door-to-lobby"],
      },
    ],
    furnishingZones: ZONES.map((zone) => ({
      id: zone.id,
      planningOrder: zone.planningOrder,
      rect: { ...zone.rect },
      function: zone.function,
      density: zone.density,
      ...("wallProjectionMode" in zone ? { wallProjectionMode: zone.wallProjectionMode } : {}),
      seed: `shelter-v3:${zone.id}`,
      supports: [
        {
          id: zone.support.id,
          placement: { placementRequestId: "shell", instanceKey: "main" },
          sourceComponentId: zone.support.sourceComponentId,
          side: "north",
        },
      ],
      overrides: {
        mode: "exact",
        include: [],
        exclude: [],
        place: zone.placements.map((placement) => ({ ...placement })),
      },
    })),
    sitePropClusters: [],
    terrain: [],
    hydrology: [],
    elevation: [],
    routes: [],
    foundations: [],
  });
}
