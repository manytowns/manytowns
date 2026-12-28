/**
 * Pixel-review room for the FROZEN 2026-07-26 shortlist — the 16 keys that
 * were low-confidence at review time (eight since promoted; the eight
 * horse-head mounts remain excluded).
 *
 * Stamps each key on a plain floor grid — wall-mounts on a real wall band so
 * they read in situ — for a high-zoom render a human can judge. Dev-only,
 * reachable by nothing in the build. Verdicts: curation/README.md.
 */
import { importedColors, PACK_LPCT_BRICKS, PACK_LPCT_WALLS } from "../../packs/lpc-imported.ts";
import { PROP_PACKS, PROPS } from "../../packs/prop-prefabs.ts";
import { PROMOTED_PROP_PREFAB_SHEETS } from "../../packs/prop-prefabs.promoted.generated.ts";
import { RoomBuilder } from "../../src/builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../../src/synthetic-pack.ts";
import { lpcWallMaterialById } from "../../src/interiors/lpc-wall-materials.ts";
import { stampLpcRoom } from "../../src/interiors/lpc-wall-paint.ts";
import { interiorCurationFor } from "../../packs/interior-curation.ts";
import type { TmjMap } from "../../src/tmj.ts";
import type { ValidationRoom } from "./wall-validation-rooms.ts";

const INTERIOR_PACK_NAMES = new Set(
  Object.values(PROMOTED_PROP_PREFAB_SHEETS).map((sheet) => sheet.packName),
);

/**
 * The FROZEN 2026-07-26 pixel-review set: the exact 16 keys that were
 * low-confidence at review time. The review promoted eight of them, so the
 * live REVIEW_EXCLUDED_KEYS no longer reproduces the evidence render — this
 * list does, permanently (review B4).
 */
export const PIXEL_REVIEW_KEYS_2026_07_26: readonly string[] = [
  "DARK_HORSE_HEAD_LEFT",
  "GREY_HORSE_HEAD",
  "GREY_HORSE_HEAD_FRONT_HAY_MOUTH",
  "GREY_HORSE_HEAD_FRONT_VIEW",
  "HORSE_HEAD_FRONT",
  "HORSE_HEAD_FRONT_EATING",
  "HORSE_HEAD_MOUNT_EATING_HAY",
  "HORSE_HEAD_RIGHT",
  "HOUSEHOLD_OBJECT_AZ",
  "HOUSEHOLD_OBJECT_BA",
  "HOUSEHOLD_OBJECT_BB",
  "HOUSEHOLD_OBJECT_BC",
  "HOUSEHOLD_OBJECT_O",
  "HOUSEHOLD_OBJECT_SKULL",
  "TAN_GREY_PAPERS",
  "WOOD_FRAMED_HOLE_2",
];

/** One wide room: wall-mount candidates hang on the band, the rest sit on floor. */
export function buildReviewShortlistRoom(): ValidationRoom {
  const keys = [...PIXEL_REVIEW_KEYS_2026_07_26];
  const width = Math.max(4 * keys.length + 6, 40);
  const room = new RoomBuilder(width, 14);
  room.registerPack(SYNTHETIC_PACK);
  room.registerPack(PACK_LPCT_BRICKS.pack);
  room.registerPack(PACK_LPCT_WALLS.pack);
  for (const pack of PROP_PACKS) {
    if (INTERIOR_PACK_NAMES.has(pack.pack.name)) room.registerPack(pack.pack);
  }
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  const colors = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const shell = stampLpcRoom(room, {
    x: 1,
    y: 1,
    w: width - 2,
    h: 12,
    floor: {
      pack: PACK_LPCT_BRICKS.pack.name,
      wangSet: "Terrains (legacy)",
      color: colors["Square_Brick_Grey"]!,
    },
    material: lpcWallMaterialById("wall.lpc.gray"),
    pack: PACK_LPCT_WALLS.pack,
  });

  let mountX = shell.interior.x + 1;
  let floorX = shell.interior.x + 1;
  for (const key of keys) {
    const prefab = PROPS[key];
    if (!prefab) throw new Error(`review shortlist key ${key} missing from PROPS`);
    const row = interiorCurationFor(key);
    if (row.anchor === "wall-mount") {
      room.stampPrefab({ ...prefab, class: "wall-mount" }, mountX, shell.northWallRow);
      mountX += prefab.w + 2;
    } else {
      // Floor line-up, spaced; decals stay flat, others stand as reviewed.
      const stamped =
        row.anchor === "floor-decal" ? { ...prefab, class: "ground-decal" as const } : prefab;
      room.stampPrefab(stamped, floorX, shell.interior.y + 5 + prefab.h - 1);
      floorX += prefab.w + 2;
    }
  }
  const tmj: TmjMap = room.build();
  return { name: "validation/prop-shortlist-16keys", tmj };
}
