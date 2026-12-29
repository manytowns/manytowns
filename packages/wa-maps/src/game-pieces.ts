import type { GameProps } from "./game-props.ts";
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
  /**
   * Railings a balcony can have instead of the iron one. The picture is three tiles wide, a left
   * end, a middle that repeats and a right end, and stands on the balcony's front edge. `sides`
   * is another of three tiles, one high: the rail along both ends, with nothing in the middle.
   */
  railings?: Readonly<Record<string, { sides?: string }>>;
  /**
   * Tables that can be dragged out to any size in a room, from two tiles each way. The picture's
   * outer tiles are the table's edges and what is between them repeats, so it is at least three
   * tiles each way.
   */
  tables?: readonly string[];
  /** The same for what people walk on, such as a platform with steps round it. */
  platforms?: readonly string[];
}

export const NO_PIECES: GamePieces = {
  lights: {},
  unlit: {},
  flicker: [],
  doors: [],
  fronts: {},
  frames: [],
};

/** What the props of a setting and a game do, by their own lists, and what the game says beside. */
export function allPieces(props?: GameProps, beside: GamePieces = NO_PIECES): GamePieces {
  const under = props?.setting ? allPieces(props.setting) : NO_PIECES;
  const packs = (props?.themes ?? []).map((theme) => theme.pieces ?? {});
  return [...packs, props?.pieces ?? {}, beside].reduce<GamePieces>(
    (all, more) => ({
      lights: { ...all.lights, ...more.lights },
      unlit: { ...all.unlit, ...more.unlit },
      flicker: [...all.flicker, ...(more.flicker ?? [])],
      doors: [...all.doors, ...(more.doors ?? [])],
      fronts: { ...all.fronts, ...more.fronts },
      frames: [...all.frames, ...(more.frames ?? [])],
      railings: { ...all.railings, ...more.railings },
      tables: [...(all.tables ?? []), ...(more.tables ?? [])],
      platforms: [...(all.platforms ?? []), ...(more.platforms ?? [])],
    }),
    under,
  );
}

let pieces = NO_PIECES;

export const gamePieces = (): GamePieces => pieces;

/** Said once, where the game is put in (useGameRooms), and by the Maps page in the browser. */
export function setGamePieces(own: GamePieces = NO_PIECES): void {
  pieces = own;
}
