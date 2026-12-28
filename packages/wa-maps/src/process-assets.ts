import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PNG } from "pngjs";

/**
 * Source-asset processing: licensed/CC0 packs live in assets/ (gitignored).
 * The generator repacks each source at the 32px authoring grid: native 32px LPC
 * pixels are copied directly, while explicitly cataloged 16px sources use exact
 * 2x nearest-neighbor scaling. Spacing/margins are stripped to a tight 0/0 grid
 * so retone/synthesize keep simple row*tileSize coordinate math.
 *
 * The 32px working atlas is also the shipped WORLD_TILE_PX. `downscaleAtlas`
 * remains in the staged pipeline as an identity bridge so authoring and runtime
 * geometry stay explicit, and the atlas is finally EXTRUDED
 * (extrudeAtlas): the game's Phaser/WebGL renderer samples slightly past each
 * tile's rect (bilinear + a subpixel camera), so a 0/0 grid bleeds a 1px line of
 * the neighbor at every seam. Extrusion duplicates each tile's edge pixels 1px
 * into its OWN gutter (margin 1, spacing 2). Stage order:
 * repack → retone → postProcess → downscale → extrude — see build.ts.
 */

/** 1px edge duplication to prevent WebGL seam bleed. margin=EXTRUSION, spacing=2*EXTRUSION. */
export const EXTRUSION = 1;

export interface SourceSheet {
  /** Path to the source PNG (absolute or repo-relative resolved by caller). */
  image: string;
  tileSize: number;
  columns: number;
  rows: number;
  margin: number;
  spacing: number;
}

/**
 * Repack one immutable source snapshot into a compact atlas scaled by `scale`
 * (nearest-neighbor). Hydrated release preparation uses this byte-oriented
 * seam so a verified ignored asset is never reopened by pathname.
 */
export function repackSheetBytes(
  source: SourceSheet,
  scale: number,
  sourceBytes: Uint8Array,
): PNG {
  const src = PNG.sync.read(Buffer.from(sourceBytes));
  const expectedW =
    source.margin * 2 +
    source.columns * source.tileSize +
    (source.columns - 1) * source.spacing;
  const expectedH =
    source.margin * 2 +
    source.rows * source.tileSize +
    (source.rows - 1) * source.spacing;
  if (src.width !== expectedW || src.height !== expectedH) {
    throw new Error(
      `${source.image}: ${src.width}x${src.height} does not match manifest geometry ` +
        `(${source.columns}x${source.rows} tiles of ${source.tileSize}px, margin ${source.margin}, ` +
        `spacing ${source.spacing} -> expected ${expectedW}x${expectedH})`,
    );
  }
  const out = new PNG({
    width: source.columns * source.tileSize * scale,
    height: source.rows * source.tileSize * scale,
  });
  const T = source.tileSize;
  for (let row = 0; row < source.rows; row++) {
    for (let col = 0; col < source.columns; col++) {
      const sx = source.margin + col * (T + source.spacing);
      const sy = source.margin + row * (T + source.spacing);
      for (let y = 0; y < T; y++) {
        for (let x = 0; x < T; x++) {
          const sIdx = ((sy + y) * src.width + (sx + x)) << 2;
          for (let dy = 0; dy < scale; dy++) {
            for (let dx = 0; dx < scale; dx++) {
              const dIdx =
                ((row * T * scale + y * scale + dy) * out.width +
                  (col * T * scale + x * scale + dx)) <<
                2;
              out.data[dIdx] = src.data[sIdx]!;
              out.data[dIdx + 1] = src.data[sIdx + 1]!;
              out.data[dIdx + 2] = src.data[sIdx + 2]!;
              out.data[dIdx + 3] = src.data[sIdx + 3]!;
            }
          }
        }
      }
    }
  }
  return out;
}

/** Repack a live source path for ordinary development generation. */
export function repackSheet(source: SourceSheet, scale: number): PNG {
  return repackSheetBytes(source, scale, readFileSync(source.image));
}

/** Copy a native-resolution sheet through unchanged (e.g. rc3 32px sheets). */
export function passthroughSheet(imagePath: string): PNG {
  return PNG.sync.read(readFileSync(imagePath));
}

/** sRGB -> Oklab (perceptual space for palette snapping). */
function toOklab(r: number, g: number, b: number): [number, number, number] {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const lr = lin(r);
  const lg = lin(g);
  const lb = lin(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s2 = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s2,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s2,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s2,
  ];
}

/** How dark and how light an atlas is, without its few most extreme pixels. */
export function toneRangeOf(png: PNG): [number, number] {
  const lumas: number[] = [];
  for (let i = 0; i < png.data.length; i += 4) {
    if (png.data[i + 3]! < 8) continue;
    lumas.push(toOklab(png.data[i]!, png.data[i + 1]!, png.data[i + 2]!)[0]);
  }
  lumas.sort((a, b) => a - b);
  const pct = (q: number) => lumas[Math.floor(q * (lumas.length - 1))] ?? 0;
  return [pct(0.02), pct(0.98)];
}

/**
 * Master-palette retone:
 * snap every opaque pixel to its nearest master-palette color so off-spine
 * packs (Kenney) sit in the hero packs' ramp: luminance-compress
 * into the palette's range, boost chroma, then snap by Oklab distance.
 * Mutates and returns the atlas. Deterministic; memoized per color.
 *
 * The range is the atlas's own 2nd and 98th percentile, so one changed prop
 * can shift the colors of every other prop on its sheet. `toneRange` pins it.
 */
export function retoneToPalette(
  png: PNG,
  palette: [number, number, number][],
  toneRange?: readonly [number, number],
): PNG {
  // Oklab distance: perceptual, keeps hue families together — plain RGB maps
  // Kenney's saturated greens onto pale gray-blues (ghost trees) because the
  // muted palette has no bright green for them to land on. (toOklab hoisted
  // to module scope for retoneWithLut.)
  const paletteLab = palette.map(([r, g, b]) => toOklab(r, g, b));

  // Tone-map before snapping: Kenney art is bright/pastel, the target ramp is
  // dark — a raw nearest-color snap lands everything in the palette's light
  // half (washout, beige ponds, ghost trees). Compress the atlas's luminance
  // range onto the palette's and push chroma up a touch so hue survives.
  const [atlasLo, atlasHi] = toneRange ?? toneRangeOf(png);
  const palLumas = paletteLab.map((c) => c[0]).sort((a, b) => a - b);
  const palLo = palLumas[0]!;
  const palHi = palLumas[palLumas.length - 1]!;
  const CHROMA_BOOST = 1.25;
  const mapL = (L: number): number => {
    const t = Math.min(
      1,
      Math.max(0, (L - atlasLo) / (atlasHi - atlasLo || 1)),
    );
    return palLo + t * (palHi - palLo);
  };

  const cache = new Map<number, number>();
  const nearest = (r: number, g: number, b: number): number => {
    const key = (r << 16) | (g << 8) | b;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const [rawL, rawA, rawB] = toOklab(r, g, b);
    const L = mapL(rawL);
    const A = rawA * CHROMA_BOOST;
    const B2 = rawB * CHROMA_BOOST;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < paletteLab.length; i++) {
      const [pl, pa, pb] = paletteLab[i]!;
      const dl = L - pl;
      const da = A - pa;
      const db = B2 - pb;
      const d = dl * dl + da * da + db * db;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    cache.set(key, best);
    return best;
  };
  for (let i = 0; i < png.data.length; i += 4) {
    if (png.data[i + 3]! < 8) continue; // leave transparency untouched
    const [r, g, b] =
      palette[nearest(png.data[i]!, png.data[i + 1]!, png.data[i + 2]!)]!;
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
  }
  return png;
}


/**
 * Rank-preserving LUT retone: source colors that hit the LUT exactly
 * map to their graded counterpart at the SAME ramp position — zero value-step
 * collisions by construction (the win over nearest-color for LPC-authored
 * art, whose pixels are ~pure Liberated-palette hits). Misses (AA blends,
 * off-palette touches) fall back to PLAIN Oklab nearest into the target
 * palette — no tone-map: the targets are already graded, and a blend pixel
 * should land beside its neighbors, not be re-exposed. Mutates and returns.
 */
export function retoneWithLut(
  png: PNG,
  lut: {
    source: [number, number, number][];
    target: [number, number, number][];
  },
  targetPalette: [number, number, number][],
): PNG {
  const exact = new Map<number, [number, number, number]>();
  lut.source.forEach((c, i) => {
    exact.set((c[0] << 16) | (c[1] << 8) | c[2], lut.target[i]!);
  });
  const targetLab = targetPalette.map(([r, g, b]) => toOklab(r, g, b));
  const missCache = new Map<number, [number, number, number]>();
  const fallback = (r: number, g: number, b: number): [number, number, number] => {
    const key = (r << 16) | (g << 8) | b;
    const hit = missCache.get(key);
    if (hit) return hit;
    const [L, A, B2] = toOklab(r, g, b);
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < targetLab.length; i++) {
      const [pl, pa, pb] = targetLab[i]!;
      const d = (L - pl) ** 2 + (A - pa) ** 2 + (B2 - pb) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    const c = targetPalette[best]!;
    missCache.set(key, c);
    return c;
  };
  for (let i = 0; i < png.data.length; i += 4) {
    if (png.data[i + 3]! < 8) continue;
    const key = (png.data[i]! << 16) | (png.data[i + 1]! << 8) | png.data[i + 2]!;
    const mapped =
      exact.get(key) ??
      fallback(png.data[i]!, png.data[i + 1]!, png.data[i + 2]!);
    png.data[i] = mapped[0];
    png.data[i + 1] = mapped[1];
    png.data[i + 2] = mapped[2];
  }
  return png;
}

/**
 * Assemble a plain-base tile from four quadrants of other tiles (e.g. the
 * pure-base quadrants of a wang block's outer-corner tiles) and write it into
 * an empty atlas slot. Coordinates in tiles; quadrant = which 16px quadrant
 * of the source tile to copy into the SAME quadrant of the destination.
 */
export function synthesizeTileFromQuadrants(
  png: PNG,
  tileSize: number,
  dest: { col: number; row: number },
  sources: {
    col: number;
    row: number;
    quadrant: "TL" | "TR" | "BL" | "BR";
  }[],
): void {
  const half = tileSize / 2;
  const offs = {
    TL: [0, 0],
    TR: [half, 0],
    BL: [0, half],
    BR: [half, half],
  } as const;
  for (const s of sources) {
    const [qx, qy] = offs[s.quadrant];
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        const from =
          ((s.row * tileSize + qy + y) * png.width +
            s.col * tileSize +
            qx +
            x) <<
          2;
        const to =
          ((dest.row * tileSize + qy + y) * png.width +
            dest.col * tileSize +
            qx +
            x) <<
          2;
        png.data[to] = png.data[from]!;
        png.data[to + 1] = png.data[from + 1]!;
        png.data[to + 2] = png.data[from + 2]!;
        png.data[to + 3] = png.data[from + 3]!;
      }
    }
  }
}

/**
 * Extrude a tight (0/0) atlas: place each tile inside a 1px border and smear its
 * edge rows/cols + corners outward into that border. Output layout is the Tiled
 * standard for an extruded sheet — margin=EXTRUSION, spacing=2*EXTRUSION, tile
 * origin = margin + col*(tile+spacing). Emit those exact metadata values on the
 * pack (see toTmjTileset) or the game mis-slices. MUST run last, after retone/synth.
 */
export function extrudeAtlas(
  png: PNG,
  tileWidth: number,
  tileHeight: number,
  columns: number,
  rows: number,
): PNG {
  const E = EXTRUSION;
  const cw = tileWidth + 2 * E;
  const ch = tileHeight + 2 * E;
  const out = new PNG({ width: columns * cw, height: rows * ch });
  const copy = (sx: number, sy: number, dx: number, dy: number) => {
    const s = (sy * png.width + sx) << 2;
    const d = (dy * out.width + dx) << 2;
    out.data[d] = png.data[s]!;
    out.data[d + 1] = png.data[s + 1]!;
    out.data[d + 2] = png.data[s + 2]!;
    out.data[d + 3] = png.data[s + 3]!;
  };
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const sx0 = col * tileWidth;
      const sy0 = row * tileHeight;
      const dx0 = col * cw + E;
      const dy0 = row * ch + E;
      for (let y = 0; y < tileHeight; y++)
        for (let x = 0; x < tileWidth; x++)
          copy(sx0 + x, sy0 + y, dx0 + x, dy0 + y);
      for (let e = 1; e <= E; e++) {
        for (let x = 0; x < tileWidth; x++) {
          copy(sx0 + x, sy0, dx0 + x, dy0 - e); // top
          copy(
            sx0 + x,
            sy0 + tileHeight - 1,
            dx0 + x,
            dy0 + tileHeight - 1 + e,
          ); // bottom
        }
        for (let y = 0; y < tileHeight; y++) {
          copy(sx0, sy0 + y, dx0 - e, dy0 + y); // left
          copy(sx0 + tileWidth - 1, sy0 + y, dx0 + tileWidth - 1 + e, dy0 + y); // right
        }
      }
      for (let ey = 1; ey <= E; ey++)
        for (let ex = 1; ex <= E; ex++) {
          copy(sx0, sy0, dx0 - ex, dy0 - ey); // TL
          copy(sx0 + tileWidth - 1, sy0, dx0 + tileWidth - 1 + ex, dy0 - ey); // TR
          copy(sx0, sy0 + tileHeight - 1, dx0 - ex, dy0 + tileHeight - 1 + ey); // BL
          copy(
            sx0 + tileWidth - 1,
            sy0 + tileHeight - 1,
            dx0 + tileWidth - 1 + ex,
            dy0 + tileHeight - 1 + ey,
          ); // BR
        }
    }
  }
  return out;
}

/**
 * Area-average downscale a tight (0/0) atlas by an integer factor — each output
 * pixel is the mean of its factor×factor source block (a BOX filter, matching
 * PIL's Image.BOX used by the retired 16px world). Runs on the tight atlas AFTER
 * retone/postProcess and BEFORE extrude. At the current native 32px runtime its
 * factor is one and the original PNG object is returned unchanged.
 * Straight (non-premultiplied) channel averaging, alpha included — the soft
 * edges this yields are what make the shrunk art read smoothly, not harsh.
 */
export function downscaleAtlas(png: PNG, factor: number): PNG {
  if (factor === 1) return png;
  if (!Number.isInteger(factor) || factor < 1) {
    throw new Error(
      `downscaleAtlas factor must be a positive integer, got ${factor}`,
    );
  }
  if (png.width % factor !== 0 || png.height % factor !== 0) {
    throw new Error(
      `atlas ${png.width}x${png.height} not divisible by downscale factor ${factor}`,
    );
  }
  const out = new PNG({
    width: png.width / factor,
    height: png.height / factor,
  });
  const n = factor * factor;
  for (let oy = 0; oy < out.height; oy++) {
    for (let ox = 0; ox < out.width; ox++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let dy = 0; dy < factor; dy++) {
        for (let dx = 0; dx < factor; dx++) {
          const s = ((oy * factor + dy) * png.width + (ox * factor + dx)) << 2;
          // ALPHA-WEIGHTED (premultiplied) average: transparent pixels carry
          // arbitrary dead RGB (usually black); a straight average bleeds it
          // into every semi-transparent edge as a dark fringe at the 2x
          // downscale (first seen as black halos around alpha-fade
          // soil edges). Weighting RGB by alpha averages only visible color.
          const w = png.data[s + 3]!;
          r += png.data[s]! * w;
          g += png.data[s + 1]! * w;
          b += png.data[s + 2]! * w;
          a += w;
        }
      }
      const d = (oy * out.width + ox) << 2;
      out.data[d] = a > 0 ? Math.round(r / a) : 0;
      out.data[d + 1] = a > 0 ? Math.round(g / a) : 0;
      out.data[d + 2] = a > 0 ? Math.round(b / a) : 0;
      out.data[d + 3] = Math.round(a / n);
    }
  }
  return out;
}

export function writePng(png: PNG, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, PNG.sync.write(png));
}

export function assertSourceExists(path: string, packName: string): void {
  if (!existsSync(path)) {
    throw new Error(
      `pack "${packName}": source image missing at ${path} — is the asset pack in assets/? (see assets/README.md)`,
    );
  }
}
