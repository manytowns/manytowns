#!/usr/bin/env tsx
/**
 * Generate the building-material swatch atlas for the manager UIs.
 *
 * DATA-DRIVEN off the building-bands catalog (the single source of truth): one
 * preview cell per material family —
 *   - roof (hip families):   assembled ridged pyramid-hip corner (the v6 look)
 *   - roof (mansard families): flat-shingle texture patch (mansard is a
 *     distinct multi-pack system; a texture swatch conveys its colorway)
 *   - wall:       3x3 identity swatch — cornice frieze / quoin+field / string
 *     (a family without its own string course: cornice / field / field)
 *   - storefront: pilaster | panel | pilaster, 3 rows
 *   - timber roof and wall: the smallest cabin gable in that material (a grey
 *     wall under every roof, a brown roof over every wall)
 * — packed into ONE atlas that is emitted, base64-inlined, into a committed
 * data module the api manager imports. No PIL on the host, no served file, no
 * rsync: host-safe by construction (cf. deploy-host-no-PIL). New families
 * onboarded into building-bands.ts pick up a swatch automatically on regen.
 *
 * Run:   pnpm --filter @manytowns/api gen:material-swatches
 * Check: pnpm --filter @manytowns/api gen:material-swatches --check
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PNG } from "pngjs";

import {
  MANSARD_DETAIL,
  MANSARD_FAMILIES,
  MANSARD_SCAFFOLD,
  ROOF_FAMILIES,
  ROOF_PYRAMID_HIP,
  STOREFRONT_FAMILIES,
  STOREFRONT_PANEL,
  STOREFRONT_PILASTER,
  WALL_VICTORIAN,
  type BandRef,
  type BandRow,
  type MansardCell,
  type MansardFamily,
  type MansardRow,
  type WallFamily,
} from "../packs/building-bands.ts";
import { PACK_BRICK_FRONTS } from "../packs/brick-fronts.ts";
import {
  TIMBER_ROOF_FAMILIES,
  TIMBER_ROOF_PACK,
  TIMBER_WALL_FAMILIES,
  timberGable,
  type TimberRoofFamily,
  type TimberWallFamily,
} from "../packs/timber-buildings.ts";
import {
  ENGINE_PROP_PACKS,
  buildingDoorPrefabs,
  buildingWindowPrefabs,
  facadePrefab,
} from "../packs/prop-prefabs.ts";

const T = 32;
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..");
const OUT = join(REPO, "packages/api/src/routes/manager/material-swatches.generated.ts");

const asset = (p: string) => PNG.sync.read(readFileSync(join(REPO, "assets", p)));
const roofs = asset("lpc-roofs/lpc-roofs-v2/roofs.png");
const wall = asset("lpc-victorian-buildings/lpc-victorian-buildings/victorian-tenement.png");
// Mansard is a four-sheet system (cf. stampMansardBuilding / compose-lpcr-mansard.py).
const mansardSheets: Record<MansardCell["p"], PNG> = {
  gable: asset("lpcr-roofing/gable-shingle-a.png"),
  flat: asset("lpcr-roofing/flat-shingle-a.png"),
  trim: asset("lpcr-roofing/roof-trim.png"),
  composed: asset("lpc-composed/lpcr-mansard.png"),
};

/** Alpha-composite one 32x32 tile from src(sc,sr) onto dst tile (dx,dy). */
function blit(dst: PNG, dx: number, dy: number, src: PNG, sc: number, sr: number, flip = false) {
  for (let y = 0; y < T; y++) {
    for (let x = 0; x < T; x++) {
      const srcX = sc * T + (flip ? T - 1 - x : x);
      const si = ((sr * T + y) * src.width + srcX) * 4;
      const sa = src.data[si + 3]! / 255;
      if (sa === 0) continue;
      const di = ((dy * T + y) * dst.width + (dx * T + x)) * 4;
      const da = dst.data[di + 3]! / 255;
      const oa = sa + da * (1 - sa);
      for (let c = 0; c < 3; c++) {
        dst.data[di + c] = Math.round(
          (src.data[si + c]! * sa + dst.data[di + c]! * da * (1 - sa)) / (oa || 1),
        );
      }
      dst.data[di + 3] = Math.round(oa * 255);
    }
  }
}

function cell(wTiles: number, hTiles: number): PNG {
  return new PNG({ width: wTiles * T, height: hTiles * T, fill: true });
}

/** Expand a band row to width w (mirrors banded-buildings.ts expandRow). */
function expandRow(row: BandRow, w: number): (BandRef | null)[] {
  if (row.role === "finial") {
    return Array.from({ length: w }, (_, i) =>
      i === (w - 1) / 2 && row.center ? row.center : null,
    );
  }
  const centerUsed = row.center != null && w % 2 === 1;
  const mid = w - row.left.length - row.right.length - (centerUsed ? 1 : 0);
  const a = Math.floor(mid / 2);
  const cells: (BandRef | null)[] = [...row.left];
  for (let i = 0; i < a; i++) cells.push(row.rep!);
  if (centerUsed) cells.push(row.center!);
  for (let i = 0; i < mid - a; i++) cells.push(row.rep!);
  cells.push(...row.right);
  return cells;
}

function roofCell(colOffset: number): PNG {
  const w = 5;
  const rows = ROOF_PYRAMID_HIP.rows;
  const c = cell(w, rows.length);
  rows.forEach((row, ri) => {
    expandRow(row, w).forEach((ref, ci) => {
      if (ref) blit(c, ci, ri, roofs, ref[0] + colOffset, ref[1]);
    });
  });
  return c;
}

/** Expand a mansard row to width w (mirrors stampMansardBuilding's expand). */
function expandMansard(row: MansardRow, w: number): (MansardCell | null)[] {
  const cells: (MansardCell | null)[] = Array.from({ length: w }, () => null);
  row.left.forEach((mc, i) => (cells[i] = mc));
  row.right.forEach((mc, i) => (cells[w - row.right.length + i] = mc));
  if (row.rep) for (let i = row.left.length; i < w - row.right.length; i++) cells[i] = row.rep;
  return cells;
}

/**
 * Assembled mansard corner: the shingled roof embracing two brick wall rows —
 * the defining mansard read, at the recipe's minimum width (cf.
 * stampMansardBuilding geometry: OVERHEAD roof rows above the wall, the flank
 * rows overlapping the top wall rows).
 */
function mansardCell(family: MansardFamily): PNG {
  const W_M = 7;
  const WALL_ROWS = 2;
  const OVERHEAD = MANSARD_SCAFFOLD.filter((r) => !r.overlapsWall).length; // 3
  const c = cell(W_M, OVERHEAD + WALL_ROWS);
  const brick = WALL_VICTORIAN.families[0]!;
  const mpos = (mc: MansardCell) => {
    const [oc, or] = family.origins[mc.p];
    return { sheet: mansardSheets[mc.p], col: mc.c + oc, row: mc.r + or };
  };
  // Brick wall the flanks embrace (drawn first; the roof composites over it).
  for (let wr = 0; wr < WALL_ROWS; wr++) {
    const ry = OVERHEAD + wr;
    for (let cx = 0; cx < W_M; cx++)
      blit(
        c,
        cx,
        ry,
        wall,
        WALL_VICTORIAN.fieldMid[0],
        WALL_VICTORIAN.fieldMid[1] + brick.rowOffset + wr,
      );
    blit(c, 0, ry, wall, WALL_VICTORIAN.quoin[0], WALL_VICTORIAN.quoin[1] + brick.rowOffset + wr);
    blit(
      c,
      W_M - 1,
      ry,
      wall,
      WALL_VICTORIAN.quoin[0],
      WALL_VICTORIAN.quoin[1] + brick.rowOffset + wr,
      true,
    );
  }
  // Scaffold (base) then trim detail; scaffold/detail row i sits at cell row i.
  for (const rows of [MANSARD_SCAFFOLD, MANSARD_DETAIL]) {
    rows.forEach((row, i) => {
      expandMansard(row, W_M).forEach((mc, cx) => {
        if (!mc) return;
        const p = mpos(mc);
        blit(c, cx, i, p.sheet, p.col, p.row);
      });
    });
  }
  return c;
}

function wallCell({ rowOffset, baked, cornice }: WallFamily): PNG {
  const W = WALL_VICTORIAN;
  const c = cell(3, 3);
  if (baked !== undefined) {
    const strip = [W.corniceLeft, W.corniceMid, W.corniceRight];
    for (let cy = 0; cy < 3; cy++) {
      for (let cx = 0; cx < 3; cx++) blit(c, cx, cy, wall, baked + cx, 1 + rowOffset);
    }
    strip.forEach(([col, row], cx) => blit(c, cx, 0, wall, col, cornice ?? row));
    return c;
  }
  // row 0: cornice frieze (field behind + cornice overlay strip).
  for (let cx = 0; cx < 3; cx++) {
    blit(c, cx, 0, wall, W.fieldMid[0], W.fieldMid[1] + rowOffset);
    const corn = cx === 0 ? W.corniceLeft : cx === 2 ? W.corniceRight : W.corniceMid;
    blit(c, cx, 0, wall, corn[0], corn[1]);
  }
  // row 1: quoin | field | quoin(mirror).
  for (let cx = 0; cx < 3; cx++) blit(c, cx, 1, wall, W.fieldMid[0], W.fieldMid[1] + rowOffset + 1);
  blit(c, 0, 1, wall, W.quoin[0], W.quoin[1] + rowOffset + 1);
  blit(c, 2, 1, wall, W.quoin[0], W.quoin[1] + rowOffset + 1, true);
  // row 2: string-course divider (left, mid, mirrored-left).
  blit(c, 0, 2, wall, W.stringLeft[0], W.stringLeft[1] + rowOffset);
  blit(c, 1, 2, wall, W.stringMid[0], W.stringMid[1] + rowOffset);
  blit(c, 2, 2, wall, W.stringLeft[0], W.stringLeft[1] + rowOffset, true);
  return c;
}

function storefrontCell(topRow: number): PNG {
  const c = cell(3, 3);
  for (let dr = 0; dr < 3; dr++) {
    blit(c, 0, dr, wall, STOREFRONT_PILASTER[0], STOREFRONT_PILASTER[1] + topRow + dr);
    blit(c, 1, dr, wall, STOREFRONT_PANEL[0], STOREFRONT_PANEL[1] + topRow + dr);
    blit(c, 2, dr, wall, STOREFRONT_PILASTER[0], STOREFRONT_PILASTER[1] + topRow + dr, true);
  }
  return c;
}

const timberSheets: Record<string, PNG> = {
  [TIMBER_ROOF_PACK]: roofs,
  "lpct-walls": asset("lpc-walls/lpc-walls/walls.png"),
  "lpcr-buildings": asset("lpc-revised-exterior-tilesets/lpc-tileset-buildings.png"),
};
const TIMBER_DEFAULT_WALL = TIMBER_WALL_FAMILIES.find((f) => f.id === "boards-grey")!;
const TIMBER_DEFAULT_ROOF = TIMBER_ROOF_FAMILIES[0]!;

/** The smallest cabin front in the given materials. */
function timberCell(wallFamily: TimberWallFamily, roofFamily: TimberRoofFamily): PNG {
  const art = timberGable({
    width: 4,
    wallRows: 2,
    pitch: "low",
    roofDepth: 1,
    wall: wallFamily,
    roof: roofFamily,
  });
  const c = cell(art.width, art.rows);
  for (const { x, y, pack, ref } of art.cells) {
    const sheet = timberSheets[pack];
    if (!sheet) throw new Error(`timberCell: no sheet for pack "${pack}"`);
    blit(c, x, y, sheet, ref[0], ref[1]);
  }
  return c;
}

/**
 * Facade prefab swatch (doors/windows): the prefab's own tiles cropped from
 * its source prop sheet — RAW sheet art, matching how the material cells
 * above show raw asset art (in-game retoning happens at map compose).
 */
const propSheetCache = new Map<string, PNG>();
function prefabCell(name: string): PNG {
  const prefab = facadePrefab(name)!;
  const pack = [...ENGINE_PROP_PACKS, PACK_BRICK_FRONTS].find((p) => p.pack.name === prefab.pack);
  if (!pack) throw new Error(`prefabCell: no prop pack "${prefab.pack}" for ${name}`);
  let sheet = propSheetCache.get(pack.source.image);
  if (!sheet) {
    sheet = PNG.sync.read(readFileSync(pack.source.image));
    propSheetCache.set(pack.source.image, sheet);
  }
  const c = cell(prefab.w, prefab.h);
  for (let cy = 0; cy < prefab.h; cy++) {
    for (let cx = 0; cx < prefab.w; cx++) {
      blit(c, cx, cy, sheet, prefab.x + cx, prefab.y + cy);
    }
  }
  return c;
}

interface SwatchCell {
  id: string;
  png: PNG;
}
const swatches: SwatchCell[] = [
  ...ROOF_FAMILIES.map((f) => ({ id: `roof:${f.id}`, png: roofCell(f.colOffset) })),
  ...MANSARD_FAMILIES.map((f) => ({ id: `roof:${f.id}`, png: mansardCell(f) })),
  ...WALL_VICTORIAN.families.map((f) => ({ id: `wall:${f.id}`, png: wallCell(f) })),
  ...STOREFRONT_FAMILIES.map((f) => ({ id: `storefront:${f.id}`, png: storefrontCell(f.topRow) })),
  ...TIMBER_ROOF_FAMILIES.map((f) => ({
    id: `roof:${f.id}`,
    png: timberCell(TIMBER_DEFAULT_WALL, f),
  })),
  ...TIMBER_WALL_FAMILIES.map((f) => ({
    id: `wall:${f.id}`,
    png: timberCell(f, TIMBER_DEFAULT_ROOF),
  })),
  ...buildingDoorPrefabs().map((d) => ({ id: `door:${d.name}`, png: prefabCell(d.name) })),
  ...buildingWindowPrefabs().map((w) => ({ id: `window:${w.name}`, png: prefabCell(w.name) })),
];

// Shelf-pack the variable-size cells (mansard corners are wider than hip
// corners); the index records each cell's true rect, so the manager scales
// each swatch independently.
const PAD = 4;
const MAXW = 1024;
const placed: { id: string; png: PNG; x: number; y: number }[] = [];
let px = 0;
let py = 0;
let shelfH = 0;
let atlasW = 0;
for (const s of swatches) {
  if (px > 0 && px + s.png.width > MAXW) {
    py += shelfH + PAD;
    px = 0;
    shelfH = 0;
  }
  placed.push({ id: s.id, png: s.png, x: px, y: py });
  px += s.png.width + PAD;
  shelfH = Math.max(shelfH, s.png.height);
  atlasW = Math.max(atlasW, px - PAD);
}
const atlas = new PNG({ width: atlasW, height: py + shelfH, fill: true });
const index: Record<string, { x: number; y: number; w: number; h: number }> = {};
for (const p of placed) {
  for (let y = 0; y < p.png.height; y++)
    for (let x = 0; x < p.png.width; x++) {
      const si = (y * p.png.width + x) * 4;
      const di = ((p.y + y) * atlas.width + (p.x + x)) * 4;
      for (let c = 0; c < 4; c++) atlas.data[di + c] = p.png.data[si + c]!;
    }
  index[p.id] = { x: p.x, y: p.y, w: p.png.width, h: p.png.height };
}

const b64 = PNG.sync.write(atlas, { deflateLevel: 9 }).toString("base64");
const content = `// @generated by packages/wa-maps/tools/generate-material-swatches.ts — DO NOT EDIT.
// Building-material preview atlas, data-driven off packs/building-bands.ts.
// Regenerate: pnpm --filter @manytowns/api gen:material-swatches
export interface MaterialSwatchRect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const MATERIAL_SWATCH_ATLAS = "data:image/png;base64,${b64}";
export const MATERIAL_SWATCH_ATLAS_SIZE = { w: ${atlas.width}, h: ${atlas.height} } as const;
export const MATERIAL_SWATCH_INDEX: Record<string, MaterialSwatchRect> = ${JSON.stringify(index, null, 2)};
`;

const check = process.argv.includes("--check");
if (check) {
  const current = readFileSync(OUT, "utf8");
  if (current !== content) {
    console.error(
      "material-swatches.generated.ts is stale. Run: pnpm --filter @manytowns/api gen:material-swatches",
    );
    process.exit(1);
  }
  console.log(`material swatches up to date (${swatches.length} families).`);
} else {
  writeFileSync(OUT, content);
  // debug atlas for visual inspection (gitignored scratch)
  const dbg = process.env.SWATCH_DEBUG_PNG;
  if (dbg) writeFileSync(dbg, PNG.sync.write(atlas));
  console.log(
    `wrote ${OUT} — ${swatches.length} families, atlas ${atlas.width}x${atlas.height}, ${Math.round(b64.length / 1024)}KB base64.`,
  );
}
