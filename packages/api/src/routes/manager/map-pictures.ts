import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { ApiConfig } from "../../config.ts";
import { BuildMapError, uploadToMapStorage } from "../../map-builder/build-map.ts";
import {
  drawMapPicture,
  MapPictureError,
  PICTURE_TILE_SIZES,
  type PictureArea,
} from "../../map-builder/map-picture.ts";
import { zipFiles } from "../../map-builder/zip.ts";
import { withReleaseStaffMutation } from "../../release-freeze.ts";
import { managerLayout } from "./pages.ts";
import { renderMapPicturesPage } from "./map-pictures-page.ts";
import type { ManagerRoom } from "./registry.ts";
import { releaseFreezeWriteError } from "./write-errors.ts";

export type PictureRoom = Pick<ManagerRoom, "id" | "name" | "path" | "visibility"> & {
  retiredAt: Date | null;
  behindDoor: boolean;
};

/** The part somebody marked; undefined for the whole room, null when it makes no sense. */
function readArea(value: unknown): PictureArea | undefined | null {
  if (value === undefined || value === null) return undefined;
  const { x, y, width, height } = value as Record<string, unknown>;
  const sides = [x, y, width, height];
  if (!sides.every((side) => Number.isSafeInteger(side) && (side as number) >= 0)) return null;
  return width && height ? (value as PictureArea) : null;
}

/** Register inside the manager's authenticated, origin-checked scope. */
export function registerMapPicturesRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  loadRooms: () => Promise<PictureRoom[]>,
): void {
  const rooms = async () => (await loadRooms()).filter(({ retiredAt }) => !retiredAt);
  let drawing = false;

  app.get<{ Querystring: { room?: string } }>("/map-pictures", async (request, reply) =>
    reply
      .header("Cache-Control", "no-store")
      .type("text/html")
      .send(
        managerLayout(
          config,
          "Map pictures",
          renderMapPicturesPage(await rooms(), request.query.room),
          { current: "map-pictures" },
        ),
      ),
  );

  app.post<{ Body: { room?: unknown; tileSize?: unknown; area?: unknown } | null }>(
    "/map-pictures",
    async (request, reply) => {
      const { room: roomId, tileSize, area: marked } = request.body ?? {};
      const room = (await rooms()).find(({ id }) => id === roomId);
      if (!room) return reply.code(404).send({ error: "That room no longer exists." });
      const size = PICTURE_TILE_SIZES.find((known) => known === tileSize);
      const area = readArea(marked);
      if (!size || area === null) {
        return reply.code(400).send({ error: "Mark the area and pick a size again." });
      }
      if (drawing) {
        return reply
          .code(409)
          .send({ error: "Another picture is being made. Try again in a few seconds." });
      }
      drawing = true;
      try {
        const { png, width, height, missing } = await drawMapPicture(config, room.path, size, area);
        // A folder each: an upload empties the folder it goes to. The name can't be guessed,
        // and the picture never changes, so pins on it stay where they were put.
        const folder = `pictures/${randomBytes(16).toString("hex")}`;
        await withReleaseStaffMutation(config.releaseFreeze, () =>
          uploadToMapStorage(config, folder, zipFiles(new Map([["map.png", png]])), fetch),
        );
        const url = new URL(`${folder}/map.png`, config.publicMapStorageUrl).href;
        return await reply.send({ url, width, height, missing });
      } catch (error) {
        if (error instanceof MapPictureError) {
          request.log.warn({ err: error, room: room.path }, "map picture not made");
          return reply.code(422).send({ error: error.message });
        }
        if (error instanceof BuildMapError) {
          request.log.warn({ err: error, room: room.path }, "map picture not stored");
          return reply
            .code(502)
            .send({ error: "The picture could not be stored. Try again in a minute." });
        }
        const blocked = releaseFreezeWriteError(error);
        return reply.code(blocked.statusCode).send({ error: blocked.message });
      } finally {
        drawing = false;
      }
    },
  );
}
