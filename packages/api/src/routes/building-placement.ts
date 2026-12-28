import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { eq, schema, type Db } from "@manytowns/db";
import {
  MANSARD_FAMILIES,
  ROOF_FAMILIES,
  ROOF_RECIPES,
  STOREFRONT_FAMILIES,
  WALL_VICTORIAN,
  minBuildingWidth,
  validateBuildingRecord,
  type BuildingRecord,
} from "@manytowns/wa-maps/packs/building-bands.ts";
import { buildingShape } from "@manytowns/wa-maps/packs/building-footprint.ts";
import {
  buildingDoorPrefabs,
  buildingSignPrefabs,
  buildingWindowPrefabs,
} from "@manytowns/wa-maps/packs/prop-prefabs.ts";
import {
  TIMBER_ROOF_FAMILIES,
  TIMBER_WALL_FAMILIES,
} from "@manytowns/wa-maps/packs/timber-buildings.ts";
import type { ApiConfig } from "../config.ts";
import { assetAuthorityTier } from "../asset-registry/prop-policy.ts";
import { findPlayerByIdentifier } from "../identity.ts";
import { roomTokenMatchesPlayer, verifyRoomToken } from "../room-token.ts";
import {
  BUILDINGS_CAPABLE_PATHS,
  createBuildingsAdminService,
  placementError,
  validateForWorld,
  type BuildingRoom,
  type BuildingsAdminService,
  type StoredBuilding,
} from "./manager/buildings.ts";
import {
  STUDIO_MAX_UPPER_FLOORS,
  fetchRoomRender,
  timberRecipeOptions,
} from "./manager/buildings-studio-data.ts";

const ROOM_TOKEN_HEADER = "x-room-token";
const PATH = "/editor-assets/building";

interface BuildingQuery {
  /** The saved building to replace or remove. */
  id?: string;
  /** "1": answer whether the building could stand there, and save nothing. */
  check?: string;
}

/**
 * The in-game building constructor's server half. GET
 * lists what can be built here and what is already saved, POST checks, places
 * or replaces a building, DELETE removes one. Room-token authenticated (the
 * cross-site editor iframe has no app session cookie), staff/GM only, and put
 * through the same gate as the manager's studio (placementError). A building
 * is compiler INPUT: it appears on the next map rebuild, not live.
 *
 * All of it answers on ONE path because the play host's Traefik rule forwards
 * exact paths (docker-compose.yml, router editor-assets).
 */
export function registerBuildingPlacementRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  service: BuildingsAdminService = createBuildingsAdminService(db),
): void {
  /** The staff member's room, or null once a refusal has been sent. */
  const authorize = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ room: BuildingRoom; actor: string } | null> => {
    reply.header("Cache-Control", "private, no-store");
    reply.header("Vary", ROOM_TOKEN_HEADER);
    const refuse = (code: number, error: string): null => {
      void reply.code(code).send({ error });
      return null;
    };

    const payload = verifyRoomToken(
      request.headers[ROOM_TOKEN_HEADER],
      config.roomTokenSecret,
      Date.now(),
    );
    if (!payload) return refuse(401, "unauthorized");
    const player = await findPlayerByIdentifier(db, payload.uid);
    if (!player || !roomTokenMatchesPlayer(payload, player)) return refuse(401, "unauthorized");
    // Staff/GM only: placing a building is a governance action.
    if (assetAuthorityTier(player) === "public") return refuse(403, "forbidden");
    if (!payload.roomId) return refuse(400, "token carries no room");
    // The token's roomId claim is the served "maps/*.wam" path.
    const [room] = await db
      .select({
        id: schema.rooms.id,
        worldId: schema.rooms.worldId,
        path: schema.rooms.path,
        name: schema.rooms.name,
      })
      .from(schema.rooms)
      .where(eq(schema.rooms.path, payload.roomId))
      .limit(1);
    if (!room) return refuse(404, "unknown room");
    return { room, actor: `player:${payload.uid}` };
  };

  app.get(PATH, async (request, reply) => {
    const allowed = await authorize(request, reply);
    if (!allowed) return reply;
    const { room } = allowed;
    const enabled = await service.enabledFamilies(room.worldId);
    const stored = await service.loadBuildings(room.id);
    return reply.send({
      canBuild: BUILDINGS_CAPABLE_PATHS.has(room.path),
      ...constructorOptions(enabled),
      buildings: stored.map(savedBuilding),
    });
  });

  app.post<{ Querystring: BuildingQuery }>(PATH, async (request, reply) => {
    const allowed = await authorize(request, reply);
    if (!allowed) return reply;
    const { room, actor } = allowed;
    const record = parseBuildingBody(request.body);
    if (!record) return reply.code(400).send({ error: "malformed building" });

    const { id, check } = request.query;
    const stored = await service.loadBuildings(room.id);
    if (id && !stored.some((b) => b.id === id)) {
      return reply.code(404).send({ error: "that building no longer exists" });
    }
    const enabled = await service.enabledFamilies(room.worldId);
    const reason = placementError({
      room,
      record,
      enabled,
      stored,
      ground: BUILDINGS_CAPABLE_PATHS.has(room.path)
        ? await fetchRoomRender(config, room.path)
        : null,
      ...(id ? { editingId: id } : {}),
    });
    if (check === "1") {
      const shape = validateForWorld(record, enabled) ? null : buildingShape(record);
      return reply.send({ reason, shape });
    }
    if (reason) return reply.code(400).send({ error: reason });

    if (id) {
      await service.update(room.id, id, record, actor);
      return reply.send({ ok: true });
    }
    await service.create(room.id, record, actor);
    return reply.code(201).send({ ok: true });
  });

  app.delete<{ Querystring: BuildingQuery }>(PATH, async (request, reply) => {
    const allowed = await authorize(request, reply);
    if (!allowed) return reply;
    const { room } = allowed;
    const { id } = request.query;
    if (!id || !(await service.loadBuildings(room.id)).some((b) => b.id === id)) {
      return reply.code(404).send({ error: "that building no longer exists" });
    }
    await service.remove(room.id, id);
    return reply.send({ ok: true });
  });
}

/** Every dial the constructor offers, less what this world has switched off. */
function constructorOptions(enabled: ReadonlySet<string>) {
  const pick = (kind: string, families: readonly { id: string; name: string }[]) =>
    families
      .filter((family) => enabled.has(`${kind}:${family.id}`))
      .map(({ id, name }) => ({ id, name }));
  return {
    maxFloors: STUDIO_MAX_UPPER_FLOORS + 1,
    kinds: {
      banded: {
        recipes: ROOF_RECIPES.filter((r) => !r.experimental && !r.flat).map((r) => ({
          id: r.id,
          name: r.name,
          minWidth: r.minWidth,
          maxWidth: r.maxWidth ?? null,
          evenWidth: false,
          walls: true,
        })),
        roofs: pick("roof", ROOF_FAMILIES),
        walls: pick("wall", WALL_VICTORIAN.families),
        storefronts: pick("storefront", STOREFRONT_FAMILIES),
      },
      mansard: {
        recipes: [
          {
            id: "",
            name: "Mansard",
            minWidth: minBuildingWidth("mansard"),
            maxWidth: null,
            evenWidth: false,
            walls: true,
          },
        ],
        roofs: pick("roof", MANSARD_FAMILIES),
        walls: pick("wall", WALL_VICTORIAN.families),
        storefronts: pick("storefront", STOREFRONT_FAMILIES),
      },
      timber: {
        recipes: timberRecipeOptions().map((r) => ({ ...r, maxWidth: null })),
        roofs: pick("roof", TIMBER_ROOF_FAMILIES),
        walls: pick("wall", TIMBER_WALL_FAMILIES),
        storefronts: [],
      },
    },
    doors: buildingDoorPrefabs(),
    signs: buildingSignPrefabs(),
    windows: buildingWindowPrefabs(),
  };
}

function savedBuilding(stored: StoredBuilding) {
  const {
    id,
    roomId: _room,
    createdBy: _by,
    createdAt: _at,
    updatedAt: _changed,
    ...record
  } = stored;
  // A record whose material left the catalog has no shape to draw, but still
  // has to be listed so it can be removed.
  return { id, record, shape: validateBuildingRecord(record) ? null : buildingShape(record) };
}

/** An untrusted { prefab } or { prefab, col, sign }, or null for the wrong shape. */
function parsePiece(value: unknown): NonNullable<BuildingRecord["door"]> | null {
  if (typeof value !== "object" || value === null) return null;
  const { prefab, col, sign } = value as { prefab?: unknown; col?: unknown; sign?: unknown };
  if (typeof prefab !== "string") return null;
  if (sign !== undefined && typeof sign !== "string") return null;
  return { prefab, col: typeof col === "number" ? col : Number.NaN, ...(sign ? { sign } : {}) };
}

/**
 * Coerce an untrusted JSON body into a BuildingRecord shape. Structural only:
 * placementError does the catalog and geometry checks. Returns null if the
 * shape is unusable (missing or mistyped fields).
 */
function parseBuildingBody(body: unknown): BuildingRecord | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  const num = (v: unknown): number => (typeof v === "number" ? v : Number.NaN);
  const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
  const kind = b.kind;
  if (kind !== "banded" && kind !== "mansard" && kind !== "timber") return null;
  const roofFamily = str(b.roofFamily);
  if (!roofFamily) return null;
  if (!Array.isArray(b.floors)) return null;
  const floors: { family: string }[] = [];
  for (const floor of b.floors) {
    const family = str((floor as Record<string, unknown> | null)?.family);
    if (!family) return null;
    floors.push({ family });
  }
  const roofRecipe = str(b.roofRecipe);
  const storefront = str(b.storefront);
  const door = b.door === undefined ? undefined : parsePiece(b.door);
  const windows = b.windows === undefined ? undefined : parsePiece(b.windows);
  if (door === null || windows === null) return null;
  return {
    kind,
    x: num(b.x),
    y: num(b.y),
    width: num(b.width),
    depth: num(b.depth),
    ...(kind !== "mansard" && roofRecipe ? { roofRecipe } : {}),
    roofFamily,
    floors,
    ...(storefront ? { storefront } : {}),
    ...(door ? { door } : {}),
    ...(windows ? { windows: { prefab: windows.prefab } } : {}),
  };
}
