/**
 * Hearts for three to five: thirteen tricks in which nobody wants a heart or the queen of
 * spades. Three cards go to somebody else first. With three or five people a low card or two
 * stay out, so that everybody gets as many.
 */
import { randomInt } from "node:crypto";
import {
  ALL_POINTS,
  everyCard,
  inHand,
  rankOf,
  suitOf,
  worthOf,
  worthOfAll,
} from "../chat/rp-hearts-rules.ts";
import { cardName } from "../chat/rp-playing-cards.ts";
import { chooseCard, choosePass } from "./hearts-computer.ts";
import { pointsGame, type Round, type RoundRules, type Say } from "./points-game.ts";
import { TableError } from "./table-game.ts";

const PASSED = 3;
/** Cards that stay out, by how many play. */
const LEFT_OUT: Record<number, readonly string[]> = { 3: ["2d"], 4: [], 5: ["2d", "2c"] };

export interface HeartsRound extends Round {
  /** Everybody in the order they sit; the next one is on their left. */
  order: string[];
  hands: Record<string, string[]>;
  /** How many places to the left the three cards go; 0 when everybody keeps their own. */
  way: number;
  isPassing: boolean;
  /** What everybody gives away, once they have picked it. */
  given: Record<string, string[]>;
  got: Record<string, string[]>;
  /** A full trick stays on the table until somebody leads the next one. */
  trick: Array<{ id: string; card: string }>;
  turn: number;
  tricks: number;
  isBroken: boolean;
  taken: Record<string, string[]>;
  /** Taking everything gives the points to everybody else. */
  hasMoon: boolean;
}

const isFull = ({ trick, order }: HeartsRound): boolean => trick.length === order.length;
/** The trick that is being played: nothing once the last one is full. */
const openTrick = (round: HeartsRound) => (isFull(round) ? [] : round.trick);
const isOver = ({ hands }: HeartsRound): boolean =>
  Object.values(hands).every((hand) => hand.length === 0);

/** The cards somebody may play now. */
export function legalCards(round: HeartsRound, id: string): string[] {
  const hand = round.hands[id]!;
  const [lead] = openTrick(round);
  const isFirst = round.tricks === 0 && !isFull(round);
  if (!lead) {
    // The lowest club starts.
    if (isFirst) return [hand.filter((card) => suitOf(card) === "c").at(0)!];
    const others = hand.filter((card) => suitOf(card) !== "h");
    return round.isBroken || others.length === 0 ? hand : others;
  }
  const same = hand.filter((card) => suitOf(card) === suitOf(lead.card));
  if (same.length > 0) return same;
  const harmless = hand.filter((card) => worthOf(card) === 0);
  return isFirst && harmless.length > 0 ? harmless : hand;
}

/** The one with the highest card of the suit that was led. */
export function trickWinner(trick: HeartsRound["trick"]): string {
  const suit = suitOf(trick[0]!.card);
  return trick
    .filter(({ card }) => suitOf(card) === suit)
    .reduce((a, b) => (rankOf(b.card) > rankOf(a.card) ? b : a)).id;
}

function startPlay(round: HeartsRound, say: Say): void {
  round.isPassing = false;
  const clubs = Object.values(round.hands).flatMap((hand) =>
    hand.filter((card) => suitOf(card) === "c"),
  );
  const lowest = clubs.reduce((a, b) => (rankOf(b) < rankOf(a) ? b : a));
  round.turn = round.order.findIndex((id) => round.hands[id]!.includes(lowest));
  say(round.order[round.turn]!, `starts with the ${cardName(lowest)}.`);
}

function giveAway(round: HeartsRound, id: string, cards: string[], say: Say): void {
  round.given[id] = cards;
  const { order, way, hands } = round;
  if (Object.keys(round.given).length < order.length) return;
  order.forEach((from, i) => {
    const to = order[(i + way) % order.length]!;
    round.got[to] = inHand(round.given[from]!);
  });
  for (const one of order) {
    hands[one] = inHand([
      ...hands[one]!.filter((card) => !round.given[one]!.includes(card)),
      ...round.got[one]!,
    ]);
  }
  round.turns += 1;
  say(null, "The cards are passed.");
  startPlay(round, say);
}

function playCard(round: HeartsRound, id: string, card: string, say: Say): void {
  if (isFull(round)) round.trick = [];
  round.hands[id] = round.hands[id]!.filter((one) => one !== card);
  round.trick.push({ id, card });
  round.turns += 1;
  say(id, `plays the ${cardName(card)}.`);
  if (suitOf(card) === "h") round.isBroken = true;
  if (!isFull(round)) {
    round.turn = (round.turn + 1) % round.order.length;
    return;
  }
  const winner = trickWinner(round.trick);
  const cards = round.trick.map((one) => one.card);
  round.taken[winner]!.push(...cards);
  round.tricks += 1;
  round.turn = round.order.indexOf(winner);
  const points = worthOfAll(cards);
  if (points > 0) say(winner, `takes ${points} ${points === 1 ? "point" : "points"}.`);
  if (!isOver(round)) return;
  const all = shooter(round);
  if (all) say(all, "took everything!");
}

/** Whoever took every point there is, where that means something. */
const shooter = ({ hasMoon, order, taken }: HeartsRound): string | null =>
  (hasMoon && order.find((id) => worthOfAll(taken[id]!) === ALL_POINTS)) || null;

/** Everybody gets three cards from somebody else each hand, then a hand is played without. */
export function wayFor(players: number, number: number): number {
  const ways = players === 4 ? [1, 3, 2, 0] : [1, players - 1, 0];
  return ways[(number - 1) % ways.length]!;
}

export const heartsRules: RoundRules<HeartsRound> = {
  id: "hearts-game",
  title: "Hearts",
  least: 3,
  most: 5,

  deal(ids, rule, number, _last, say) {
    const deck = everyCard().filter((card) => !LEFT_OUT[ids.length]!.includes(card));
    for (let i = deck.length - 1; i > 0; i -= 1) {
      const j = randomInt(i + 1);
      [deck[i], deck[j]] = [deck[j]!, deck[i]!];
    }
    const each = deck.length / ids.length;
    const way = rule("pass") === true ? wayFor(ids.length, number) : 0;
    const of = <T>(make: (i: number) => T): Record<string, T> =>
      Object.fromEntries(ids.map((id, i) => [id, make(i)]));
    const round: HeartsRound = {
      turns: 0,
      order: ids,
      hands: of((i) => inHand(deck.slice(i * each, (i + 1) * each))),
      way,
      isPassing: way > 0,
      given: {},
      got: {},
      trick: [],
      turn: 0,
      tricks: 0,
      isBroken: false,
      taken: of(() => []),
      hasMoon: rule("moon") === true,
    };
    say(null, `Hand ${number} is dealt.`);
    if (!round.isPassing) startPlay(round, say);
    return round;
  },

  waitingFor(round) {
    if (round.isPassing) return round.order.filter((id) => !round.given[id]);
    return isOver(round) ? [] : [round.order[round.turn]!];
  },

  act(round, id, { do: what, card, cards }, say) {
    const hand = round.hands[id]!;
    if (round.isPassing) {
      if (what !== "give") throw new TableError("Pick three cards to pass first.");
      const picked = [...new Set(Array.isArray(cards) ? (cards as unknown[]) : [])];
      if (picked.length !== PASSED || !picked.every((one) => hand.includes(one as string))) {
        throw new TableError("Pick three of your cards to pass.");
      }
      return giveAway(round, id, picked as string[], say);
    }
    if (what !== "play" || typeof card !== "string" || !hand.includes(card)) {
      throw new TableError("The table has moved on. Look again.");
    }
    if (!legalCards(round, id).includes(card)) throw new TableError("You can't play that now.");
    playCard(round, id, card, say);
  },

  play(round, id, hard, say) {
    const hand = round.hands[id]!;
    if (round.isPassing) return giveAway(round, id, choosePass(hand, hard), say);
    const card = chooseCard({
      hand,
      legal: legalCards(round, id),
      trick: openTrick(round).map((one) => one.card),
      players: round.order.length,
      seen: Object.values(round.taken).flat(),
      // Somebody who has every point so far may be after all of them.
      isRunning: round.order.some(
        (one) =>
          one !== id &&
          worthOfAll(round.taken[one]!) > 9 &&
          round.order.every((rest) => rest === one || worthOfAll(round.taken[rest]!) === 0),
      ),
      hard,
    });
    playCard(round, id, card, say);
  },

  points(round) {
    const all = shooter(round);
    return Object.fromEntries(
      round.order.map((id) => [
        id,
        all ? (id === all ? 0 : ALL_POINTS) : worthOfAll(round.taken[id]!),
      ]),
    );
  },

  winner(points, goal) {
    if (points.every((one) => one.points < goal)) return null;
    const there = points.filter(({ out }) => !out).toSorted((a, b) => a.points - b.points);
    // With two of them equally low, another hand decides.
    return there[0]!.points === there[1]?.points ? null : there[0]!.id;
  },

  /** A full trick stays long enough to see who took it. */
  computerMs: (round) => (isFull(round) ? 2_400 : 900),

  view(round, me) {
    const { order, hands, way } = round;
    const isMine = me !== null && !round.isPassing && order[round.turn] === me && !isOver(round);
    const at = me === null ? -1 : order.indexOf(me);
    return {
      hand: me === null ? [] : hands[me]!,
      counts: Object.fromEntries(order.map((id) => [id, hands[id]!.length])),
      isPassing: round.isPassing,
      passTo: at >= 0 && round.isPassing ? order[(at + way) % order.length]! : null,
      given: me === null ? null : (round.given[me] ?? null),
      got: me === null || round.tricks > 0 ? [] : (round.got[me] ?? []),
      legal: isMine ? legalCards(round, me) : [],
      trick: round.trick,
      takenBy: isFull(round) ? trickWinner(round.trick) : null,
      tricks: round.tricks,
      isBroken: round.isBroken,
      points: Object.fromEntries(order.map((id) => [id, worthOfAll(round.taken[id]!)])),
      moon: isOver(round) ? shooter(round) : null,
    };
  },
};

export const hearts = pointsGame(heartsRules);
