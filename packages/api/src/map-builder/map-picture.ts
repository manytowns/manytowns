import sharp from "sharp";
import {
  boundedResponseBytes,
  fetchBoundedMapStorageBytes,
  fetchServedWam,
  mapStorageRoot,
  servedWamUrl,
  type ServedWam,
} from "../served-wam.ts";
import type { BuildTarget } from "./build-map.ts";

/**
 * A room, or part of one, drawn as one flat picture: the ground, the buildings, and
 * whatever staff placed by hand, stacked the way the game stacks them.
 */

/** The longest side a finished picture may have. */
export const MAX_PICTURE_SIDE = 4096;
/** Navigation never needs a full-size town texture. */
export const MAX_OVERVIEW_SIDE = 1536;
/** How wide one tile may be drawn. */
export const PICTURE_TILE_SIZES = [32, 64, 96] as const;

const FLIP_H = 0x80000000;
const FLIP_V = 0x40000000;
const FLIP_D = 0x20000000;
const GID_MASK = 0x1fffffff;
/** The game draws tiles, shadows and people below this layer, and the rest over them. */
const FLOOR_LAYER = "floorLayer";
const PLAY_DEADLINE_MS = 15_000;
const MAX_ART_PIXELS = 64_000_000;

type PictureTarget = Pick<
  BuildTarget,
  "internalMapStorageUrl" | "mapStorageAuthenticationToken" | "publicMapStorageUrl" | "playUrl"
>;

/** Part of a room, in tiles. */
export interface PictureArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MapPicture {
  png: Buffer;
  width: number;
  height: number;
  /** Tiles or placed things whose art could not be read, so they are not in the picture. */
  missing: number;
}

/** Why there is no picture, in words for the person who asked for it. */
export class MapPictureError extends Error {
  override name = "MapPictureError";
}

interface Art {
  width: number;
  height: number;
  data: Buffer;
}

interface TileLayer {
  data: number[];
  opacity: number;
  overPeople: boolean;
}

interface Tileset {
  firstgid: number;
  columns: number;
  tilewidth: number;
  tileheight: number;
  margin?: number;
  spacing?: number;
  image: string;
}

interface RawLayer {
  name?: string;
  type?: string;
  visible?: boolean;
  opacity?: number;
  data?: unknown;
  layers?: RawLayer[];
}

interface RawMap {
  width: number;
  height: number;
  tilewidth: number;
  tileheight: number;
  layers: RawLayer[];
  tilesets: Tileset[];
}

interface Prefab {
  id?: string;
  name: string;
  color: string;
  direction: string;
  imagePath: string;
  depthOffset?: number;
}

/** A thing placed by hand, with its art. */
interface Placed {
  x: number;
  y: number;
  depth: number;
  art: Art;
}

interface OverviewBudget {
  bytes: number;
  pixels: number;
}

function accountArt(bytes: Buffer, budget?: OverviewBudget): Buffer {
  if (budget && (budget.bytes += bytes.byteLength) > 64 * 1024 * 1024) {
    throw new MapPictureError("That room has too much art for a navigation picture.");
  }
  return bytes;
}

async function readPng(bytes: Buffer, budget?: OverviewBudget): Promise<Art> {
  const limit = budget ? 16_000_000 : MAX_ART_PIXELS;
  if (budget) {
    const metadata = await sharp(bytes, { limitInputPixels: limit }).metadata();
    budget.pixels += (metadata.width ?? 0) * (metadata.height ?? 0);
    if (budget.pixels > 32_000_000) {
      throw new MapPictureError("That room has too much art for a navigation picture.");
    }
  }
  const { data, info } = await sharp(bytes, { limitInputPixels: limit })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

/** Tile layers in the order the game draws them, without the hidden ones. */
function tileLayers(map: RawMap): TileLayer[] {
  const found: TileLayer[] = [];
  let overPeople = false;
  const walk = (layers: readonly RawLayer[], above: number) => {
    for (const layer of layers) {
      if (layer.name === FLOOR_LAYER) overPeople = true;
      const opacity = above * (layer.opacity ?? 1);
      if (layer.visible === false || opacity <= 0) continue;
      if (layer.type === "group") walk(layer.layers ?? [], opacity);
      else if (layer.type === "tilelayer" && Array.isArray(layer.data)) {
        found.push({ data: layer.data as number[], opacity, overPeople });
      }
    }
  };
  walk(map.layers, 1);
  return found;
}

/** Lays `art` over the picture. The picture itself is never see-through. */
class Canvas {
  readonly data: Buffer;
  constructor(
    readonly width: number,
    readonly height: number,
    readonly scaleX = 1,
    readonly scaleY = 1,
  ) {
    this.data = Buffer.alloc(width * height * 3);
  }

  /** `from` gives the art's pixel for each pixel of a `width` by `height` piece. */
  lay(
    art: Art,
    left: number,
    top: number,
    width: number,
    height: number,
    opacity: number,
    from: (x: number, y: number) => number,
  ): void {
    const startX = Math.max(0, Math.ceil(left * this.scaleX - 0.5));
    const startY = Math.max(0, Math.ceil(top * this.scaleY - 0.5));
    const endX = Math.min(this.width, Math.ceil((left + width) * this.scaleX - 0.5));
    const endY = Math.min(this.height, Math.ceil((top + height) * this.scaleY - 0.5));
    for (let y = startY; y < endY; y += 1) {
      for (let x = startX; x < endX; x += 1) {
        const u = Math.floor((x + 0.5) / this.scaleX - left);
        const v = Math.floor((y + 0.5) / this.scaleY - top);
        const source = from(u, v) * 4;
        const alpha = ((art.data[source + 3] ?? 0) * opacity) / 255;
        if (alpha === 0) continue;
        const at = (y * this.width + x) * 3;
        for (let c = 0; c < 3; c += 1) {
          const under = this.data[at + c]!;
          this.data[at + c] = Math.round(under + (art.data[source + c]! - under) * alpha);
        }
      }
    }
  }
}

/** Lets other requests in between two stretches of drawing. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

async function readMap(
  target: PictureTarget,
  roomPath: string,
  wam: ServedWam,
  fetchImpl: typeof fetch,
): Promise<{ map: RawMap; url: URL }> {
  const root = mapStorageRoot(target);
  if (typeof wam["mapUrl"] !== "string") throw new Error("room names no map");
  const url = new URL(wam["mapUrl"], servedWamUrl(root, roomPath));
  if (url.origin !== root.origin) throw new Error("room names a map elsewhere");
  const bytes = await fetchBoundedMapStorageBytes(
    fetchImpl,
    url,
    target.mapStorageAuthenticationToken,
    "room map",
  );
  const map = JSON.parse(bytes.toString("utf8")) as RawMap;
  const whole = [map.width, map.height, map.tilewidth, map.tileheight];
  if (
    whole.some((n) => !Number.isSafeInteger(n) || n < 1) ||
    !Array.isArray(map.layers) ||
    !Array.isArray(map.tilesets)
  ) {
    throw new Error("room map has an unexpected shape");
  }
  return { map, url };
}

async function drawTiles(
  canvas: Canvas,
  map: RawMap,
  layers: readonly TileLayer[],
  area: PictureArea,
  art: ReadonlyMap<Tileset, Art>,
  sets: readonly Tileset[],
): Promise<void> {
  const { tilewidth: w, tileheight: h } = map;
  for (const layer of layers) {
    for (let row = 0; row < area.height; row += 1) {
      for (let col = 0; col < area.width; col += 1) {
        const raw = layer.data[(area.y + row) * map.width + area.x + col] ?? 0;
        const set = setOf(sets, raw);
        const sheet = set && art.get(set);
        if (!set || !sheet) continue;
        const local = (raw & GID_MASK) - set.firstgid;
        const pitchX = set.tilewidth + (set.spacing ?? 0);
        const pitchY = set.tileheight + (set.spacing ?? 0);
        const left = (set.margin ?? 0) + (local % set.columns) * pitchX;
        const top = (set.margin ?? 0) + Math.floor(local / set.columns) * pitchY;
        const [flipH, flipV, turned] = [raw & FLIP_H, raw & FLIP_V, raw & FLIP_D];
        // Tiled swaps the axes first and mirrors after, so this undoes them in reverse.
        canvas.lay(sheet, col * w, row * h, w, h, layer.opacity, (x, y) => {
          const across = flipH ? w - 1 - x : x;
          const down = flipV ? h - 1 - y : y;
          const [u, v] = turned ? [down, across] : [across, down];
          return (top + v) * sheet.width + left + u;
        });
      }
      if (row % 32 === 31) await breathe();
    }
    await breathe();
  }
}

function setOf(sets: readonly Tileset[], raw: number): Tileset | undefined {
  const gid = raw & GID_MASK;
  return gid ? sets.findLast(({ firstgid }) => firstgid <= gid) : undefined;
}

/** Reads art kept by our own map storage, or by the game client, and nowhere else. */
function artReader(target: PictureTarget, fetchImpl: typeof fetch, budget?: OverviewBudget) {
  const root = mapStorageRoot(target);
  const maps = new URL(target.publicMapStorageUrl).origin;
  const play = new URL(target.playUrl).origin;
  return async (url: URL): Promise<Buffer> => {
    if (url.origin === maps || url.origin === root.origin) {
      return accountArt(
        await fetchBoundedMapStorageBytes(
          fetchImpl,
          new URL(url.pathname + url.search, root),
          target.mapStorageAuthenticationToken,
          "placed art",
        ),
        budget,
      );
    }
    if (url.origin !== play) throw new Error("placed art is kept elsewhere");
    const response = await fetchImpl(url, {
      redirect: "error",
      signal: AbortSignal.timeout(PLAY_DEADLINE_MS),
    });
    if (!response.ok) throw new Error(`placed art returned HTTP ${response.status}`);
    return accountArt(await boundedResponseBytes(response, "placed art"), budget);
  };
}

/** What stands in the room, back to front. */
async function placedThings(
  target: PictureTarget,
  wam: ServedWam,
  isShown: (x: number, y: number) => boolean,
  fetchImpl: typeof fetch,
  budget?: OverviewBudget,
): Promise<{ things: Placed[]; missing: number }> {
  const entities = Object.values((wam["entities"] ?? {}) as Record<string, unknown>) as {
    x: number;
    y: number;
    prefabRef: { id: string };
  }[];
  if (entities.length === 0) return { things: [], missing: 0 };
  const read = artReader(target, fetchImpl, budget);
  // By id alone, as the game does: a set of props may change its name, and ids are one of a kind.
  const prefabs = new Map<string, { url: URL; depthOffset: number }>();
  const collections = (wam["entityCollections"] ?? []) as { url: string }[];
  const load = async ({ url }: { url: string }) => {
    try {
      const base = new URL(url);
      const file = JSON.parse((await read(base)).toString("utf8")) as {
        collectionName: string;
        collection: Prefab[];
      };
      if (budget && (!Array.isArray(file.collection) || file.collection.length > 10_000)) {
        throw new Error("too many prefabs");
      }
      for (const prefab of file.collection) {
        const id =
          prefab.id ?? [file.collectionName, prefab.name, prefab.color, prefab.direction].join(":");
        prefabs.set(id, {
          url: new URL(prefab.imagePath, base),
          depthOffset: prefab.depthOffset ?? 0,
        });
      }
    } catch {
      // Its things are counted as missing below.
    }
  };
  // Overview assets are read in order so the byte/decode budget also bounds concurrency.
  if (budget) {
    for (const collection of collections) await load(collection);
  } else await Promise.all(collections.map(load));
  const drawings = new Map<string, Promise<Art | null>>();
  const drawing = (url: URL) => {
    const known = drawings.get(url.href);
    if (known) return known;
    const art = read(url)
      .then((bytes) => readPng(bytes, budget))
      .catch(() => null);
    drawings.set(url.href, art);
    return art;
  };
  const things: Placed[] = [];
  let missing = 0;
  for (const { x, y, prefabRef } of entities) {
    const prefab = prefabs.get(prefabRef.id);
    const art = prefab && (await drawing(prefab.url));
    if (art) things.push({ x, y, art, depth: y + art.height + prefab.depthOffset });
    else if (isShown(x, y)) missing += 1;
  }
  return { things: things.sort((a, b) => a.depth - b.depth), missing };
}

/** Draw a room, or the part of it inside `area`, with each tile `tileSize` pixels wide. */
export async function drawMapPicture(
  target: PictureTarget,
  roomPath: string,
  tileSize: number,
  wanted?: PictureArea,
  fetchImpl: typeof fetch = fetch,
): Promise<MapPicture> {
  let wam: ServedWam;
  let map: RawMap;
  let url: URL;
  try {
    wam = await fetchServedWam(target, roomPath, fetchImpl);
    ({ map, url } = await readMap(target, roomPath, wam, fetchImpl));
  } catch (error) {
    throw new MapPictureError("That room's map could not be read. Try again in a minute.", {
      cause: error,
    });
  }
  const area = wanted ?? { x: 0, y: 0, width: map.width, height: map.height };
  if (area.x + area.width > map.width || area.y + area.height > map.height) {
    throw new MapPictureError("That area reaches past the edge of the room. Mark it again.");
  }
  const most = Math.floor(MAX_PICTURE_SIDE / tileSize);
  if (Math.max(area.width, area.height) > most) {
    throw new MapPictureError(
      `At this size a picture can be ${most} tiles each way at most. Mark a smaller area, or pick a smaller size.`,
    );
  }

  const layers = tileLayers(map);
  const sets = [...map.tilesets].sort((a, b) => a.firstgid - b.firstgid);
  const used = new Set<Tileset>();
  for (const { data } of layers) {
    for (let row = area.y; row < area.y + area.height; row += 1) {
      for (let col = area.x; col < area.x + area.width; col += 1) {
        const set = setOf(sets, data[row * map.width + col] ?? 0);
        if (set) used.add(set);
      }
    }
  }
  const art = new Map<Tileset, Art>();
  try {
    await Promise.all(
      [...used].map(async (set) => {
        const image = new URL(set.image, url);
        if (image.origin !== url.origin) throw new Error("tile art is kept elsewhere");
        const bytes = await fetchBoundedMapStorageBytes(
          fetchImpl,
          image,
          target.mapStorageAuthenticationToken,
          "tile art",
        );
        art.set(set, await readPng(bytes));
      }),
    );
  } catch (error) {
    throw new MapPictureError("That room's art could not be read. Try again in a minute.", {
      cause: error,
    });
  }
  const isShown = (x: number, y: number) => {
    const [col, row] = [x / map.tilewidth - area.x, y / map.tileheight - area.y];
    return col >= 0 && row >= 0 && col < area.width && row < area.height;
  };
  const { things, missing } = await placedThings(target, wam, isShown, fetchImpl);

  const canvas = new Canvas(area.width * map.tilewidth, area.height * map.tileheight);
  const draw = (over: boolean) =>
    drawTiles(
      canvas,
      map,
      layers.filter(({ overPeople }) => overPeople === over),
      area,
      art,
      sets,
    );
  await draw(false);
  for (const { x, y, art: piece } of things) {
    const left = Math.round(x) - area.x * map.tilewidth;
    const top = Math.round(y) - area.y * map.tileheight;
    canvas.lay(piece, left, top, piece.width, piece.height, 1, (u, v) => v * piece.width + u);
  }
  await draw(true);

  const width = area.width * tileSize;
  const height = Math.round((area.height * tileSize * map.tileheight) / map.tilewidth);
  const png = await sharp(canvas.data, {
    raw: { width: canvas.width, height: canvas.height, channels: 3 },
  })
    .resize(width, height, { kernel: "nearest", fit: "fill" })
    .png()
    .toBuffer();
  return { png, width, height, missing };
}

export interface MapOverview extends MapPicture {
  /** The image covers this rectangle in the room's original pixel coordinates. */
  bounds: { x: number; y: number; width: number; height: number };
}

/** Bound both the input work and the decoded art, not just the finished PNG. */
function overviewLayers(map: RawMap): TileLayer[] {
  const cells = map.width * map.height;
  if (
    !Number.isSafeInteger(cells) ||
    cells > 1_000_000 ||
    !Number.isSafeInteger(map.width * map.tilewidth) ||
    !Number.isSafeInteger(map.height * map.tileheight) ||
    map.tilesets.length > 128
  ) {
    throw new MapPictureError("That room is too large for a navigation picture.");
  }
  let visited = 0;
  let drawn = 0;
  let work = 0;
  const walk = (layers: RawLayer[], depth: number) => {
    if (depth > 16 || !Array.isArray(layers))
      throw new MapPictureError("That room's layers could not be drawn.");
    for (const layer of layers) {
      // Bound traversal separately: hidden layers and metadata do not draw tiles.
      if (++visited > 512)
        throw new MapPictureError("That room has too many layers for a navigation picture.");
      if (layer.visible === false || layer.opacity === 0) continue;
      const raw = layer as RawLayer & Record<string, unknown>;
      if (
        (layer.opacity !== undefined &&
          (!Number.isFinite(layer.opacity) || layer.opacity < 0 || layer.opacity > 1)) ||
        [raw["x"], raw["y"], raw["offsetx"], raw["offsety"]].some(
          (value) => value !== undefined && value !== 0,
        )
      )
        throw new MapPictureError("That room's layer positions could not be drawn.");
      if (layer.type === "group") walk(layer.layers ?? [], depth + 1);
      else if (layer.type === "tilelayer") {
        if (++drawn > 128)
          throw new MapPictureError("That room has too many layers for a navigation picture.");
        work += cells;
        if (
          work > 4_000_000 ||
          !Array.isArray(layer.data) ||
          layer.data.length > cells ||
          layer.data.some((gid) => !Number.isInteger(gid) || gid < 0 || gid > 0xffffffff) ||
          (raw["width"] !== undefined && raw["width"] !== map.width) ||
          (raw["height"] !== undefined && raw["height"] !== map.height)
        )
          throw new MapPictureError("That room's tiles could not be drawn.");
      } else if (
        layer.type === "imagelayer" ||
        (Array.isArray(raw["objects"]) &&
          raw["objects"].some((object) => object && typeof object === "object" && "gid" in object))
      )
        throw new MapPictureError("Some of that room's art could not be drawn.");
    }
  };
  walk(map.layers, 0);
  return tileLayers(map);
}

/**
 * Draw published room pixels directly onto a small canvas. A large town never
 * allocates a native-size texture just to shrink it for a phone.
 */
export async function drawMapOverview(
  target: PictureTarget,
  roomPath: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MapOverview> {
  let wam: ServedWam;
  let map: RawMap;
  let url: URL;
  try {
    wam = await fetchServedWam(target, roomPath, fetchImpl);
    ({ map, url } = await readMap(target, roomPath, wam, fetchImpl));
  } catch (error) {
    throw new MapPictureError("That room's map could not be read. Try again in a minute.", {
      cause: error,
    });
  }
  const layers = overviewLayers(map);
  const entities = Object.values((wam["entities"] ?? {}) as Record<string, unknown>);
  if (
    entities.length > 5000 ||
    !Array.isArray(wam["entityCollections"] ?? []) ||
    ((wam["entityCollections"] ?? []) as unknown[]).length > 32 ||
    entities.some((entity) => {
      if (!entity || typeof entity !== "object") return true;
      const one = entity as { x?: unknown; y?: unknown; prefabRef?: { id?: unknown } };
      return (
        !Number.isFinite(one.x) || !Number.isFinite(one.y) || typeof one.prefabRef?.id !== "string"
      );
    })
  )
    throw new MapPictureError("That room's placed art could not be drawn.");
  const bounds = {
    x: 0,
    y: 0,
    width: map.width * map.tilewidth,
    height: map.height * map.tileheight,
  };
  const scale = Math.min(1, MAX_OVERVIEW_SIDE / Math.max(bounds.width, bounds.height));
  const width = Math.max(1, Math.round(bounds.width * scale));
  const height = Math.max(1, Math.round(bounds.height * scale));
  const canvas = new Canvas(width, height, width / bounds.width, height / bounds.height);
  const area = { x: 0, y: 0, width: map.width, height: map.height };
  const budget: OverviewBudget = { bytes: 0, pixels: 0 };
  const sets = [...map.tilesets]
    .filter((set) => Number.isSafeInteger(set.firstgid) && set.firstgid > 0)
    .sort((a, b) => a.firstgid - b.firstgid);
  const used = new Set<Tileset>();
  let missing = 0;
  for (const layer of layers) {
    for (let i = 0; i < layer.data.length; i += 1) {
      const raw = layer.data[i]!;
      if (!(raw & GID_MASK)) continue;
      const set = setOf(sets, raw);
      if (set) used.add(set);
      else missing += 1;
    }
    await breathe();
  }
  const art = new Map<Tileset, Art>();
  for (const set of used) {
    try {
      if (
        [set.columns, set.tilewidth, set.tileheight].some(
          (n) => !Number.isSafeInteger(n) || n < 1,
        ) ||
        set.tilewidth !== map.tilewidth ||
        set.tileheight !== map.tileheight ||
        [set.margin ?? 0, set.spacing ?? 0].some((n) => !Number.isSafeInteger(n) || n < 0) ||
        typeof set.image !== "string"
      )
        throw new Error("unsupported tileset");
      const image = new URL(set.image, url);
      if (image.origin !== url.origin) throw new Error("tile art is kept elsewhere");
      const bytes = accountArt(
        await fetchBoundedMapStorageBytes(
          fetchImpl,
          image,
          target.mapStorageAuthenticationToken,
          "tile art",
        ),
        budget,
      );
      art.set(set, await readPng(bytes, budget));
    } catch {
      missing += 1;
    }
  }
  // A readable sheet can still name tiles outside its actual image.
  for (const layer of layers) {
    for (const raw of layer.data) {
      const set = setOf(sets, raw);
      const sheet = set && art.get(set);
      if (!set || !sheet) continue;
      const local = (raw & GID_MASK) - set.firstgid;
      const right =
        (set.margin ?? 0) +
        (local % set.columns) * (set.tilewidth + (set.spacing ?? 0)) +
        set.tilewidth;
      const bottom =
        (set.margin ?? 0) +
        Math.floor(local / set.columns) * (set.tileheight + (set.spacing ?? 0)) +
        set.tileheight;
      if (
        right > sheet.width ||
        bottom > sheet.height ||
        ((raw & FLIP_D) !== 0 && map.tilewidth !== map.tileheight)
      )
        missing += 1;
    }
    await breathe();
  }
  const placed = await placedThings(target, wam, () => true, fetchImpl, budget);
  missing += placed.missing;
  const draw = (over: boolean) =>
    drawTiles(
      canvas,
      map,
      layers.filter(({ overPeople }) => overPeople === over),
      area,
      art,
      sets,
    );
  await draw(false);
  for (const { x, y, art: piece } of placed.things) {
    canvas.lay(
      piece,
      Math.round(x),
      Math.round(y),
      piece.width,
      piece.height,
      1,
      (u, v) => v * piece.width + u,
    );
  }
  await draw(true);
  const png = await sharp(canvas.data, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
  return { png, width, height, bounds, missing };
}
