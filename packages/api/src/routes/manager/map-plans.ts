import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { schema, type Db } from "@manytowns/db";
import type { BuildingRecord } from "@manytowns/wa-maps/packs/building-bands.ts";
import type { MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import type { BuiltMap } from "../../map-builder/build-map.ts";
import { createBuildingsAdminService } from "./buildings.ts";
import type { DoorRules } from "../../doors.ts";
import { keylessDoors, openerGroups, type OpenerGroup } from "./doors.ts";
import { mapAnswers, type MapRules } from "../../game/maps.ts";
import { mapDoorProblem, recordMapDoors } from "./map-doors.ts";
import { mapAccess, openMap, recordMapRooms, shutMap, type MapAccess } from "./map-rooms.ts";
import { loadRooms } from "./registry.ts";

export interface StoredMapPlan {
  id: string;
  slug: string;
  name: string;
  plan: MapPlan;
  version: number;
  builtPlan: MapPlan | null;
  builtVersion: number | null;
  builtAt: Date | null;
  /** What was in the game before `builtPlan`. */
  previousPlan: MapPlan | null;
}

export interface MapPlanRow {
  id: string;
  slug: string;
  name: string;
  version: number;
  builtVersion: number | null;
  builtAt: Date | null;
  updatedAt: Date;
  updatedBy: string | null;
  room: { id: string; retired: boolean } | null;
  access: MapAccess;
  /** Whether the version that was in the game before this one is still kept. */
  hasPrevious: boolean;
}

export interface MapPlansService {
  list(): Promise<MapPlanRow[]>;
  load(id: string): Promise<StoredMapPlan | undefined>;
  /** Rooms a way out can lead to. */
  rooms(): Promise<{ path: string; name: string }[]>;
  /** The buildings staff keep on the Buildings page for the room at this address. */
  buildingsIn(path: string): Promise<BuildingRecord[]>;
  create(slug: string, plan: MapPlan, actorId: string): Promise<string>;
  /** Answers with the new version, or null when someone saved in between. Sending the same map
   * again, because the first answer got lost, answers with the version it already has. */
  save(id: string, plan: MapPlan, version: number, actorId: string): Promise<number | null>;
  /** Drops what was saved since the map was put in the game. */
  goBack(id: string, actorId: string): Promise<boolean>;
  /** Makes the version that was in the game before this one the saved map. The game
   * keeps what it has until somebody puts it in again. */
  bringBackPrevious(id: string, actorId: string): Promise<boolean>;
  /** How the map stands with players. */
  access(slug: string): Promise<MapAccess>;
  /** Lets players into the map and its rooms. Throws a MapAccessError when it can't. */
  open(slug: string, actorId: string): Promise<void>;
  /** Keeps players out of the map and its rooms. Throws a MapAccessError when it can't. */
  shut(slug: string, actorId: string): Promise<void>;
  /** Only a map that was never put in the game can be thrown away here. */
  remove(id: string): Promise<boolean>;
  /** What on a character's sheet can open a door. */
  openers(): Promise<OpenerGroup[]>;
  /** Why the doors on this map cannot go in the game, if they cannot. */
  doorProblem(map: StoredMapPlan): Promise<string | undefined>;
  /** Whether this address belongs to a room staff have retired. */
  isRetired(path: string): Promise<boolean>;
  /** Notes what is in the game now, and makes its rooms and doors those of the map. */
  recordBuilt(map: StoredMapPlan, built: BuiltMap, actorId: string): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The map an address on the site names, if there is one. */
export const loadMapPlan = async (
  service: MapPlansService,
  id: string,
): Promise<StoredMapPlan | undefined> => (UUID.test(id) ? service.load(id) : undefined);

export function createMapPlansService(
  db: Db,
  startRoomUrl: string,
  game: DoorRules & MapRules,
): MapPlansService {
  const { withRooms } = mapAnswers(game.maps);
  const inDefaultWorld = and(
    eq(schema.worlds.id, schema.rooms.worldId),
    eq(schema.worlds.isDefault, true),
  );
  return {
    list: async () => {
      const [rooms, keyless] = await Promise.all([loadRooms(db), keylessDoors(db, game)]);
      const rows = await db
        .select({
          id: schema.mapPlans.id,
          slug: schema.mapPlans.slug,
          name: schema.mapPlans.name,
          version: schema.mapPlans.version,
          builtVersion: schema.mapPlans.builtVersion,
          builtAt: schema.mapPlans.builtAt,
          updatedAt: schema.mapPlans.updatedAt,
          updatedBy: schema.players.displayName,
          roomId: schema.rooms.id,
          retiredAt: schema.rooms.retiredAt,
          hasPrevious: sql<boolean>`${schema.mapPlans.previousPlan} is not null`,
        })
        .from(schema.mapPlans)
        .leftJoin(schema.players, eq(schema.players.id, schema.mapPlans.updatedBy))
        .leftJoin(schema.rooms, eq(schema.rooms.id, schema.mapPlans.roomId))
        .orderBy(asc(schema.mapPlans.name));
      return rows.map(({ roomId, retiredAt, ...row }) => ({
        ...row,
        room: roomId ? { id: roomId, retired: retiredAt !== null } : null,
        access: mapAccess(
          row.slug,
          rooms,
          keyless.filter(({ mapPlanId }) => mapPlanId === row.id),
        ),
      }));
    },
    load: async (id) => {
      const [row] = await db
        .select()
        .from(schema.mapPlans)
        .where(eq(schema.mapPlans.id, id))
        .limit(1);
      if (!row) return undefined;
      const map = row as unknown as StoredMapPlan;
      return {
        ...map,
        plan: withRooms(map.plan),
        builtPlan: map.builtPlan && withRooms(map.builtPlan),
        previousPlan: map.previousPlan && withRooms(map.previousPlan),
      };
    },
    rooms: () =>
      db
        .select({ path: schema.rooms.path, name: schema.rooms.name })
        .from(schema.rooms)
        .innerJoin(schema.worlds, inDefaultWorld)
        .where(isNull(schema.rooms.retiredAt))
        .orderBy(asc(schema.rooms.name)),
    buildingsIn: async (path) => {
      const [room] = await db
        .select({ id: schema.rooms.id })
        .from(schema.rooms)
        .innerJoin(schema.worlds, inDefaultWorld)
        .where(eq(schema.rooms.path, path))
        .limit(1);
      const stored = room ? await createBuildingsAdminService(db).loadBuildings(room.id) : [];
      return stored.map(
        ({ id: _id, roomId: _room, createdBy: _by, createdAt: _at, updatedAt: _then, ...record }) =>
          record,
      );
    },
    create: async (slug, plan, actorId) => {
      const [row] = await db
        .insert(schema.mapPlans)
        .values({
          slug,
          name: plan.name,
          plan: plan as unknown as Record<string, unknown>,
          createdBy: actorId,
          updatedBy: actorId,
        })
        .returning({ id: schema.mapPlans.id });
      return row!.id;
    },
    save: async (id, plan, version, actorId) => {
      const [row] = await db
        .update(schema.mapPlans)
        .set({
          name: plan.name,
          plan: plan as unknown as Record<string, unknown>,
          version: sql`${schema.mapPlans.version} + 1`,
          updatedBy: actorId,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.mapPlans.id, id), eq(schema.mapPlans.version, version)))
        .returning({ version: schema.mapPlans.version });
      if (row) return row.version;
      const [same] = await db
        .select({ version: schema.mapPlans.version })
        .from(schema.mapPlans)
        .where(
          and(
            eq(schema.mapPlans.id, id),
            eq(schema.mapPlans.version, version + 1),
            eq(schema.mapPlans.updatedBy, actorId),
            sql`${schema.mapPlans.plan} = ${JSON.stringify(plan)}::jsonb`,
          ),
        );
      return same?.version ?? null;
    },
    goBack: async (id, actorId) => {
      const { mapPlans } = schema;
      const next = sql`${mapPlans.version} + 1`;
      const back = await db
        .update(mapPlans)
        .set({
          name: sql`${mapPlans.builtPlan} ->> 'name'`,
          plan: sql`${mapPlans.builtPlan}`,
          version: next,
          builtVersion: next,
          updatedBy: actorId,
          updatedAt: new Date(),
        })
        .where(and(eq(mapPlans.id, id), isNotNull(mapPlans.builtPlan)))
        .returning({ id: mapPlans.id });
      return back.length > 0;
    },
    bringBackPrevious: async (id, actorId) => {
      const { mapPlans } = schema;
      const back = await db
        .update(mapPlans)
        .set({
          name: sql`${mapPlans.previousPlan} ->> 'name'`,
          plan: sql`${mapPlans.previousPlan}`,
          version: sql`${mapPlans.version} + 1`,
          updatedBy: actorId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(mapPlans.id, id),
            isNotNull(mapPlans.previousPlan),
            // Never over changes that are not in the game yet.
            eq(mapPlans.version, mapPlans.builtVersion),
          ),
        )
        .returning({ id: mapPlans.id });
      return back.length > 0;
    },
    access: async (slug) => mapAccess(slug, await loadRooms(db), []),
    open: (slug, actorId) => db.transaction((tx) => openMap(tx as unknown as Db, slug, actorId)),
    shut: (slug, actorId) =>
      db.transaction((tx) => shutMap(tx as unknown as Db, slug, actorId, startRoomUrl)),
    remove: async (id) => {
      const gone = await db
        .delete(schema.mapPlans)
        .where(and(eq(schema.mapPlans.id, id), isNull(schema.mapPlans.builtVersion)))
        .returning({ id: schema.mapPlans.id });
      return gone.length > 0;
    },
    openers: () => openerGroups(game),
    doorProblem: (map) => mapDoorProblem(db, startRoomUrl, game, map),
    isRetired: async (path) => {
      const [room] = await db
        .select({ retiredAt: schema.rooms.retiredAt })
        .from(schema.rooms)
        .innerJoin(schema.worlds, inDefaultWorld)
        .where(eq(schema.rooms.path, path))
        .limit(1);
      return room !== undefined && room.retiredAt !== null;
    },
    recordBuilt: (map, built, actorId) =>
      db.transaction(async (tx) => {
        const roomId = await recordMapRooms(tx as unknown as Db, map, built, actorId);
        await tx
          .update(schema.mapPlans)
          .set({
            builtPlan: map.plan as unknown as Record<string, unknown>,
            builtVersion: map.version,
            builtAt: new Date(),
            // Putting the same version in again leaves nothing new to go back from.
            ...(map.builtPlan && map.builtVersion !== map.version
              ? { previousPlan: map.builtPlan as unknown as Record<string, unknown> }
              : {}),
            roomId,
          })
          .where(eq(schema.mapPlans.id, map.id));
        await recordMapDoors(tx as unknown as Db, map.id, built.doors);
      }),
  };
}
