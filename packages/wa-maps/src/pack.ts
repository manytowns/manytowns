import { EXTRUSION } from "./process-assets.ts";
import type {
  TmjTileAnimationFrame,
  TmjTileset,
  TmjTilesetTile,
  TmjWangSet,
} from "./tmj.ts";
import { prop } from "./tmj.ts";

/**
 * A tileset pack manifest: everything the generator needs to know about one
 * tileset image. Real asset packs get one of these each (hand-annotated once,
 * or converted from a shipped .tsx); the synthetic test pack generates its own.
 */
export interface WangTileAnnotation {
  /** Local tile id within this pack. */
  tileId: number;
  /**
   * 8 entries, Tiled order: [top, top-right, right, bottom-right, bottom,
   * bottom-left, left, top-left]. Values are 1-based color indices, 0 = none.
   * Corner sets use odd positions only; edge sets even positions only; mixed sets both.
   */
  wangId: number[];
}

export interface WangSetDef {
  name: string;
  /** "mixed" is for ground that fills whole tiles: each says which of its eight neighbors have it. */
  type: "corner" | "edge" | "mixed";
  /** 1-based color names (index 1 = colors[0]). */
  colors: string[];
  tiles: WangTileAnnotation[];
}

export interface TilesetPack {
  name: string;
  /** Image path relative to the map file inside dist/. */
  image: string;
  imageWidth: number;
  imageHeight: number;
  tileWidth: number;
  tileHeight: number;
  columns: number;
  tileCount: number;
  margin: number;
  spacing: number;
  /** Local tile ids that block movement (emitted as collides=true). */
  collides: number[];
  wangSets: WangSetDef[];
  copyright?: string;
  /**
   * When true, the built atlas is extruded (build.ts) and the emitted tileset
   * carries margin=EXTRUSION, spacing=2*EXTRUSION, image dims grown to match —
   * derived here so the PNG and metadata cannot drift. Packs declare the tight
   * source dims (margin 0); this flag overrides them at emit time.
   */
  extruded?: boolean;
}

/** Emit the embedded TMJ tileset entry for a pack at a given firstgid. */
export function toTmjTileset(
  pack: TilesetPack,
  firstgid: number,
  animations?: ReadonlyMap<number, TmjTileAnimationFrame[]>,
): TmjTileset {
  const tiles: TmjTilesetTile[] = pack.collides.map((id) => ({
    id,
    properties: [prop("collides", true)],
  }));
  for (const [id, animation] of animations ?? []) {
    const tile = tiles.find((candidate) => candidate.id === id);
    if (tile) tile.animation = animation;
    else tiles.push({ id, animation });
  }
  if (animations?.size) tiles.sort((a, b) => a.id - b.id);
  const wangsets: TmjWangSet[] = pack.wangSets.map((set) => ({
    name: set.name,
    type: set.type,
    tile: -1,
    colors: set.colors.map((name, i) => ({
      name,
      color: WANG_PALETTE[i % WANG_PALETTE.length]!,
      tile: -1,
      probability: 1,
    })),
    wangtiles: set.tiles.map((t) => ({ tileid: t.tileId, wangid: t.wangId })),
  }));
  // Extruded packs: the atlas gains a 1px border + 2px gutter, so image dims
  // and margin/spacing must reflect that (columns/tileCount unchanged).
  const rows = pack.tileCount / pack.columns;
  const margin = pack.extruded ? EXTRUSION : pack.margin;
  const spacing = pack.extruded ? 2 * EXTRUSION : pack.spacing;
  const imagewidth = pack.extruded
    ? pack.columns * (pack.tileWidth + 2 * EXTRUSION)
    : pack.imageWidth;
  const imageheight = pack.extruded
    ? rows * (pack.tileHeight + 2 * EXTRUSION)
    : pack.imageHeight;
  return {
    firstgid,
    name: pack.name,
    image: pack.image,
    imagewidth,
    imageheight,
    tilewidth: pack.tileWidth,
    tileheight: pack.tileHeight,
    columns: pack.columns,
    tilecount: pack.tileCount,
    margin,
    spacing,
    ...(tiles.length ? { tiles } : {}),
    ...(wangsets.length ? { wangsets } : {}),
    ...(pack.copyright
      ? { properties: [prop("tilesetCopyright", pack.copyright)] }
      : {}),
  };
}

const WANG_PALETTE = [
  "#ff0000",
  "#00ff00",
  "#0000ff",
  "#ff7700",
  "#00e9ff",
  "#ff00d8",
];
