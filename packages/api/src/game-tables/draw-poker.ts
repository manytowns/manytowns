/**
 * Poker, two ways to deal it, with the same bets, pots and hands.
 *
 * Five-card draw: ante, bets, change up to three cards, bets, show. Drawing on your own turn is
 * what a skill that swaps a card needs, so only this one has it.
 *
 * Texas hold'em: two cards each, and five on the table for everybody, with bets in between.
 */
import { randomInt } from "node:crypto";
import { cardName } from "../chat/rp-playing-cards.ts";
import type { PokerSeatView, PokerView } from "../chat/rp-game-table.ts";
import { PLAIN_SETUP, ruleOf, type Setup } from "../chat/rp-table-games.ts";
import { COMPUTER_MS, computersFor, isComputer } from "./computers.ts";
import { chooseBet, chooseDiscards } from "./poker-computer.ts";
import {
  calling,
  linesByRound,
  TableError,
  writeLine,
  type SeatTotals,
  type TableAction,
  type TableGame,
  type TableLog,
  type TablePerson,
} from "./table-game.ts";

export const MAX_SEATS = 5;
const ANTE = 1;
const HAND = 5;
/** Hold'em: what the two left of the dealer put in before there are cards. */
const BLINDS = [1, 2] as const;
const MAX_CHANGE = 3;
const RANKS = "23456789TJQKA";
const SUITS = "shdc";
const RANK_NAMES = [
  ["two", "twos"],
  ["three", "threes"],
  ["four", "fours"],
  ["five", "fives"],
  ["six", "sixes"],
  ["seven", "sevens"],
  ["eight", "eights"],
  ["nine", "nines"],
  ["ten", "tens"],
  ["jack", "jacks"],
  ["queen", "queens"],
  ["king", "kings"],
  ["ace", "aces"],
] as const;

interface Seat extends TablePerson {
  chips: number;
  bought: number;
  /** In this hand and not folded. */
  in: boolean;
  /** Put in this round, and in the whole hand. */
  bet: number;
  total: number;
  /** Has had a turn since the round opened. */
  acted: boolean;
  /** How many cards they changed; null until they did. */
  drew: number | null;
  hand: string[];
  /** Missed a turn. Their turns pass at once and they are not dealt in, until they're back. */
  away: boolean;
  left: boolean;
  /** The last thing they did this hand. */
  said: string;
}

type PokerId = "draw-poker" | "holdem";
type Phase = PokerView["phase"];

/** The rounds of a hand, and how many cards come on the table as each begins. */
const ROUNDS: Record<PokerId, ReadonlyArray<readonly [phase: Phase, cards: number]>> = {
  "draw-poker": [
    ["bet1", 0],
    ["draw", 0],
    ["bet2", 0],
  ],
  holdem: [
    ["bet1", 0],
    ["flop", 3],
    ["turn", 1],
    ["river", 1],
  ],
};

export interface PokerState extends TableLog {
  setup: Setup;
  /** Which poker; tables from before there were two have five-card draw. */
  game?: PokerId;
  /** Hold'em: the cards on the table. */
  board?: string[];
  phase: Phase;
  hands: number;
  /** Counts turns, so a second press of a button can't act on the next one. */
  step: number;
  seats: Seat[];
  dealer: number;
  turn: number;
  /** The highest bet this round. */
  high: number;
  deck: string[];
  /** After a hand: who won what, and whether the cards were shown. */
  won: Record<string, number>;
  shown: boolean;
  /** Places of the cards just drawn, while whoever drew may still swap one of them. */
  fresh?: number[];
}

const gameOf = (t: PokerState): PokerId => t.game ?? "draw-poker";
const isHoldem = (t: PokerState): boolean => t.game === "holdem";
const buyIn = (t: PokerState): number => Number(ruleOf(gameOf(t), t.setup, "chips"));
const rank = (card: string): number => RANKS.indexOf(card[0]!);

export function shuffledDeck(): string[] {
  const deck = [...RANKS].flatMap((r) => [...SUITS].map((s) => r + s));
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}

/**
 * A list to compare from left to right: the kind of hand, then its ranks by weight. With fewer
 * than five cards, only what is alike in them counts.
 */
export function scoreHand(hand: readonly string[]): number[] {
  const count = new Map<number, number>();
  for (const card of hand) count.set(rank(card), (count.get(rank(card)) ?? 0) + 1);
  let ranks = [...count.keys()].sort((a, b) => count.get(b)! - count.get(a)! || b - a);
  const [first = 0, second = 0] = ranks.map((r) => count.get(r)!);
  const flush = hand.length === HAND && hand.every((card) => card[1] === hand[0]![1]);
  let straight = ranks.length === HAND && ranks[0]! - ranks[4]! === 4;
  if (ranks.join() === "12,3,2,1,0") {
    // An ace below the two.
    straight = true;
    ranks = [3, 2, 1, 0, -1];
  }
  let kind = 0;
  if (straight && flush) kind = 8;
  else if (first === 4) kind = 7;
  else if (first === 3 && second === 2) kind = 6;
  else if (flush) kind = 5;
  else if (straight) kind = 4;
  else if (first === 3) kind = 3;
  else if (first === 2) kind = second === 2 ? 2 : 1;
  return [kind, ...ranks];
}

/** Above zero when `a` wins, zero when they share. */
export function compareScores(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length && i < b.length; i += 1) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return 0;
}

/** The best five of up to seven cards, scored. */
export function scoreBest(cards: readonly string[]): number[] {
  if (cards.length <= HAND) return scoreHand(cards);
  let best: number[] = [];
  const walk = (from: number, hand: string[]): void => {
    if (hand.length === HAND) {
      const score = scoreHand(hand);
      if (best.length === 0 || compareScores(score, best) > 0) best = score;
      return;
    }
    for (let i = from; i <= cards.length - (HAND - hand.length); i += 1) {
      walk(i + 1, [...hand, cards[i]!]);
    }
  };
  walk(0, []);
  return best;
}

export function describeHand(cards: readonly string[]): string {
  const [kind = 0, a = 0, b = 0] = scoreBest(cards);
  const [one, many] = RANK_NAMES[a]!;
  const others = RANK_NAMES[b]?.[1] ?? "";
  return [
    `${one} high`,
    `a pair of ${many}`,
    `two pairs, ${many} and ${others}`,
    `three ${many}`,
    `a straight to the ${one}`,
    "a flush",
    `a full house, ${many} over ${others}`,
    `four ${many}`,
    "a straight flush",
  ][kind]!;
}

const say = (t: PokerState, seat: Seat | null, text: string): void => {
  writeLine(t, seat?.name ?? "", text);
  if (seat) seat.said = text;
};
/** Everything a seat can make a hand of. */
const cardsOf = (t: PokerState, seat: Seat): string[] => [...seat.hand, ...(t.board ?? [])];
const pot = (t: PokerState): number => t.seats.reduce((sum, seat) => sum + seat.total, 0);
const inHand = (t: PokerState): Seat[] => t.seats.filter((seat) => seat.in);
const canBeDealt = (seat: Seat): boolean => !seat.left && !seat.away && seat.chips >= ANTE;
/** Seat numbers going round the table from `start`. */
const roundFrom = (t: PokerState, start: number): number[] =>
  t.seats.map((_, i) => (start + i) % t.seats.length);
const owed = (t: PokerState, seat: Seat): number => Math.min(t.high - seat.bet, seat.chips);

function deal(t: PokerState): void {
  if (t.phase !== "between") throw new TableError("There's a hand going on.");
  seatComputers(t);
  if (t.seats.filter(canBeDealt).length < 2) {
    throw new TableError("It takes two people with chips to deal a hand.");
  }
  Object.assign(t, { phase: "bet1", high: 0, won: {}, shown: false });
  if (isHoldem(t)) t.board = [];
  t.hands += 1;
  t.deck = shuffledDeck();
  for (const seat of t.seats) {
    Object.assign(seat, {
      in: canBeDealt(seat),
      bet: 0,
      total: 0,
      acted: false,
      drew: null,
      said: "",
    });
    seat.hand = seat.in ? t.deck.splice(0, isHoldem(t) ? 2 : HAND) : [];
    if (!seat.in || isHoldem(t)) continue;
    seat.chips -= ANTE;
    seat.total = ANTE;
  }
  t.dealer = roundFrom(t, t.dealer + 1).find((i) => t.seats[i]!.in)!;
  if (isHoldem(t)) {
    postBlinds(t);
  } else {
    say(t, null, `${t.seats[t.dealer]!.name} deals. Everybody puts in ${ANTE}.`);
    t.turn = t.dealer;
  }
  passTurn(t);
}

/** Two people put in the first chips, so that there is something to play for. */
function postBlinds(t: PokerState): void {
  const dealt = roundFrom(t, t.dealer + 1).filter((i) => t.seats[i]!.in);
  // With two at the table, the dealer is the one who puts in the least.
  const both = dealt.length === 2 ? dealt.toReversed() : dealt.slice(0, 2);
  const paid = both.map((i, at) => {
    const seat = t.seats[i]!;
    const chips = Math.min(BLINDS[at]!, seat.chips);
    seat.chips -= chips;
    seat.bet = chips;
    seat.total = chips;
    return `${seat.name} puts in ${chips}`;
  });
  say(t, null, `${t.seats[t.dealer]!.name} deals. ${paid.join(", ")}.`);
  // Nobody has to match more than the only other player could put in.
  const most = Math.max(...both.map((i) => t.seats[i]!.bet));
  t.high = dealt.length === 2 ? most : BLINDS[1];
  t.turn = both[1]!;
}

const people = (t: PokerState): Seat[] =>
  t.seats.filter(({ id, left }) => !left && !isComputer(id));

/** Between hands: as many computer players as there is room for, with chips to play. */
function seatComputers(t: PokerState): void {
  const wanted = computersFor(t.setup, people(t).length);
  for (const seat of t.seats) {
    if (isComputer(seat.id) && !seat.left && !wanted.some(({ id }) => id === seat.id)) {
      seat.left = true;
      say(t, seat, "gives up the seat.");
    }
  }
  for (const person of wanted) {
    const seat = t.seats.find(({ id }) => id === person.id);
    if (!seat) t.seats.push(newSeat(person, buyIn(t)));
    else {
      seat.left = false;
      if (seat.chips < ANTE) {
        seat.chips += buyIn(t);
        say(t, seat, `gets ${buyIn(t)} more chips.`);
      }
    }
  }
}

const newSeat = (person: TablePerson, chips: number): Seat => ({
  ...person,
  chips,
  bought: chips,
  in: false,
  bet: 0,
  total: 0,
  acted: false,
  drew: null,
  hand: [],
  away: false,
  left: false,
  said: "",
});

/** On to whoever acts next, the next round, or the end of the hand. */
function passTurn(t: PokerState): void {
  t.fresh = [];
  for (;;) {
    t.step += 1;
    if (inHand(t).length === 1) return endHand(t);
    const next = nextToAct(t);
    if (next !== undefined) {
      t.turn = next;
      if (!t.seats[next]!.away) return;
      passFor(t, t.seats[next]!);
      continue;
    }
    const rounds = ROUNDS[gameOf(t)];
    const round = rounds[rounds.findIndex(([phase]) => phase === t.phase) + 1];
    if (!round) return endHand(t);
    const [phase, cards] = round;
    t.phase = phase;
    if (cards > 0) {
      const dealt = t.deck.splice(0, cards);
      t.board!.push(...dealt);
      say(t, null, `The ${phase}: ${dealt.map(cardName).join(", ")}.`);
    }
    t.turn = t.dealer;
    t.high = 0;
    for (const seat of t.seats) Object.assign(seat, { bet: 0, acted: false });
  }
}

function nextToAct(t: PokerState): number | undefined {
  const round = roundFrom(t, t.turn + 1);
  if (t.phase === "draw") {
    return round.find((i) => t.seats[i]!.in && t.seats[i]!.drew === null);
  }
  // Nobody bets into people who have nothing left to call with.
  const canBet = inHand(t).filter((seat) => seat.chips > 0).length > 1;
  return round.find((i) => {
    const seat = t.seats[i]!;
    if (!seat.in || seat.chips === 0) return false;
    return seat.bet < t.high || (canBet && !seat.acted);
  });
}

/** The least that somebody who isn't there can do: keep their cards, check, or fold. */
function passFor(t: PokerState, seat: Seat): void {
  if (t.phase === "draw") changeCards(t, seat, []);
  else bet(t, seat, owed(t, seat) > 0 ? null : 0);
}

/** `raise` is on top of the call; null folds. */
function bet(t: PokerState, seat: Seat, raise: number | null): void {
  seat.acted = true;
  if (raise === null) {
    seat.in = false;
    say(t, seat, "folds.");
    return;
  }
  const call = owed(t, seat);
  const more = Math.min(raise, seat.chips - call);
  seat.chips -= call + more;
  seat.bet += call + more;
  seat.total += call + more;
  const allIn = seat.chips === 0 && call + more > 0 ? " All in." : "";
  if (more > 0) say(t, seat, `${t.high ? "raises by" : "bets"} ${more}.${allIn}`);
  else say(t, seat, call ? `calls ${call}.${allIn}` : "checks.");
  t.high = Math.max(t.high, seat.bet);
}

function changeCards(t: PokerState, seat: Seat, spots: readonly number[]): void {
  seat.drew = spots.length;
  for (const spot of spots) seat.hand[spot] = t.deck.shift()!;
  const cards = spots.length === 1 ? "1 card" : `${spots.length} cards`;
  say(t, seat, spots.length ? `changes ${cards}.` : "keeps all five.");
}

function endHand(t: PokerState): void {
  t.phase = "between";
  const left = inHand(t);
  t.shown = left.length > 1;
  const inOrder = roundFrom(t, t.dealer + 1).map((i) => t.seats[i]!);
  const give = (winners: readonly Seat[], size: number): void => {
    // Chips that don't divide go to the winners nearest the dealer's left.
    inOrder
      .filter((seat) => winners.includes(seat))
      .forEach((seat, i, { length }) => {
        const share = Math.floor(size / length) + (i < size % length ? 1 : 0);
        t.won[seat.id] = (t.won[seat.id] ?? 0) + share;
      });
  };
  // One pot for each amount somebody was all in for, so that nobody wins more from
  // another player than they put in themselves.
  let below = 0;
  let winners = left;
  const levels = [...new Set(t.seats.map((seat) => seat.total))].filter((total) => total > 0);
  for (const level of levels.sort((a, b) => a - b)) {
    const size = t.seats.reduce(
      (sum, seat) => sum + Math.max(0, Math.min(seat.total, level) - below),
      0,
    );
    const eligible = left.filter((seat) => seat.total >= level);
    if (eligible.length > 0) {
      winners = eligible;
      if (t.shown) {
        const scores = eligible.map((seat) => scoreBest(cardsOf(t, seat))).sort(compareScores);
        const best = scores.at(-1)!;
        winners = eligible.filter((seat) => compareScores(scoreBest(cardsOf(t, seat)), best) === 0);
      }
    }
    give(winners, size);
    below = level;
  }
  for (const seat of t.seats) seat.chips += t.won[seat.id] ?? 0;
  if (t.shown) for (const seat of left) say(t, seat, `shows ${describeHand(cardsOf(t, seat))}.`);
  for (const seat of inOrder) {
    if (t.won[seat.id]) say(t, seat, `wins ${t.won[seat.id]}.`);
  }
}

function seatOf(t: PokerState, id: string): Seat {
  const seat = t.seats.find((one) => one.id === id && !one.left);
  if (!seat) throw new TableError("You're not sitting at this table.");
  return seat;
}

function chipsFor(t: PokerState, spare: number): number {
  if (spare < 1) {
    throw new TableError("Every local currency in your bag is already in play at a table.");
  }
  return Math.min(buyIn(t), spare);
}

/** Up to three different places in the hand. */
function parseSpots(value: unknown): number[] {
  const spots = Array.isArray(value) ? (value as unknown[]) : [];
  const valid = spots.filter(
    (spot): spot is number => Number.isInteger(spot) && Number(spot) >= 0 && Number(spot) < HAND,
  );
  if (valid.length !== spots.length || new Set(valid).size !== valid.length) {
    throw new TableError("Pick the cards to change again.");
  }
  if (valid.length > MAX_CHANGE) {
    throw new TableError(`You can change up to ${MAX_CHANGE} cards.`);
  }
  return valid;
}

function takeTurn(t: PokerState, seat: Seat, action: TableAction): void {
  if (t.phase === "between" || t.seats[t.turn] !== seat || action.step !== t.step) {
    throw new TableError("The table has moved on. Look again.");
  }
  if (t.phase === "draw") {
    if (action.do === "done" && seat.drew !== null) return passTurn(t);
    if (action.do !== "draw" || seat.drew !== null) {
      throw new TableError("It's time to change cards.");
    }
    const spots = parseSpots(action.cards);
    changeCards(t, seat, spots);
    // Somebody with the skill for it sees the new cards before the turn passes on.
    if (action.hold === true && spots.length > 0) {
      t.fresh = spots;
      t.step += 1;
      return;
    }
  } else if (action.do === "fold") {
    bet(t, seat, null);
  } else if (action.do === "bet") {
    const { raise } = action;
    if (typeof raise !== "number" || !Number.isInteger(raise) || raise < 0) {
      throw new TableError("Bet a whole number of chips.");
    }
    const most = t.setup.most ?? Infinity;
    if (raise > most) throw new TableError(`You can raise by ${most} at most at this table.`);
    bet(t, seat, raise);
  } else {
    throw new TableError("It's time to bet.");
  }
  passTurn(t);
}

function seatView(t: PokerState, seat: Seat, isMe: boolean): PokerSeatView {
  return {
    id: seat.id,
    name: seat.name,
    face: seat.face,
    computer: isComputer(seat.id),
    chips: seat.chips,
    in: seat.in,
    away: seat.away,
    left: seat.left,
    said: seat.said,
    cards: isMe || (t.shown && seat.in) ? seat.hand : seat.in ? seat.hand.length : 0,
  };
}

/** A computer player only goes by its own cards and what everybody can see. */
function playForComputer(t: PokerState, seat: Seat): void {
  if (t.phase === "draw") return changeCards(t, seat, chooseDiscards(seat.hand));
  const raise = chooseBet({
    hand: seat.hand,
    others: inHand(t).length - 1,
    pot: pot(t),
    owed: owed(t, seat),
    chips: seat.chips,
    board: t.board ?? null,
    isRaised: t.high > (isHoldem(t) && t.phase === "bet1" ? BLINDS[1] : 0),
    hard: t.setup.hard,
  });
  bet(t, seat, raise);
}

const poker = (id: PokerId, title: string): TableGame<PokerState> => ({
  title,
  turnMs: 60_000,
  chips: true,
  pays: ["buy"],

  create: (setup = PLAIN_SETUP) => ({
    setup,
    ...(id === "holdem" ? { game: id, board: [] } : {}),
    phase: "between",
    hands: 0,
    step: 0,
    seats: [],
    dealer: -1,
    turn: 0,
    high: 0,
    deck: [],
    won: {},
    shown: false,
    log: [],
    lines: 0,
  }),

  sit(t, person, spare) {
    let seat = t.seats.find(({ id }) => id === person.id);
    if (seat && !seat.left) return;
    if (people(t).length >= MAX_SEATS) {
      throw new TableError("Every seat is taken.");
    }
    if (seat) {
      // Back with the chips they left with, so nobody leaves to protect what they won.
      Object.assign(seat, person, { left: false, away: false });
    } else {
      const chips = chipsFor(t, spare);
      seat = newSeat(person, chips);
      t.seats.push(seat);
    }
    say(t, seat, "sits down.");
    if (t.phase === "between") seatComputers(t);
  },

  leave(t, id) {
    const seat = seatOf(t, id);
    const hadTurn = t.phase !== "between" && t.seats[t.turn] === seat;
    seat.left = true;
    const folds = t.phase !== "between" && seat.in;
    say(t, seat, folds ? "folds and leaves." : "leaves the table.");
    if (!folds) return;
    seat.in = false;
    if (hadTurn || inHand(t).length === 1) passTurn(t);
  },

  act(t, id, action, spare) {
    const seat = seatOf(t, id);
    seat.away = false;
    if (action.do === "back") return;
    if (action.do === "deal") return deal(t);
    if (action.do === "buy") {
      if (seat.chips > 0 || (seat.in && t.phase !== "between")) {
        throw new TableError("You still have chips in play.");
      }
      const chips = chipsFor(t, spare);
      seat.chips += chips;
      seat.bought += chips;
      return say(t, seat, `gets ${chips} more chips.`);
    }
    takeTurn(t, seat, action);
  },

  timeOut(t, id) {
    const seat = t.seats.find((one) => one.id === id);
    if (!seat || t.phase === "between" || t.seats[t.turn] !== seat) return;
    if (isComputer(id)) {
      playForComputer(t, seat);
      return passTurn(t);
    }
    if (t.phase === "draw" && seat.drew !== null) return passTurn(t);
    seat.away = true;
    say(t, seat, "runs out of time.");
    passFor(t, seat);
    passTurn(t);
  },

  turn: (t) => ({
    waitingOn: t.phase === "between" ? [] : [t.seats[t.turn]!.id],
    number: t.step,
    ...(t.phase !== "between" && isComputer(t.seats[t.turn]!.id) ? { ms: COMPUTER_MS } : {}),
  }),

  ended(t) {
    if (t.phase !== "between" || t.hands === 0) return null;
    const winners = t.seats.filter(({ id, total }) => (t.won[id] ?? 0) > total);
    return {
      round: t.hands,
      players: t.seats.filter(({ total }) => total > 0).map(({ id }) => id),
      winners: winners.map(({ id }) => id),
      ...(t.shown && winners[0] ? { with: describeHand(cardsOf(t, winners[0])) } : {}),
    };
  },

  totals: (t): SeatTotals[] =>
    t.seats
      .filter(({ id }) => !isComputer(id))
      .map((seat) => ({
        id: seat.id,
        bought: seat.bought,
        // Chips in the pot are nobody's until the hand is over.
        balance: seat.chips - seat.bought,
        left: seat.left,
      })),

  view(t, id): PokerView {
    const mine = t.seats.find((seat) => seat.id === id && !seat.left);
    const over = t.phase === "between";
    return {
      kind: "poker",
      phase: t.phase,
      hands: t.hands,
      step: t.step,
      pot: over ? 0 : pot(t),
      high: t.high,
      most: t.setup.most ?? null,
      board: isHoldem(t) ? t.board! : null,
      turn: over ? null : t.seats[t.turn]!.id,
      seats: t.seats
        .filter((seat) => !seat.left || seat.total > 0)
        .map((seat) => seatView(t, seat, seat === mine)),
      me: mine
        ? {
            id: mine.id,
            owed: over ? 0 : owed(t, mine),
            has: mine.hand.length ? describeHand(cardsOf(t, mine)) : null,
            fresh: !over && t.seats[t.turn] === mine ? (t.fresh ?? []) : [],
          }
        : null,
      canDeal: over && t.seats.filter(canBeDealt).length >= 2,
      won: Object.entries(t.won).map(([seatId, chips]) => {
        const seat = t.seats.find((one) => one.id === seatId)!;
        return {
          id: seatId,
          name: seat.name,
          chips,
          with: t.shown ? describeHand(cardsOf(t, seat)) : null,
        };
      }),
      log: t.log,
    };
  },

  rounds(moves) {
    const hands = linesByRound(moves, ({ hands: number }) => number).map(
      ({ round, at, lines, end }) => ({
        title: round ? `Hand ${round}` : "Before the first hand",
        at,
        lines,
        // Also what somebody held who folded.
        held: [
          ...(end.board?.length ? [{ name: "On the table", cards: end.board }] : []),
          ...end.seats
            .filter(({ hand }) => hand.length > 0)
            .map(({ name, hand }) => ({ name, cards: hand })),
        ],
      }),
    );
    // Staff may be playing at this very table, so the hand that is on stays closed.
    return moves.at(-1)?.state.phase === "between" ? hands : hands.slice(0, -1);
  },
});

/** Swaps a card that was just drawn, for a skill of the game's. */
const swapDrawn: NonNullable<TableGame<PokerState>["bend"]> = (t, id, action, call) => {
  const seat = seatOf(t, id);
  const spot = Number(action.card);
  if (t.phase !== "draw" || t.seats[t.turn] !== seat || action.step !== t.step) {
    throw new TableError("The table has moved on. Look again.");
  }
  if (!t.fresh?.includes(spot)) throw new TableError("Pick a card you just drew.");
  t.deck.push(seat.hand[spot]!);
  seat.hand[spot] = t.deck.shift()!;
  say(t, seat, `${calling(call)}swaps a new card for the next one.`);
  passTurn(t);
};

export const drawPoker: TableGame<PokerState> = {
  ...poker("draw-poker", "Five-card draw"),
  bend: swapDrawn,
};
export const holdem = poker("holdem", "Texas hold'em");
