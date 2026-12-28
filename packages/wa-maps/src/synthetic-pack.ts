import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PNG } from "pngjs";
import type { TilesetPack } from "./pack.ts";
import { WORLD_TILE_PX } from "./tile-size.ts";

/**
 * Asset-free test tileset, generated at build time. Proves the whole pipeline
 * (wang resolution, collides, atlas math, upload) before any licensed art
 * exists. The 16 terrain tiles render their own wang annotation — each 16px
 * quadrant is painted in its corner's color — so a mis-resolved transition is
 * visible at a glance.
 *
 * Layout (32px tiles, 8 columns x 3 rows = 24 slots):
 *   0..15  corner-terrain tiles; tile id bit-encodes corners (tl,tr,br,bl),
 *          bit set = rock (color 2), clear = dust (color 1)
 *   16     collider (fully transparent, collides=true)
 *   17     start marker (transparent center dot)
 *   18     floor plate
 *   19     crate (collides=true)
 *   20..23 unused
 *   24..33 digit font 0..9 (gallery bay number badges — bright glyph on a
 *          dark translucent plate, legible over any bay content)
 *   34     zone frame (translucent cyan; laid in a ring to outline a bay)
 *   35..60 letter font A..Z (in-world text: hall names, EXIT markers)
 *   61     exit/door mat (a bright amber plate marking a walkable exit)
 */

// Synthetic collision/marker tiles are GENERATED at the shipped size directly
// (no source art to downscale), so they read WORLD_TILE_PX, not AUTHOR_TILE_PX.
const TILE = WORLD_TILE_PX;
const COLUMNS = 8;
const ROWS = 8;

const DUST: RGB = [194, 178, 128];
const ROCK: RGB = [94, 90, 88];
type RGB = [number, number, number];

export const COLLIDER_TILE = 16;
export const MARKER_TILE = 17;
export const FLOOR_TILE = 18;
export const CRATE_TILE = 19;
export const DIGIT_TILE_0 = 24;
export const FRAME_TILE = 34;
export const LETTER_TILE_A = 35;
export const MAT_TILE = 61;
/** Tile id for a single digit 0-9 (gallery bay number badges). */
export function digitTile(d: number): number {
  return DIGIT_TILE_0 + d;
}
/** Tile id for an uppercase A-Z letter; other chars return -1 (skip). */
export function glyphTile(ch: string): number {
  if (ch >= "0" && ch <= "9") return DIGIT_TILE_0 + (ch.charCodeAt(0) - 48);
  if (ch >= "A" && ch <= "Z") return LETTER_TILE_A + (ch.charCodeAt(0) - 65);
  return -1; // space / punctuation → no tile
}

// 3x5 pixel font, one entry per digit; rows top->bottom, 3 bits each.
const DIGIT_FONT: number[][] = [
  [0b111, 0b101, 0b101, 0b101, 0b111], // 0
  [0b010, 0b110, 0b010, 0b010, 0b111], // 1
  [0b111, 0b001, 0b111, 0b100, 0b111], // 2
  [0b111, 0b001, 0b111, 0b001, 0b111], // 3
  [0b101, 0b101, 0b111, 0b001, 0b001], // 4
  [0b111, 0b100, 0b111, 0b001, 0b111], // 5
  [0b111, 0b100, 0b111, 0b101, 0b111], // 6
  [0b111, 0b001, 0b010, 0b010, 0b010], // 7
  [0b111, 0b101, 0b111, 0b101, 0b111], // 8
  [0b111, 0b101, 0b111, 0b001, 0b111], // 9
];

// 3x5 uppercase letter font A..Z (same glyph plate as digits).
const LETTER_FONT: number[][] = [
  [0b010, 0b101, 0b111, 0b101, 0b101], // A
  [0b110, 0b101, 0b110, 0b101, 0b110], // B
  [0b011, 0b100, 0b100, 0b100, 0b011], // C
  [0b110, 0b101, 0b101, 0b101, 0b110], // D
  [0b111, 0b100, 0b110, 0b100, 0b111], // E
  [0b111, 0b100, 0b110, 0b100, 0b100], // F
  [0b011, 0b100, 0b101, 0b101, 0b011], // G
  [0b101, 0b101, 0b111, 0b101, 0b101], // H
  [0b111, 0b010, 0b010, 0b010, 0b111], // I
  [0b001, 0b001, 0b001, 0b101, 0b010], // J
  [0b101, 0b110, 0b100, 0b110, 0b101], // K
  [0b100, 0b100, 0b100, 0b100, 0b111], // L
  [0b101, 0b111, 0b111, 0b101, 0b101], // M
  [0b101, 0b111, 0b111, 0b111, 0b101], // N
  [0b010, 0b101, 0b101, 0b101, 0b010], // O
  [0b110, 0b101, 0b110, 0b100, 0b100], // P
  [0b010, 0b101, 0b101, 0b110, 0b011], // Q
  [0b110, 0b101, 0b110, 0b110, 0b101], // R
  [0b011, 0b100, 0b010, 0b001, 0b110], // S
  [0b111, 0b010, 0b010, 0b010, 0b010], // T
  [0b101, 0b101, 0b101, 0b101, 0b111], // U
  [0b101, 0b101, 0b101, 0b101, 0b010], // V
  [0b101, 0b101, 0b111, 0b111, 0b101], // W
  [0b101, 0b101, 0b010, 0b101, 0b101], // X
  [0b101, 0b101, 0b010, 0b010, 0b010], // Y
  [0b111, 0b001, 0b010, 0b100, 0b111], // Z
];

/** Corner colors (1=dust, 2=rock) -> terrain tile id, matching the wang annotations. */
export function terrainTileId(
  tl: number,
  tr: number,
  br: number,
  bl: number,
): number {
  const bit = (c: number) => (c === 2 ? 1 : 0);
  return (bit(tl) << 3) | (bit(tr) << 2) | (bit(br) << 1) | bit(bl);
}

export const SYNTHETIC_PACK: TilesetPack = {
  name: "synthetic-test",
  image: "tilesets/synthetic.png",
  imageWidth: COLUMNS * TILE,
  imageHeight: ROWS * TILE,
  tileWidth: TILE,
  tileHeight: TILE,
  columns: COLUMNS,
  tileCount: COLUMNS * ROWS,
  margin: 0,
  spacing: 0,
  collides: [COLLIDER_TILE, CRATE_TILE],
  wangSets: [
    {
      name: "ground",
      type: "corner",
      colors: ["dust", "rock"],
      tiles: Array.from({ length: 16 }, (_, id) => ({
        tileId: id,
        // wangid order: [top, TR, right, BR, bottom, BL, left, TL]
        wangId: [
          0,
          (id >> 2) & 1 ? 2 : 1,
          0,
          (id >> 1) & 1 ? 2 : 1,
          0,
          id & 1 ? 2 : 1,
          0,
          (id >> 3) & 1 ? 2 : 1,
        ],
      })),
    },
  ],
  copyright: "synthetic test tileset — generated, no license constraints",
};

/** Exact project-owned synthetic atlas bytes used by builds and V5b-H evidence. */
export function syntheticPngBytes(): Buffer {
  const png = new PNG({ width: COLUMNS * TILE, height: ROWS * TILE });

  const put = (px: number, py: number, [r, g, b]: RGB, a = 255) => {
    const idx = (png.width * py + px) << 2;
    png.data[idx] = r;
    png.data[idx + 1] = g;
    png.data[idx + 2] = b;
    png.data[idx + 3] = a;
  };
  const tileOrigin = (id: number) => ({
    ox: (id % COLUMNS) * TILE,
    oy: Math.floor(id / COLUMNS) * TILE,
  });

  // Terrain tiles: quadrants colored by corner, deterministic speckle for texture
  for (let id = 0; id < 16; id++) {
    const { ox, oy } = tileOrigin(id);
    const corners: RGB[] = [
      (id >> 3) & 1 ? ROCK : DUST, // TL
      (id >> 2) & 1 ? ROCK : DUST, // TR
      id & 1 ? ROCK : DUST, // BL
      (id >> 1) & 1 ? ROCK : DUST, // BR
    ];
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) {
        const q = (y < TILE / 2 ? 0 : 2) + (x < TILE / 2 ? 0 : 1);
        const base = corners[q]!;
        const speckle = (
          (x * 7 + y * 13 + id * 31) % 23 === 0 ? -18 : 0
        ) as number;
        put(ox + x, oy + y, [
          base[0] + speckle,
          base[1] + speckle,
          base[2] + speckle,
        ]);
      }
    }
  }

  // 16: collider — fully transparent (pngjs zero-fills: nothing to do)
  // 17: start marker — transparent with a faint center dot (visible in Tiled only)
  {
    const { ox, oy } = tileOrigin(MARKER_TILE);
    for (let y = 14; y < 18; y++)
      for (let x = 14; x < 18; x++) put(ox + x, oy + y, [80, 200, 120], 60);
  }
  // 18: floor plate
  {
    const { ox, oy } = tileOrigin(FLOOR_TILE);
    for (let y = 0; y < TILE; y++)
      for (let x = 0; x < TILE; x++) {
        const edge = x === 0 || y === 0 || x === TILE - 1 || y === TILE - 1;
        put(ox + x, oy + y, edge ? [70, 70, 74] : [120, 120, 126]);
      }
  }
  // 19: crate
  {
    const { ox, oy } = tileOrigin(CRATE_TILE);
    for (let y = 2; y < TILE - 2; y++)
      for (let x = 2; x < TILE - 2; x++) {
        const edge = x < 4 || y < 4 || x >= TILE - 4 || y >= TILE - 4;
        const cross = Math.abs(x - y) < 2 || Math.abs(x + y - TILE) < 2;
        put(ox + x, oy + y, edge || cross ? [92, 62, 32] : [140, 98, 54]);
      }
  }

  // glyph badges — a 3x5 font scaled x3 (bright glyph on a dark plate),
  // shared by digits (24..33, green) and letters (35..60, amber)
  const SCALE = 3;
  const gx = Math.floor((TILE - 3 * SCALE) / 2);
  const gy = Math.floor((TILE - 5 * SCALE) / 2);
  const renderGlyph = (slot: number, font: number[], glyph: RGB) => {
    const { ox, oy } = tileOrigin(slot);
    for (let y = 0; y < TILE; y++)
      for (let x = 0; x < TILE; x++) put(ox + x, oy + y, [16, 18, 22], 175);
    for (let ry = 0; ry < 5; ry++)
      for (let rx = 0; rx < 3; rx++)
        if ((font[ry]! >> (2 - rx)) & 1)
          for (let sy = 0; sy < SCALE; sy++)
            for (let sx = 0; sx < SCALE; sx++)
              put(ox + gx + rx * SCALE + sx, oy + gy + ry * SCALE + sy, glyph);
  };
  DIGIT_FONT.forEach((f, d) =>
    renderGlyph(DIGIT_TILE_0 + d, f, [120, 235, 170]),
  );
  LETTER_FONT.forEach((f, i) =>
    renderGlyph(LETTER_TILE_A + i, f, [225, 225, 120]),
  );

  // 34: zone frame — translucent cyan, laid in a ring to outline a bay
  {
    const { ox, oy } = tileOrigin(FRAME_TILE);
    for (let y = 0; y < TILE; y++)
      for (let x = 0; x < TILE; x++) put(ox + x, oy + y, [70, 200, 210], 120);
  }

  // 61: exit/door mat — a bright amber plate with a border, marking a
  // walkable exit tile so a player can see where to leave
  {
    const { ox, oy } = tileOrigin(MAT_TILE);
    for (let y = 0; y < TILE; y++)
      for (let x = 0; x < TILE; x++) {
        const edge = x < 2 || y < 2 || x >= TILE - 2 || y >= TILE - 2;
        put(ox + x, oy + y, edge ? [150, 96, 30] : [212, 160, 70], 220);
      }
  }

  return PNG.sync.write(png);
}

export function writeSyntheticPng(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, syntheticPngBytes());
}
