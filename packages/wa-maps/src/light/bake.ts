/**
 * Baked shadows for a compiled room, one picture per room, cut into tiles, and
 * the list of what gives light in it.
 *
 * The game draws tile layers with plain alpha blending, so depth has to be
 * painted. This bakes, under the structures, a soft dark shape offset from every
 * standing thing (buildings, props, trees, hand-placed props), so objects sit on
 * the ground instead of floating on it. An outdoor room gets three such layers,
 * for morning, noon and afternoon, and the game client blends between them.
 *
 * The light itself is painted live by the client, from the lights found here
 * (room-light.ts): it changes with the hour and with every lamp put out.
 *
 * Pure: pixels in, pixels and TMJ edits out.
 */
import { type LightKind, type LightSource } from "./sources.ts";

export const TILE = 32;
export const SHADOW_LAYER = "light-shadow";
/** The painted evening of maps built before the client lit them. */
const OLD_DUSK_LAYER = "light-dusk";
/** An outdoor room's shadows, and how far each falls in pixels: long to the west
 * in the morning, short at noon, long to the east in the afternoon. */
const SUN_SHADOWS: readonly { layer: string; offset: [number, number] }[] = [
  { layer: `${SHADOW_LAYER}-am`, offset: [-15, 4] },
  { layer: `${SHADOW_LAYER}-noon`, offset: [0, 6] },
  { layer: `${SHADOW_LAYER}-pm`, offset: [15, 4] },
];
/** The darkest a baked shadow gets. The release check holds the picture to it. */
const DARKEST_SHADOW = 0.55;
export const DARKEST_SHADOW_ALPHA = Math.round(DARKEST_SHADOW * 255);
const INDOOR_SHADOW: typeof SUN_SHADOWS = [{ layer: SHADOW_LAYER, offset: [7, 5] }];
/** Map property a room sets to ask for baked light: a LightMode. */
export const LIGHT_MODE_PROPERTY = "lightMode";
const GID_MASK = 0x1fffffff;
const FLIP_H = 0x80000000;
const FLIP_V = 0x40000000;
const FLIP_D = 0x20000000;

export interface Pixels {
  width: number;
  height: number;
  /** RGBA, row-major. */
  data: Uint8Array | Uint8ClampedArray | Buffer;
}

export interface TmjTilesetLike {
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
}

interface TmjLayerLike {
  id: number;
  type: string;
  name: string;
  data?: number[];
  layers?: TmjLayerLike[];
  [key: string]: unknown;
}

export interface TmjLike {
  width: number;
  height: number;
  nextlayerid: number;
  layers: TmjLayerLike[];
  tilesets: TmjTilesetLike[];
}

/** A hand-placed prop: its picture's top-left corner in pixels. */
export interface PlacedSprite {
  name: string;
  x: number;
  y: number;
  pixels?: Pixels;
}

export interface LightPoint {
  /** Pixel centre of the pool on the ground. */
  x: number;
  y: number;
  /** Pool radius in pixels. */
  radius: number;
  /** The cell the flame is drawn on, which names the light. */
  column: number;
  row: number;
  kind: LightKind;
}

/** `sun`: outdoors, lit by the time of day. `indoor`: lit by its own lamps. */
const LIGHT_MODES = ["sun", "indoor"] as const;
export type LightMode = (typeof LIGHT_MODES)[number];
export const isLightMode = (value: unknown): value is LightMode =>
  LIGHT_MODES.includes(value as LightMode);

export interface LightBakeResult {
  /** The tileset picture to write beside the room. */
  atlas: Pixels;
  /** Compiled lights only: the client finds hand-placed ones itself, live. */
  lights: LightPoint[];
  /** Cells of solid masonry round an indoor room. */
  solid: number[];
  tiles: number;
}

/** Layers whose art stands up from the ground and so casts a shadow. */
function castsShadow(name: string): boolean {
  const base = name.split("@")[0]!;
  return /^(structures|flora|props|deco|above-)/.test(base);
}

function flatTileLayers(layers: TmjLayerLike[]): TmjLayerLike[] {
  return layers.flatMap((layer) =>
    layer.type === "group" ? flatTileLayers(layer.layers ?? []) : [layer],
  );
}

/** Drop an earlier bake so the bake can run again on its own output. */
export function stripLight(tmj: TmjLike, tilesetName: string): void {
  const strip = (layers: TmjLayerLike[]): TmjLayerLike[] =>
    layers
      .filter((layer) => !layer.name.startsWith(SHADOW_LAYER) && layer.name !== OLD_DUSK_LAYER)
      .map((layer) => (layer.layers ? { ...layer, layers: strip(layer.layers) } : layer));
  tmj.layers = strip(tmj.layers);
  tmj.tilesets = tmj.tilesets.filter((tileset) => tileset.name !== tilesetName);
}

function boxBlur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  if (radius < 1) return src;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const span = radius * 2 + 1;
  for (let y = 0; y < h; y++) {
    let sum = 0;
    const row = y * w;
    for (let x = -radius; x <= radius; x++) sum += src[row + Math.min(w - 1, Math.max(0, x))]!;
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / span;
      sum += src[row + Math.min(w - 1, x + radius + 1)]! - src[row + Math.max(0, x - radius)]!;
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x]!;
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / span;
      sum += tmp[Math.min(h - 1, y + radius + 1) * w + x]! - tmp[Math.max(0, y - radius) * w + x]!;
    }
  }
  return out;
}

/** Two box passes: close enough to a Gaussian for a soft edge. */
function soften(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  return boxBlur(boxBlur(src, w, h, radius), w, h, radius);
}

/**
 * Bake the light layers into `tmj` (mutated) and return the tileset picture.
 * `image(name)` gives a tileset's pixels by tileset name.
 */
export function bakeLight(
  tmj: TmjLike,
  image: (tileset: TmjTilesetLike) => Pixels | undefined,
  lightTiles: ReadonlyMap<string, ReadonlyMap<number, LightSource>>,
  sprites: readonly PlacedSprite[],
  tileset: { name: string; image: string },
  mode: LightMode,
): LightBakeResult {
  stripLight(tmj, tileset.name);
  const W = tmj.width * TILE;
  const H = tmj.height * TILE;
  const tilesets = [...tmj.tilesets].sort((a, b) => b.firstgid - a.firstgid);
  const pixelCache = new Map<string, Pixels | undefined>();
  const pixelsOf = (ts: TmjTilesetLike): Pixels | undefined => {
    if (!pixelCache.has(ts.name)) pixelCache.set(ts.name, image(ts));
    return pixelCache.get(ts.name);
  };

  // Whether a tile has paint on it. The wall painter rings a room with ceiling
  // tiles that are clear glass to the eye; those are masonry too.
  const indoorRoom = mode === "indoor";
  const paintCache = new Map<string, boolean>();
  const paints = (ts: TmjTilesetLike, local: number): boolean => {
    const key = `${ts.name}:${local}`;
    let known = paintCache.get(key);
    if (known === undefined) {
      const pixels = pixelsOf(ts);
      known = true;
      if (pixels) {
        const sx = ts.margin + (local % ts.columns) * (ts.tilewidth + ts.spacing);
        const sy = ts.margin + Math.floor(local / ts.columns) * (ts.tileheight + ts.spacing);
        let solid = 0;
        for (let v = 0; v < TILE; v++) {
          for (let u = 0; u < TILE; u++) {
            if (pixels.data[((sy + v) * pixels.width + sx + u) * 4 + 3]! > 96) solid++;
          }
        }
        known = solid > (TILE * TILE) / 20;
      }
      paintCache.set(key, known);
    }
    return known;
  };

  // ── 1. Silhouette of everything that stands up, and the light sources
  //       found among the stamped tiles.
  const mask = new Float32Array(W * H);
  const lights: LightPoint[] = [];
  const seenLight = new Set<string>();
  const addLight = (source: LightSource, px: number, py: number) => {
    const x = px + TILE / 2 + (source.across ?? 0) * TILE;
    const y = py + TILE / 2 + source.drop * TILE;
    const key = `${Math.round(x)},${Math.round(y)}`;
    if (seenLight.has(key)) return;
    seenLight.add(key);
    lights.push({
      x,
      y,
      radius: source.radius * TILE,
      column: px / TILE,
      row: py / TILE,
      kind: source.kind,
    });
  };
  // Cells with art on them. Indoors the rest is solid masonry round the room:
  // no lamp pool or wall shadow spills onto it.
  const drawn = new Uint8Array(tmj.width * tmj.height);
  for (const layer of flatTileLayers(tmj.layers)) {
    if (layer.type !== "tilelayer" || !layer.data) continue;
    // A hidden layer (a see-through copy of a roof, src/roof-fade.ts) is not
    // there until a script shows it: no shadow and no light from it.
    const shown = layer.visible !== false;
    const casts = shown && castsShadow(layer.name);
    const art = !/^(collisions|start)$/.test(layer.name.split("@")[0]!);
    for (let index = 0; index < layer.data.length; index++) {
      const raw = layer.data[index]!;
      const gid = raw & GID_MASK;
      if (gid === 0) continue;
      const ts = tilesets.find((candidate) => gid >= candidate.firstgid);
      if (!ts) {
        if (art) drawn[index] = 1;
        continue;
      }
      const local = gid - ts.firstgid;
      if (art && drawn[index] === 0 && (!indoorRoom || paints(ts, local))) drawn[index] = 1;
      const tx = (index % tmj.width) * TILE;
      const ty = Math.floor(index / tmj.width) * TILE;
      const source = lightTiles.get(ts.name)?.get(local);
      if (source && shown && !(indoorRoom && source.kind === "window")) addLight(source, tx, ty);
      if (!casts) continue;
      const pixels = pixelsOf(ts);
      if (!pixels) continue;
      const sx = ts.margin + (local % ts.columns) * (ts.tilewidth + ts.spacing);
      const sy = ts.margin + Math.floor(local / ts.columns) * (ts.tileheight + ts.spacing);
      const flipH = (raw & FLIP_H) !== 0;
      const flipV = (raw & FLIP_V) !== 0;
      const flipD = (raw & FLIP_D) !== 0;
      for (let v = 0; v < TILE; v++) {
        for (let u = 0; u < TILE; u++) {
          let a = flipH ? TILE - 1 - u : u;
          let b = flipV ? TILE - 1 - v : v;
          if (flipD) [a, b] = [b, a];
          if (pixels.data[((sy + b) * pixels.width + sx + a) * 4 + 3]! > 96) {
            mask[(ty + v) * W + tx + u] = 1;
          }
        }
      }
    }
  }
  for (const sprite of sprites) {
    const pixels = sprite.pixels;
    if (!pixels) continue;
    for (let v = 0; v < pixels.height; v++) {
      const y = sprite.y + v;
      if (y < 0 || y >= H) continue;
      for (let u = 0; u < pixels.width; u++) {
        const x = sprite.x + u;
        if (x < 0 || x >= W) continue;
        if (pixels.data[(v * pixels.width + u) * 4 + 3]! > 96) mask[y * W + x] = 1;
      }
    }
  }

  // ── 2. Shadow: the silhouette pushed away from the light and softened, plus
  //       a wider faint halo where things meet the ground.
  const castAt = ([dx, dy]: [number, number]): Float32Array => {
    const shifted = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      const sy = y - dy;
      if (sy < 0 || sy >= H) continue;
      for (let x = 0; x < W; x++) {
        const sx = x - dx;
        if (sx >= 0 && sx < W) shifted[y * W + x] = mask[sy * W + sx]!;
      }
    }
    return soften(shifted, W, H, 2);
  };
  const halo = soften(mask, W, H, 5);

  // ── 3. Cut the shadows into tiles, keeping one copy of equal tiles.
  const tileBytes = TILE * TILE * 4;
  const unique: Buffer[] = [];
  const byKey = new Map<string, number>();
  const intern = (tile: Buffer): number => {
    const key = tile.toString("latin1");
    let id = byKey.get(key);
    if (id === undefined) {
      id = unique.length;
      unique.push(tile);
      byKey.set(key, id);
    }
    return id;
  };
  const cutShadow = (cast: Float32Array): number[] => {
    const ids: number[] = [];
    for (let ty = 0; ty < tmj.height; ty++) {
      for (let tx = 0; tx < tmj.width; tx++) {
        const tile = Buffer.alloc(tileBytes);
        let any = false;
        const masonry = indoorRoom && drawn[ty * tmj.width + tx] === 0;
        for (let v = 0; v < TILE && !masonry; v++) {
          for (let u = 0; u < TILE; u++) {
            const i = (ty * TILE + v) * W + tx * TILE + u;
            const alpha = Math.min(DARKEST_SHADOW, 0.36 * cast[i]! + 0.2 * halo[i]!);
            const a8 = Math.round(alpha * 255) & 0xfc;
            if (a8 > 0) any = true;
            tile[(v * TILE + u) * 4 + 3] = a8;
          }
        }
        ids.push(any ? intern(tile) : -1);
      }
    }
    return ids;
  };
  const shadows = mode === "sun" ? SUN_SHADOWS : INDOOR_SHADOW;
  const shadowIds = shadows.map(({ offset }) => cutShadow(castAt(offset)));

  // ── 4. Pack the tiles with a one-pixel extruded border, as the art packs
  //       are, so a fractional zoom never bleeds a neighbour in.
  const columns = Math.max(1, Math.ceil(Math.sqrt(unique.length)));
  const rows = Math.max(1, Math.ceil(unique.length / columns));
  const cell = TILE + 2;
  const atlas: Pixels = {
    width: columns * cell,
    height: rows * cell,
    data: Buffer.alloc(columns * cell * rows * cell * 4),
  };
  unique.forEach((tile, id) => {
    const ox = (id % columns) * cell;
    const oy = Math.floor(id / columns) * cell;
    for (let v = -1; v <= TILE; v++) {
      for (let u = -1; u <= TILE; u++) {
        const from =
          (Math.min(TILE - 1, Math.max(0, v)) * TILE + Math.min(TILE - 1, Math.max(0, u))) * 4;
        const to = ((oy + 1 + v) * atlas.width + ox + 1 + u) * 4;
        (atlas.data as Buffer).set(tile.subarray(from, from + 4), to);
      }
    }
  });

  // ── 5. Tileset and layers.
  const firstgid = tmj.tilesets.reduce((max, ts) => Math.max(max, ts.firstgid + ts.tilecount), 1);
  tmj.tilesets.push({
    firstgid,
    name: tileset.name,
    image: tileset.image,
    imagewidth: atlas.width,
    imageheight: atlas.height,
    tilewidth: TILE,
    tileheight: TILE,
    columns,
    tilecount: columns * rows,
    margin: 1,
    spacing: 2,
  });
  const layerOf = (name: string, ids: number[]): TmjLayerLike => ({
    id: tmj.nextlayerid++,
    type: "tilelayer",
    name,
    width: tmj.width,
    height: tmj.height,
    x: 0,
    y: 0,
    visible: true,
    opacity: 1,
    data: ids.map((id) => (id < 0 ? 0 : firstgid + id)),
  });
  // Shadow goes under the first layer that stands up.
  const firstStanding = tmj.layers.findIndex(
    (layer) => layer.type === "tilelayer" && castsShadow(layer.name),
  );
  tmj.layers.splice(
    firstStanding < 0 ? tmj.layers.length : firstStanding,
    0,
    ...shadows.map(({ layer }, at) => ({
      ...layerOf(layer, shadowIds[at]!),
      // Until the client takes over, an outdoor room stands in noon light.
      visible: shadows.length === 1 || layer.endsWith("-noon"),
    })),
  );
  const solid = indoorRoom ? [...drawn.keys()].filter((cell) => drawn[cell] === 0) : [];
  return { atlas, lights, solid, tiles: unique.length };
}
