import { createDb, eq, schema } from "@manytowns/db";
import { validateBuildingRecord, type BuildingRecord } from "../packs/building-bands.ts";
import { townSlug, type MapPlan } from "./plan/map-plan.ts";
import { readMapPlan } from "./plan/read-plan.ts";

/** Set to 1 for an asset-only local build with no platform database. */
export const ALLOW_MISSING_DB_ENV = "WA_MAPS_ALLOW_MISSING_DB";

/**
 * The build's impure dependencies: the town's saved map
 * (`fetchTown`) and the `room_buildings` table. The constructor writes records via the admin API;
 * the deploy build reads them here and hands them to buildAllRooms, which
 * stamps each into its room. Isolated so the pure build
 * steps carry no db import.
 *
 * Production fails closed on a DB it can't
 * read (the WA_MAPS_ALLOW_MISSING_DB escape hatch returns none for an
 * asset-only local build). But a single MALFORMED record is skipped with a
 * warning, never fatal — one bad row must not strip every other building from
 * the deploy. The manager validated on write; this is defence against drift
 * (a family retired from the code catalog after a record was stored).
 */
export interface FetchRoomBuildingsOptions {
  allowUnavailableDatabase?: boolean;
}

export interface BuildingRow {
  path: string;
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
}

/**
 * Every CONTENT column of room_buildings, projected verbatim into the build.
 * The schema-parity test locks this list to the table definition: when a
 * column is added there, the build fails loud here until it is projected and
 * carried by rowToRecord. This list once silently omitted `door`/`windows`,
 * which shipped a release build of blank facades and zero interiors — the
 * studio validated and stored fields the deploy never read.
 */
export const ROOM_BUILDING_CONTENT_COLUMNS = [
  "kind",
  "x",
  "y",
  "width",
  "depth",
  "roofRecipe",
  "roofFamily",
  "floors",
  "storefront",
  "door",
  "windows",
] as const;

/** Table columns that are storage/audit metadata, never build content. */
export const ROOM_BUILDING_META_COLUMNS = [
  "id",
  "roomId",
  "createdBy",
  "createdAt",
  "updatedAt",
] as const;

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

function rowToRecord(row: BuildingRow): BuildingRecord {
  return {
    kind: row.kind === "mansard" || row.kind === "timber" ? row.kind : "banded",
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

/**
 * DB rooms.path ("maps/millbrook.wam") → compiler room path ("millbrook") —
 * the inverse of the manifest's manifestPathFromRoom. buildAllRooms looks
 * buildings up by COMPILER path, but the registry stores map-storage keys;
 * ungrouped-as-stored records silently matched nothing, so no release build
 * ever stamped a constructor building until this mapping existed.
 */
export function compilerRoomPath(dbPath: string): string {
  const match = /^maps\/(.+)\.wam$/.exec(dbPath);
  return match ? match[1]! : dbPath;
}

/**
 * Pure: DB rows → records grouped by COMPILER room path, skipping (with a
 * warning) any that fail code-catalog validation. Extracted from the DB fetch
 * so tests exercise the row→record→validate→group logic without a
 * connection.
 */
export function groupBuildingRows(
  rows: readonly BuildingRow[],
  warn: (msg: string) => void = console.warn,
): Record<string, BuildingRecord[]> {
  const byPath: Record<string, BuildingRecord[]> = {};
  for (const row of rows) {
    const roomPath = compilerRoomPath(row.path);
    if (roomPath === row.path) {
      warn(
        `WARN: room path "${row.path}" is not maps/<room>.wam — its buildings are ` +
          `grouped verbatim and will not reach any compiler room.`,
      );
    }
    const record = rowToRecord(row);
    const reason = validateBuildingRecord(record);
    if (reason) {
      warn(
        `WARN: skipping an invalid building record in "${row.path}" (${reason}) — ` +
          `it will not appear until re-placed with a valid configuration.`,
      );
      continue;
    }
    (byPath[roomPath] ??= []).push(record);
  }
  return byPath;
}

/** Read what a build needs from the platform's database, or build without it when a
 * DB-less build was asked for. */
async function fromDatabase<T>(
  what: string,
  read: (db: ReturnType<typeof createDb>["db"]) => Promise<T>,
  without: T,
  options: FetchRoomBuildingsOptions,
  warn: (msg: string) => void,
): Promise<T> {
  const allowUnavailableDatabase =
    options.allowUnavailableDatabase ?? process.env[ALLOW_MISSING_DB_ENV] === "1";
  let pool: ReturnType<typeof createDb>["pool"] | undefined;

  try {
    const connection = createDb();
    pool = connection.pool;
    return await read(connection.db);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (!allowUnavailableDatabase) {
      throw new Error(
        `could not read ${what} from the platform db (${detail}); refusing to build ` +
          `without it. For an intentional DB-less build, set ${ALLOW_MISSING_DB_ENV}=1.`,
        { cause: error },
      );
    }
    warn(
      `WARN: could not read ${what} from the platform db (${detail}) — ` +
        `building without it because DB-less mode was explicitly enabled.`,
    );
    return without;
  } finally {
    await pool?.end();
  }
}

export const fetchRoomBuildings = (
  options: FetchRoomBuildingsOptions = {},
  warn: (msg: string) => void = console.warn,
): Promise<Record<string, BuildingRecord[]>> =>
  fromDatabase(
    "room buildings",
    async (db) => {
      const rows = await db
        .select({
          path: schema.rooms.path,
          ...Object.fromEntries(
            ROOM_BUILDING_CONTENT_COLUMNS.map((column) => [column, schema.roomBuildings[column]]),
          ),
        })
        .from(schema.roomBuildings)
        .innerJoin(schema.rooms, eq(schema.roomBuildings.roomId, schema.rooms.id))
        .orderBy(schema.roomBuildings.createdAt);
      return groupBuildingRows(rows as BuildingRow[], warn);
    },
    {},
    options,
    warn,
  );

/** The town as it was last put in the game from the Maps page, checked. A town that
 * does not read is an error: a release must not put another one in its place. */
export function readTown(builtPlan: unknown): MapPlan | undefined {
  if (builtPlan === undefined || builtPlan === null) return undefined;
  const read = readMapPlan(builtPlan);
  if ("error" in read) throw new Error(`the saved town cannot be built: ${read.error}`);
  return read.plan;
}

export const fetchTown = (
  options: FetchRoomBuildingsOptions = {},
  warn: (msg: string) => void = console.warn,
): Promise<MapPlan | undefined> =>
  fromDatabase(
    "the saved town",
    async (db) => {
      const [row] = await db
        .select({ builtPlan: schema.mapPlans.builtPlan })
        .from(schema.mapPlans)
        .where(eq(schema.mapPlans.slug, townSlug()));
      return readTown(row?.builtPlan);
    },
    undefined,
    options,
    warn,
  );
