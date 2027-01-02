import { importedColors, PACK_LPCT_BRICKS } from "../../../../packs/lpc-imported.ts";
import { PACK_LPCR_BRICK_EDGING } from "../../../../packs/lpc-revised.ts";
import { brickEdgingKit } from "../../../../src/rooms/wall-kits.ts";
import { COLLIDER_TILE, MARKER_TILE, SYNTHETIC_PACK } from "../../../../src/synthetic-pack.ts";
import type { RoomBuilderCompatibilityProfileV1 } from "../../../../src/lowering/room-builder-map-ir.ts";

/**
 * Resolve the exact legacy Shelter backend profile without allowing missing
 * semantic materials to fall back to unrelated atlas entries.
 */
export function shelterCompatibilityProfileV1(): RoomBuilderCompatibilityProfileV1 {
  const floorColors = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const squareBrickGrey = floorColors["Square_Brick_Grey"];
  if (squareBrickGrey === undefined) {
    throw new Error('Shelter material "floor.square-brick-grey" cannot resolve Square_Brick_Grey');
  }

  return {
    // Compatibility order is intentionally independent of render order.
    orderedPacks: [PACK_LPCR_BRICK_EDGING.pack, PACK_LPCT_BRICKS.pack, SYNTHETIC_PACK],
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
        "wall.brick-edging.grey",
        {
          kind: "wall-kit",
          wall: brickEdgingKit("grey"),
        },
      ],
    ]),
  };
}
