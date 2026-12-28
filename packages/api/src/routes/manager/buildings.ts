import { and, asc, eq, schema, type Db } from "@manytowns/db";
import {
  validateBuildingRecord,
  type BuildingRecord,
} from "@manytowns/wa-maps/packs/building-bands.ts";
import {
  buildingClash,
  buildingParts,
  facadeFitError,
} from "@manytowns/wa-maps/packs/building-footprint.ts";
import {
  buildingDoorPrefabs,
  buildingSignPrefabs,
  buildingWindowPrefabs,
} from "@manytowns/wa-maps/packs/prop-prefabs.ts";
import { builtMapPath } from "@manytowns/wa-maps/src/plan/built-paths.ts";
import { townSlug } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import { formValue } from "./registry.ts";
import {
  loadWorldMaterialToggles,
  resolveMaterialFamilies,
  buildingMaterialCatalog,
} from "./materials.ts";

/**
 * Building-records manager domain. Staff place buildings
 * into a room; each placement is a BuildingRecord (shape + validation in
 * wa-maps packs/building-bands.ts) persisted to room_buildings. Writes are
 * validated against the code catalog AND the room's world enabled-family set,
 * so a family a world disabled can't be placed there.
 */

export interface StoredBuilding extends BuildingRecord {
  id: string;
  roomId: string;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A room the manager can target, with its world (for the enabled-family gate). */
export interface BuildingRoom {
  id: string;
  worldId: string;
  path: string;
  name: string;
}

interface BuildingRow {
  id: string;
  roomId: string;
  kind: string;
  x: number;
  y: number;
  width: number;
  depth: number;
  roofRecipe: string | null;
  roofFamily: string;
  floors: unknown;
  storefront: string | null;
  door: unknown;
  windows: unknown;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function buildingKind(value: unknown): BuildingRecord["kind"] {
  return value === "mansard" || value === "timber" ? value : "banded";
}

/** DB row → validated record shape (kind/floors are text/jsonb in the column). */
function rowToStored(row: BuildingRow): StoredBuilding {
  return {
    id: row.id,
    roomId: row.roomId,
    createdBy: row.createdBy ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    kind: buildingKind(row.kind),
    x: row.x,
    y: row.y,
    width: row.width,
    depth: row.depth,
    ...(row.roofRecipe ? { roofRecipe: row.roofRecipe } : {}),
    roofFamily: row.roofFamily,
    floors: Array.isArray(row.floors) ? (row.floors as { family: string }[]) : [],
    ...(row.storefront ? { storefront: row.storefront } : {}),
    ...(isDoor(row.door) ? { door: row.door } : {}),
    ...(isWindows(row.windows) ? { windows: row.windows } : {}),
  };
}

function isDoor(value: unknown): value is NonNullable<BuildingRecord["door"]> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { prefab?: unknown }).prefab === "string" &&
    Number.isInteger((value as { col?: unknown }).col) &&
    ["undefined", "string"].includes(typeof (value as { sign?: unknown }).sign)
  );
}

function isWindows(value: unknown): value is { prefab: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { prefab?: unknown }).prefab === "string"
  );
}

export interface BuildingsAdminService {
  loadRooms(): Promise<BuildingRoom[]>;
  loadRoom(roomId: string): Promise<BuildingRoom | undefined>;
  loadBuildings(roomId: string): Promise<StoredBuilding[]>;
  /** The world's enabled families as namespaced ids ("roof:slate-mauve", …). */
  enabledFamilies(worldId: string): Promise<ReadonlySet<string>>;
  create(roomId: string, record: BuildingRecord, actor: string): Promise<void>;
  /** Full-record replace under the same validation gates as create. */
  update(roomId: string, buildingId: string, record: BuildingRecord, actor: string): Promise<void>;
  remove(roomId: string, buildingId: string): Promise<void>;
}

export function createBuildingsAdminService(db: Db): BuildingsAdminService {
  const loadRoom = async (roomId: string): Promise<BuildingRoom | undefined> => {
    const [room] = await db
      .select({
        id: schema.rooms.id,
        worldId: schema.rooms.worldId,
        path: schema.rooms.path,
        name: schema.rooms.name,
      })
      .from(schema.rooms)
      .where(eq(schema.rooms.id, roomId))
      .limit(1);
    return room;
  };
  const enabledFamilies = async (worldId: string): Promise<ReadonlySet<string>> => {
    const resolved = resolveMaterialFamilies(
      buildingMaterialCatalog(),
      await loadWorldMaterialToggles(db, worldId),
    );
    return new Set(resolved.filter((f) => f.enabled).map((f) => f.id));
  };
  return {
    loadRooms: () =>
      db
        .select({
          id: schema.rooms.id,
          worldId: schema.rooms.worldId,
          path: schema.rooms.path,
          name: schema.rooms.name,
        })
        .from(schema.rooms)
        .orderBy(asc(schema.rooms.path)),
    loadRoom,
    loadBuildings: async (roomId) =>
      (
        await db
          .select()
          .from(schema.roomBuildings)
          .where(eq(schema.roomBuildings.roomId, roomId))
          .orderBy(asc(schema.roomBuildings.createdAt))
      ).map((row) => rowToStored(row as unknown as BuildingRow)),
    enabledFamilies,
    create: async (roomId, record, actor) => {
      await db.insert(schema.roomBuildings).values({
        roomId,
        kind: record.kind,
        x: record.x,
        y: record.y,
        width: record.width,
        depth: record.depth,
        roofRecipe: record.roofRecipe ?? null,
        roofFamily: record.roofFamily,
        floors: record.floors,
        storefront: record.storefront ?? null,
        door: record.door ?? null,
        windows: record.windows ?? null,
        createdBy: actor,
      });
    },
    update: async (roomId, buildingId, record, actor) => {
      await db
        .update(schema.roomBuildings)
        .set({
          kind: record.kind,
          x: record.x,
          y: record.y,
          width: record.width,
          depth: record.depth,
          roofRecipe: record.roofRecipe ?? null,
          roofFamily: record.roofFamily,
          floors: record.floors,
          storefront: record.storefront ?? null,
          door: record.door ?? null,
          windows: record.windows ?? null,
          // createdBy stays: it records origin; updatedAt records the edit.
          updatedAt: new Date(),
        })
        .where(
          and(eq(schema.roomBuildings.roomId, roomId), eq(schema.roomBuildings.id, buildingId)),
        );
      void actor;
    },
    remove: async (roomId, buildingId) => {
      await db
        .delete(schema.roomBuildings)
        .where(
          and(eq(schema.roomBuildings.roomId, roomId), eq(schema.roomBuildings.id, buildingId)),
        );
    },
  };
}

export interface BuildingForm {
  roomId?: unknown;
  kind?: unknown;
  x?: unknown;
  y?: unknown;
  width?: unknown;
  depth?: unknown;
  roofRecipe?: unknown;
  roofFamily?: unknown;
  /** Separate mansard-family select; chosen when kind === "mansard". */
  roofFamilyMansard?: unknown;
  floors?: unknown;
  storefront?: unknown;
  doorPrefab?: unknown;
  doorCol?: unknown;
  doorSign?: unknown;
  windowPrefab?: unknown;
}

function intField(value: unknown): number {
  const parsed = Number.parseInt(formValue(value) ?? "", 10);
  return Number.isSafeInteger(parsed) ? parsed : Number.NaN;
}

export interface NormalizedBuildingForm {
  roomId: string;
  record: BuildingRecord;
}

/**
 * Normalize a manager building form into a record. Floors arrive as repeated
 * `floors` keys (bottom-first), each a wall-family id — the manager scope's
 * array-preserving parser keeps their order; a single floor arrives as a
 * plain string. An empty storefront value means "no storefront".
 */
export function normalizeBuildingForm(body: BuildingForm): NormalizedBuildingForm {
  const kind = buildingKind(formValue(body.kind));
  const rawFloors = Array.isArray(body.floors)
    ? body.floors
    : body.floors === undefined
      ? []
      : [body.floors];
  const floors = rawFloors
    .filter((f): f is string => typeof f === "string" && f.length > 0)
    .map((family) => ({ family }));
  const roofRecipe = formValue(body.roofRecipe)?.trim();
  const storefront = formValue(body.storefront)?.trim();
  const roofFamily =
    (kind === "mansard" ? formValue(body.roofFamilyMansard) : formValue(body.roofFamily))?.trim() ||
    "";
  const doorPrefab = formValue(body.doorPrefab)?.trim();
  const doorCol = intField(body.doorCol);
  const doorSign = formValue(body.doorSign)?.trim();
  const windowPrefab = formValue(body.windowPrefab)?.trim();
  const record: BuildingRecord = {
    kind,
    x: intField(body.x),
    y: intField(body.y),
    width: intField(body.width),
    depth: intField(body.depth),
    ...(kind !== "mansard" && roofRecipe ? { roofRecipe } : {}),
    roofFamily,
    floors,
    ...(storefront ? { storefront } : {}),
    ...(doorPrefab
      ? {
          door: {
            prefab: doorPrefab,
            col: Number.isNaN(doorCol) ? -1 : doorCol,
            ...(doorSign ? { sign: doorSign } : {}),
          },
        }
      : {}),
    ...(windowPrefab ? { windows: { prefab: windowPrefab } } : {}),
  };
  return { roomId: formValue(body.roomId)?.trim() || "", record };
}

const MAX_BUILDING_WIDTH = 100;
const MAX_BUILDING_FLOORS = 10;

/** Validate a normalized record against the catalog + the world's enabled set. */
export function validateForWorld(
  record: BuildingRecord,
  enabled: ReadonlySet<string>,
): string | null {
  if (!Number.isInteger(record.x) || !Number.isInteger(record.y)) {
    return "footprint position must be whole tiles";
  }
  // The grammar sets no ceiling, and every tile of a building is worked out
  // when it is checked.
  if (record.width > MAX_BUILDING_WIDTH || record.floors.length > MAX_BUILDING_FLOORS) {
    return `a building can be at most ${MAX_BUILDING_WIDTH} tiles wide and ${MAX_BUILDING_FLOORS} floors high`;
  }
  const grammar = validateBuildingRecord(record, enabled);
  if (grammar) return grammar;
  const door = record.door && buildingDoorPrefabs().find((d) => d.name === record.door?.prefab);
  if (record.door && !door) return `unknown door "${record.door.prefab}"`;
  const sign = record.door?.sign;
  if (sign && !buildingSignPrefabs().some((s) => s.name === sign)) return `unknown sign "${sign}"`;
  // Window placement is derived (buildingWindowLayout), and a facade too
  // narrow for the style simply places zero windows.
  const window =
    record.windows && buildingWindowPrefabs().find((w) => w.name === record.windows?.prefab);
  if (record.windows && !window) return `unknown window style "${record.windows.prefab}"`;
  return facadeFitError(record, door, window);
}

/**
 * The compiler consumes building records for exactly these room paths
 * (build-lib.ts: the sandbox pass). A placement saved
 * anywhere else is a silent no-op at release time, so the studio refuses it.
 * The town left this list when it became a map on the Maps page: its rows only
 * feed releases until the town is first put in the game from there.
 * Mirrors a compiler truth the registry cannot express yet — if a third
 * consumer lands in build-lib, add it here (the route test pins this list).
 */
export const BUILDINGS_CAPABLE_PATHS: ReadonlySet<string> = new Set([
  "maps/sandbox/build-sandbox.wam",
]);

/** The room a placement is checked against; null when map storage is unreachable. */
export type RoomGround = { cols: number; rows: number; tones: string } | null;

/**
 * Whether the building, walls and roof and all, stands inside the map and
 * clear of anything solid. The release build stops on the first and either
 * stops or buries scenery on the second.
 *
 * `ground: null` (map storage unreachable) degrades to the checks that need no
 * room data rather than bricking placement on a storage blip. `replacing` is
 * the building being edited: the map still shows its old walls as blocked.
 */
export function placementContextError(
  record: BuildingRecord,
  ground: RoomGround,
  replacing?: BuildingRecord,
): string | null {
  if (record.x < 0 || record.y < 0) return "footprint must not start outside the map";
  if (ground && (record.x + record.width > ground.cols || record.y + record.depth > ground.rows)) {
    return `footprint leaves the ${ground.cols}×${ground.rows} map`;
  }
  const parts = buildingParts(record);
  const cells = parts.flatMap((part) => [...part.below, ...part.above]);
  const top = cells.reduce((row, cell) => Math.min(row, cell.y), 0);
  if (top < 0) {
    return (
      `the building rises ${record.y + record.depth - top} rows and would pass the map's top ` +
      `edge; move the footprint ${-top} rows south`
    );
  }
  if (cells.some((cell) => cell.x < 0 || (ground && cell.x >= ground.cols))) {
    return "a mansard roof overhangs one column per side; move it off the map edge";
  }
  if (!ground) return null;
  const own = new Set(
    (replacing ? buildingParts(replacing) : [])
      .flatMap((part) => part.solid)
      .map((cell) => `${cell.x},${cell.y}`),
  );
  for (const cell of parts.flatMap((part) => part.solid)) {
    if (own.has(`${cell.x},${cell.y}`)) continue;
    if (ground.tones.charAt(cell.y * ground.cols + cell.x) === "3") {
      return `the walls would cover a blocked cell at (${cell.x}, ${cell.y})`;
    }
  }
  return null;
}

/** Why the record cannot stand with a building already saved in the room. */
export function neighbourError(
  record: BuildingRecord,
  neighbours: readonly BuildingRecord[],
): string | null {
  for (const other of neighbours) {
    const clash = buildingClash(record, other);
    if (!clash) continue;
    const which = `the ${other.width}×${other.depth} building at (${other.x},${other.y})`;
    return clash === "ground"
      ? `it overlaps ${which}, counting the walls that rise behind each footprint`
      : `it stands too close to ${which}: their roofs would cut through each other`;
  }
  return null;
}

export interface PlacementRequest {
  room: BuildingRoom;
  record: BuildingRecord;
  /** The world's enabled material families. */
  enabled: ReadonlySet<string>;
  /** Every building saved in the room, the one being edited included. */
  stored: readonly StoredBuilding[];
  ground: RoomGround;
  /** The saved building this record replaces. */
  editingId?: string;
}

/**
 * The one gate a placement passes, from the manager's studio and from the
 * in-game constructor alike. Everything the release build would throw on is
 * refused here with a reason; null means it can be saved.
 */
export function placementError(request: PlacementRequest): string | null {
  const { room, record, enabled, stored, ground, editingId } = request;
  if (room.path === builtMapPath(townSlug())) {
    return `${room.name}'s buildings are placed on the Maps page now`;
  }
  if (!BUILDINGS_CAPABLE_PATHS.has(room.path)) {
    // A save here would sit in the registry and never appear in any release.
    return `no release build consumes buildings for ${room.path}; pick a buildings-capable room`;
  }
  const replacing = stored.find((b) => b.id === editingId);
  return (
    validateForWorld(record, enabled) ??
    placementContextError(record, ground, replacing) ??
    neighbourError(
      record,
      stored.filter((b) => b !== replacing),
    )
  );
}
