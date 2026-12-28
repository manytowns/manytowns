import type { ApiConfig } from "../../config.ts";
import {
  MANSARD_FAMILIES,
  MANSARD_SCAFFOLD,
  minBuildingWidth,
  roofBodyRows,
  ROOF_FAMILIES,
  ROOF_RECIPES,
  STOREFRONT_FAMILIES,
  STOREFRONT_ROWS,
  WALL_VICTORIAN,
  validateBuildingRecord,
} from "@manytowns/wa-maps/packs/building-bands.ts";
import { buildingShape, type BuildingShape } from "@manytowns/wa-maps/packs/building-footprint.ts";
import {
  TIMBER_RECIPES,
  TIMBER_ROOF_FAMILIES,
  TIMBER_WALL_FAMILIES,
  type TimberRecipe,
} from "@manytowns/wa-maps/packs/timber-buildings.ts";
import {
  buildingDoorPrefabs,
  buildingSignPrefabs,
  buildingWindowPrefabs,
  type FacadePiece,
} from "@manytowns/wa-maps/packs/prop-prefabs.ts";
import { MATERIAL_SWATCH_INDEX, type MaterialSwatchRect } from "./material-swatches.generated.ts";
import type { StoredBuilding } from "./buildings.ts";

/**
 * Server-side data for the Buildings studio (Option B, R-audit flagship).
 *
 * Three jobs: hand the placement canvas the room's REAL map (tile layers plus
 * proxied tileset images, fetched over the compose network from map-storage —
 * the client renders the actual art and never sees internal paths), reduce
 * the same layers to a per-cell tone fallback, and assemble the studio's
 * config payload — enabled material families with their swatch-atlas rects,
 * the room's existing placements, and the exact stamp metrics the band
 * grammar uses so the ghosted frontage matches what the compiler will build.
 */

const ROOM_PATH = /^(?:maps|built)\/[A-Za-z0-9_\-./]+\.wam$/u;
const MAX_MAP_DIMENSION = 200;
const MAX_MAP_BYTES = 8 * 1024 * 1024;
const MAX_TILESETS = 64;
const TMJ_CACHE_TTL_MS = 60_000;

interface TmjTileset {
  firstgid?: unknown;
  image?: unknown;
  source?: unknown;
  columns?: unknown;
  tilecount?: unknown;
  tilewidth?: unknown;
  tileheight?: unknown;
  imagewidth?: unknown;
  imageheight?: unknown;
  margin?: unknown;
  spacing?: unknown;
}

interface TmjLayer {
  type?: unknown;
  visible?: unknown;
  name?: unknown;
  data?: unknown;
  layers?: unknown;
}

interface FetchedTmj {
  cols: number;
  rows: number;
  tileWidth: number;
  tileHeight: number;
  layers: { name: string; data: number[] }[];
  tilesets: {
    firstgid: number;
    columns: number;
    tileWidth: number;
    tileHeight: number;
    margin: number;
    spacing: number;
    image: string;
  }[];
  /** Absolute TMJ URL, for resolving tileset image paths. */
  tmjUrl: string;
}

export interface RoomRenderTileset {
  firstgid: number;
  columns: number;
  tileWidth: number;
  tileHeight: number;
  /** Anti-bleed gutters: source pitch is tile size + spacing, offset by margin. */
  margin: number;
  spacing: number;
  /** Index into the room-tileset proxy, never an internal path. */
  imageIndex: number;
}

export interface RoomRender {
  cols: number;
  rows: number;
  tileWidth: number;
  layers: { name: string; data: number[] }[];
  tilesets: RoomRenderTileset[];
  /** One digit per cell, row-major: 0 empty, 1 ground, 2 structure, 3 blocked. */
  tones: string;
}

function boundedJson(response: Response): Promise<unknown> | null {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_MAP_BYTES) return null;
  return response.json() as Promise<unknown>;
}

/** Shown tile layers in draw order, recursing Tiled group layers (mainstreet nests
 * its layers in groups — a top-level-only walk sees none of them). Hidden ones
 * stay out: the morning and evening shadows would lie on top of the noon ones. */
function flattenTileLayers(layers: unknown, cells: number): { name: string; data: number[] }[] {
  const out: { name: string; data: number[] }[] = [];
  const walk = (list: unknown): void => {
    if (!Array.isArray(list)) return;
    for (const layer of list as TmjLayer[]) {
      if (layer.visible === false) continue;
      if (layer.type === "group") {
        walk(layer.layers);
      } else if (
        layer.type === "tilelayer" &&
        Array.isArray(layer.data) &&
        layer.data.length === cells &&
        (layer.data as unknown[]).every((v) => typeof v === "number")
      ) {
        out.push({
          name: typeof layer.name === "string" ? layer.name : "",
          data: layer.data as number[],
        });
      }
    }
  };
  walk(layers);
  return out;
}

const tmjCache = new Map<string, { expires: number; value: FetchedTmj | null }>();

/** Test seam: the cache is process-global, so suites must reset it. */
export function clearStudioTmjCache(): void {
  tmjCache.clear();
}

async function fetchTmj(config: ApiConfig, roomPath: string): Promise<FetchedTmj | null> {
  if (!ROOM_PATH.test(roomPath) || roomPath.includes("..")) return null;
  if (typeof config.internalMapStorageUrl !== "string" || !config.internalMapStorageUrl) {
    return null;
  }
  const cached = tmjCache.get(roomPath);
  if (cached && cached.expires > Date.now()) return cached.value;
  const value = await fetchTmjUncached(config, roomPath);
  tmjCache.set(roomPath, { expires: Date.now() + TMJ_CACHE_TTL_MS, value });
  return value;
}

async function fetchTmjUncached(config: ApiConfig, roomPath: string): Promise<FetchedTmj | null> {
  const base = config.internalMapStorageUrl.replace(/\/+$/u, "");
  let internalOrigin: string;
  try {
    internalOrigin = new URL(base).origin;
  } catch {
    return null;
  }
  try {
    const wamRes = await fetch(`${base}/${roomPath}`, { signal: AbortSignal.timeout(8000) });
    if (!wamRes.ok) return null;
    const wam = (await boundedJson(wamRes)) as { mapUrl?: unknown } | null;
    if (!wam || typeof wam.mapUrl !== "string" || !wam.mapUrl) return null;
    // Resolve against the WAM's own location; refuse anything that leaves the
    // internal map-storage origin (a crafted WAM must not turn this into SSRF).
    const tmjUrl = new URL(wam.mapUrl, `${base}/${roomPath}`);
    if (tmjUrl.origin !== internalOrigin) return null;
    const tmjRes = await fetch(tmjUrl, { signal: AbortSignal.timeout(8000) });
    if (!tmjRes.ok) return null;
    const tmj = (await boundedJson(tmjRes)) as {
      width?: unknown;
      height?: unknown;
      tilewidth?: unknown;
      tileheight?: unknown;
      layers?: unknown;
      tilesets?: unknown;
    } | null;
    if (!tmj) return null;
    const cols = Number(tmj.width);
    const rows = Number(tmj.height);
    const tileWidth = Number(tmj.tilewidth);
    const tileHeight = Number(tmj.tileheight);
    if (
      !Number.isInteger(cols) ||
      !Number.isInteger(rows) ||
      cols < 1 ||
      rows < 1 ||
      cols > MAX_MAP_DIMENSION ||
      rows > MAX_MAP_DIMENSION ||
      !Number.isInteger(tileWidth) ||
      tileWidth < 1 ||
      tileWidth > 128
    ) {
      return null;
    }
    const layers = flattenTileLayers(tmj.layers, cols * rows);
    if (!layers.length) return null;
    const tilesets = (Array.isArray(tmj.tilesets) ? (tmj.tilesets as TmjTileset[]) : [])
      .filter(
        (t) =>
          Number.isInteger(t.firstgid) &&
          typeof t.image === "string" &&
          t.image.endsWith(".png") &&
          !t.source &&
          Number.isInteger(t.columns) &&
          Number(t.columns) > 0,
      )
      .slice(0, MAX_TILESETS)
      .map((t) => ({
        firstgid: t.firstgid as number,
        columns: t.columns as number,
        tileWidth: Number.isInteger(t.tilewidth) ? (t.tilewidth as number) : tileWidth,
        tileHeight: Number.isInteger(t.tileheight)
          ? (t.tileheight as number)
          : Number.isInteger(tileHeight)
            ? tileHeight
            : tileWidth,
        margin: Number.isInteger(t.margin) ? (t.margin as number) : 0,
        spacing: Number.isInteger(t.spacing) ? (t.spacing as number) : 0,
        image: t.image as string,
      }));
    return {
      cols,
      rows,
      tileWidth,
      tileHeight: Number.isInteger(tileHeight) ? tileHeight : tileWidth,
      layers,
      tilesets,
      tmjUrl: tmjUrl.href,
    };
  } catch {
    return null;
  }
}

function blockedLayer(name: string): boolean {
  return /collision|wall|block/iu.test(name);
}

function tonesFor(tmj: FetchedTmj): string {
  const tones = new Uint8Array(tmj.cols * tmj.rows);
  for (const layer of tmj.layers) {
    const blocked = blockedLayer(layer.name);
    for (let i = 0; i < tones.length; i++) {
      if (!layer.data[i]) continue;
      if (blocked) {
        tones[i] = 3;
      } else if (tones[i] === 0) {
        tones[i] = 1;
      } else if (tones[i] === 1) {
        tones[i] = 2;
      }
    }
  }
  return Array.from(tones).join("");
}

/**
 * The studio's placement backdrop: the room's tile layers + tileset handles
 * (image paths stay server-side; the client fetches them by index through the
 * room-tileset proxy). Fail-soft: null means the studio draws a plain grid.
 */
export async function fetchRoomRender(
  config: ApiConfig,
  roomPath: string,
): Promise<RoomRender | null> {
  const tmj = await fetchTmj(config, roomPath);
  if (!tmj) return null;
  return {
    cols: tmj.cols,
    rows: tmj.rows,
    tileWidth: tmj.tileWidth,
    layers: tmj.layers,
    tilesets: tmj.tilesets.map((t, imageIndex) => ({
      firstgid: t.firstgid,
      columns: t.columns,
      tileWidth: t.tileWidth,
      tileHeight: t.tileHeight,
      margin: t.margin,
      spacing: t.spacing,
      imageIndex,
    })),
    tones: tonesFor(tmj),
  };
}

/**
 * Resolve one tileset image for the proxy route. Re-derives everything from
 * the room path (stateless across processes; the 60s TMJ cache absorbs the
 * per-image re-reads) and enforces the same internal-origin boundary.
 */
export async function resolveRoomTilesetImage(
  config: ApiConfig,
  roomPath: string,
  imageIndex: number,
): Promise<Response | null> {
  const tmj = await fetchTmj(config, roomPath);
  if (!tmj || !Number.isInteger(imageIndex)) return null;
  const tileset = tmj.tilesets[imageIndex];
  if (!tileset) return null;
  let imageUrl: URL;
  try {
    imageUrl = new URL(tileset.image, tmj.tmjUrl);
  } catch {
    return null;
  }
  if (imageUrl.origin !== new URL(tmj.tmjUrl).origin) return null;
  if (!imageUrl.pathname.endsWith(".png")) return null;
  try {
    const res = await fetch(imageUrl, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_MAP_BYTES) return null;
    return res;
  } catch {
    return null;
  }
}

export interface StudioFamily {
  id: string;
  name: string;
  /** Swatch-atlas rect for this family, when the generated atlas carries one. */
  rect?: { x: number; y: number; w: number; h: number };
}

/** A cabin recipe as the constructors offer it. */
export interface TimberRecipeOption {
  id: string;
  name: string;
  minWidth: number;
  /** Gables that fill the front only come in even widths. */
  evenWidth: boolean;
  /** False for the open pavilion, which has nothing to hang a door on. */
  walls: boolean;
}

export function timberRecipeOptions(): TimberRecipeOption[] {
  return Object.values<TimberRecipe>(TIMBER_RECIPES).map((r) => ({
    id: r.id,
    name: r.name,
    minWidth: r.minWidth,
    evenWidth: Boolean(r.pitch && !r.hallRows),
    walls: r.wallRows > 0,
  }));
}

export interface StudioConfigPayload {
  roomId: string;
  roomPath: string;
  placements: {
    kind: "banded" | "mansard" | "timber";
    x: number;
    y: number;
    width: number;
    depth: number;
    roofRecipe?: string;
    roofFamily: string;
    floors: string[];
    storefront?: string;
    door?: { prefab: string; col: number; sign?: string };
    windows?: { prefab: string };
    /** A cabin's outline, which its recipe decides; brick is drawn from `stamp`. */
    shape?: BuildingShape;
  }[];
  families: {
    roof: StudioFamily[];
    mansard: StudioFamily[];
    wall: StudioFamily[];
    storefront: StudioFamily[];
    timberRoof: StudioFamily[];
    timberWall: StudioFamily[];
  };
  /** Facade door catalog (wall-mount prefabs) with dimensions + swatch rects. */
  doors: (FacadePiece & { rect?: MaterialSwatchRect })[];
  /** The boards that can hang over a brick building's door. */
  signs: { name: string }[];
  /** Facade window-style catalog, same shape as doors. */
  windows: (FacadePiece & { rect?: MaterialSwatchRect })[];
  constraints: {
    recipes: { id: string; name: string; minWidth: number; maxWidth: number | null }[];
    timber: TimberRecipeOption[];
    mansardMinWidth: number;
    maxUpperFloors: number;
    maxDepth: number;
  };
  /** The compiler's real stamp metrics, so the ghost matches the build. */
  stamp: {
    rowsPerFloor: number;
    storefrontRows: number;
    /** Roof rows by recipe id; `finial` adds one row only at odd widths. */
    roofRows: Record<string, { rows: number; finial: boolean }>;
    mansardRoofRows: number;
  };
  /** Prior submission to restore after a validation error (P10). */
  restore?: Record<string, unknown>;
}

function withRects(
  items: readonly { id: string; name: string }[],
  enabled: ReadonlySet<string>,
  namespace: string,
): StudioFamily[] {
  return items
    .filter((item) => enabled.has(`${namespace}:${item.id}`))
    .map((item) => {
      const rect = MATERIAL_SWATCH_INDEX[`${namespace}:${item.id}`];
      return rect ? { id: item.id, name: item.name, rect } : { id: item.id, name: item.name };
    });
}

/**
 * Cabin families, each cropped to its own material: their swatch cells are a
 * whole cabin front, 4 tiles by 6, roof above and wall below.
 */
function withTimberRects(
  items: readonly { id: string; name: string }[],
  enabled: ReadonlySet<string>,
  namespace: "roof" | "wall",
): StudioFamily[] {
  const [dx, dy] = namespace === "roof" ? [0, 32] : [32, 128];
  return withRects(items, enabled, namespace).map((family) =>
    family.rect
      ? { ...family, rect: { x: family.rect.x + dx, y: family.rect.y + dy, w: 64, h: 64 } }
      : family,
  );
}

function withPrefabRects(
  items: readonly FacadePiece[],
  namespace: "door" | "window",
): (FacadePiece & { rect?: MaterialSwatchRect })[] {
  return items.map((item) => {
    const rect = MATERIAL_SWATCH_INDEX[`${namespace}:${item.name}`];
    return rect ? { ...item, rect } : { ...item };
  });
}

/** The studio caps a building at ground + this many upper floors. */
export const STUDIO_MAX_UPPER_FLOORS = 3;
export const STUDIO_MAX_DEPTH = 10;

export function studioConfigPayload(
  roomId: string,
  roomPath: string,
  buildings: readonly StoredBuilding[],
  enabled: ReadonlySet<string>,
  restore?: Record<string, unknown>,
): StudioConfigPayload {
  return {
    roomId,
    roomPath,
    placements: buildings.map((b) => ({
      kind: b.kind,
      x: b.x,
      y: b.y,
      width: b.width,
      depth: b.depth,
      ...(b.roofRecipe ? { roofRecipe: b.roofRecipe } : {}),
      roofFamily: b.roofFamily,
      floors: b.floors.map((f) => f.family),
      ...(b.storefront ? { storefront: b.storefront } : {}),
      ...(b.door ? { door: b.door } : {}),
      ...(b.windows ? { windows: b.windows } : {}),
      ...(b.kind === "timber" && !validateBuildingRecord(b) ? { shape: buildingShape(b) } : {}),
    })),
    families: {
      roof: withRects(ROOF_FAMILIES, enabled, "roof"),
      mansard: withRects(MANSARD_FAMILIES, enabled, "roof"),
      wall: withRects(WALL_VICTORIAN.families, enabled, "wall"),
      storefront: withRects(STOREFRONT_FAMILIES, enabled, "storefront"),
      timberRoof: withTimberRects(TIMBER_ROOF_FAMILIES, enabled, "roof"),
      timberWall: withTimberRects(TIMBER_WALL_FAMILIES, enabled, "wall"),
    },
    doors: withPrefabRects(buildingDoorPrefabs(), "door"),
    signs: buildingSignPrefabs().map(({ name }) => ({ name })),
    windows: withPrefabRects(buildingWindowPrefabs(), "window"),
    constraints: {
      recipes: ROOF_RECIPES.filter((r) => !r.experimental && !r.flat).map((r) => ({
        id: r.id,
        name: r.name,
        minWidth: r.minWidth,
        maxWidth: r.maxWidth ?? null,
      })),
      timber: timberRecipeOptions(),
      mansardMinWidth: minBuildingWidth("mansard"),
      maxUpperFloors: STUDIO_MAX_UPPER_FLOORS,
      maxDepth: STUDIO_MAX_DEPTH,
    },
    stamp: stampMetrics(),
    ...(restore ? { restore } : {}),
  };
}

/** The compiler's real band heights, for the client's drawing of brick
 * buildings. Whether a placement is allowed is the server's answer alone. */
export function stampMetrics(): StudioConfigPayload["stamp"] {
  return {
    rowsPerFloor: WALL_VICTORIAN.rowsPerFloor,
    storefrontRows: STOREFRONT_ROWS,
    roofRows: Object.fromEntries(
      ROOF_RECIPES.map((r) => [
        r.id,
        {
          rows: roofBodyRows(r, 4).length,
          finial: r.rows.some((row) => row.role === "finial"),
        },
      ]),
    ),
    mansardRoofRows: MANSARD_SCAFFOLD.length,
  };
}
