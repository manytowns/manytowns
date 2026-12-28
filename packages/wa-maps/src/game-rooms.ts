import { assertGamePropsFit } from "../packs/shipped.ts";
import { allPieces, setGamePieces, type GamePieces } from "./game-pieces.ts";
import { setGameProps, type GameProps } from "./game-props.ts";
import { setTownSlug } from "./plan/map-plan.ts";
import { setGameZones, type Zone } from "./plan/zones.ts";

/** A page over the game, by its path under /chat. */
export interface RoomPage {
  path: string;
  title: string;
}

/** A page with a button in every room. */
export interface RoomScreen extends RoomPage {
  /** A picture under `path`. One with news has "-dot" before its ending. */
  icon: string;
  /** Beside the town instead of over it, for whoever reads it while they play. */
  position?: "center" | "left";
  /** Only staff see the button. The server checks for itself. */
  isForStaff?: boolean;
  /** Papers are kept in it, so its button gets a dot for one that is unread. */
  isBag?: boolean;
}

/** Where a page lies over the game, in the words of the scripting API. */
export interface PagePlace {
  position: { vertical: "top" | "bottom"; horizontal: "left" | "middle" | "right" };
  size: { width: string; height: string };
  margin?: { top?: string; bottom?: string; left?: string; right?: string };
}

/** A small page that is open in every room and shows itself when it has something to say. */
export interface CornerPage {
  path: string;
  place: PagePlace;
  /** What is different on a touch screen. */
  onTouch?: Partial<PagePlace>;
}

/**
 * What a game puts in every room of its towns, beside what the engine has there. Plain data,
 * since the server hands it to the thread that builds a map.
 */
export interface GameRooms {
  /** The short name of its town, whose map every release has at `maps/<town>.wam`. */
  town: string;
  /** Zones of its own that staff can draw on a map. They are listed before the engine's. */
  zones: readonly Zone[];
  /** Props of its own and of its setting (readGameProps). A server needs them on its `Game` too. */
  props?: GameProps;
  /** What some of its own props do. */
  pieces?: GamePieces;
  /** Opens where a zone has `work` to do. */
  workPage?: RoomPage;
  /** Every button for a page, in order; a game that sets this lists the engine's own too. */
  screens: readonly RoomScreen[];
  /** Its page of who is online, with a button in every room. `icon` is a path under /chat. */
  whoIsOnline?: RoomPage & { icon: string };
  corners: readonly CornerPage[];
  /** What it adds to locked doors. */
  doors?: {
    /** Under /chat: opens in a room with doors, and hears at which one the player stands. */
    workPage: string;
    /** Opens when the server says there is another way past a lock. */
    otherWay: RoomPage;
  };
  /**
   * The source of a function that follows what the server says of the room, called once with
   * `{ CHAT_URL, openLeft(title, path) }`. It gives back any of these, and `now` is the answer
   * of /chat/game/now.json:
   * - `first(now)`: before anything is shown; waited for.
   * - `help(now)`: `{ says, hasDot, news }`, for the Help button and the banner.
   * - `then(now)`: after the Help button.
   * - `clear()`: takes its buttons away, as those of the last room are still up.
   */
  floor?: string;
  /** Sources of functions that each run once in every room, with the address of /chat. */
  scripts: readonly string[];
}

export const PAPERS_SCREEN: RoomScreen = {
  path: "papers",
  title: "Papers",
  icon: "mail.png",
  isBag: true,
};

/** A town for plain roleplay. */
export const NO_GAME_ROOMS: GameRooms = {
  town: "town",
  zones: [],
  screens: [PAPERS_SCREEN],
  corners: [],
  scripts: [],
};

/**
 * Makes these the zones, the props and the town everything here goes by. Whatever starts a program for a
 * game calls it once, before it reads or builds a map: the server, a build, a build's own thread.
 */
export function useGameRooms({ zones, props, pieces, town }: GameRooms): void {
  setGameProps(props);
  assertGamePropsFit();
  setGameZones(zones);
  setGamePieces(allPieces(props, pieces));
  setTownSlug(town);
}
