/** Bids in liar's dice. The server decides with these, and the screen offers what they allow. */

export interface Bid {
  count: number;
  face: number;
}

/** A higher bid has more dice, or as many of a higher number. */
export const isHigher = (bid: Bid, than: Bid | null): boolean =>
  !than || bid.count > than.count || (bid.count === than.count && bid.face > than.face);

/** The fewest dice of this number that can be bid now. */
export const leastOf = (face: number, bid: Bid | null): number =>
  !bid ? 1 : face > bid.face ? bid.count : bid.count + 1;

/** Whether a die counts for a bid on this number. A bid on ones only counts ones. */
export const countsFor = (die: number, face: number, isWild: boolean): boolean =>
  die === face || (isWild && die === 1);

const FACES = ["", "one", "two", "three", "four", "five", "six"];

/** "4 fives", or "1 six". */
export const bidName = ({ count, face }: Bid): string =>
  `${count} ${FACES[face]}${count === 1 ? "" : face === 6 ? "es" : "s"}`;
