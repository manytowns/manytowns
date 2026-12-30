import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Session } from "../game/game.ts";
import type { NavigationRules } from "../game/navigation.ts";
import { navigationMapView, type NavigationMapData } from "../navigation.ts";
import type { PlacesHere } from "../registry/places.ts";
import { isCanonicalRoomStoragePath } from "../registry/room-path.ts";

export interface NavigationRouteDeps {
  resolvePlayer(request: FastifyRequest): Promise<Session["player"] | null>;
  sessionOf(request: FastifyRequest): Promise<Session | null>;
  placesFor(player: { id: string; staffView: boolean }, roomUrl: string): Promise<PlacesHere>;
  /** The game's existing rooms.mapOf; resolves visitor copies, never a client-selected room. */
  mapOf?(room: string): string;
  navigation?: NavigationRules["navigation"];
}

export function registerNavigationRoutes(app: FastifyInstance, deps: NavigationRouteDeps): void {
  app.get("/chat/map.json", async (request, reply) => {
    reply.header("cache-control", "private, no-store").header("vary", "x-room-token");
    const player = await deps.resolvePlayer(request);
    if (!player) return reply.code(401).send({ error: "unauthenticated" });
    const session = await deps.sessionOf(request);
    // A site identity and a room token can coexist. Their players must agree before using the room.
    if (
      !session ||
      session.player.id !== player.id ||
      !isCanonicalRoomStoragePath(session.roomId)
    ) {
      return reply.send(navigationMapView({ town: null, places: [] }, null));
    }
    const room = deps.mapOf?.(session.roomId) ?? session.roomId;
    if (!isCanonicalRoomStoragePath(room)) {
      return reply.send(navigationMapView({ town: null, places: [] }, null));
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
    return reply.send(navigationMapView(places, room, supplied));
  });
}
