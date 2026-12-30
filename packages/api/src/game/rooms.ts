/** Join part 1. Where a game's rooms are, who gets into them, and who may speak. */
import type { CrossingInfo } from "./figures.ts";
import type { Session } from "./game.ts";

/** Where a town's real weather comes from. */
export interface WeatherPlace {
  /** What staff read, such as "Boston, MA". */
  name: string;
  /** Codes of airports in the United States, the nearest first. Small ones go quiet for days, so
   * there are always more. */
  stations: readonly string[];
}

export interface Places {
  /** "maps/*.wam" of the town, where people arrive. */
  town: string;
  /** Where people wait for an event and find its rooms. None: events happen in the town. */
  lounge?: string;
  /** Where each town's sky is, by the room it is out of doors in. None: no real weather. */
  weather?: Readonly<Record<string, WeatherPlace>>;
}

/** What the engine does with somebody at a room's edge. */
export type Entry =
  /** The engine's own rules decide. */
  | { state: "as-usual" }
  /** As usual, except that the room is theirs to enter though no list has it. */
  | { state: "open" }
  /** They are let in, whatever the engine's rules say. */
  | { state: "in"; isPrivate?: boolean }
  /** To another room instead, by its path. */
  | { state: "elsewhere"; path: string }
  | { state: "refused"; code: string; title: string; subtitle: string; details: string };

export interface Crosser {
  playerId: string;
  roomUrl: string;
}

export interface RoomRules {
  places?: Places;
  rooms?: {
    /** The map a room is drawn from, when several rooms are copies of one. Default: its own. */
    mapOf?(roomPath: string): string;
    /** Spots in this room where people come back into it, for the list of places. Default: none. */
    waysBack?(
      roomPath: string,
    ): Promise<ReadonlyArray<{ id: string; name: string; about: string; x: number; y: number }>>;
    /** Asked before the engine's rules, after bans. Default: as usual. */
    enter?(player: Session["player"], roomPath: string): Promise<Entry>;
    /**
     * Why this character can't leave for another world now, in words for the player: a fight, say, or
     * somebody after them. Null when they may. Asked at the door, and again on the way.
     */
    whyNotLeave?(
      player: Session["player"],
      world: { address: string; name: string },
    ): Promise<string | null>;
    /** Whether they run things in this room though they are not staff. Default: no. */
    isGuide?(player: Session["player"], roomPath: string): boolean;
    /** More for the client on arrival. Handed on as it is. Default: nothing. */
    arrival?(player: Session["player"], roomPath: string): object;
  };
  talk?: {
    /** Why this player can't speak in character now, as an error code; null when they can. */
    mayNotSpeak?(playerId: string): Promise<string | null>;
    /** Somebody spoke in character. */
    heard?(roomPath: string, playerId: string, how: "say" | "yell"): void;
  };
  /** Figures lying in a room, and moving them. Default: nobody lies anywhere. */
  fallen?: {
    in(roomUrl: string): Promise<readonly object[]>;
    /** Null when `who` may drag `whom`. */
    whyNotDrag(ask: { roomUrl: string; who: string; whom: string }): Promise<string | null>;
  };
  /**
   * Ladders, ziplines, ropes and rubble people cross by themselves. Whoever is sent over one with
   * `engine.figures.cross` is neither asked about here nor told of. Default: everybody may.
   */
  crossings?: {
    /** Why this player can't go over it now, in words for them. Null when they can. Asked each time
     * somebody sets out, so it has to be quick. */
    whyNotCross?(who: Crosser, crossing: CrossingInfo): Promise<string | null>;
    /** They came out at its other end. */
    crossed?(who: Crosser, crossing: CrossingInfo): Promise<void> | void;
  };
  /**
   * An open site, where anybody with the link comes in for a while. The game itself signs visitors
   * in and gives them a character. They share the rooms they are in: a game that wants them apart
   * gives each a room of their own. See "A site anybody can try" in docs/a-game.md. Default: people
   * sign in.
   */
  openSite?: {
    /** The front page. Whoever has no character is sent there. */
    home: string;
    /** The visitor as staff's own screens should see them, when they may try those. */
    asStaff<P extends Session["player"]>(player: P): P;
  };
}
