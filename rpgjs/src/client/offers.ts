/** Which of the things that can be done here SPACE does. Only one is offered at a time. */
import type { Point } from "../world/room.ts";

/**
 * `usual` is what somebody came for: a door, a card, a table. `last` makes way for that, and
 * `everywhere` for all else: it is offered all over a place, such as a whole shop.
 */
export const TURNS = ["first", "usual", "last", "everywhere"] as const;
export type Turn = (typeof TURNS)[number];

export interface Offer {
  message: string;
  /** A short button label; the full message is still shown beside a thumb button. */
  label?: string;
  act: () => void;
  turn: Turn;
  /** Where it is, for one that is somewhere. */
  at?: () => Point | undefined;
  /** A note tells something without taking the action's place. */
  isNote?: boolean;
}

/**
 * The first turn that anything has. In it the newest wins, but of those that are somewhere the
 * nearest does. `offers` has the newest last.
 */
export function offerNow<One extends Offer>(offers: One[], me: Point | undefined): One | undefined {
  const turn = TURNS.find((one) => offers.some((offer) => offer.turn === one));
  const newestFirst = offers.filter((offer) => offer.turn === turn).reverse();
  const [newest] = newestFirst;
  if (!me || !newest?.at?.()) return newest;
  let [best, least] = [newest, Infinity];
  for (const offer of newestFirst) {
    const at = offer.at?.();
    if (!at) continue;
    const far = Math.hypot(at.x - me.x, at.y - me.y);
    if (far < least) [best, least] = [offer, far];
  }
  return best;
}

/** Notes stay readable without replacing an action, including one that cannot wait. */
export function actionAndNote<One extends Offer>(offers: One[], me: Point | undefined) {
  return {
    action: offerNow(
      offers.filter((offer) => !offer.isNote),
      me,
    ),
    note: offerNow(
      offers.filter((offer) => offer.isNote),
      me,
    ),
  };
}

/** Whose it is: a page's or script's own begin with its number and a colon, the game's own don't. */
export const ownerOf = (id: string): string => id.slice(0, id.indexOf(":") + 1);

/**
 * While somebody holds the others back, such as a fight's page, only theirs show. What the game
 * itself can't put off, such as getting loose from somebody who drags you, still does.
 */
export function isHeldBack(id: string, { turn }: Offer, holds: ReadonlySet<string>): boolean {
  if (!holds.size) return false;
  const owner = ownerOf(id);
  return owner ? ![...holds].some((hold) => ownerOf(hold) === owner) : turn !== "first";
}
