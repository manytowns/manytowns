/** How a computer player plays hearts. It knows its own hand and what everybody has seen. */
import { randomInt } from "node:crypto";
import { everyCard, QUEEN, rankOf, suitOf, worthOf, worthOfAll } from "../chat/rp-hearts-rules.ts";

const PASSED = 3;
const Q = rankOf(QUEEN);

const highest = (cards: readonly string[]): string =>
  cards.reduce((a, b) => (rankOf(b) > rankOf(a) ? b : a));
const lowest = (cards: readonly string[]): string =>
  cards.reduce((a, b) => (rankOf(b) < rankOf(a) ? b : a));
const ofSuit = (cards: readonly string[], suit: string): string[] =>
  cards.filter((card) => suitOf(card) === suit);

/** How glad it is to be rid of a card. */
function danger(card: string, hand: readonly string[]): number {
  const rank = rankOf(card);
  const suit = suitOf(card);
  const same = ofSuit(hand, suit).length;
  if (suit === "s") {
    // Low spades keep the queen company, and enough of them make it safe to hold.
    if (rank < Q) return -4;
    if (same > 5) return 0;
    return card === QUEEN ? 24 : 18;
  }
  // A short suit is soon empty, and then anything can go.
  return rank + (suit === "h" ? 4 : 0) + Math.max(0, 4 - same) * 1.5;
}

export function choosePass(hand: readonly string[], hard: boolean): string[] {
  const value = (card: string): number => (hard ? danger(card, hand) : rankOf(card));
  return hand.toSorted((a, b) => value(b) - value(a)).slice(0, PASSED);
}

export interface CardChoice {
  hand: readonly string[];
  legal: readonly string[];
  /** The cards of this trick so far, the one that was led first. */
  trick: readonly string[];
  players: number;
  /** Every card in the tricks before this one. */
  seen: readonly string[];
  /** Somebody else has taken every point so far, and many. */
  isRunning: boolean;
  hard: boolean;
}

export function chooseCard(choice: CardChoice): string {
  const { legal, trick, hard } = choice;
  if (legal.length === 1) return legal[0]!;
  // An easy one doesn't always think.
  if (!hard && randomInt(100) < 25) return legal[randomInt(legal.length)]!;
  if (trick.length === 0) return lead(choice);
  const suit = suitOf(trick[0]!);
  if (suitOf(legal[0]!) !== suit) return throwAway(choice);
  return follow(choice, highest(ofSuit(trick, suit)));
}

/** It has nothing of the suit, so the worst card goes. */
function throwAway({ hand, legal }: CardChoice): string {
  if (legal.includes(QUEEN)) return QUEEN;
  const value = (card: string): number => danger(card, hand) + (suitOf(card) === "h" ? 6 : 0);
  return legal.reduce((a, b) => (value(b) > value(a) ? b : a));
}

function follow({ legal, trick, players, isRunning, hard }: CardChoice, high: string): string {
  const under = legal.filter((card) => rankOf(card) < rankOf(high));
  const over = legal.filter((card) => rankOf(card) > rankOf(high));
  const isLast = trick.length === players - 1;
  const points = worthOfAll(trick);
  // The queen goes under a king or an ace as soon as there is one.
  if (under.includes(QUEEN)) return QUEEN;
  // One heart taken keeps somebody else from getting all of them.
  if (hard && isRunning && points > 0 && points < 5 && isLast && over.length > 0) {
    return highest(over);
  }
  const harmless = over.filter((card) => card !== QUEEN);
  // Last to play and nothing in it: a good moment to be rid of a high card.
  if (isLast && points === 0 && harmless.length > 0) return highest(harmless);
  if (under.length > 0) return highest(under);
  if (isLast) return highest(harmless.length > 0 ? harmless : legal);
  return lowest(harmless.length > 0 ? harmless : legal);
}

function lead({ hand, legal, seen, hard }: CardChoice): string {
  if (!hard) return lowest(legal);
  const gone = new Set([...seen, ...hand]);
  const isQueenOut = !gone.has(QUEEN);
  const risk = (card: string): number => {
    const suit = suitOf(card);
    const others = ofSuit(everyCard(), suit).filter((one) => !gone.has(one));
    // Nobody can follow, so it takes whatever they throw on it.
    if (others.length === 0) return 40;
    const lower = others.filter((one) => rankOf(one) < rankOf(card)).length;
    let bad = (lower / others.length) * 10 + Math.max(0, 6 - others.length) * 1.5;
    if (suit === "h") bad += 2;
    if (card === QUEEN) bad += 60;
    if (suit === "s" && isQueenOut) {
      // Low spades bring the queen out; the king and the ace take it.
      bad += rankOf(card) > Q ? 50 : ofSuit(hand, "s").some((one) => rankOf(one) > Q) ? 3 : -4;
    }
    return bad - worthOf(card) * 0.1;
  };
  return legal.reduce((a, b) => (risk(b) < risk(a) ? b : a));
}
