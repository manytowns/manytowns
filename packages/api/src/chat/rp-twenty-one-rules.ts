/** What a hand of twenty-one is worth. Used by the server and by the table's screen. */

/** An ace counts 1 here; `total` makes it 11 when that fits. */
export const cardWorth = (card: string): number =>
  card[0] === "A" ? 1 : "TJQK".includes(card[0]!) ? 10 : Number(card[0]);

/** The best total, and whether an ace in it counts as 11. */
export function total(cards: readonly string[]): { points: number; isSoft: boolean } {
  const low = cards.reduce((sum, card) => sum + cardWorth(card), 0);
  const isSoft = low <= 11 && cards.some((card) => card[0] === "A");
  return { points: isSoft ? low + 10 : low, isSoft };
}

/** Two cards that make 21. */
export const isNatural = (cards: readonly string[]): boolean =>
  cards.length === 2 && total(cards).points === 21;
