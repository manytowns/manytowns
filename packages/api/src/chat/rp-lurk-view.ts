/** Creatures on the game's own map, for the game's client as well as our pages: it depends on nothing. */

/** Where the sheets drawn for this game are served from. */
export const FIGURES_PATH = "/chat/scene/figures";

/** What the game's map is told while creatures prowl on it (scenes/prowl.ts). */
export const LURK_EVENT = "manytowns-lurk";
/** Somebody who hides lit their lantern, said by their own screen to itself. */
export const LIT_EVENT = "manytowns-lantern-lit";
/** This near they notice more easily, and the ground is darker. In squares. */
export const SURE_WITHIN = 3;

type Square = readonly [x: number, y: number];
export interface LurkNews {
  /** What each of them sees, and whether it is after somebody. */
  eyes: Array<{
    at: Square;
    isAlert: boolean;
    /** It has Awareness, which finds whoever uses Stealth. */
    isKeen: boolean;
    cells: readonly Square[];
  }>;
  /** Whoever hides with Stealth, by the game's id for them. Their light goes out. */
  hiding: string[];
  /** Where the players have to get to. */
  goal: Square | null;
}
