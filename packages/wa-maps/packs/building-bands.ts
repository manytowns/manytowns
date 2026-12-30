/**
 * Banded-building data tables — the v6 target
 * grammar as compiler data. Sources and every tile ref were derived from the
 * pack's own assembly recipes (lpc-roofs-v2/preview/roofs-preview.tmx, layers
 * roof_1/roof_2/color_1/color_2 decoded 2026-07-21) and the victorian-tenement
 * field+overlay idiom verified in the v6 proof composite.
 *
 * Coordinate model: every ref is a raw [col, row] on the OWNING PACK's sheet.
 * No wang annotations are involved — the stamp resolves ids as
 * firstgid + row * pack.columns + col, so un-annotated regions of an already
 * registered image (the ~75% of roofs.png the legacy wangset skips) are fully
 * usable.
 *
 * Recolor idiom (from the TMX): a roof family is a COLUMN OFFSET into a
 * sibling material block. The stamp draws the family-0 scaffold tile, then the
 * offset tile stacked on a detail layer — offset-0 families simply skip the
 * second write. Wall families are ROW offsets on the tenement sheet; overlay
 * strips (quoins, string course, cornice) composite over the brick field on
 * the detail layer, never as standalone rows (the v5 verify-panel blocker).
 */

import { blockFloors, floorsFault } from "./block-floors.ts";
import { cornerColumns, MOST_CORNER, type BlockCorners } from "./bent-walls.ts";
import { isSlope } from "./sloped-roofs.ts";
import { damageFault, type Damage } from "./broken-walls.ts";
import { gameLabel, gameRoofs, gameTops, gameWalls, type GameWall } from "../src/game-props.ts";
import { FRONT_PREFABS } from "./brick-fronts.ts";
import {
  TIMBER_ROOF_FAMILIES,
  TIMBER_WALL_FAMILIES,
  timberRecipe,
  timberWindowColumns,
  timberWing,
} from "./timber-buildings.ts";

/** [col, row] tile ref on the recipe's pack sheet. */
export type BandRef = readonly [number, number];

/**
 * One horizontal band row. Cells expand left→right at stamp time:
 * `left` terminals, then `rep` repeated to fill, then `right` terminals.
 * `center` (when present) replaces the middle cell at odd widths — the
 * pyramid apex. Rows with no `rep` are fixed-width (left+right only).
 */
export interface BandRow {
  /** "cap" is a thin board along the ridge, drawn over the row above the roof.
   * "lip" is the roof's lowest few pixels, drawn over the wall's cornice row. */
  role: "cap" | "finial" | "ridge" | "plateau" | "course" | "eave" | "lip";
  left: readonly BandRef[];
  rep?: BandRef;
  /** Instead of `rep` everywhere: these in turn, from the left. */
  turns?: readonly BandRef[];
  /** Cells a "cap" row leaves empty at each end. */
  inset?: number;
  center?: BandRef;
  right: readonly BandRef[];
}

export interface RoofRecipe {
  id: string;
  name: string;
  /** Registered pack whose sheet the refs index. */
  pack: string;
  minWidth: number;
  /** Fixed-width recipes (no rep cells anywhere) refuse other widths. */
  maxWidth?: number;
  /**
   * Mechanically sound but visually unresolved — kept out of default picker
   * surfaces (gallery, constructor). The flat-top plateau reads as bare wall
   * at small sizes (the owner-rejected v1 look); wide roofs ship with the
   * lpcr Hipped kit instead.
   */
  experimental?: boolean;
  rows: readonly BandRow[];
  /** A row of dormers along the front slope, standing on the wall. */
  dormers?: "BIG" | "SMALL";
  /** The roof row the chimney's foot is in, and whether it straddles a ridge
   * there: then the foot comes a little way down the front slope. */
  chimney: { row: "ridge" | "plateau" | "course"; peak: boolean } | null;
  /** A flat roof behind a raised edge in the brick of the top floor: `rows` are that edge's, on
   * its piece of the sheet, and the roof's own family (FLAT_ROOF_FAMILIES) is laid inside it. */
  flat?: true;
}

/** A roof's rows in map tiles, top first. The cap and the lip lie over the rows
 * above and below the roof, and an apex needs a middle tile to stand on. */
export function roofBodyRows(recipe: RoofRecipe, width: number): BandRow[] {
  return recipe.rows.filter(
    (r) => r.role !== "cap" && r.role !== "lip" && (r.role !== "finial" || width % 2 === 1),
  );
}

/** Where the chimney of a brick building stands: its column, and how many rows
 * up from the roof's lowest row. A flat roof has none of its own: what stands on it is put there by hand. */
export function chimneySpot(
  recipe: RoofRecipe,
  width: number,
): { col: number; up: number; peak: boolean } | null {
  const { chimney } = recipe;
  if (!chimney) return null;
  const body = roofBodyRows(recipe, width);
  const row = body.findIndex((r) => r.role === chimney.row);
  const col =
    recipe.maxWidth !== undefined
      ? Math.floor(width / 2)
      : recipe.rows.some((r) => r.role === "lip")
        ? width - 2
        : width - 3;
  return { col, up: body.length - 1 - row, peak: chimney.peak };
}

/**
 * Ridged pyramid hip — roofs-preview.tmx building 3 (5-wide, apex finial) and
 * building 4 (4-wide, no apex). The v6 locked-target roof. Fixed widths: a
 * 1-row ridge cannot widen past 5 (hip diagonals must keep descending); wider
 * footprints use flat-top-hip or steep-hip.
 */
export const ROOF_PYRAMID_HIP: RoofRecipe = {
  id: "pyramid-hip",
  name: "Ridged Pyramid Hip",
  pack: "lpct-roofs",
  minWidth: 4,
  maxWidth: 5,
  chimney: { row: "ridge", peak: true },
  rows: [
    { role: "finial", left: [], center: [1, 12], right: [] },
    {
      role: "ridge",
      left: [
        [0, 9],
        [1, 9],
      ],
      center: [2, 13],
      right: [
        [3, 9],
        [4, 9],
      ],
    },
    {
      role: "course",
      left: [
        [0, 10],
        [1, 11],
      ],
      rep: [2, 11],
      right: [
        [3, 11],
        [4, 10],
      ],
    },
    { role: "eave", left: [[1, 11]], rep: [2, 11], right: [[3, 11]] },
  ],
};

/**
 * Flat-top hip — roofs-preview.tmx building 1. The plateau rep widens
 * cleanly, so this is the wide-footprint workhorse. The roof-hatch tile
 * (2,10) may substitute a PLATEAU cell only — floating it on a slope course
 * was the v1 "window frame full of brick" defect.
 */
export const ROOF_FLAT_TOP_HIP: RoofRecipe = {
  id: "flat-top-hip",
  name: "Flat-Top Hip",
  pack: "lpct-roofs",
  minWidth: 5,
  experimental: true,
  chimney: { row: "plateau", peak: false },
  rows: [
    {
      role: "plateau",
      left: [
        [1, 9],
        [1, 15],
      ],
      rep: [2, 15],
      right: [
        [3, 15],
        [3, 9],
      ],
    },
    {
      role: "plateau",
      left: [
        [1, 10],
        [1, 17],
      ],
      rep: [2, 17],
      right: [
        [3, 17],
        [3, 10],
      ],
    },
    { role: "eave", left: [[1, 11]], rep: [2, 11], right: [[3, 11]] },
  ],
};

/** Roof-hatch plateau substitution tile (flat-top-hip only). */
export const ROOF_HATCH: BandRef = [2, 10];

/**
 * Roof material families on roofs.png — column offsets into the sibling
 * material blocks, visually confirmed against the family-roster render
 * (offsets 50/55 are placeholder fill blocks, NOT families — excluded).
 */
export interface RoofFamily {
  id: string;
  name: string;
  colOffset: number;
  /** The colorway of the dormers that match it. */
  dormers: "PALE" | "RED" | "TEAL";
}
export const ROOF_FAMILIES: readonly RoofFamily[] = [
  { id: "slate-mauve", name: "Slate (Grey-Mauve)", colOffset: 0, dormers: "PALE" },
  { id: "slate-pale", name: "Slate (Pale Grey)", colOffset: 5, dormers: "PALE" },
  { id: "cobalt", name: "Cobalt Tile", colOffset: 10, dormers: "TEAL" },
  { id: "green-shingle", name: "Green Shingle", colOffset: 15, dormers: "TEAL" },
  { id: "red-tile", name: "Red Tile", colOffset: 20, dormers: "RED" },
  { id: "brown-shingle", name: "Brown Shingle", colOffset: 25, dormers: "RED" },
  { id: "white-shake", name: "White Shake", colOffset: 30, dormers: "PALE" },
  { id: "dark-slate", name: "Dark Slate", colOffset: 35, dormers: "TEAL" },
  { id: "maroon", name: "Maroon Tile", colOffset: 40, dormers: "RED" },
  { id: "dark-green", name: "Dark Green Tile", colOffset: 45, dormers: "TEAL" },
];

/**
 * The victorian-tenement wall system: a brick FIELD with overlay strips.
 * The sheet's quoin/window strip columns are transparent-margin OVERLAY
 * elements — tiling them as wall columns was the v3 disconnected-columns
 * defect. Family = row offset added to every field/quoin/string ref row.
 * The cornice strip rows are ABSOLUTE (shared across families).
 */
export interface WallFamily {
  id: string;
  name: string;
  rowOffset: number;
  /** Its left, middle and right wall tiles start at this column and carry their
   * own corners: no quoins, and no string course on the sheet. */
  baked?: number;
  /** Sheet row of its cornice, where that is not the wall system's. */
  cornice?: number;
  chimney: "RED" | "DARK" | "SOOT";
  /** A wall of the game's own, on a sheet of its own. Each floor of it has its own edges all
   * round, so it takes no corner stones, cornice or string course, and no stone at its foot. */
  own?: GameWall;
}
export interface WallSystem {
  id: string;
  pack: string;
  families: readonly WallFamily[];
  rowsPerFloor: number;
  /** Field fill tile, [col, familyRelativeRow]. Rows 0..rowsPerFloor-1. */
  fieldMid: BandRef;
  /** Field fill with the corner stones baked in: the left end; mirrored for the
   * right. For a row whose overlay layer is already taken. */
  fieldCorner: BandRef;
  /** Quoin overlay strip, 1 col x rowsPerFloor; mirrored for the right edge. */
  quoin: BandRef;
  /**
   * String-course row tiles (band + brick baked in), placed as the floor-
   * divider row: left end + mid; right end = mirrored left (the sheet's own
   * right tile carries a quoin remnant — v5 verify finding).
   */
  stringLeft: BandRef;
  stringMid: BandRef;
  /** Dentil cornice overlay strip — ABSOLUTE sheet rows, composite on field. */
  corniceLeft: BandRef;
  corniceMid: BandRef;
  corniceRight: BandRef;
}
export const WALL_VICTORIAN: WallSystem = {
  id: "victorian-tenement",
  pack: "lpct-victorian",
  families: [
    { id: "brick-red", name: "Red Brick", rowOffset: 44, chimney: "RED" },
    { id: "brick-rose", name: "Rose Brick", rowOffset: 48, chimney: "RED" },
    { id: "brick-maroon", name: "Maroon Brick", rowOffset: 52, chimney: "DARK" },
    { id: "brick-brown", name: "Brown Brick", rowOffset: 61, baked: 6, chimney: "RED" },
    { id: "brick-orange", name: "Orange Brick", rowOffset: 61, baked: 12, chimney: "RED" },
    {
      id: "brick-pale-mortar",
      name: "Red Brick, Pale Mortar",
      rowOffset: 61,
      baked: 15,
      cornice: 60,
      chimney: "RED",
    },
    { id: "brick-tan", name: "Tan Brick", rowOffset: 61, baked: 3, chimney: "RED" },
    {
      id: "brick-cream",
      name: "Cream Brick",
      rowOffset: 61,
      baked: 21,
      cornice: 57,
      chimney: "RED",
    },
    {
      id: "brick-slate",
      name: "Slate Brick",
      rowOffset: 61,
      baked: 18,
      cornice: 57,
      chimney: "DARK",
    },
    { id: "brick-soot", name: "Soot Brick", rowOffset: 61, baked: 9, cornice: 58, chimney: "SOOT" },
  ],
  rowsPerFloor: 3,
  fieldMid: [9, 0],
  fieldCorner: [0, 0],
  quoin: [3, 0],
  stringLeft: [5, 3],
  stringMid: [6, 3],
  corniceLeft: [29, 61],
  corniceMid: [30, 61],
  corniceRight: [31, 61],
};

/** What the walls of brick and mansard buildings can be: the engine's bricks, and then the walls a
 * game brings (JoiningGround.builds). */
export const wallFamilies = (): readonly WallFamily[] => [
  ...WALL_VICTORIAN.families,
  ...Object.entries(gameWalls()).map(([id, own]): WallFamily => ({
    id,
    name: gameLabel(id) ?? id,
    rowOffset: 0,
    chimney: "DARK",
    own,
  })),
];

/**
 * Storefront ground-floor band: pilaster | panel... | mirrored pilaster,
 * one family per band (mixing families across the width was the v1
 * "two marbles" defect). 3 rows tall; the bottom 2px of the base row is
 * transparent by sheet design (buildings sit on terrain).
 */
export interface StorefrontFamily {
  id: string;
  name: string;
  topRow: number;
  /** Dark woodwork round its door and narrow windows. */
  dark?: true;
}
export const STOREFRONT_FAMILIES: readonly StorefrontFamily[] = [
  { id: "storefront-bluegrey", name: "Blue-Grey Paneled", topRow: 0 },
  { id: "storefront-cream", name: "Cream Paneled", topRow: 7 },
  { id: "storefront-mahogany", name: "Mahogany Paneled", topRow: 14, dark: true },
  { id: "storefront-tan", name: "Tan Paneled", topRow: 21, dark: true },
  { id: "storefront-green", name: "Green Paneled", topRow: 28 },
  { id: "storefront-slate", name: "Slate Paneled", topRow: 35 },
];
export const STOREFRONT_PILASTER: BandRef = [0, 0];
export const STOREFRONT_PANEL: BandRef = [1, 0];
export const STOREFRONT_ROWS = 3;

/** Display window over the storefront band: a framed end, panes repeated to
 * fill, and the other end. As tall as the band. */
export const SHOP_WINDOW: Record<"left" | "mid" | "right", BandRef> = {
  left: [16, 3],
  mid: [17, 3],
  right: [18, 3],
};

/**
 * Where a storefront's display windows go: the wall on each side of the door,
 * shared out in windows up to 5 tiles wide. A single tile gets a narrow window
 * of its own (packs/brick-fronts.ts).
 */
export function shopWindows(
  width: number,
  door?: { col: number; w: number },
): { col: number; w: number }[] {
  const end = width - 1;
  const runs = door
    ? [
        [1, door.col],
        [door.col + door.w, end],
      ]
    : [[1, end]];
  return runs.flatMap(([from, to]) => {
    const length = to! - from!;
    if (length < 1) return [];
    const count = Math.max(1, Math.floor(length / 3));
    const edge = (i: number) => from! + Math.round((i * length) / count);
    return Array.from({ length: count }, (_, i) => ({ col: edge(i), w: edge(i + 1) - edge(i) }));
  });
}

/**
 * Long-ridge hip: the roof for fronts wider than the pyramid's five tiles. The
 * front slope climbs one tile in from each side per row until it meets the
 * ridge, which runs along the front, so only the two ends show a side slope:
 * lit on the left, shaded on the right. At width 6 the slope closes to a point.
 */
export const ROOF_LONG_RIDGE: RoofRecipe = {
  id: "long-ridge",
  name: "Long-Ridge Hip",
  pack: "lpct-roofs",
  minWidth: 6,
  chimney: { row: "ridge", peak: true },
  rows: [
    { role: "cap", left: [], rep: [2, 19], inset: 2, right: [] },
    {
      role: "ridge",
      left: [
        [0, 9],
        [1, 9],
        [1, 11],
      ],
      rep: [2, 11],
      right: [
        [3, 11],
        [3, 9],
        [4, 9],
      ],
    },
    {
      role: "course",
      left: [
        [0, 10],
        [1, 11],
      ],
      rep: [2, 11],
      right: [
        [3, 11],
        [4, 10],
      ],
    },
    { role: "eave", left: [[1, 11]], rep: [2, 11], right: [[3, 11]] },
  ],
};

/** Steep hip with a flat top: two tall slopes, a side slope at each end, and
 * room on the front for dormers. */
export const ROOF_STEEP_HIP: RoofRecipe = {
  id: "steep-hip",
  name: "Steep Hip",
  pack: "lpct-roofs",
  minWidth: 5,
  chimney: { row: "plateau", peak: false },
  rows: [
    {
      role: "plateau",
      left: [
        [0, 13],
        [1, 15],
      ],
      rep: [2, 15],
      right: [
        [3, 15],
        [4, 13],
      ],
    },
    {
      role: "course",
      left: [
        [0, 14],
        [1, 17],
      ],
      rep: [2, 17],
      right: [
        [3, 17],
        [4, 14],
      ],
    },
    { role: "course", left: [[0, 15]], rep: [2, 11], right: [[4, 15]] },
    { role: "eave", left: [[0, 16]], rep: [2, 11], right: [[4, 16]] },
  ],
};

/** Side gable: the ridge runs along the front from wall to wall, so only the
 * front slope shows. */
export const ROOF_SIDE_GABLE: RoofRecipe = {
  id: "side-gable",
  name: "Side Gable",
  pack: "lpct-roofs",
  minWidth: 4,
  chimney: { row: "course", peak: true },
  rows: [
    { role: "ridge", left: [[1, 14]], rep: [2, 14], right: [[3, 14]] },
    { role: "course", left: [[1, 5]], rep: [2, 5], right: [[3, 5]] },
    { role: "eave", left: [[0, 19]], rep: [2, 11], right: [[4, 19]] },
    { role: "lip", left: [[1, 20]], rep: [2, 20], right: [[3, 20]] },
  ],
};

/** A flat roof with a raised edge all round: the usual roof of a brick block in a town. */
export const ROOF_FLAT: RoofRecipe = {
  id: "flat",
  name: "Flat, Raised Edge",
  pack: "city-fronts",
  minWidth: 4,
  chimney: null,
  flat: true,
  rows: [0, 1, 2].map((row) => ({
    role: "plateau",
    left: [[0, row]],
    rep: [1, row],
    right: [[2, row]],
  })),
};

/** What lies on a flat roof. */
export const FLAT_ROOF_FAMILIES = [
  { id: "flat-tar", name: "Tar", piece: "DECK_TAR" },
  { id: "flat-gravel", name: "Gravel", piece: "DECK_GRAVEL" },
  { id: "flat-clay", name: "Clay Tiles", piece: "DECK_CLAY" },
] as const;

/** What the roof of a block can have. A flat one: the engine's, and the floors and tops of walls a
 * game brings (JoiningGround.covers). A sloped one (SLOPES in packs/sloped-roofs.ts): shingles. */
export const blockRoofFamilies = (slope?: string): readonly { id: string; name: string }[] =>
  slope
    ? ROOF_FAMILIES
    : [
        ...FLAT_ROOF_FAMILIES,
        ...Object.keys(gameTops()).map((id) => ({ id, name: gameLabel(id) ?? id })),
      ];

/** How high the walls of a block can be, in rows. */
export const BLOCK_WALL_ROWS = { min: 2, max: 12, usual: 3 };
/** How far back a block can reach. All of it shows, as its roof. */
export const BLOCK_DEPTH = { min: 2, max: 16 };
export const blockWallRows = ({ wallRows }: Pick<BuildingRecord, "wallRows">): number =>
  wallRows ?? BLOCK_WALL_ROWS.usual;

/** A roof the game brings: only its front slope shows, as with a side gable. How many rows it has
 * depends on its picture, so `recipeOf` fills them in. */
export const ROOF_OWN: RoofRecipe = {
  id: "own",
  name: "Your own roof",
  pack: "",
  minWidth: 4,
  chimney: null,
  rows: [],
};

/** The roofs a recipe can have. */
export const roofFamiliesOf = (recipeId: string): readonly { id: string; name: string }[] =>
  recipeId === ROOF_FLAT.id
    ? FLAT_ROOF_FAMILIES
    : recipeId === ROOF_OWN.id
      ? Object.keys(gameRoofs()).map((id) => ({ id, name: gameLabel(id) ?? id }))
      : ROOF_FAMILIES;

export const ROOF_RECIPES: readonly RoofRecipe[] = [
  ROOF_PYRAMID_HIP,
  ROOF_LONG_RIDGE,
  ROOF_STEEP_HIP,
  { ...ROOF_STEEP_HIP, id: "steep-hip-dormers", name: "Steep Hip, Dormers", dormers: "BIG" },
  ROOF_SIDE_GABLE,
  { ...ROOF_SIDE_GABLE, id: "side-gable-dormers", name: "Side Gable, Dormers", dormers: "SMALL" },
  ROOF_FLAT_TOP_HIP,
  ROOF_FLAT,
];

/** The shapes people can pick: that for a game's own roofs only where it has some. */
export const roofRecipes = (): readonly RoofRecipe[] =>
  Object.keys(gameRoofs()).length > 0 ? [...ROOF_RECIPES, ROOF_OWN] : ROOF_RECIPES;

/** The recipe of this name, with the rows of this roof where the roof decides them. */
export function recipeOf(id: string | undefined, roofFamily: string): RoofRecipe | undefined {
  if (id !== ROOF_OWN.id) return ROOF_RECIPES.find((recipe) => recipe.id === id);
  const roof = Object.hasOwn(gameRoofs(), roofFamily) ? gameRoofs()[roofFamily] : undefined;
  if (!roof) return undefined;
  const { pack, x, y, w, h } = roof;
  const middle = Array.from({ length: w - 2 }, (_, i) => x + 1 + i);
  return {
    ...ROOF_OWN,
    pack,
    rows: Array.from({ length: h }, (_, row): BandRow => ({
      role: row === h - 1 ? "lip" : "course",
      left: [[x, y + row]],
      rep: [x + 1, y + row],
      turns: middle.map((column): BandRef => [column, y + row]),
      right: [[x + w - 1, y + row]],
    })),
  };
}

/**
 * The material-set catalog for the building-materials manager:
 * every toggleable family id, namespaced by kind. The DB stores per-world
 * toggles keyed by these ids and validates against this list at write time —
 * the catalog itself lives here in code, mirroring the manifest-reconcile
 * precedent (no seed-SQL drift). Flat roofs are left out: only maps drawn on
 * the Maps page have them, and those don't ask these toggles.
 */
export function buildingMaterialFamilyIds(): string[] {
  return [
    ...ROOF_FAMILIES.map((f) => `roof:${f.id}`),
    ...MANSARD_FAMILIES.map((f) => `roof:${f.id}`),
    ...WALL_VICTORIAN.families.map((f) => `wall:${f.id}`),
    ...STOREFRONT_FAMILIES.map((f) => `storefront:${f.id}`),
    ...TIMBER_ROOF_FAMILIES.map((f) => `roof:${f.id}`),
    ...TIMBER_WALL_FAMILIES.map((f) => `wall:${f.id}`),
  ];
}

/* ────────────────────────────────────────────────────────────────────────
 * LPC-Revised mansard — derived pixel-exact from the
 * upstream Test Landscape house (scratch evidence lpcr-mansard-recipe.json:
 * 16,674/16,676 roof px reproduced). Structure differs from band recipes in
 * two ways that give it its own tables: cells carry PER-CELL pack keys
 * (gable planes / flat deck / trim overlays / composed fascia cells), and
 * the bottom two rows are FLANK columns that OVERLAP the top wall rows —
 * the roof embraces the facade, which is what reads as "mansard".
 * ──────────────────────────────────────────────────────────────────────── */

/** Per-cell ref into one of the mansard's packs (family origin added at stamp time). */
export interface MansardCell {
  p: "gable" | "flat" | "trim" | "composed";
  c: number;
  r: number;
}
export interface MansardRow {
  left: readonly (MansardCell | null)[];
  /** Repeated to fill the width; null = fixed-width row segment. */
  rep: MansardCell | null;
  right: readonly (MansardCell | null)[];
  /** Renders AT wall rows (flank columns), not above them. */
  overlapsWall?: boolean;
}
export interface MansardFamily {
  id: string;
  name: string;
  /** Family block origin per pack key (absolute sheet tiles). */
  origins: { gable: BandRef; flat: BandRef; trim: BandRef; composed: BandRef };
}

export const MANSARD_PACKS = {
  gable: "lpcr-roofing-gable",
  flat: "lpcr-roofing-flat",
  trim: "lpcr-roofing-trim",
  composed: "lpcr-mansard-composed",
} as const;

const G = (c: number, r: number): MansardCell => ({ p: "gable", c, r });
const F = (c: number, r: number): MansardCell => ({ p: "flat", c, r });
const TR = (c: number, r: number): MansardCell => ({ p: "trim", c, r });
const CMP = (c: number): MansardCell => ({ p: "composed", c, r: 0 });

/** Scaffold rows (above-props). Width w >= 7; deck/fascia rep fills the middle. */
export const MANSARD_SCAFFOLD: readonly MansardRow[] = [
  { left: [null, null, G(1, 1), F(1, 0)], rep: F(2, 0), right: [F(3, 0), G(3, 1), null, null] },
  // deck bottom row: composed deck+fascia-top cells (the dy=-8 straddle, baked)
  { left: [null, G(1, 1), G(1, 2), CMP(0)], rep: CMP(1), right: [CMP(2), G(3, 2), G(3, 1), null] },
  // fascia body row: slope corners + repeated composed fascia cell
  { left: [G(0, 2), G(1, 2), G(1, 3)], rep: CMP(3), right: [G(3, 3), G(3, 2), G(4, 2)] },
  // flank rows: roof columns only, overlapping the top two wall rows
  {
    left: [G(0, 3), G(1, 3), TR(1, 2)],
    rep: null,
    right: [TR(3, 2), G(3, 3), G(4, 3)],
    overlapsWall: true,
  },
  {
    left: [G(0, 4), TR(1, 2)],
    rep: null,
    right: [TR(3, 2), G(4, 4)],
    overlapsWall: true,
  },
];
/** Trim overlays (above-props-detail), same expansion as the scaffold rows. */
export const MANSARD_DETAIL: readonly MansardRow[] = [
  { left: [null, null, null, null], rep: null, right: [null, null, null, null] },
  { left: [null, null, null, null], rep: null, right: [null, null, null, null] },
  { left: [null, null, TR(1, 1)], rep: null, right: [TR(3, 1), null, null] },
  { left: [null, TR(1, 1), null], rep: null, right: [null, TR(3, 1), null], overlapsWall: true },
  { left: [TR(0, 2), null], rep: null, right: [null, TR(4, 2)], overlapsWall: true },
];

/**
 * Six matched families. Gable/flat block indices align; the trim colorway per
 * family was palette-matched then visually verified (family 2 = the upstream
 * ground-truth pairing). Composed rows come from tools/compose-lpcr-mansard.py,
 * which encodes the SAME trim mapping — regenerate both together.
 */
export const MANSARD_FAMILIES: readonly MansardFamily[] = [
  {
    id: "shingle-silver",
    name: "Silver Shingle",
    origins: { gable: [0, 0], flat: [0, 0], trim: [0, 3], composed: [0, 0] },
  },
  {
    id: "shingle-tan",
    name: "Tan Shingle",
    origins: { gable: [12, 0], flat: [12, 0], trim: [36, 3], composed: [0, 1] },
  },
  {
    id: "shingle-bluegrey",
    name: "Blue-Grey Shingle",
    origins: { gable: [0, 5], flat: [0, 4], trim: [12, 0], composed: [0, 2] },
  },
  {
    id: "shingle-rust",
    name: "Rust Shingle",
    origins: { gable: [12, 5], flat: [12, 4], trim: [36, 3], composed: [0, 3] },
  },
  {
    id: "shingle-charcoal",
    name: "Charcoal Shingle",
    origins: { gable: [0, 10], flat: [0, 8], trim: [12, 6], composed: [0, 4] },
  },
  {
    id: "shingle-ember",
    name: "Ember Shingle",
    origins: { gable: [12, 10], flat: [12, 8], trim: [24, 6], composed: [0, 5] },
  },
];

/* ────────────────────────────────────────────────────────────────────────
 * Building RECORDS — the compiler-input contract the
 * constructor writes and the compiler stamps. A record is a footprint the
 * staff/player drew plus the material dials; the map compiler reads a room's
 * records at build time and calls the matching stamp, so player-placed
 * buildings are deterministic compiler INPUT (deploy-safe: a redeploy
 * re-stamps them) rather than editable entities (no grief-delete surface).
 * ──────────────────────────────────────────────────────────────────────── */

/** A validated, storable building placement. All ids are catalog-namespaced. */
export interface BuildingRecord {
  kind: "banded" | "mansard" | "timber" | "block";
  /** Footprint anchor: NW tile of the ground plan. */
  x: number;
  y: number;
  /** Footprint width (facade width) and depth (ground plan rows), in tiles. */
  width: number;
  depth: number;
  /** Roof recipe id: ROOF_RECIPES for banded, TIMBER_RECIPES for timber, SLOPES for a block whose
   * roof isn't flat (mansard has a single recipe). */
  roofRecipe?: string;
  /** Roof family id ("slate-mauve" for banded, "shingle-*" for mansard). */
  roofFamily: string;
  /** Wall floors bottom-first; each names a wall family id. Timber buildings
   * have exactly one, from TIMBER_WALL_FAMILIES. On a block, all but the topmost say how many
   * `rows` high they are (packs/block-floors.ts). */
  floors: { family: string; rows?: number }[];
  /** A ledge of stone where one wall of a block ends and the next begins. */
  ledges?: true;
  /** How high the walls of a block are, in rows. The other kinds count floors. */
  wallRows?: number;
  /** The corners of a block, when they aren't square. One where another part goes on stays square. */
  corners?: BlockCorners;
  /** What has come down of a block, holes in its roof, and cracks. */
  damage?: Damage;
  /** People can walk on the roof of this block. `ladder` is the column of its front that a ladder
   * goes up at. Without one, a door has to lead there (packs/roof-walks.ts). */
  terrace?: { ladder?: number };
  /** Optional ground-floor storefront family id. */
  storefront?: string;
  /**
   * Optional facade door: a wall-mount prefab NAME (the stamp resolves it
   * against the prop-prefab catalog) at a 0-based facade column. The grammar
   * validates shape only; catalog membership and width fit are enforced where
   * the prefab dimensions are known (the manager on write, the stamp on
   * build). `sign` names the board that hangs over it, on brick only.
   */
  door?: { prefab: string; col: number; sign?: string };
  /**
   * Optional window STYLE: a wall-mount prefab NAME the stamp resolves and
   * auto-places on every wall floor via buildingWindowLayout — the record
   * carries no per-window positions, so placement stays deterministic from
   * the footprint alone. Catalog membership is enforced where dimensions are
   * known (the manager on write, the stamp on build).
   */
  windows?: { prefab: string };
  /** The shopfront's windows have the lights on inside. Without it they stay dark. */
  shopLit?: boolean;
  /**
   * Iron balconies, on brick and flat blocks. `floor` 1 is the first over the street, and `col` and `w` say
   * which part of the front it runs along. `posts` makes it a gallery two tiles deep, on posts
   * that stand on the ground. `railing` names a picture the game brings (GamePieces.railings).
   */
  balconies?: { floor: number; col: number; w: number; posts?: boolean; railing?: string }[];
  /** An iron fire escape down the front from its column `col`, FIRE_ESCAPE_WIDTH wide, on brick
   * and flat blocks. */
  fireEscape?: { col: number };
  /** The paving it stands on, by name, which shows round its foot. Only a map's plan lays it (plan/pads.ts). */
  pad?: string;
  /** What else it is made of: wings, annexes, a raised middle (packs/building-assembly.ts). */
  parts?: BuildingAddition[];
}

/** One more part of a building, set out from the left end of its first part's front. */
export interface BuildingAddition extends Omit<BuildingRecord, "x" | "y" | "pad" | "parts"> {
  /** How many tiles its left end is east of that. */
  dx: number;
  /** How many tiles its own front is south of that front. */
  dy: number;
}

/** How many parts a building can have beside its first, and how far they can be from it. */
export const MOST_PARTS = 12;
export const PART_REACH = 40;

/** Min footprint by kind — the stamp width floors (pyramid 4, mansard 7).
 * The mansard scaffold is authored in the ROOF frame (wall width + 2: the
 * roof overhangs one column per side), so its 4+4 fixed rows need w+2 >= 8,
 * i.e. wall width 7 — the upstream ground-truth house's exact width. The
 * brief floor of 8 came from expanding the tables to the WALL frame, which
 * also cropped the overhang (the pinched-tent regression). */
export function minBuildingWidth(kind: BuildingRecord["kind"], roofRecipe?: string): number {
  if (kind === "mansard") return 7;
  if (kind === "block") return 3;
  if (kind === "timber") return timberRecipe(roofRecipe)?.minWidth ?? 4;
  const recipe = [...ROOF_RECIPES, ROOF_OWN].find((r) => r.id === roofRecipe);
  return recipe?.minWidth ?? 4;
}

/** Storeys that have the street below them: those a balcony can be on. */
export const upperFloors = (record: BuildingRecord): number =>
  record.kind === "block"
    ? blockStoreys(record).length - 1
    : record.floors.length - (record.storefront ? 0 : 1);
/** The columns of a front that iron can hang on: not a corner that turns aside. */
export function ironColumns({ width, corners }: BuildingRecord): { from: number; to: number } {
  const aside = corners ? cornerColumns(corners) : 0;
  return { from: aside, to: width - aside };
}
export const FIRE_ESCAPE_WIDTH = 3;

/** Why a brick record's balconies or fire escape cannot be built, or null. The names of railings
 * are left to whoever knows the game's. */
function validateIronwork(record: BuildingRecord): string | null {
  const { balconies = [], fireEscape } = record;
  if (!Array.isArray(balconies)) return "balconies must be a list";
  if (!balconies.length && !fireEscape) return null;
  if (record.kind === "timber") return "balconies and fire escapes go on brick and flat blocks";
  const floors = upperFloors(record);
  if (floors < 1) return "a balcony or a fire escape needs a floor above the street";
  const { from, to } = ironColumns(record);
  for (const [i, { floor, col, w, posts, railing }] of balconies.entries()) {
    if (![floor, col, w].every(Number.isInteger)) return "a balcony is in whole tiles";
    if (floor < 1 || floor > floors) return `there is no upper floor ${floor} for a balcony`;
    if (w < 2) return "a balcony is at least 2 tiles wide";
    if (col < from || col + w > to) return "a balcony is wider than its front";
    if (posts !== undefined && typeof posts !== "boolean") return "posts is yes or no";
    if (railing !== undefined && !/^[A-Z][A-Z0-9_]{0,63}$/u.test(String(railing))) {
      return "a balcony's railing must name a prefab";
    }
    const meets = balconies.some(
      (other, j) =>
        j < i && other.floor === floor && other.col < col + w && col < other.col + other.w,
    );
    if (meets) return "two balconies of one floor lie over each other";
  }
  if (!fireEscape) return null;
  const { col } = fireEscape;
  if (!Number.isInteger(col) || col < from || col + FIRE_ESCAPE_WIDTH > to) {
    return `a fire escape needs ${FIRE_ESCAPE_WIDTH} tiles of its front`;
  }
  if (balconies.some((one) => one.col < col + FIRE_ESCAPE_WIDTH && col < one.col + one.w)) {
    return "a balcony is in the way of the fire escape";
  }
  return null;
}

/** The timber half of validateBuildingRecord. */
function validateTimber(record: BuildingRecord): string | null {
  const recipe = timberRecipe(record.roofRecipe);
  if (!recipe) return `unknown timber recipe "${record.roofRecipe}"`;
  if (recipe.pitch && !recipe.hallRows && record.width % 2 !== 0) {
    return `recipe "${recipe.id}" needs an even width`;
  }
  if (!TIMBER_ROOF_FAMILIES.some((f) => f.id === record.roofFamily)) {
    return `unknown timber roof family "${record.roofFamily}"`;
  }
  if (record.floors.length > 1) return "timber buildings have one floor";
  if (record.storefront) return "timber buildings have no storefront";
  if (record.door?.sign) return "signs hang on brick buildings only";
  for (const piece of [record.door?.prefab, record.windows?.prefab]) {
    if (piece && piece in FRONT_PREFABS) return `"${piece}" is made for brick buildings`;
  }
  if (recipe.wallRows === 0 && (record.door || record.windows)) {
    return `recipe "${recipe.id}" has no walls to hang a door or window on`;
  }
  if (
    recipe.hallRows &&
    recipe.pitch &&
    record.door &&
    record.door.col >= timberWing(record.width).col
  ) {
    return "the door of a hall with a wing goes on the hall, west of the wing";
  }
  return null;
}

/** The flat block's half of validateBuildingRecord. */
function validateBlock(record: BuildingRecord): string | null {
  const { depth, floors, roofFamily } = record;
  const { min, max } = BLOCK_WALL_ROWS;
  const rows = blockWallRows(record);
  if (!Number.isInteger(rows) || rows < min || rows > max) {
    return `the walls of a block are ${min} to ${max} rows high`;
  }
  if (depth < BLOCK_DEPTH.min || depth > BLOCK_DEPTH.max) {
    return `a block is ${BLOCK_DEPTH.min} to ${BLOCK_DEPTH.max} tiles deep`;
  }
  if (record.roofRecipe !== undefined && !isSlope(record.roofRecipe)) {
    return `unknown roof shape "${record.roofRecipe}" for a block`;
  }
  if (!blockRoofFamilies(record.roofRecipe).some((f) => f.id === roofFamily)) {
    return `unknown ${record.roofRecipe ? "sloped" : "flat"} roof "${roofFamily}"`;
  }
  if (record.roofRecipe && record.terrace) return "people walk on flat roofs only";
  if (record.roofRecipe && record.corners) return "a block with a sloped roof has square corners";
  if (record.corners) {
    const { shape, size } = record.corners;
    const most = Object.hasOwn(MOST_CORNER, shape) ? MOST_CORNER[shape] : 0;
    if (!Number.isInteger(size) || size < 1 || size > most) {
      return `the corners of a block are cut off over 1 to ${MOST_CORNER.cut} tiles, or round over 1 to ${MOST_CORNER.round}`;
    }
    if (2 * size > Math.min(record.width, depth)) {
      return "the corners of a block take at most half of each side";
    }
  }
  const ladder = record.terrace?.ladder;
  if (ladder !== undefined) {
    const aside = record.corners ? cornerColumns(record.corners) : 0;
    if (!Number.isInteger(ladder) || ladder < aside || ladder >= record.width - aside) {
      return "a ladder goes up the straight part of the front";
    }
  }
  const fault = floorsFault(record, rows);
  if (fault) return fault;
  const damaged = damageFault(record, rows);
  if (damaged) return damaged;
  if (record.storefront) return "a block has no storefront";
  if (record.door?.sign) return "signs hang on brick buildings only";
  return null;
}

/** Each part by itself. How they stand together: assemblyFault in packs/building-footprint.ts. */
function validateAdditions(
  { parts }: BuildingRecord,
  enabledFamilies?: ReadonlySet<string>,
): string | null {
  if (parts === undefined) return null;
  if (!Array.isArray(parts)) return "parts must be a list";
  if (parts.length > MOST_PARTS) return `a building has at most ${MOST_PARTS + 1} parts`;
  for (const { dx, dy, ...part } of parts) {
    if (![dx, dy].every((at) => Number.isInteger(at) && Math.abs(at) <= PART_REACH)) {
      return `a part is within ${PART_REACH} tiles of the first, in whole tiles`;
    }
    if ("parts" in part || "pad" in part) return "a part has no parts and no base of its own";
    const reason = validateBuildingRecord({ ...part, x: 0, y: 0 }, enabledFamilies);
    if (reason) return reason;
  }
  return null;
}

/**
 * Validate a record against the code catalog + geometry. Returns null if
 * valid, else a human-readable reason (the API surfaces it as a form error).
 * `enabledFamilies`, when given, additionally rejects families a world has
 * toggled off (the Track-2 per-world gate) — namespaced ids ("roof:slate-mauve").
 */
export function validateBuildingRecord(
  record: BuildingRecord,
  enabledFamilies?: ReadonlySet<string>,
): string | null {
  if (!["banded", "mansard", "timber", "block"].includes(record.kind)) {
    return `unknown kind "${String((record as { kind: unknown }).kind)}"`;
  }
  if (!Number.isInteger(record.width) || !Number.isInteger(record.depth)) {
    return "width and depth must be whole tiles";
  }
  const minW = minBuildingWidth(record.kind, record.roofRecipe);
  if (record.width < minW) return `${record.kind} needs width ≥ ${minW} (got ${record.width})`;
  if (record.depth < 1) return "depth must be ≥ 1";
  if (record.corners && record.kind !== "block") {
    return "only a flat block has corners that are cut off or round";
  }
  if (record.damage && record.kind !== "block") return "only a flat block can be damaged";
  if (record.terrace && record.kind !== "block") return "people walk on flat blocks only";
  if (record.kind !== "block" && (record.ledges || record.floors.some(({ rows }) => rows))) {
    return "only a flat block has walls that change at any height";
  }
  if (record.wallRows !== undefined && record.kind !== "block") {
    return "only a block has walls of any height";
  }
  if (record.kind === "timber") {
    const reason = validateTimber(record);
    if (reason) return reason;
  } else if (record.kind === "block") {
    const reason = validateBlock(record);
    if (reason) return reason;
  } else if (record.kind === "banded") {
    const recipe = recipeOf(record.roofRecipe, record.roofFamily);
    if (!recipe) {
      return record.roofRecipe === ROOF_OWN.id
        ? `unknown roof family "${record.roofFamily}"`
        : `unknown roof recipe "${record.roofRecipe}"`;
    }
    if (recipe.maxWidth != null && record.width > recipe.maxWidth) {
      return `recipe "${recipe.id}" supports width ${recipe.minWidth}-${recipe.maxWidth}`;
    }
    if (recipe.experimental) return `recipe "${recipe.id}" is not placeable`;
    if (!roofFamiliesOf(recipe.id).some((f) => f.id === record.roofFamily)) {
      return `unknown roof family "${record.roofFamily}"`;
    }
  } else if (!MANSARD_FAMILIES.some((f) => f.id === record.roofFamily)) {
    return `unknown mansard family "${record.roofFamily}"`;
  }
  if (!record.floors.length) return "at least one floor is required";
  const walls = record.kind === "timber" ? TIMBER_WALL_FAMILIES : wallFamilies();
  for (const floor of record.floors) {
    if (!walls.some((f) => f.id === floor.family)) {
      return `unknown wall family "${floor.family}"`;
    }
  }
  const iron = validateIronwork(record);
  if (iron) return iron;
  const parted = validateAdditions(record, enabledFamilies);
  if (parted) return parted;
  if (record.shopLit !== undefined && typeof record.shopLit !== "boolean") {
    return "shopLit is yes or no";
  }
  if (record.storefront && !STOREFRONT_FAMILIES.some((s) => s.id === record.storefront)) {
    return `unknown storefront family "${record.storefront}"`;
  }
  if (enabledFamilies) {
    const roofNs = `roof:${record.roofFamily}`;
    if (!enabledFamilies.has(roofNs))
      return `roof family "${record.roofFamily}" is disabled in this world`;
    for (const floor of record.floors) {
      if (!enabledFamilies.has(`wall:${floor.family}`)) {
        return `wall family "${floor.family}" is disabled in this world`;
      }
    }
    if (record.storefront && !enabledFamilies.has(`storefront:${record.storefront}`)) {
      return `storefront "${record.storefront}" is disabled in this world`;
    }
  }
  if (record.door !== undefined) {
    if (
      typeof record.door !== "object" ||
      record.door === null ||
      typeof record.door.prefab !== "string" ||
      !/^[A-Z][A-Z0-9_]{0,63}$/u.test(record.door.prefab) ||
      !Number.isInteger(record.door.col) ||
      record.door.col < 0 ||
      record.door.col >= record.width
    ) {
      return "door must name a prefab at a facade column inside the footprint width";
    }
    const { sign } = record.door;
    if (sign !== undefined && (typeof sign !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/u.test(sign))) {
      return "a door's sign must name a prefab";
    }
  }
  if (record.windows !== undefined) {
    if (
      typeof record.windows !== "object" ||
      record.windows === null ||
      typeof record.windows.prefab !== "string" ||
      !/^[A-Z][A-Z0-9_]{0,63}$/u.test(record.windows.prefab)
    ) {
      return "windows must name a window prefab style";
    }
  }
  return null;
}

/** Window columns on a brick front, even about its middle and the same on every
 * floor: one evenly spaced run where it centres, else mirrored pairs from the
 * ends in, as on a timber front. */
function windowColumns(width: number, windowWidth: number): number[] {
  const step = windowWidth + 1;
  const count = Math.floor((width - 1) / step);
  if (count < 1) return [];
  const spare = width - 1 - count * step;
  const run = Array.from({ length: count }, (_, i) => 1 + Math.floor(spare / 2) + i * step);
  if (spare % 2 === 0) return run;
  const pairs = timberWindowColumns(width, windowWidth);
  if (pairs.length) return pairs;
  // No room for a gap in the middle: a double window, if one fits.
  const double = width / 2 - windowWidth;
  return Number.isInteger(double) && double >= 1 ? [double, width / 2] : run;
}

/** The ground floor's share of those columns once a door is hung. Windows keep
 * a clear tile from the door, in pairs beside a door in the middle so the front
 * stays even. A side too narrow for the clear tile keeps the windows that only
 * touch the door, so neither side goes blank for want of one tile. */
function windowColumnsByDoor(
  width: number,
  windowWidth: number,
  door: { col: number; w: number },
): number[] {
  const doorEnd = door.col + door.w;
  const all = windowColumns(width, windowWidth);
  const clear = (col: number) => col + windowWidth < door.col || col > doorEnd;
  // An even front has no middle column, so a door there is half a tile off.
  if (Math.abs(door.col + doorEnd - width) <= 1) {
    const pairs = all.filter((col) => clear(col) && clear(width - windowWidth - col));
    if (pairs.length) return pairs;
  }
  const sides = [
    all.filter((col) => col + windowWidth <= door.col),
    all.filter((col) => col >= doorEnd),
  ];
  return sides.flatMap((side) => (side.some(clear) ? side.filter(clear) : side));
}

/**
 * Deterministic facade window placement for a building record: the single
 * source the stamp (applyBuildingRecord) uses and the studio ghost mirrors, so
 * the preview IS the build.
 *
 * The rule: windows mount on every WALL floor band (never the storefront,
 * which gets its own display windows from shopWindows), on interior columns
 * only (edge columns are quoins/pilasters), evenly about the middle of the
 * front. Within a 3-row band a window shorter than 3 tiles sits one row up
 * (above the sill row); a 3-tile window fills the band. On a wall ground floor
 * they keep a tile clear of the door where the front has room. Band bases rise
 * by rowsPerFloor + 1 per floor (the string course), which also matches the
 * mansard wall stack; the resulting rowsUp always satisfies the stamps' facade
 * bounds check.
 */
export function buildingWindowLayout(args: {
  width: number;
  wallFloors: number;
  storefront: boolean;
  window: { w: number; h: number };
  door?: { col: number; w: number };
}): { col: number; rowsUp: number }[] {
  const { width, wallFloors, storefront, window: win, door } = args;
  const lift = win.h >= WALL_VICTORIAN.rowsPerFloor ? 0 : 1;
  return Array.from({ length: Math.max(0, wallFloors) }, (_, floor) => {
    const bandBase = (storefront ? STOREFRONT_ROWS : 0) + floor * (WALL_VICTORIAN.rowsPerFloor + 1);
    const cols =
      floor === 0 && !storefront && door
        ? windowColumnsByDoor(width, win.w, door)
        : windowColumns(width, win.w);
    return cols.map((col) => ({ col, rowsUp: bandBase + lift }));
  }).flat();
}

/** Window columns of a block beside its door: each side by itself, evenly, since the door of a
 * bunker is often two tiles wide and seldom in the middle. */
function blockColumnsByDoor(
  width: number,
  windowWidth: number,
  door: { col: number; w: number },
): number[] {
  /** Counted from the end of the front, to the door. */
  const side = (room: number): number[] => {
    if (room < windowWidth) return [];
    const count = Math.max(1, Math.floor((room - 1) / (windowWidth + 1)));
    const gap = (room - count * windowWidth) / (count + 1);
    const least = Math.min(1, room - windowWidth);
    return Array.from({ length: count }, (_, i) =>
      Math.max(least, Math.floor(gap + i * (windowWidth + gap))),
    );
  };
  const right = side(width - door.col - door.w).map((col) => width - windowWidth - col);
  return [...side(door.col), ...right.reverse()];
}

/** The storeys between these rows, each with room for one row of windows of this height. */
function windowBands({ from, to }: { from: number; to: number }, high: number) {
  const bands = Math.max(1, Math.floor((to - from) / Math.max(4, high + 1)));
  const foot = (band: number) => from + Math.round((band * (to - from)) / bands);
  return Array.from({ length: bands }, (_, band) => ({ from: foot(band), to: foot(band + 1) }));
}

/** How many rows over the ground each storey of a flat block begins, the lowest first. A new kind
 * of wall begins a storey, and a high one has more than one. */
export const blockStoreys = (record: BuildingRecord): number[] =>
  blockFloors(record, blockWallRows(record))
    .flatMap((floor) => windowBands(floor, WINDOW_ROWS))
    .map(({ from }) => from);
/** The height of most windows. */
const WINDOW_ROWS = 2;

/**
 * Where the windows of a flat block go: one row of them in the middle of a low wall, as the slits
 * of a bunker are, and one more for each four rows it is higher. Where the wall changes on the way
 * up, each of its `floors` has its own rows of them.
 */
export function blockWindowLayout(args: {
  width: number;
  wallRows: number;
  window: { w: number; h: number };
  door?: { col: number; w: number; h: number };
  floors?: readonly { from: number; to: number }[];
}): { col: number; rowsUp: number }[] {
  const { width, wallRows, window: win, door, floors = [{ from: 0, to: wallRows }] } = args;
  const feet = floors.flatMap((floor) => windowBands(floor, win.h));
  return feet
    .map(({ from, to }) => {
      const rows = to - from;
      if (rows < win.h) return [];
      const cols =
        door && from < door.h
          ? blockColumnsByDoor(width, win.w, door)
          : windowColumns(width, win.w);
      const rowsUp = from + Math.max(0, Math.ceil((rows - win.h) / 2));
      return cols.map((col) => ({ col, rowsUp }));
    })
    .flat();
}
