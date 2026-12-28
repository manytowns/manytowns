import { join } from "node:path";
import type { WangSetDef } from "../src/pack.ts";
import type { ProcessedPack } from "./types.ts";
import { REPO_ROOT } from "../src/env.ts";
import { LPC_REVISED_TILESETS } from "./lpc-revised.generated.ts";
import type { ImportedTileset } from "./imported-tileset.ts";

/**
 * LPC Revised packs (the canonical core; CC-BY 3.0 / OGA-BY 3.0 —
 * attribution-only, see assets/lpc-revised-upstream/Credits.txt, the configured
 * package's OGA source page, and the catalog entry). Geometry AND wang annotations come from the imported
 * .tsx data (packs/lpc-revised.generated.ts) — nothing here is hand-eyeballed;
 * if a transition resolves wrong, the fix is upstream in the tsx, re-imported.
 * Native 32px = AUTHOR_TILE_PX = WORLD_TILE_PX, so the source repacks at scale 1
 * and rides the standard identity-scale/extrude path without resolution loss.
 *
 * RETONED rank-preserving: exact Liberated-palette
 * hits map through palette/liberated-lut.json to the muted
 * master — zero value-step collisions; AA blends fall back to plain Oklab.
 * Seasonal variants stay available as biome levers
 * (retoned-winter = ash fields; autumn pending tsx regeneration — its
 * shipped annotations are the stale 281-tile layout).
 */

function expand(t: ImportedTileset): WangSetDef[] {
  return t.wangSets.map((s) => ({
    name: s.name,
    type: s.type,
    colors: s.colors,
    tiles: s.tiles.map(([tileId, ...wangId]) => ({
      tileId: tileId!,
      wangId,
    })),
  }));
}

/**
 * options.image swaps the SOURCE PNG under another season's annotations —
 * the seasonal sheets share one layout (verified 2026-07-05: the autumn PNG
 * matches summer's tile ids pixel-role-for-role, so summer's 331-tile
 * annotations drive any season; the stale autumn-old.tsx never needs
 * regenerating). Biome levers: autumn = dry scrub, winter = ash.
 */
function lpcrPack(key: string, name: string, options: { image?: string } = {}): ProcessedPack {
  const t = LPC_REVISED_TILESETS[key];
  if (!t) throw new Error(`lpc-revised.generated.ts has no tileset "${key}"`);
  return {
    retoneLut: true,
    source: {
      image: join(REPO_ROOT, "assets/lpc-revised-exterior-tilesets", options.image ?? t.image),
      tileSize: t.tileSize,
      columns: t.columns,
      rows: t.tileCount / t.columns,
      margin: 0,
      spacing: 0,
    },
    pack: {
      name,
      image: `tilesets/${name}.png`,
      imageWidth: t.imageWidth,
      imageHeight: t.imageHeight,
      tileWidth: t.tileSize,
      tileHeight: t.tileSize,
      columns: t.columns,
      tileCount: t.tileCount,
      margin: 0,
      spacing: 0,
      collides: [], // collision is builder-owned
      wangSets: expand(t),
      copyright:
        "LPC Revised — Eliza Wyatt et al., Tiled packaging by JaidynReiman " +
        "(OGA-BY 3.0 elected; full Credits.txt ships through ATTRIBUTION.md)",
    },
  };
}

/** Summer seasonal terrain: 331-tile corner terrain (12 colors incl. the
 * Mountain family), 24-tile Walls corner set, 60-tile Fences edge set. */
export const PACK_LPCR_TERRAIN = lpcrPack("lpc-tileset-terrain-summer", "lpcr-terrain");

/** Buildings: Brick Walls corner set + corner/edge projections of the three
 * mixed sets (Flat Roofs / Angled Roof / Adobe Walls). */
export const PACK_LPCR_BUILDINGS = lpcrPack("lpc-tileset-buildings", "lpcr-buildings");

/** 1-based color indices of the summer terrain corner set, by name. */
export const LPCR_TERRAIN_COLOR: Record<string, number> = Object.fromEntries(
  (PACK_LPCR_TERRAIN.pack.wangSets.find((s) => s.name === "Summer Terrain")?.colors ?? []).map(
    (c, i) => [c, i + 1],
  ),
);

// ── The wang-plane building kit ──

/** Generic ProcessedPack for a plain 32px LPC sheet (no wangsets of its own). */
function lpcSheetPack(
  name: string,
  relImage: string,
  columns: number,
  rows: number,
  copyright: string,
): ProcessedPack {
  return {
    retoneLut: true,
    source: {
      image: join(REPO_ROOT, "assets", relImage),
      tileSize: 32,
      columns,
      rows,
      margin: 0,
      spacing: 0,
    },
    pack: {
      name,
      image: `tilesets/${name}.png`,
      imageWidth: columns * 32,
      imageHeight: rows * 32,
      tileWidth: 32,
      tileHeight: 32,
      columns,
      tileCount: columns * rows,
      margin: 0,
      spacing: 0,
      collides: [],
      wangSets: [],
      copyright,
    },
  };
}

// doors come from the COMPOSED atlas (tools/compose-doors.py): the raw
// sheets author every unit on a half-tile offset with a 16px ground inset
// (pixel-compositing convention) — re-seated col-aligned + flush-bottom.
const LPCW_COPYRIGHT =
  "[LPC] Windows & Doors — bluecarrot16 et al. (CC-BY-SA elected; " +
  "credits in ATTRIBUTION.md register + folder SOURCE.txt)";
export const PACK_LPCW_DOORS = lpcSheetPack(
  "lpcw-doors",
  "lpc-composed/doors.png",
  8,
  2,
  LPCW_COPYRIGHT,
);
export const PACK_LPCW_WINDOWS = lpcSheetPack(
  "lpcw-windows",
  "lpc-windows-doors/windows.png",
  16,
  16,
  LPCW_COPYRIGHT,
);

/**
 * Interior wall kits: the ElizaWy "Brick Wall Block Edging" sheet — six
 * wall materials, each a 3x3 nine-slice with stone-block corners, placed
 * explicitly by ring position (NOT autotiled). See src/rooms/wall-kits.ts for
 * the material -> tile-id factory. OGA-BY 3.0 (attribution-only).
 */
export const PACK_LPCR_BRICK_EDGING = lpcSheetPack(
  "lpcr-brick-edging",
  "lpc-brick-edging/Brick Wall Block Edging.png",
  6,
  9,
  "[LPC] Brick Wall Block Edging — Lanea Zimmerman (Sharm), Eliza Wyatt " +
    "(OGA-BY 3.0; credits in ATTRIBUTION.md register + folder SOURCE.txt)",
);

/** The flat-roof brick kit (v1; angled/gable roofs need the edge wang — v2). */
export const LPCR_BUILDING_KIT: import("../src/builder.ts").WangBuildingKit = {
  pack: PACK_LPCR_BUILDINGS.pack.name,
  wallWang: "Brick Walls",
  roofWang: "Flat Roofs (corners)",
};

const colorIndex = (setName: string): Record<string, number> =>
  Object.fromEntries(
    (PACK_LPCR_BUILDINGS.pack.wangSets.find((s) => s.name === setName)?.colors ?? []).map(
      (c, i) => [c, i + 1],
    ),
  );

/** 1-based color indices: 6 brick families x 4 treatments ("Jagged" =
 * irregular masonry style). */
export const LPCR_WALL = colorIndex("Brick Walls");
/** 1-based color indices for the 9 flat-roof families. */
export const LPCR_ROOF = colorIndex("Flat Roofs (corners)");
