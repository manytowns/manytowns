/**
 * Five-card draw: ante, bets, change up to three cards, bets, show.
 *
 * Drawing on your own turn is what a skill that swaps a card needs
 * (p. 47: replace a card just drawn), which is why the game is draw and not hold'em.
 */
import { randomInt } from "node:crypto";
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

export interface PokerState extends TableLog {
  setup: Setup;
  phase: "between" | "bet1" | "draw" | "bet2";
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

const buyIn = (t: PokerState): number => Number(ruleOf("draw-poker", t.setup, "chips"));
const rank = (card: string): number => RANKS.indexOf(card[0]!);

export function shuffledDeck(): string[] {
  const deck = [...RANKS].flatMap((r) => [...SUITS].map((s) => r + s));
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}

/** A list to compare from left to right: the kind of hand, then its ranks by weight. */
export function scoreHand(hand: readonly string[]): number[] {
  const count = new Map<number, number>();
  for (const card of hand) count.set(rank(card), (count.get(rank(card)) ?? 0) + 1);
  let ranks = [...count.keys()].sort((a, b) => count.get(b)! - count.get(a)! || b - a);
  const [first = 0, second = 0] = ranks.map((r) => count.get(r)!);
  const flush = hand.every((card) => card[1] === hand[0]![1]);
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

export function describeHand(hand: readonly string[]): string {
  const [kind = 0, a = 0, b = 0] = scoreHand(hand);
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
    seat.hand = seat.in ? t.deck.splice(0, HAND) : [];
    if (!seat.in) continue;
    seat.chips -= ANTE;
    seat.total = ANTE;
  }
  t.dealer = roundFrom(t, t.dealer + 1).find((i) => t.seats[i]!.in)!;
  say(t, null, `${t.seats[t.dealer]!.name} deals. Everybody puts in ${ANTE}.`);
  t.turn = t.dealer;
  passTurn(t);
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
    if (t.phase === "bet2") return endHand(t);
    t.phase = t.phase === "bet1" ? "draw" : "bet2";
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
        const scores = eligible.map((seat) => scoreHand(seat.hand)).sort(compareScores);
        const best = scores.at(-1)!;
        winners = eligible.filter((seat) => compareScores(scoreHand(seat.hand), best) === 0);
      }
    }
    give(winners, size);
    below = level;
  }
  for (const seat of t.seats) seat.chips += t.won[seat.id] ?? 0;
  if (t.shown) for (const seat of left) say(t, seat, `shows ${describeHand(seat.hand)}.`);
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
    isRaised: t.high > 0,
    hard: t.setup.hard,
  });
  bet(t, seat, raise);
}

export const drawPoker: TableGame<PokerState> = {
  title: "Five-card draw",
  turnMs: 60_000,
  chips: true,
  pays: ["buy"],

  create: (setup = PLAIN_SETUP) => ({
    setup,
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

  bend(t, id, action, call) {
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
      turn: over ? null : t.seats[t.turn]!.id,
      seats: t.seats
        .filter((seat) => !seat.left || seat.total > 0)
        .map((seat) => seatView(t, seat, seat === mine)),
      me: mine
        ? {
            id: mine.id,
            owed: over ? 0 : owed(t, mine),
            has: mine.hand.length ? describeHand(mine.hand) : null,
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
          with: t.shown ? describeHand(seat.hand) : null,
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
        held: end.seats
          .filter(({ hand }) => hand.length > 0)
          .map(({ name, hand }) => ({ name, cards: hand })),
      }),
    );
    // Staff may be playing at this very table, so the hand that is on stays closed.
    return moves.at(-1)?.state.phase === "between" ? hands : hands.slice(0, -1);
  },
};
