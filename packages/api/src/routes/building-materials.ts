import type { FastifyInstance } from "fastify";
import { eq, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import { findPlayerByIdentifier } from "../identity.ts";
import { roomTokenMatchesPlayer, verifyRoomToken } from "../room-token.ts";
import {
  buildingMaterialCatalog,
  loadWorldMaterialToggles,
  resolveMaterialFamilies,
} from "./manager/materials.ts";

const ROOM_TOKEN_HEADER = "x-room-token";
const MATERIALS_SCHEMA = "building-materials@1" as const;

/**
 * Runtime building-materials feed — mirrors the room-token
 * seam of prop-policy.ts. The verified token's roomId claim (captured
 * server-side at /api/room/access as the local "maps/*.wam" path) resolves the
 * registry room → world, whose toggle rows overlay the code-owned catalog.
 * NO ROW = ENABLED; a room path with no registry row (or a token without a
 * room claim) serves the all-enabled default-world semantics. Bad or missing
 * tokens fail closed with 401.
 */
export function registerBuildingMaterialsRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
): void {
  const catalog = buildingMaterialCatalog();

  app.get("/editor-assets/building-materials.json", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    reply.header("Vary", ROOM_TOKEN_HEADER);
    const payload = verifyRoomToken(
      request.headers[ROOM_TOKEN_HEADER],
      config.roomTokenSecret,
      Date.now(),
    );
    if (!payload) return reply.code(401).send({ error: "unauthorized" });
    const player = await findPlayerByIdentifier(db, payload.uid);
    if (!player || !roomTokenMatchesPlayer(payload, player)) {
      return reply.code(401).send({ error: "unauthorized" });
    }

    let toggles: Awaited<ReturnType<typeof loadWorldMaterialToggles>> = [];
    if (payload.roomId) {
      const [room] = await db
        .select({ worldId: schema.rooms.worldId })
        .from(schema.rooms)
        .where(eq(schema.rooms.path, payload.roomId))
        .limit(1);
      if (room) toggles = await loadWorldMaterialToggles(db, room.worldId);
    }
    return reply.code(200).send({
      schemaVersion: MATERIALS_SCHEMA,
      families: resolveMaterialFamilies(catalog, toggles),
    });
  });
}
