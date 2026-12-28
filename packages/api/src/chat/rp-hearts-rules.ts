/** What the cards are worth in hearts, for the server and for the screen. */
export const RANKS = "23456789TJQKA";
/** Red and black take turns, so that a hand can be read at a glance. */
const SUITS = "cdsh";
export const QUEEN = "Qs";
/** What there is to take in one hand. */
export const ALL_POINTS = 26;

export const rankOf = (card: string): number => RANKS.indexOf(card[0]!);
export const suitOf = (card: string): string => card[1]!;
export const worthOf = (card: string): number =>
  suitOf(card) === "h" ? 1 : card === QUEEN ? 13 : 0;
export const worthOfAll = (cards: readonly string[]): number =>
  cards.reduce((sum, card) => sum + worthOf(card), 0);

/** A hand in the order it is held. */
export const inHand = (cards: readonly string[]): string[] =>
  cards.toSorted(
    (a, b) => SUITS.indexOf(suitOf(a)) - SUITS.indexOf(suitOf(b)) || rankOf(a) - rankOf(b),
  );

export const everyCard = (): string[] =>
  [...SUITS].flatMap((suit) => [...RANKS].map((rank) => `${rank}${suit}`));
