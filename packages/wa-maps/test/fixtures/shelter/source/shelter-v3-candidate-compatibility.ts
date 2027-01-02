import {
  PACK_LPCT_BRICKS,
  PACK_LPCT_WALLS,
  importedColors,
} from "../../../../packs/lpc-imported.ts";
import { PROP_PACKS } from "../../../../packs/prop-prefabs.ts";
import { PROMOTED_PROP_PREFAB_SHEETS } from "../../../../packs/prop-prefabs.promoted.generated.ts";
import {
  lpcCompositeBindingFor,
  lpcWallMaterialById,
} from "../../../../src/interiors/lpc-wall-materials.ts";
import { COLLIDER_TILE, MARKER_TILE, SYNTHETIC_PACK } from "../../../../src/synthetic-pack.ts";
import type {
  BackendMaterialBindingV1,
  RoomBuilderCompatibilityProfileV1,
} from "../../../../src/lowering/room-builder-map-ir.ts";

const INTERIOR_PACK_NAMES = new Set(
  Object.values(PROMOTED_PROP_PREFAB_SHEETS).map((sheet) => sheet.packName),
);

/**
 * Backend bindings for the owner-approved Shelter-v3 composition. The
 * validation candidate and its canonical production adapter deliberately share
 * this visual lowering profile.
 * RoomSpec stays semantic while this profile owns every atlas, Wang-color,
 * wall-bank, and synthetic-marker choice used by review renders.
 */
export function shelterV3CandidateCompatibilityProfileV1(): RoomBuilderCompatibilityProfileV1 {
  const floorColors = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const floorMaterials = [
    ["floor.square-brick-brown", "Square_Brick_Brown"],
    ["floor.square-brick-grey", "Square_Brick_Grey"],
    ["floor.square-brick-tan", "Square_Brick_Tan"],
  ] as const;
  const materials = new Map<string, BackendMaterialBindingV1>();
  for (const [materialFamilyId, colorName] of floorMaterials) {
    const color = floorColors[colorName];
    if (color === undefined) {
      throw new Error(
        `Shelter-v3 material ${JSON.stringify(materialFamilyId)} cannot resolve ${colorName}`,
      );
    }
    materials.set(materialFamilyId, {
      kind: "corner-wang",
      material: {
        pack: PACK_LPCT_BRICKS.pack.name,
        wangSet: "Terrains (legacy)",
        color,
      },
    });
  }
  for (const materialFamilyId of ["wall.lpc.cabin", "wall.lpc.gray"] as const) {
    materials.set(materialFamilyId, {
      kind: "lpc-composite-wall",
      composite: lpcCompositeBindingFor(lpcWallMaterialById(materialFamilyId), {
        faceRows: 1,
        facePlacement: "in-band",
      }),
    });
  }

  return {
    orderedPacks: [
      SYNTHETIC_PACK,
      PACK_LPCT_BRICKS.pack,
      PACK_LPCT_WALLS.pack,
      ...PROP_PACKS.filter((pack) => INTERIOR_PACK_NAMES.has(pack.pack.name)).map(
        (pack) => pack.pack,
      ),
    ],
    collider: {
      packName: SYNTHETIC_PACK.name,
      localId: COLLIDER_TILE,
    },
    startMarker: {
      packName: SYNTHETIC_PACK.name,
      localId: MARKER_TILE,
    },
    materials,
  };
}
