/** What can lie over the ground or stand in a line on it, by name on its sheet. */
import {
  importedColors,
  PACK_LPCT_BRICKS,
  PACK_LPCT_FENCE_MED,
  PACK_LPCT_TERRAINS,
} from "../../packs/lpc-imported.ts";
import { PACK_CITY_STREETS } from "../../packs/city-streets.ts";
import { gameJoining } from "../game-props.ts";
import type { TilesetPack } from "../pack.ts";

/** Both sheets draw each of these with an edge of its own, over any ground. */
export const OVERLAY_SET = "Terrains (legacy)";
export type Overlay = "tracks" | "paving";
/** What lies on the ground by its corners: those two, and the game's own ground that joins up. */
export type Laid = Overlay | "joining";

/** An overlay's letter where there is none of it. */
export const BARE = ".";

/** The two asphalts, which may touch: the dark one lies over the light. */
export const ASPHALTS: readonly string[] = ["Asphalt_Dark", "Asphalt_Light"];
export const SIDEWALK = "Sidewalk";

const DIRT = PACK_LPCT_TERRAINS.pack;
const STONE = PACK_LPCT_BRICKS.pack;

/** `pack` draws all of `names` but those of a modern street, which are on a sheet of their own. */
export const OVERLAYS: Readonly<
  Record<Overlay, { pack: TilesetPack; layer: string; names: readonly string[] }>
> = {
  tracks: {
    pack: DIRT,
    layer: "paths",
    names: [
      ...ASPHALTS,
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
    pack: STONE,
    layer: "sidewalks",
    names: [
      SIDEWALK,
      // Kerbs and trims are edges and no paving.
      ...Object.keys(importedColors(PACK_LPCT_BRICKS, OVERLAY_SET)).filter((name) =>
        /^(?:Cobble_[12]|Pavers|Square_Brick|Fieldstones?|Fanstones?|Brick)_/u.test(name),
      ),
    ],
  },
};

export const isOfStreet = (name: string): boolean => name === SIDEWALK || ASPHALTS.includes(name);

/** What there is of it to lay. */
export const laidNames = (kind: Laid): readonly string[] =>
  kind === "joining" ? Object.keys(gameJoining()) : OVERLAYS[kind].names;

/** Where an overlay's name is drawn: a sheet, a set on it and the set's own colour for the name. */
export function overlayArt(
  overlay: Laid,
  name: string,
): { pack: TilesetPack; set: string; color: number } {
  if (overlay === "joining") {
    const pack = gameJoining()[name];
    if (!pack) throw new Error(`unknown ground ${JSON.stringify(name)}`);
    return { pack, set: name, color: 1 };
  }
  const { pack, names } = OVERLAYS[overlay];
  if (!names.includes(name)) throw new Error(`unknown ${overlay} ${JSON.stringify(name)}`);
  if (isOfStreet(name)) return { pack: PACK_CITY_STREETS.pack, set: name, color: 1 };
  const { colors } = pack.wangSets.find((set) => set.name === OVERLAY_SET)!;
  return { pack, set: OVERLAY_SET, color: colors.indexOf(name) + 1 };
}

/**
 * Whether this ground of the game fills whole tiles. A plan then has its name by its tiles, each
 * at the tile's top left corner, and all other ground by its corners.
 */
export const fillsTiles = (name: string): boolean =>
  Object.hasOwn(gameJoining(), name) &&
  gameJoining()[name]!.wangSets.find((set) => set.name === name)!.type === "mixed";

/** Whether these two can lie side by side: any others need bare ground between them. */
export const canTouch = (a: string, b: string): boolean =>
  a === b || (ASPHALTS.includes(a) && ASPHALTS.includes(b));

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

/** What can be painted on a street. A line is a tile wide or high. */
export const MARKINGS: readonly { id: string; name: string; line: boolean }[] = [
  { id: "line-white", name: "White line", line: true },
  { id: "line-yellow", name: "Yellow line", line: true },
  { id: "dashes-white", name: "White dashes", line: true },
  { id: "dashes-yellow", name: "Yellow dashes", line: true },
  { id: "crosswalk-north-south", name: "Crosswalk, walked north and south", line: false },
  { id: "crosswalk-east-west", name: "Crosswalk, walked east and west", line: false },
];
