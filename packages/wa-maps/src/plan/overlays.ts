/** What can lie over the ground or stand in a line on it, by name on its sheet. */
import {
  importedColors,
  PACK_LPCT_BRICKS,
  PACK_LPCT_FENCE_MED,
  PACK_LPCT_TERRAINS,
} from "../../packs/lpc-imported.ts";
import type { TilesetPack } from "../pack.ts";

/** Both sheets draw each of these with an edge of its own, over any ground. */
export const OVERLAY_SET = "Terrains (legacy)";
export type Overlay = "tracks" | "paving";

/** An overlay's letter where there is none of it. */
export const BARE = ".";

export const OVERLAYS: Readonly<
  Record<Overlay, { pack: TilesetPack; layer: string; names: readonly string[] }>
> = {
  tracks: {
    pack: PACK_LPCT_TERRAINS.pack,
    layer: "paths",
    names: [
      "Gravel_1",
      "Dirt_Tan",
      "Dirt_Brown",
      "Dirt_Dark",
      "Mud_Brown",
      "Soil",
      "Earth_Cracked",
    ],
  },
  paving: {
    pack: PACK_LPCT_BRICKS.pack,
    layer: "sidewalks",
    // Kerbs and trims are edges and no paving.
    names: Object.keys(importedColors(PACK_LPCT_BRICKS, OVERLAY_SET)).filter((name) =>
      /^(?:Cobble_[12]|Pavers|Square_Brick|Fieldstones?|Fanstones?|Brick)_/u.test(name),
    ),
  },
};

/** The sheet's own colour for an overlay's name, or 0 where there is none. */
export function overlayColor(overlay: Overlay, name: string): number {
  const { pack, names } = OVERLAYS[overlay];
  if (!name) return 0;
  if (!names.includes(name)) throw new Error(`unknown ${overlay} ${JSON.stringify(name)}`);
  return pack.wangSets.find((set) => set.name === OVERLAY_SET)!.colors.indexOf(name) + 1;
}

export const FENCE_PACK = PACK_LPCT_FENCE_MED.pack;

/** Low fences, by their set on the fence sheet. */
export const FENCES: readonly { id: string; name: string }[] = [
  { id: "Fence 1_Beam", name: "Beams" },
  { id: "Fence 2_Round", name: "Round rails" },
  { id: "Fence 3_Plank", name: "Planks" },
  { id: "Fence 4_Picket", name: "Pickets" },
  { id: "Fence 5_Rope", name: "Rope" },
  { id: "Fence 7_Crooked", name: "Crooked" },
  { id: "Fence 8_Rock", name: "Stones" },
];
