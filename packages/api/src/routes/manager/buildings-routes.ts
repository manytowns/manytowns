import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { BuildingRecord } from "@manytowns/wa-maps/packs/building-bands.ts";
import type { ApiConfig } from "../../config.ts";
import { managerLayout } from "./pages.ts";
import { buildingShape } from "@manytowns/wa-maps/packs/building-footprint.ts";
import {
  BUILDINGS_CAPABLE_PATHS,
  normalizeBuildingForm,
  placementError,
  validateForWorld,
  type BuildingForm,
  type BuildingRoom,
  type BuildingsAdminService,
} from "./buildings.ts";
import { renderBuildingsPage, type BuildingsPageOptions } from "./buildings-page.ts";
import { fetchRoomRender, resolveRoomTilesetImage } from "./buildings-studio-data.ts";

interface BuildingsQuery {
  room?: string;
  saved?: string;
  removed?: string;
  edit?: string;
  again?: string;
}

/** Register inside the manager's authenticated, origin-checked scope. */
export function registerBuildingsRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  service: BuildingsAdminService,
): void {
  const sendPage = async (
    reply: FastifyReply,
    roomId: string | undefined,
    options: BuildingsPageOptions = {},
  ): Promise<FastifyReply> => {
    const rooms = await service.loadRooms();
    const selected = rooms.find((room) => room.id === roomId) ?? rooms[0];
    const buildings = selected ? await service.loadBuildings(selected.id) : [];
    const enabled = selected ? await service.enabledFamilies(selected.worldId) : new Set<string>();
    return reply
      .header("Cache-Control", "no-store")
      .type("text/html")
      .send(
        managerLayout(
          config,
          "Buildings",
          renderBuildingsPage(rooms, selected, buildings, enabled, options),
          { current: "buildings" },
        ),
      );
  };

  const refusal = async (
    room: BuildingRoom,
    record: BuildingRecord,
    editingId?: string,
  ): Promise<string | null> =>
    placementError({
      room,
      record,
      enabled: await service.enabledFamilies(room.worldId),
      stored: await service.loadBuildings(room.id),
      // No point fetching a map no release build will put the building on.
      ground: BUILDINGS_CAPABLE_PATHS.has(room.path)
        ? await fetchRoomRender(config, room.path)
        : null,
      ...(editingId ? { editingId } : {}),
    });

  app.get<{ Querystring: BuildingsQuery }>("/buildings", async (request, reply) => {
    const options: BuildingsPageOptions = {
      saved: request.query.saved === "1",
      removed: request.query.removed === "1",
    };
    const roomId = request.query.room;
    // ?edit=<id> reopens a stored building in the studio via the restore
    // channel; the form then posts to the update route for that id.
    // ?again=<id> reloads the just-saved record with x nudged past its own
    // footprint — the row-house "place another like it" continuity.
    const focusId = request.query.edit ?? request.query.again;
    if (roomId && focusId) {
      const stored = (await service.loadBuildings(roomId)).find((b) => b.id === focusId);
      if (stored) {
        const { id, roomId: _r, createdBy, createdAt, updatedAt, ...record } = stored;
        void createdBy;
        void createdAt;
        void updatedAt;
        if (request.query.edit) {
          options.editing = { id, record };
        } else {
          options.restore = { ...record, x: record.x + record.width };
        }
      }
    }
    return sendPage(reply, roomId, options);
  });

  app.post<{ Body: BuildingForm }>("/buildings/add", async (request, reply) => {
    const { roomId, record } = normalizeBuildingForm(request.body ?? {});
    if (!roomId) {
      return sendPage(reply.code(400), undefined, { error: "A room is required." });
    }
    const room = await service.loadRoom(roomId);
    if (!room) {
      return sendPage(reply.code(400), undefined, { error: "That room no longer exists." });
    }
    const reason = await refusal(room, record);
    if (reason) {
      // The rejected record rides back so the studio reopens exactly as
      // submitted instead of resetting every control (audit P10).
      return sendPage(reply.code(400), roomId, {
        error: `Can't place that building — ${reason}.`,
        restore: record,
      });
    }
    const actor =
      (request as FastifyRequest & { staffPlayer?: { id: string } }).staffPlayer?.id ?? "staff";
    await service.create(roomId, record, actor);
    const created = (await service.loadBuildings(roomId)).find(
      (b) =>
        b.x === record.x &&
        b.y === record.y &&
        b.width === record.width &&
        b.depth === record.depth,
    );
    return reply
      .header("Cache-Control", "no-store")
      .redirect(
        `/manager/buildings?room=${encodeURIComponent(roomId)}&saved=1` +
          (created ? `&again=${encodeURIComponent(created.id)}` : ""),
      );
  });

  // The studio asks this as the building is dragged: the same verdict a save
  // would get, and the building's real outline to draw.
  app.post<{ Body: BuildingForm & { editingId?: unknown } }>(
    "/buildings/check",
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const { roomId, record } = normalizeBuildingForm(request.body ?? {});
      const room = roomId ? await service.loadRoom(roomId) : undefined;
      if (!room) return reply.code(404).send({ error: "unknown_room" });
      const editingId = request.body?.editingId;
      const reason = await refusal(
        room,
        record,
        typeof editingId === "string" && editingId ? editingId : undefined,
      );
      const enabled = await service.enabledFamilies(room.worldId);
      return reply.send({
        reason,
        shape: validateForWorld(record, enabled) ? null : buildingShape(record),
      });
    },
  );

  // Edit an existing building: the same gates as /add, not counting the
  // building being moved.
  app.post<{ Params: { id: string }; Body: BuildingForm }>(
    "/buildings/:id/update",
    async (request, reply) => {
      const { roomId, record } = normalizeBuildingForm(request.body ?? {});
      if (!roomId) {
        return sendPage(reply.code(400), undefined, { error: "A room is required." });
      }
      const room = await service.loadRoom(roomId);
      if (!room) {
        return sendPage(reply.code(400), undefined, { error: "That room no longer exists." });
      }
      const stored = await service.loadBuildings(roomId);
      const existing = stored.find((b) => b.id === request.params.id);
      if (!existing) {
        return sendPage(reply.code(404), roomId, { error: "That building no longer exists." });
      }
      const reason = await refusal(room, record, existing.id);
      if (reason) {
        return sendPage(reply.code(400), roomId, {
          error: `Can't save that building — ${reason}.`,
          editing: { id: existing.id, record },
        });
      }
      const actor =
        (request as FastifyRequest & { staffPlayer?: { id: string } }).staffPlayer?.id ?? "staff";
      await service.update(roomId, existing.id, record, actor);
      return reply
        .header("Cache-Control", "no-store")
        .redirect(`/manager/buildings?room=${encodeURIComponent(roomId)}&saved=1`);
    },
  );

  // The studio's placement backdrop: the room's real map as tile
  // layers + tileset handles (with a tone fallback grid). Registered inside
  // the staff scope like the page; tileset images stream through the proxy
  // below so the client renders the real art without seeing internal paths.
  app.get<{ Querystring: { room?: string } }>(
    "/buildings/room-map.json",
    async (request, reply) => {
      const roomId = request.query.room ?? "";
      const room = roomId ? await service.loadRoom(roomId) : undefined;
      if (!room) {
        return reply.code(404).header("Cache-Control", "no-store").send({ error: "unknown_room" });
      }
      const render = await fetchRoomRender(config, room.path);
      if (!render) {
        return reply
          .code(200)
          .header("Cache-Control", "no-store")
          .send({ available: false as const });
      }
      return reply
        .header("Cache-Control", "no-store")
        .send({ available: true as const, ...render });
    },
  );

  app.get<{ Querystring: { room?: string; i?: string } }>(
    "/buildings/room-tileset.png",
    async (request, reply) => {
      const roomId = request.query.room ?? "";
      const imageIndex = Number.parseInt(request.query.i ?? "", 10);
      const room = roomId ? await service.loadRoom(roomId) : undefined;
      if (!room || !Number.isInteger(imageIndex) || imageIndex < 0) {
        return reply.code(404).header("Cache-Control", "no-store").send({ error: "unknown_room" });
      }
      const upstream = await resolveRoomTilesetImage(config, room.path, imageIndex);
      if (!upstream || !upstream.body) {
        return reply
          .code(404)
          .header("Cache-Control", "no-store")
          .send({ error: "tileset_unavailable" });
      }
      return reply
        .header("Cache-Control", "private, max-age=300")
        .type("image/png")
        .send(upstream.body);
    },
  );

  app.post<{ Params: { id: string }; Body: { roomId?: unknown } }>(
    "/buildings/:id/delete",
    async (request, reply) => {
      const roomId = typeof request.body?.roomId === "string" ? request.body.roomId : "";
      if (!roomId) {
        return sendPage(reply.code(400), undefined, { error: "A room is required." });
      }
      await service.remove(roomId, request.params.id);
      return reply
        .header("Cache-Control", "no-store")
        .redirect(`/manager/buildings?room=${encodeURIComponent(roomId)}&removed=1`);
    },
  );
}
