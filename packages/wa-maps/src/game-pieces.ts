import type { FlickerSet } from "./light/flicker.ts";
import type { LightSource } from "./light/sources.ts";

/** A building's whole front drawn as one picture. Its door is counted from its left edge. */
export interface Front {
  /** Its lowest rows are its wall, which stands on the ground. */
  wallRows: number;
  door: { x: number; w: number };
}

/**
 * What some props of a game's own do, by prefab name. Plain data, since the server hands it to
 * the thread that builds a map and to the Maps page.
 */
export interface GamePieces {
  /** Those that give light. */
  lights: Readonly<Record<string, LightSource>>;
  /** What a light looks like switched off. */
  unlit: Readonly<Record<string, string>>;
  /** Drawings of one thing that take turns, painted into a map or put down on it. */
  flicker: readonly FlickerSet[];
  /** Doors whose names don't start with DOOR_. */
  doors: readonly string[];
  fronts: Readonly<Record<string, Front>>;
  /** Gates to walk under, with a post in each end tile. */
  frames: readonly string[];
}

export const NO_PIECES: GamePieces = { lights: {}, unlit: {}, flicker: [], doors: [], fronts: {}, frames: [] };

let pieces = NO_PIECES;

export const gamePieces = (): GamePieces => pieces;

/** Said once, where the game is put in (useGameRooms), and by the Maps page in the browser. */
export function setGamePieces(own: GamePieces = NO_PIECES): void {
  pieces = own;
}
