import type { NavigationMapData } from "../navigation.ts";
import type { PlacesHere } from "../registry/places.ts";
import type { Session } from "./game.ts";

export interface NavigationRules {
  navigation?: {
    /**
     * A public map for this session. Default (or null): a schematic of the visible Travel places.
     * The game owns visibility for every word, line and place it returns: never return a hidden
     * destination, somebody else's home, or a future objective. Coordinates are room pixels;
     * room paths must be canonical and use the same rooms.mapOf as Travel. A region with
     * background: "published" approves showing that whole public outdoor room to this session;
     * the engine renders only its published art. Omit it for private or partially hidden geography.
     * Picture URLs, versions and bounds are supplied by the engine. This only reads state.
     */
    map(
      session: Session,
      context: { room: string; places: PlacesHere },
    ): Promise<NavigationMapData | null>;
  };
}
