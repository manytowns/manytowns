import { PACK_LPCR_BRICK_EDGING } from "../../packs/lpc-revised.ts";

/**
 * A nine-slice interior wall kit: pack-local tile ids for the eight ring
 * roles of a rectangular room. Placed EXPLICITLY by ring position (no
 * autotiling / wangset decode) — the reliable idiom proven by Stendhal's 412
 * interiors and, before that, our own working north-wall room. The center of
 * the nine-slice is intentionally omitted: the interior is a separate floor
 * fill, so a cut door reveals floor, not wall.
 */
export interface WallKit {
  /** Registered pack name whose local tile ids the roles index. */
  pack: string;
  nw: number;
  n: number;
  ne: number;
  w: number;
  e: number;
  sw: number;
  s: number;
  se: number;
}

/** Discriminate a WallKit from a WangMaterial (which has no ring roles). */
export function isWallKit(m: { pack: string }): m is WallKit {
  return "nw" in m;
}

/**
 * The six materials of the ElizaWy "Brick Wall Block Edging" sheet
 * (6 cols x 9 rows = six 3x3 nine-slice blocks with stone-block corners).
 * Block (bc,br) occupies sheet cols 3*bc..+2, rows 3*br..+2.
 */
export type BrickEdgingMaterial =
  "tan" | "grey" | "navy" | "red" | "dark" | "brown";

const BRICK_BLOCK: Record<BrickEdgingMaterial, [number, number]> = {
  tan: [0, 0],
  grey: [1, 0],
  navy: [0, 1],
  red: [1, 1],
  dark: [0, 2],
  brown: [1, 2],
};

const SHEET_COLS = 6;

/** Build the nine-slice WallKit for one brick-edging material. */
export function brickEdgingKit(material: BrickEdgingMaterial): WallKit {
  const [bc, br] = BRICK_BLOCK[material];
  const base = br * 3 * SHEET_COLS + bc * 3;
  const at = (r: number, c: number) => base + r * SHEET_COLS + c;
  return {
    pack: PACK_LPCR_BRICK_EDGING.pack.name,
    nw: at(0, 0),
    n: at(0, 1),
    ne: at(0, 2),
    w: at(1, 0),
    e: at(1, 2),
    sw: at(2, 0),
    s: at(2, 1),
    se: at(2, 2),
  };
}
