import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Session } from "../game/game.ts";
import type { NavigationRules } from "../game/navigation.ts";
import {
  navigationMapView,
  type NavigationMapData,
  type NavigationMapView,
  type NavigationRegionView,
} from "../navigation.ts";
import type { NavigationRenderedPicture } from "../navigation-pictures.ts";
import type { PlacesHere } from "../registry/places.ts";
import { isCanonicalRoomStoragePath } from "../registry/room-path.ts";
import { sharedRoom } from "../visitors/copies.ts";

export interface NavigationRouteDeps {
  resolvePlayer(request: FastifyRequest): Promise<Session["player"] | null>;
  sessionOf(request: FastifyRequest): Promise<Session | null>;
  placesFor(player: { id: string; staffView: boolean }, roomUrl: string): Promise<PlacesHere>;
  /** The game's existing rooms.mapOf; resolves visitor copies, never a client-selected room. */
  mapOf?(room: string): string;
  navigation?: NavigationRules["navigation"];
  pictures?: { get(room: string): Promise<NavigationRenderedPicture> };
  /** An independent registry check, also applied before serving a cached picture. */
  mayRender?(room: string): Promise<boolean>;
}

const unavailable = "The map picture is unavailable. The place list and simple map still work.";
const missingArt = "Some map art is missing. The place list and simple map still work.";
const notPermitted =
  "A picture is not available for this area. The place list and simple map still work.";

const privateResponse = (reply: FastifyReply) =>
  reply.header("cache-control", "private, no-store").header("vary", "x-room-token");
const regionKey = (id: string) => createHash("sha256").update(id).digest("hex");

export function registerNavigationRoutes(app: FastifyInstance, deps: NavigationRouteDeps): void {
  /** The picture URL is never authority: read today's game answer for every request. */
  async function viewFor(request: FastifyRequest): Promise<NavigationMapView | null> {
    const player = await deps.resolvePlayer(request);
    if (!player) return null;
    const session = await deps.sessionOf(request);
    // A site identity and a room token can coexist. Their players must agree before using the room.
    if (
      !session ||
      session.player.id !== player.id ||
      !isCanonicalRoomStoragePath(session.roomId)
    ) {
      return navigationMapView({ town: null, places: [] }, null);
    }
    const room = sharedRoom(deps.mapOf?.(session.roomId) ?? session.roomId);
    if (!isCanonicalRoomStoragePath(room)) {
      return navigationMapView({ town: null, places: [] }, null);
    }
    const places = await deps.placesFor(
      { id: player.id, staffView: player.isStaff || player.isGm },
      session.roomUrl,
    );
    let supplied: NavigationMapData | null = null;
    if (deps.navigation) {
      try {
        supplied = await deps.navigation.map(session, { room, places });
      } catch (error) {
        request.log.warn({ err: error }, "navigation map answer failed");
      }
    }
    return navigationMapView(places, room, supplied);
  }

  async function pictureFor(
    request: FastifyRequest,
    region: NavigationRegionView,
  ): Promise<NavigationRenderedPicture | null> {
    if (region.background !== "published") return null;
    try {
      if (!deps.pictures || !deps.mayRender || !(await deps.mayRender(region.room))) {
        region.pictureProblem = notPermitted;
        return null;
      }
      const picture = await deps.pictures.get(region.room);
      if (picture.missing > 0) {
        region.pictureProblem = missingArt;
        request.log.warn(
          { room: region.room, missing: picture.missing },
          "navigation picture art missing",
        );
        return null;
      }
      return picture;
    } catch (error) {
      request.log.warn({ err: error, room: region.room }, "navigation picture unavailable");
      region.pictureProblem = unavailable;
      return null;
    }
  }

  app.get("/chat/map.json", async (request, reply) => {
    privateResponse(reply);
    const view = await viewFor(request);
    if (!view) return reply.code(401).send({ error: "unauthenticated" });
    // Keep rendering bounded by the renderer's queue instead of launching every region together.
    for (const region of view.regions) {
      const picture = await pictureFor(request, region);
      if (picture) {
        const { version, width, height, bounds } = picture;
        region.picture = {
          url: `/chat/map-picture/${regionKey(region.id)}/${version}.png`,
          version,
          width,
          height,
          bounds,
        };
      }
    }
    return reply.send(view);
  });

  app.get<{ Params: { region: string; version: string } }>(
    "/chat/map-picture/:region/:version.png",
    async (request, reply) => {
      privateResponse(reply);
      const view = await viewFor(request);
      if (!view) return reply.code(401).send({ error: "unauthenticated" });
      const region = view.regions.find(({ id }) => regionKey(id) === request.params.region);
      if (!region || region.background !== "published")
        return reply.code(404).send({ error: "Map picture not available." });
      const picture = await pictureFor(request, region);
      if (!picture) return reply.code(404).send({ error: region.pictureProblem ?? unavailable });
      if (picture.version !== request.params.version)
        return reply
          .code(409)
          .send({ error: "The map has changed. Open it again for the new picture." });
      return reply.type("image/png").header("x-content-type-options", "nosniff").send(picture.png);
    },
  );
}
