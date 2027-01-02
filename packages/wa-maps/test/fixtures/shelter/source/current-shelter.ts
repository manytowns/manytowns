import { cellMaskFromPoints, type CellMaskFrameV1 } from "../../../../src/spec/cell-mask.ts";
import { parseRoomSpecV1, type RoomSpecV1 } from "../../../../src/spec/room-spec.ts";

export const SHELTER_ROOM_ID = "interiors/shelter" as const;
export const SHELTER_WAM_PATH = "maps/interiors/shelter.wam" as const;
export const SHELTER_LOBBY_WAM_PATH = "maps/lobby/module-lobby.wam" as const;

const SHELTER_FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: `room/${SHELTER_ROOM_ID}`,
  x: 0,
  y: 0,
  width: 16,
  height: 12,
};

/**
 * Author the first executable RoomSpec. The optional door offset exists for a
 * non-golden coherence test; production compatibility uses the default value.
 */
export function createShelterRoomSpecV1(options: { southDoorOffset?: number } = {}): RoomSpecV1 {
  const southDoorOffset = options.southDoorOffset ?? 7;
  return parseRoomSpecV1({
    schemaVersion: "room-spec@1",
    id: SHELTER_ROOM_ID,
    wamPath: SHELTER_WAM_PATH,
    metadata: {
      tmj: {
        name: "Shelter",
        description: "A walled shelter (structure only — dressing pending).",
        copyright: "Manytowns — generated interior; tiles: LPC (see ATTRIBUTION.md)",
      },
      wam: {
        name: "Shelter",
        description: "A walled shelter (structure only).",
        copyright: null,
      },
    },
    tileSizePx: 32,
    frame: { ...SHELTER_FRAME },
    boundary: { kind: "open-room-boundary-v1" },
    dependencies: {
      structuralPrefabIds: ["structure.room-shell.rect"],
      materialFamilyIds: ["floor.square-brick-grey", "wall.brick-edging.grey"],
      propPrefabKeys: [],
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
            value: {
              kind: "resource-id",
              value: "floor.square-brick-grey",
            },
          },
          {
            slotId: "height",
            value: { kind: "integer", value: 12 },
          },
          {
            slotId: "openings",
            value: {
              kind: "rect-shell-openings",
              value: [
                {
                  id: "south-door",
                  side: "south",
                  offsetTiles: southDoorOffset,
                  widthTiles: 2,
                  portType: "door",
                  approachDepthTiles: 1,
                  requiredConnection: true,
                },
              ],
            },
          },
          {
            slotId: "wall",
            value: {
              kind: "resource-id",
              value: "wall.brick-edging.grey",
            },
          },
          {
            slotId: "width",
            value: { kind: "integer", value: 16 },
          },
        ],
        mode: "fixed",
        origin: { x: 0, y: 0 },
        transform: "identity",
      },
    ],
    wallFaceProjections: [],
    starts: [
      {
        id: "default",
        isDefault: true,
        mask: cellMaskFromPoints(SHELTER_FRAME, [
          { x: 7, y: 2 },
          { x: 8, y: 2 },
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
              placement: {
                placementRequestId: "shell",
                instanceKey: "main",
              },
              localPortId: "south-door",
              part: "threshold",
            },
            approach: {
              kind: "placement-port",
              placement: {
                placementRequestId: "shell",
                instanceKey: "main",
              },
              localPortId: "south-door",
              part: "approach",
            },
          },
          emissionTargets: {
            wam: {
              kind: "wam-area",
              rectanglePolicy: "single",
              visible: true,
            },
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
        targetWamPath: SHELTER_LOBBY_WAM_PATH,
        targetArrivalName: "",
      },
    ],
    circulationSpines: [],
    furnishingZones: [],
    sitePropClusters: [],
    terrain: [],
    hydrology: [],
    elevation: [],
    routes: [],
    foundations: [],
  });
}
