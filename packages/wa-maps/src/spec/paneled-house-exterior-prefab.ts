import {
  createCellMask,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "./cell-mask.ts";
import type { StaticStructuralPrefabV1 } from "./schema-types.ts";

export const PANELED_HOUSE_EXTERIOR_PREFAB_ID_V1 =
  "structure.exterior.paneled-house-a" as const;
export const PANELED_HOUSE_EXTERIOR_PREFAB_ID_V2 =
  "structure.exterior.paneled-house-a-footprint-v2" as const;
export const PANELED_HOUSE_EXTERIOR_MATERIAL_ID_V1 =
  "building.exterior.paneled-house-a" as const;

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "prefab-local",
  frameId: `prefab/${PANELED_HOUSE_EXTERIOR_PREFAB_ID_V1}`,
  x: 0,
  y: 0,
  width: 5,
  height: 7,
};
const FRAME_V2: CellMaskFrameV1 = {
  ...FRAME,
  frameId: `prefab/${PANELED_HOUSE_EXTERIOR_PREFAB_ID_V2}`,
};

function rows(
  spans: readonly { rowOffset: number; startOffset: number; endOffset: number }[],
) {
  return createCellMask(FRAME, spans);
}

function reframeForV2(mask: CellMaskV1): CellMaskV1 {
  return {
    encoding: "row-spans-v1",
    frame: { ...FRAME_V2 },
    spans: mask.spans.map((span) => ({ ...span })),
  };
}

const ROOF_MASK = rows(
  Array.from({ length: 3 }, (_, rowOffset) => ({
    rowOffset,
    startOffset: 0,
    endOffset: 5,
  })),
);
const WALL_MASK = rows(
  Array.from({ length: 2 }, (_, rowOffset) => ({
    rowOffset: rowOffset + 3,
    startOffset: 0,
    endOffset: 5,
  })),
);
const OCCUPANCY_MASK = rows([
  { rowOffset: 3, startOffset: 0, endOffset: 5 },
  { rowOffset: 4, startOffset: 0, endOffset: 3 },
]);
const COLLISION_MASK = rows([{ rowOffset: 4, startOffset: 0, endOffset: 3 }]);
const THRESHOLD_MASK = rows([{ rowOffset: 4, startOffset: 3, endOffset: 5 }]);
const APPROACH_MASK = rows([
  { rowOffset: 5, startOffset: 3, endOffset: 5 },
  { rowOffset: 6, startOffset: 3, endOffset: 5 },
]);
const CLEARANCE_MASK = rows([
  { rowOffset: 4, startOffset: 3, endOffset: 5 },
  { rowOffset: 5, startOffset: 3, endOffset: 5 },
  { rowOffset: 6, startOffset: 3, endOffset: 5 },
]);

/**
 * Audited Paneled House A exterior.
 *
 * Its semantic frame includes two clear exterior approach rows below the 5x5
 * art. The opaque roof does not become physical occupancy: foundation and
 * collision derive from the reviewed facade/footprint cells only.
 */
export const PANELED_HOUSE_EXTERIOR_PREFAB_V1: StaticStructuralPrefabV1 = {
  schemaVersion: "structural-prefab@1",
  id: PANELED_HOUSE_EXTERIOR_PREFAB_ID_V1,
  kind: "static",
  semanticRoles: ["building-exterior"],
  tags: ["exterior", "one-story", "paneled-house"],
  origin: { x: 0, y: 0 },
  allowedTransforms: ["identity"],
  parameterSlots: [],
  parameterization: { kind: "fixed" },
  size: { width: 5, height: 7 },
  placementRules: {
    allowedZoneTags: [],
    forbiddenZoneTags: [],
    allowedTerrainTags: [],
    forbiddenTerrainTags: [],
    minimumSpacingTiles: 0,
    uniquePerRoom: true,
    defaultWeight: 1,
  },
  masks: {
    occupancy: OCCUPANCY_MASK,
    collision: COLLISION_MASK,
    clearance: CLEARANCE_MASK,
    collisionOnly: rows([]),
  },
  visualComponents: [
    {
      id: "roof",
      componentOrder: 0,
      band: "above-props",
      depthAnchor: { kind: "placement-row", rowOffset: 4 },
      resource: {
        kind: "catalog-resource",
        resourceKind: "material-family",
        resourceId: PANELED_HOUSE_EXTERIOR_MATERIAL_ID_V1,
      },
      geometry: { kind: "local-mask", mask: ROOF_MASK },
    },
    {
      id: "wall",
      componentOrder: 1,
      band: "structures",
      depthAnchor: { kind: "placement-row", rowOffset: 4 },
      resource: {
        kind: "catalog-resource",
        resourceKind: "material-family",
        resourceId: PANELED_HOUSE_EXTERIOR_MATERIAL_ID_V1,
      },
      geometry: { kind: "local-mask", mask: WALL_MASK },
    },
  ],
  ports: [
    {
      id: "south-door",
      type: "door",
      direction: "south",
      widthTiles: 2,
      thresholdMask: THRESHOLD_MASK,
      passageMask: THRESHOLD_MASK,
      approachMask: APPROACH_MASK,
      required: true,
      connectionCapacity: 1,
      providesTags: [],
      requiresTags: [],
    },
  ],
  interactionAnchors: [],
  variantFamilies: [],
  sourceRefs: [
    {
      catalogEntryId: "lpcr-paneled-house",
      sourceAssetId: "paneled-house-a",
      electedLicenseId: "OGA-BY-3.0",
      role: "visual",
    },
  ],
};

/**
 * Reviewed physical-footprint revision.
 *
 * V1 blocked only the three closed cells on the sprite's terminal row. That
 * allowed avatar feet to enter the complete upper facade even though those
 * cells are already part of the authored occupancy mask. V2 promotes that
 * existing eight-cell occupancy authority to collision while retaining:
 *
 * - all three roof rows as walk-behind visual projection;
 * - the two-cell terminal-row doorway as a collision-free threshold; and
 * - both exterior approach rows as collision-free clearance.
 *
 * Keeping a distinct prefab ID preserves the immutable T7/T8 review inputs.
 */
export const PANELED_HOUSE_EXTERIOR_PREFAB_V2: StaticStructuralPrefabV1 = {
  ...PANELED_HOUSE_EXTERIOR_PREFAB_V1,
  id: PANELED_HOUSE_EXTERIOR_PREFAB_ID_V2,
  masks: {
    occupancy: reframeForV2(PANELED_HOUSE_EXTERIOR_PREFAB_V1.masks.occupancy),
    collision: reframeForV2(OCCUPANCY_MASK),
    clearance: reframeForV2(PANELED_HOUSE_EXTERIOR_PREFAB_V1.masks.clearance),
    collisionOnly: reframeForV2(
      PANELED_HOUSE_EXTERIOR_PREFAB_V1.masks.collisionOnly,
    ),
  },
  visualComponents: PANELED_HOUSE_EXTERIOR_PREFAB_V1.visualComponents.map(
    (component) => ({
      ...component,
      geometry:
        component.geometry.kind === "local-mask"
          ? {
              ...component.geometry,
              mask: reframeForV2(component.geometry.mask),
            }
          : component.geometry,
    }),
  ),
  ports: PANELED_HOUSE_EXTERIOR_PREFAB_V1.ports.map((port) => ({
    ...port,
    thresholdMask: reframeForV2(port.thresholdMask),
    passageMask: reframeForV2(port.passageMask),
    approachMask: reframeForV2(port.approachMask),
  })),
};

const PANELED_HOUSE_EXTERIOR_PREFABS = [
  PANELED_HOUSE_EXTERIOR_PREFAB_V1,
  PANELED_HOUSE_EXTERIOR_PREFAB_V2,
] as const satisfies readonly StaticStructuralPrefabV1[];

export function resolvePaneledHouseExteriorPrefab(
  prefabId: string,
): StaticStructuralPrefabV1 | undefined {
  return PANELED_HOUSE_EXTERIOR_PREFABS.find((prefab) => prefab.id === prefabId);
}
