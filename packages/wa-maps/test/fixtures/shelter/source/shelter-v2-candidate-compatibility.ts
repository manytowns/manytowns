import {
  PACK_LPCT_BRICKS,
  PACK_LPCT_WALLS,
  importedColors,
} from "../../../../packs/lpc-imported.ts";
import { PROP_PACKS } from "../../../../packs/prop-prefabs.ts";
import type { ProcessedPack } from "../../../../packs/types.ts";
import {
  lpcCompositeBindingFor,
  lpcWallMaterialById,
} from "../../../../src/interiors/lpc-wall-materials.ts";
import { COLLIDER_TILE, MARKER_TILE, SYNTHETIC_PACK } from "../../../../src/synthetic-pack.ts";
import type { RoomBuilderCompatibilityProfileV1 } from "../../../../src/lowering/room-builder-map-ir.ts";

// Preserve the reviewed T7 TMJ atlas order. Update deliberately; never derive
// this snapshot from the global generated pack order.
export const SHELTER_V2_CANDIDATE_PROP_PACK_NAMES_V1 = [
  "props-authored-colonial",
  "props-authored-victorian-accessories",
  "props-authored-victorian-mansion",
  "props-authored-victorian-tenement",
  "props-reviewed-city-inside",
  "props-reviewed-city-outside",
  "props-reviewed-conifers",
  "props-reviewed-home-objects",
  "props-reviewed-interior",
  "props-reviewed-medieval",
  "props-reviewed-modern-sign-poles",
  "props-reviewed-modern-tires",
  "props-reviewed-modern-traffic-cones",
  "props-reviewed-modern-trash-bins",
  "props-reviewed-plants-wood",
  "props-reviewed-ruins",
] as const;

export function shelterV2CandidatePropPacksV1(
  propPacks: readonly ProcessedPack[] = PROP_PACKS,
): readonly ProcessedPack[] {
  return SHELTER_V2_CANDIDATE_PROP_PACK_NAMES_V1.map((packName) => {
    const matches = propPacks.filter((candidate) => candidate.pack.name === packName);
    if (matches.length === 0) {
      throw new TypeError(
        `Shelter-v2 cannot resolve required prop pack ${JSON.stringify(packName)}`,
      );
    }
    if (matches.length > 1) {
      throw new TypeError(`Shelter-v2 resolved duplicate prop pack ${JSON.stringify(packName)}`);
    }
    return matches[0]!;
  });
}

/**
 * Backend bindings for the unpublished Shelter-v2 proof. This resolves the
 * semantic wall family to the reviewed LPC composite while leaving all pack,
 * Wang-color, tile, and GID knowledge outside RoomSpec and MapIR.
 */
export function shelterV2CandidateCompatibilityProfileV1(): RoomBuilderCompatibilityProfileV1 {
  const floorColors = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const squareBrickGrey = floorColors["Square_Brick_Grey"];
  if (squareBrickGrey === undefined) {
    throw new Error(
      'Shelter-v2 material "floor.square-brick-grey" cannot resolve Square_Brick_Grey',
    );
  }

  return {
    // Match the established validation renderer's registration order so
    // semantic migration changes authority, not unrelated atlas ordering.
    orderedPacks: [
      SYNTHETIC_PACK,
      PACK_LPCT_BRICKS.pack,
      PACK_LPCT_WALLS.pack,
      ...shelterV2CandidatePropPacksV1().map((pack) => pack.pack),
    ],
    collider: {
      packName: SYNTHETIC_PACK.name,
      localId: COLLIDER_TILE,
    },
    startMarker: {
      packName: SYNTHETIC_PACK.name,
      localId: MARKER_TILE,
    },
    materials: new Map([
      [
        "floor.square-brick-grey",
        {
          kind: "corner-wang",
          material: {
            pack: PACK_LPCT_BRICKS.pack.name,
            wangSet: "Terrains (legacy)",
            color: squareBrickGrey,
          },
        },
      ],
      [
        "wall.lpc.gray",
        {
          kind: "lpc-composite-wall",
          composite: lpcCompositeBindingFor(lpcWallMaterialById("wall.lpc.gray"), {
            faceRows: 1,
            facePlacement: "in-band",
          }),
        },
      ],
    ]),
  };
}
