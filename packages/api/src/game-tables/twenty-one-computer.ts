/** How a computer player plays twenty-one. It goes only by the cards everybody can see. */
import { randomInt } from "node:crypto";
import { cardWorth, total } from "../chat/rp-twenty-one-rules.ts";

export interface TwentyOneChoice {
  cards: readonly string[];
  dealerShows: string;
  isDealer: boolean;
  canDouble: boolean;
  canSplit: boolean;
  hard: boolean;
}

const chance = (percent: number): boolean => randomInt(100) < percent;

export function chooseBet(most: number, hard: boolean): number {
  return hard ? Math.min(most, 2 + randomInt(2)) : 1 + randomInt(Math.max(1, most));
}

export function chooseMove(choice: TwentyOneChoice): "hit" | "stand" | "double" | "split" {
  const { cards, dealerShows, isDealer, canDouble, canSplit, hard } = choice;
  const { points, isSoft } = total(cards);
  if (isDealer) return points < 17 ? "hit" : "stand";
  if (!hard) {
    if (canSplit && chance(30)) return "split";
    if (points < 12) return "hit";
    return chance(points < 15 ? 57 : points < 18 ? 15 : 0) ? "hit" : "stand";
  }
  // The usual advice: a dealer showing 2 to 6 is the one likely to go over.
  const shows = cardWorth(dealerShows);
  const isWeak = shows > 1 && shows < 7;
  const pair = canSplit ? cardWorth(cards[0]!) : 0;
  if (pair === 1 || pair === 8) return "split";
  if (pair === 9 && (isWeak || shows === 8 || shows === 9)) return "split";
  if ([2, 3, 6, 7].includes(pair) && isWeak) return "split";
  if (canDouble && !isSoft) {
    if (points === 11 || (points === 10 && shows > 1 && shows < 10)) return "double";
    if (points === 9 && shows > 2 && isWeak) return "double";
  }
  if (isSoft) {
    return points < 18 || (points === 18 && (shows > 8 || shows === 1)) ? "hit" : "stand";
  }
  if (points < 12 || (points < 17 && !isWeak)) return "hit";
  return points === 12 && shows < 4 ? "hit" : "stand";
}
