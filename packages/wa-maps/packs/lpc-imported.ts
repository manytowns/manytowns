import { join } from "node:path";
import type { WangSetDef } from "../src/pack.ts";
import type { MesaKit, Prefab } from "../src/builder.ts";
import type { ProcessedPack } from "./types.ts";
import { REPO_ROOT } from "../src/env.ts";
import type { ImportedTileset } from "./imported-tileset.ts";
import { LPC_IMPORTED_TILESETS } from "./lpc-imported.generated.ts";
import { trimSteepGableTops, warmLogWalls } from "./timber-buildings.ts";

/**
 * Converter-unlocked community packs: the
 * bluecarrot16 series + friends, annotations imported from their shipped
 * tsx (legacy terraintypes -> corner wangsets; lpct-walls/floors carry
 * modern sets). The catalog records each elected license (Desert Ruins uses
 * OGA-BY; most broad collections use CC-BY-SA), and its exact credit-file
 * closure ships beside the generated attribution register.
 *
 * retone: true (NOT retoneLut): these are classic-LPC-palette sheets — the
 * Liberated LUT would miss nearly every pixel, so they take the tone-mapped
 * Oklab snap into the graded master (the proven Kenney path). If a sheet
 * proves Liberated-palette-authored at probe time, flip it to retoneLut.
 *
 * NOTE the terrain-map-v7 variants (15,653 annotations, every terrain PAIR
 * pre-expanded) are NOT here: their 512x31488 sheets exceed GPU texture
 * limits — shipping them needs an id-remapping square repacker (future).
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

function importedPack(
  key: string,
  copyright: string,
  options: { retoneLut?: boolean; postProcess?: ProcessedPack["postProcess"] } = {},
): ProcessedPack {
  const t = LPC_IMPORTED_TILESETS[key];
  if (!t) throw new Error(`lpc-imported.generated.ts has no tileset "${key}"`);
  return {
    // retoneLut = plain-Oklab (no tone-map): uniformly-dark single-material
    // sheets (asphalt) wash out under the per-atlas luminance remap
    ...(options.retoneLut ? { retoneLut: true } : { retone: true }),
    ...(options.postProcess ? { postProcess: options.postProcess } : {}),
    source: {
      image: join(REPO_ROOT, "assets", t.image),
      tileSize: t.tileSize,
      columns: t.columns,
      rows: t.tileCount / t.columns,
      margin: 0,
      spacing: 0,
    },
    pack: {
      name: key,
      image: `tilesets/${key}.png`,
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
      copyright,
    },
  };
}

/** [LPC] Terrains — 34 ground families, 933 annotated (bluecarrot16 et al.). */
export const PACK_LPCT_TERRAINS = importedPack(
  "lpct-terrains",
  "[LPC] Terrains — bluecarrot16/Zabin et al. (CC-BY-SA elected; CREDITS-terrain.txt ships)",
);
/** [LPC] Mountains — 40 cliff/mountain terrains, 550 annotated. */
export const PACK_LPCT_MOUNTAINS = importedPack(
  "lpct-mountains",
  "[LPC] Mountains — bluecarrot16 et al. (CC-BY-SA elected; CREDITS-mountains.txt ships)",
);
/** [LPC] Roofs v2 — 18 roof families incl. DAMAGED variants, 234 annotated. */
export const PACK_LPCT_ROOFS = importedPack(
  "lpct-roofs",
  "[LPC] Roofs — bluecarrot16 et al. (CC-BY-SA elected; CREDITS-roofs.txt ships)",
  { postProcess: trimSteepGableTops },
);
/** Basxto street set (dark asphalt), 21 annotated. */
export const PACK_LPCT_STREET = importedPack(
  "lpct-street",
  "LPC Streets — Basxto et al. (CC-BY-SA elected; SOURCE.txt provenance)",
  { retoneLut: true },
);
/** [LPC] Walls — modern corner sets: Walls 255 colors/2,295 tiles + Ceilings. */
export const PACK_LPCT_WALLS = importedPack(
  "lpct-walls",
  "[LPC] Walls — bluecarrot16 et al. (CC-BY-SA elected; CREDITS-walls.txt ships)",
  { postProcess: warmLogWalls },
);
/** [LPC] Floors — Rugs corner set, 520 annotated. */
export const PACK_LPCT_FLOORS = importedPack(
  "lpct-floors",
  "[LPC] Floors — bluecarrot16 et al. (CC-BY-SA elected; CREDITS-floors.txt ships)",
);
/** [LPC] Bricks — 1,410 annotated brick/paver terrains. */
export const PACK_LPCT_BRICKS = importedPack(
  "lpct-bricks",
  "[LPC] Bricks — bluecarrot16 et al. (CC-BY-SA elected; CREDITS-bricks.txt ships)",
);
/** Medieval decorations — hedge/deco terrains, 18 annotated. */
export const PACK_LPCT_DECO_MED = importedPack(
  "lpct-deco-med",
  "[LPC] Medieval Village Decorations — bluecarrot16 et al. (CC-BY-SA elected; CREDITS-decorations-medieval.txt ships)",
);
/**
 * [LPC] Desert Ruins — ruined-masonry corner wangset (`desert`: brick /
 * trim_1 / trim_2 / roof, 71 tiles), the "real ruin" structure. Imported
 * from the pack's embedded demo .tmx (dungeon-desert tileset). Standing ruin
 * decor (fallen columns, debris) remains a future prefab-extent pass.
 */
export const PACK_LPCT_DESERT_RUINS = importedPack(
  "lpct-desert-ruins",
  "[LPC] Desert Ruins — bluecarrot16 / Pierre Vigier (OGA-BY 3.0 elected; CREDITS-desert-ruins.txt ships)",
);
/**
 * [LPC] Victorian Buildings — owner-authored "Victorian Walls" corner
 * wangset (10 brick materials). Walls only (no roof set yet); use
 * with stampWangBuilding roofRows: 0, or pair with an [LPC] Roofs gable.
 */
export const PACK_LPCT_VICTORIAN = importedPack(
  "lpct-victorian",
  "[LPC] Victorian Buildings — bluecarrot16 (CC-BY-SA elected; CREDITS-victorian.txt ships)",
);
/**
 * Medieval fences — 9 four-sided rail styles (beam/round/plank/picket/
 * rope/crooked/rock/palisade), each a full-coverage EDGE wangset with real
 * N-S rails between posts. Tiled-upgraded from the packed-wangid original.
 *
 * Tiled's migration wrote them as 2-COLOR edge sets — every edge is tagged
 * fence(1) OR no-fence(2), never 0. paintEdgeFeature expects fence(1)/none(0),
 * so collapse the complement color 2 -> 0; each set then covers masks 1-15.
 */
export const PACK_LPCT_FENCE_MED: ProcessedPack = (() => {
  const p = importedPack(
    "lpct-fence-med",
    "[LPC] Medieval Village Decorations (fences) — Daniel Eddeland / " +
      "bluecarrot16 (CC-BY-SA elected; CREDITS-decorations-medieval.txt ships)",
  );
  for (const s of p.pack.wangSets)
    for (const t of s.tiles) t.wangId = t.wangId.map((v) => (v === 2 ? 0 : v));
  return p;
})();

export const LPC_IMPORTED_PACKS: ProcessedPack[] = [
  PACK_LPCT_TERRAINS,
  PACK_LPCT_MOUNTAINS,
  PACK_LPCT_ROOFS,
  PACK_LPCT_STREET,
  PACK_LPCT_WALLS,
  PACK_LPCT_FLOORS,
  PACK_LPCT_BRICKS,
  PACK_LPCT_DECO_MED,
  PACK_LPCT_DESERT_RUINS,
  PACK_LPCT_VICTORIAN,
  PACK_LPCT_FENCE_MED,
];

/** 1-based color index map for one of an imported pack's wangsets. */
export function importedColors(pack: ProcessedPack, setName: string): Record<string, number> {
  return Object.fromEntries(
    (pack.pack.wangSets.find((s) => s.name === setName)?.colors ?? []).map((c, i) => [c, i + 1]),
  );
}

/**
 * Cliff_Scramble_Rock_Grey mesa kit for stampPlateau (elevation occlusion;
 * the rockier Scramble family rather than the paved grey cobble). Tile roles pixel-verified from mountains-v6.png
 * (64-col sheet, id=row*64+col): the glyph is a 3-wide column at cols
 * 58(W)/59(fill)/60(E). Reading the fill column top-to-bottom: row 46 chunky
 * boulder N rim, row 47 rocky WALKABLE top (all-corner fill tile 3067), then
 * the darkening boulder FACE — row 48 lip (luma 106), row 49 strata (80), row
 * 50 base (72). `stampPlateau` paints the composite on `paths`; collision
 * prevents entry into the face while a character on the first ground row
 * remains visibly in front of it.
 */
export const LPCT_MESA_SCRAMBLE: MesaKit = {
  pack: PACK_LPCT_MOUNTAINS.pack.name,
  rim: { row: 46, w: 58, e: 60, fill: [59] },
  top: { rows: [47], cols: [59], w: 58, e: 60 },
  face: { lip: 48, strata: [49], base: 50 },
};

/**
 * Cliff_Grey mesa kit for stampPlateau: the dark rock outcrop of the same
 * sheet, a 3-wide column at cols 16(W)/17(fill)/18(E). Row 12 is the N rim,
 * row 13 the top with its lip, rows 14 and 15 the face. The face has no
 * strata row of its own, so the lip row stands in on a face over two rows.
 */
export const LPCT_MESA_CLIFF_GREY: MesaKit = {
  pack: PACK_LPCT_MOUNTAINS.pack.name,
  rim: { row: 12, w: 16, e: 18, fill: [17] },
  top: { rows: [13], cols: [17], w: 16, e: 18 },
  face: { lip: 14, strata: [14], base: 15 },
};

/** A way into that rock, drawn for the foot of its face: two tiles wide and
 * two high, the sheet cell of its top-left tile. The threshold is see-through,
 * so the ground in front shows in the doorway. */
export const LPCT_CAVE_MOUTH_GREY = { row: 21, col: 19, w: 2, h: 2 } as const;

// ── flora: [LPC] Trees dead/autumn sheet (prefab catalog) ──
// Extents + trunk footprints are PIXEL-MEASURED and INTRUSION-CHECKED (the
// sheet interleaves branches; so picks are zero-or-fringe
// foreign-pixel components only) — never eyeballed.
// The green/brown/orange/pale sheets share this layout: recolor variants
// swap the source image if seasonal flora is ever needed.

export const PACK_LPCT_TREES: ProcessedPack = {
  retone: true,
  source: {
    image: join(REPO_ROOT, "assets", "lpc-trees/lpc-trees/trees-dead.png"),
    tileSize: 32,
    columns: 32,
    rows: 32,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: "lpct-trees",
    image: "tilesets/lpct-trees.png",
    imageWidth: 1024,
    imageHeight: 1024,
    tileWidth: 32,
    tileHeight: 32,
    columns: 32,
    tileCount: 1024,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [],
    copyright:
      "[LPC] Trees — bluecarrot16 et al. (CC-BY-SA elected; CREDITS-trees.txt ships)",
  },
};

// ── props: [LPC] Containers (prefab catalog; component-probed
// extents) — the LPC-native cluster units
// that the vignette recipes use ──

export const PACK_LPCT_CONTAINERS: ProcessedPack = {
  retone: true,
  source: {
    image: join(REPO_ROOT, "assets", "lpc-containers/container-v4_1/container.png"),
    tileSize: 32,
    columns: 16,
    rows: 64,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: "lpct-containers",
    image: "tilesets/lpct-containers.png",
    imageWidth: 512,
    imageHeight: 2048,
    tileWidth: 32,
    tileHeight: 32,
    columns: 16,
    tileCount: 1024,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [],
    copyright:
      "[LPC] Containers — bluecarrot16 et al. (CC-BY-SA elected; CREDITS-container.txt ships)",
  },
};

export const LPCT_CONTAINER_PREFABS = {
  /** Classic banded wooden barrel, 1x2 — the 3+1 cluster unit. */
  BARREL: { pack: "lpct-containers", x: 0, y: 0, w: 1, h: 2, footprintRows: 1 },
  /** Pale-band variant — repetition relief in clusters. */
  BARREL_PALE: {
    pack: "lpct-containers",
    x: 1,
    y: 0,
    w: 1,
    h: 2,
    footprintRows: 1,
  },
  /** Open-top barrel. */
  BARREL_OPEN: {
    pack: "lpct-containers",
    x: 5,
    y: 0,
    w: 1,
    h: 2,
    footprintRows: 1,
  },
} as const satisfies Record<string, Prefab>;

// ── composed upstream props (tools/compose-props.py; OGA-BY sources) ──

export const PACK_LPCU_PROPS: ProcessedPack = {
  retoneLut: true, // Liberated-palette-authored (upstream) — exact LUT hits
  source: {
    image: join(REPO_ROOT, "assets", "lpc-composed/props.png"),
    tileSize: 32,
    columns: 8,
    rows: 2,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: "lpcu-props",
    image: "tilesets/lpcu-props.png",
    imageWidth: 8 * 32,
    imageHeight: 2 * 32,
    tileWidth: 32,
    tileHeight: 32,
    columns: 8,
    tileCount: 16,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [],
    copyright:
      "LPC Revised objects — Eliza Wyatt et al. (OGA-BY 3.0), composed by tools/compose-props.py",
  },
};

export const LPCU_PROP_PREFABS = {
  CRATE_LARGE: { pack: "lpcu-props", x: 0, y: 1, w: 1, h: 1, footprintRows: 1 },
  CRATE_SMALL: { pack: "lpcu-props", x: 1, y: 1, w: 1, h: 1, footprintRows: 1 },
  CAMPFIRE_LIT: {
    pack: "lpcu-props",
    x: 2,
    y: 1,
    w: 1,
    h: 1,
    footprintRows: 1,
  },
  CAMPFIRE_UNLIT: {
    pack: "lpcu-props",
    x: 3,
    y: 1,
    w: 1,
    h: 1,
    footprintRows: 1,
  },
  TABLE_ROUND: {
    pack: "lpcu-props",
    x: 4,
    y: 0,
    w: 1,
    h: 2,
    footprintRows: 1,
  },
  CHAIR_S: { pack: "lpcu-props", x: 5, y: 1, w: 1, h: 1, footprintRows: 1 },
  CHAIR_N: { pack: "lpcu-props", x: 6, y: 1, w: 1, h: 1, footprintRows: 1 },
} as const satisfies Record<string, Prefab>;
