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
  /** Things placed in the area whose art could not be read, so they are not in the picture. */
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

async function readPng(bytes: Buffer): Promise<Art> {
  const { data, info } = await sharp(bytes, { limitInputPixels: MAX_ART_PIXELS })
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
    const endX = Math.min(width, this.width - left);
    const endY = Math.min(height, this.height - top);
    for (let y = Math.max(0, -top); y < endY; y += 1) {
      for (let x = Math.max(0, -left); x < endX; x += 1) {
        const source = from(x, y) * 4;
        const alpha = ((art.data[source + 3] ?? 0) * opacity) / 255;
        if (alpha === 0) continue;
        const at = ((top + y) * this.width + left + x) * 3;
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
  if (whole.some((n) => !Number.isInteger(n) || n < 1) || !Array.isArray(map.layers)) {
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
    }
    await breathe();
  }
}

function setOf(sets: readonly Tileset[], raw: number): Tileset | undefined {
  const gid = raw & GID_MASK;
  return gid ? sets.findLast(({ firstgid }) => firstgid <= gid) : undefined;
}

/** Reads art kept by our own map storage, or by the game client, and nowhere else. */
function artReader(target: PictureTarget, fetchImpl: typeof fetch) {
  const root = mapStorageRoot(target);
  const maps = new URL(target.publicMapStorageUrl).origin;
  const play = new URL(target.playUrl).origin;
  return async (url: URL): Promise<Buffer> => {
    if (url.origin === maps || url.origin === root.origin) {
      return fetchBoundedMapStorageBytes(
        fetchImpl,
        new URL(url.pathname + url.search, root),
        target.mapStorageAuthenticationToken,
        "placed art",
      );
    }
    if (url.origin !== play) throw new Error("placed art is kept elsewhere");
    const response = await fetchImpl(url, {
      redirect: "error",
      signal: AbortSignal.timeout(PLAY_DEADLINE_MS),
    });
    if (!response.ok) throw new Error(`placed art returned HTTP ${response.status}`);
    return boundedResponseBytes(response, "placed art");
  };
}

/** What stands in the room, back to front. */
async function placedThings(
  target: PictureTarget,
  wam: ServedWam,
  isShown: (x: number, y: number) => boolean,
  fetchImpl: typeof fetch,
): Promise<{ things: Placed[]; missing: number }> {
  const entities = Object.values((wam["entities"] ?? {}) as Record<string, unknown>) as {
    x: number;
    y: number;
    prefabRef: { id: string };
  }[];
  if (entities.length === 0) return { things: [], missing: 0 };
  const read = artReader(target, fetchImpl);
  // By id alone, as the game does: a set of props may change its name, and ids are one of a kind.
  const prefabs = new Map<string, { url: URL; depthOffset: number }>();
  await Promise.all(
    ((wam["entityCollections"] ?? []) as { url: string }[]).map(async ({ url }) => {
      try {
        const base = new URL(url);
        const file = JSON.parse((await read(base)).toString("utf8")) as {
          collectionName: string;
          collection: Prefab[];
        };
        for (const prefab of file.collection) {
          const id =
            prefab.id ??
            [file.collectionName, prefab.name, prefab.color, prefab.direction].join(":");
          prefabs.set(id, {
            url: new URL(prefab.imagePath, base),
            depthOffset: prefab.depthOffset ?? 0,
          });
        }
      } catch {
        // Its things are counted as missing below.
      }
    }),
  );
  const drawings = new Map<string, Promise<Art | null>>();
  const drawing = (url: URL) => {
    const known = drawings.get(url.href);
    if (known) return known;
    const art = read(url)
      .then(readPng)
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
