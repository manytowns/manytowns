/**
 * Minimal typed TMJ (Tiled JSON 1.10) model — only the subset we emit.
 * Format reference: https://doc.mapeditor.org/en/stable/reference/json-map-format/
 * What the game asks of it: orthogonal, embedded tilesets, CSV tile data. Tile size is
 * the shipped WORLD_TILE_PX (see tile-size.ts), not fixed at 32.
 */

export interface TmjProperty {
  name: string;
  type: "string" | "int" | "float" | "bool" | "color" | "file";
  value: string | number | boolean;
}

export interface TmjTileLayer {
  id: number;
  type: "tilelayer";
  name: string;
  width: number;
  height: number;
  x: 0;
  y: 0;
  visible: boolean;
  opacity: number;
  /** Pixel translation of this drawing layer; collision stays on the unshifted grid. */
  offsety?: number;
  /** CSV encoding: flat row-major GID array, length == width*height. */
  data: number[];
  properties?: TmjProperty[];
}

export interface TmjObject {
  id: number;
  name: string;
  type: string;
  /** What Tiled called `type` before 1.9 brought it back; the game reads both. */
  class?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: 0;
  visible: boolean;
  point?: boolean;
  properties?: TmjProperty[];
}

export interface TmjObjectLayer {
  id: number;
  type: "objectgroup";
  name: string;
  draworder: "topdown";
  x: 0;
  y: 0;
  visible: boolean;
  opacity: number;
  objects: TmjObject[];
  properties?: TmjProperty[];
}

export interface TmjGroupLayer {
  id: number;
  type: "group";
  name: string;
  x: 0;
  y: 0;
  visible: boolean;
  opacity: number;
  layers: (TmjTileLayer | TmjObjectLayer)[];
}

export type TmjLayer = TmjTileLayer | TmjObjectLayer | TmjGroupLayer;

export interface TmjTileAnimationFrame {
  tileid: number;
  /** Milliseconds. */
  duration: number;
}

export interface TmjTilesetTile {
  id: number;
  properties?: TmjProperty[];
  animation?: TmjTileAnimationFrame[];
}

export interface TmjWangColor {
  name: string;
  color: string;
  tile: -1;
  probability: 1;
}

export interface TmjWangTile {
  tileid: number;
  wangid: number[];
}

export interface TmjWangSet {
  name: string;
  type: "corner" | "edge" | "mixed";
  tile: -1;
  colors: TmjWangColor[];
  wangtiles: TmjWangTile[];
}

/** Embedded atlas tileset (the game requires embedding — no external .tsx/.tsj). */
export interface TmjTileset {
  firstgid: number;
  name: string;
  image: string;
  imagewidth: number;
  imageheight: number;
  tilewidth: number;
  tileheight: number;
  columns: number;
  tilecount: number;
  margin: number;
  spacing: number;
  tiles?: TmjTilesetTile[];
  wangsets?: TmjWangSet[];
  properties?: TmjProperty[];
}

export interface TmjMap {
  type: "map";
  version: "1.10";
  /** Required by the game's map validator (optional per the Tiled spec). */
  tiledversion: string;
  orientation: "orthogonal";
  renderorder: "right-down";
  infinite: false;
  width: number;
  height: number;
  tilewidth: number;
  tileheight: number;
  compressionlevel: -1;
  nextlayerid: number;
  nextobjectid: number;
  layers: TmjLayer[];
  tilesets: TmjTileset[];
  properties?: TmjProperty[];
}

// GID flip flags (top bits). Emit unsigned: (gid | FLIP_H) >>> 0
export const FLIP_H = 0x80000000;
export const FLIP_V = 0x40000000;
export const FLIP_D = 0x20000000;
export const GID_MASK = 0x0fffffff;

/**
 * Build-time-only channel for the set of intentionally-collided cells (linear
 * indices) — pocket seals + terrain cores. Attached to a built map under this
 * symbol so the collision linter can exclude them; symbol keys are skipped by
 * JSON.stringify, so this never reaches the shipped .tmj.
 */
export const INTENTIONAL_COLLISION = Symbol("intentionalCollision");

export function prop(
  name: string,
  value: string | number | boolean,
  type?: TmjProperty["type"],
): TmjProperty {
  const inferred: TmjProperty["type"] =
    type ??
    (typeof value === "boolean"
      ? "bool"
      : typeof value === "number"
        ? "float"
        : "string");
  return { name, type: inferred, value };
}
