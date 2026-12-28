/** How a computer player bets in poker, and draws in five-card draw. */
import { randomInt } from "node:crypto";
import { compareScores, scoreBest, scoreHand, shuffledDeck } from "./draw-poker.ts";

const TRIALS = 120;

/** How often this hand beats that many hands dealt from the cards it can't see. */
export function winChance(hand: readonly string[], others: number): number {
  const mine = scoreHand(hand);
  let wins = 0;
  for (let trial = 0; trial < TRIALS; trial += 1) {
    const deck = shuffledDeck().filter((card) => !hand.includes(card));
    let isBest = true;
    for (let i = 0; i < others && isBest; i += 1) {
      isBest = compareScores(mine, scoreHand(deck.slice(i * 5, i * 5 + 5))) >= 0;
    }
    if (isBest) wins += 1;
  }
  return wins / TRIALS;
}

/** The same in hold'em: the cards still to come on the table are part of the luck. */
function holdemChance(hand: readonly string[], board: readonly string[], others: number): number {
  const seen = [...hand, ...board];
  let wins = 0;
  for (let trial = 0; trial < TRIALS; trial += 1) {
    const deck = shuffledDeck().filter((card) => !seen.includes(card));
    const table = [...board, ...deck.splice(0, 5 - board.length)];
    const mine = scoreBest([...hand, ...table]);
    let isBest = true;
    for (let i = 0; i < others && isBest; i += 1) {
      isBest = compareScores(mine, scoreBest([...deck.slice(i * 2, i * 2 + 2), ...table])) >= 0;
    }
    if (isBest) wins += 1;
  }
  return wins / TRIALS;
}

/** Up to three places to change: whatever isn't part of a pair or better, or of four to a flush. */
export function chooseDiscards(hand: readonly string[]): number[] {
  const [kind = 0] = scoreHand(hand);
  if (kind >= 4 && kind !== 7) return [];
  const places = hand.map((_, i) => i);
  const alike = (at: number, i: number) => hand.filter((card) => card[at] === hand[i]![at]).length;
  if (kind > 0) return places.filter((i) => alike(0, i) === 1).slice(0, 3);
  const offSuit = places.filter((i) => alike(1, i) < 4);
  if (offSuit.length === 1) return offSuit;
  const byRank = places.toSorted((a, b) => rankOf(hand[a]!) - rankOf(hand[b]!));
  return byRank.slice(0, 3);
}
const rankOf = (card: string): number => "23456789TJQKA".indexOf(card[0]!);

/** What it adds on top of the call, or null to fold. */
export function chooseBet({
  hand,
  board = null,
  others,
  pot,
  owed,
  chips,
  isRaised,
  hard,
}: {
  hand: readonly string[];
  /** Hold'em: the cards on the table. */
  board?: readonly string[] | null;
  others: number;
  pot: number;
  owed: number;
  chips: number;
  isRaised: boolean;
  hard: boolean;
}): number | null {
  const chance = board ? holdemChance(hand, board, others) : winChance(hand, others);
  const fair = 1 / (others + 1);
  const luck = randomInt(100);
  if (!hard) {
    // An easy one hardly ever folds, and only bets a little.
    if (owed > 0 && chance < fair * 0.6 && luck < 60) return null;
    return chance > fair * 1.5 && luck < 35 ? Math.min(2, chips) : 0;
  }
  const isWorthCalling = chance > owed / (pot + owed);
  if (owed > 0 && (!isWorthCalling || (owed > chips / 2 && chance < fair * 1.3))) return null;
  const isBluff = !isRaised && luck < 8;
  if (chance < 0.35 + fair / 2 && !isBluff) return 0;
  // It doesn't go on raising against somebody who does the same.
  if (isRaised && chance < 0.85) return 0;
  return Math.min(chips - owed, chance > 0.8 ? 5 : 2);
}
