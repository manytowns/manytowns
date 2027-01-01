import type { Stretch } from "../stretch.ts";
import type { TmjTileLayer } from "../tmj.ts";

/**
 * Builder KIT TYPES: the placeable/kit interfaces
 * + the feature-role mask table, split out of builder.ts so builder.ts's
 * `export type *` re-exports them at the same import path. ROLE_BY_MASK is a
 * value export (the connectivity resolver needs it) but is not re-exported.
 */

export interface TileLayerHandle {
  readonly layer: TmjTileLayer;
  set(x: number, y: number, gid: number): void;
  fillRect(
    x: number,
    y: number,
    width: number,
    height: number,
    gid: number,
  ): void;
  outlineRect(
    x: number,
    y: number,
    width: number,
    height: number,
    gid: number,
  ): void;
}

/** Integer map cell used by topology-aware road and paving painters. */
export interface GridCell {
  x: number;
  y: number;
}

/** One WANG-backed material used by a road kit. */
export interface RoadMaterial {
  pack: string;
  wangSet: string;
  /** 1-based color index inside the WANG set. */
  color: number;
}

/**
 * A complete road visual language: opaque surface fill, optional curb/sidewalk
 * corner terrain, and optional centerline edge terrain. Collision is never
 * part of the kit; roads and paving are walkable by default.
 */
export interface RoadKit {
  surface: RoadMaterial;
  sidewalk?: RoadMaterial;
  markings?: RoadMaterial;
}

export interface RoadNetworkOptions {
  /** Surface width in tiles. Defaults to 5; marked roads require an odd width. */
  width?: number;
  /** Sidewalk band outside the surface, in tiles. Defaults to 1 when available. */
  sidewalkWidth?: number;
  /** Paint the kit's centerline markings. Defaults to true when available. */
  markings?: boolean;
  /** Dashed by default; use solid for the complete topology grammar. */
  markingStyle?: "solid" | "dashed";
}

/**
 * A complete placeable object. Extents come from the
 * pack's object catalog (PSD-extracted or probe-verified) — never hand-sliced.
 * Anchor = bottom-left of the sprite; footprintRows (bottom rows) collide and
 * render below the avatar; the remaining rows render on the `above` group so
 * players walk behind tall objects.
 */
export interface Prefab {
  pack: string;
  /** Complete sprite extent on the sheet, in tiles. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Bottom rows that physically occupy ground (collide). */
  footprintRows: number;
  /** Rows rendered above the avatar. Default: h - footprintRows. */
  overheadRows?: number;
  /** Collision inset in columns (e.g. a wide canopy over a narrow trunk). */
  footprint?: { x: number; w: number };
  /** The footprint rows top to bottom, "#" where the thing stands and "." where its box is clear:
   * for one that lies at a slant. All of the footprint without it. */
  solid?: readonly string[];
  /** Supporting surface in whole world pixels above the image's bottom edge. Collision is separate. */
  surfaceHeight?: number;
  /** Which ways it can be dragged out to a size (stretch.ts). */
  stretch?: Stretch;
  /** For one at a size of its own: the column and the row of the drawing that each of its own shows.
   * Its other numbers are for that size. */
  drawnFrom?: { columns: readonly number[]; rows: readonly number[] };
  /** Overlays must sit on a host (drape/wall-mount) — linted at stamp time. */
  class?:
    "prop" | "structure" | "canopy" | "vehicle" | "drape" | "wall-mount" | "ground-decal" | "flora";
}

/**
 * A wang-plane building kit (the LPC Revised model): wall and
 * roof are corner WANGSETS in one pack — boundary anatomy (eave shadow, side
 * trim) is baked into the annotations, so the kit needs
 * no strips or overlays of its own. Colors pick the material family per
 * stamp; see stampWangBuilding.
 */
export interface WangBuildingKit {
  pack: string;
  /** Corner wangset painting the facade plane (e.g. "Brick Walls"). */
  wallWang: string;
  /** Corner wangset painting the roof plane (e.g. "Flat Roofs (corners)"). */
  roofWang: string;
  /** Roof set's pack when it differs (cross-pack kits: LPC Revised brick
   * walls under [LPC] Roofs gable/damaged families). Defaults to `pack`. */
  roofPack?: string;
}

/**
 * A prop-cluster composition recipe: the
 * authoring unit for props. Recipes live in src/composition/vignettes.ts and stamp via
 * stampVignette, which verifies the declared anchor kind — see its doc.
 */
export interface Vignette {
  anchor:
    "structure" | "door" | "feature-end" | "patch" | "decal" | "self-decal";
  items: { prefab: Prefab; dx: number; dy: number }[];
}

/** Connectivity roles for linear features, resolved from 4-neighbor masks. */
export type FeatureRole =
  | "isolated"
  | "h"
  | "v"
  | "end-w"
  | "end-e"
  | "end-n"
  | "end-s"
  | "corner-nw"
  | "corner-ne"
  | "corner-sw"
  | "corner-se"
  | "t-n"
  | "t-e"
  | "t-s"
  | "t-w"
  | "cross";

/**
 * A connectivity-resolved feature kit (fences, walls, pipes, power lines):
 * each cell of a painted polyline renders as a COLUMN of tiles (base-row
 * anchored, like prefabs) whose sheet position is chosen by the cell's
 * connections. rowOffsets lets a kit skip source rows — well-made kits ship
 * reusable row languages (rail / tileable fill / base), so a 5-row sheet
 * column can render as a 3-tall fence (probe-verified: fence-height-test).
 */
export interface FeatureKit {
  pack: string;
  /** Tiles per rendered cell column. */
  height: number;
  /** Source-row offsets from a role's top tile, one per rendered row. */
  rowOffsets: number[];
  /** Rendered rows (from the top) that go to the `above` group. Default: all but the base row,
   * so whoever stands behind a tall wall is behind it. */
  overheadRows?: number;
  /** Sheet position of each role's TOP tile; lists are hash-picked variants. */
  roles: Partial<Record<FeatureRole, { col: number; row: number }[]>>;
  /** Substitute roles for combos the kit doesn't ship (e.g. v -> isolated). */
  fallbacks?: Partial<Record<FeatureRole, FeatureRole>>;
}

/**
 * An east-west bridge kit: ROW-band roles tiled across the span (vs a
 * FeatureKit's per-cell columns). Each role names a sheet row whose `variants`
 * consecutive columns (starting at `col`) tile seamlessly E-W and are cycled
 * across the width. The cross-section, north to south:
 *
 *   railN      transparent parapet, art in the tile's BOTTOM band — composited
 *              over the water row behind the deck (structures, collides)
 *   deckN      curb + asphalt: the deck's north edge row (paths, walkable)
 *   deck       plain asphalt interior, repeated for taller decks (paths, walkable)
 *   underside  the bridge's south structural face, art in the tile's TOP band —
 *              water shows beneath it (structures, collides)
 */
export interface BridgeKitEW {
  pack: string;
  /** Sheet column of each role row's leftmost variant tile. */
  col: number;
  /** Consecutive seam-tiling column variants, cycled across the span. */
  variants: number;
  /** Sheet row per role band. */
  rows: { railN: number; deckN: number; deck: number; underside: number };
}

/**
 * A mesa/ledge kit (town.tmx elevation grammar): a raised
 * plateau drawn as a scalloped N rim + cracked top fill + a S-facing cliff
 * wall (lip row, repeating strata, ragged base). The top interior is WALKABLE;
 * the N/E/W top perimeter and complete face collide. Composite art is painted
 * on `paths` over the intact base fill so alpha edges never expose the void.
 * Tuned gallery-first.
 */
export interface MesaKit {
  pack: string;
  /** Scalloped N rim: sheet row + corner cols + fill variant cols. */
  rim: { row: number; w: number; e: number; fill: readonly number[] };
  /** Plateau top: variant rows x cols grid + side edge cols. */
  top: {
    rows: readonly number[];
    cols: readonly number[];
    w: number;
    e: number;
  };
  /** S face: lip row, strata rows (cycled downward), ragged base row.
   * `single` is a self-contained 1-row face (own lip + ragged bottom) used
   * when faceRows is 1. */
  face: {
    lip: number;
    strata: readonly number[];
    base: number;
    single?: number;
  };
  /** Terrain ramp (owner markup): the plateau fill SPILLS
   * over the lip and descends as a walkable earthen tongue — channelTop at
   * the lip row, shaded channelFill below (the shading sells the incline).
   * The face ends with its edgeBefore column against the cut and restarts
   * with the tapered restartA/restartB pair after it. Same pack as the mesa. */
  ramp?: {
    channelTop: { col: number; row: number };
    channelFill: readonly { col: number; row: number }[];
    edgeBefore: number;
    restartA: number;
    restartB: number;
  };
}

export const ROLE_BY_MASK: FeatureRole[] = [
  // bit 1=N, 2=E, 4=S, 8=W
  "isolated", // 0
  "end-s", // N
  "end-w", // E
  "corner-sw", // N+E
  "end-n", // S
  "v", // N+S
  "corner-nw", // E+S
  "t-e", // N+E+S
  "end-e", // W
  "corner-se", // N+W
  "h", // E+W
  "t-n", // N+E+W
  "corner-ne", // S+W
  "t-w", // N+S+W
  "t-s", // E+S+W
  "cross", // N+E+S+W
];
