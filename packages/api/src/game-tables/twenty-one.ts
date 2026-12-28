/**
 * Twenty-one: bet, take cards, stop before you go over 21, and beat the dealer.
 *
 * The deal goes round the table and the dealer pays the others, so bets are held to what
 * the dealer can pay. At a table for fun the computer can deal instead, and then one
 * person can play alone.
 */
import { cardName } from "../chat/rp-playing-cards.ts";
import { PLAIN_SETUP, ruleOf, type Setup } from "../chat/rp-table-games.ts";
import { isNatural, total } from "../chat/rp-twenty-one-rules.ts";
import type { HandView, TwentyOneSeatView, TwentyOneView } from "../chat/rp-twenty-one.ts";
import { COMPUTER_MS, computersFor, houseName, isComputer } from "./computers.ts";
import { MAX_SEATS, shuffledDeck } from "./draw-poker.ts";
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
import { chooseBet, chooseMove } from "./twenty-one-computer.ts";

/** The dealer when nobody at the table deals: the computer, who can always pay. */
const HOUSE = "computer-dealer";
export const MOST_BET = 5;
const MOVED_ON = "The table has moved on. Look again.";

interface Hand extends HandView {
  /** One of two hands made from a pair: 21 in two cards then pays like any other. */
  isSplit: boolean;
}

interface Seat extends TablePerson {
  chips: number;
  bought: number;
  /** In this round, as a player or as the dealer. */
  in: boolean;
  /** Null until they bet; 0 sits the round out. */
  bet: number | null;
  /** One hand, or two after splitting a pair. */
  hands: Hand[];
  won: number | null;
  /** Can swap a card, so the game waits for them also when there is nothing else to pick. */
  holds: boolean;
  /** Missed a turn, and isn't dealt in until they're back. */
  away: boolean;
  left: boolean;
}

export interface TwentyOneState extends TableLog {
  setup: Setup;
  phase: "between" | "bet" | "play" | "dealer";
  rounds: number;
  /** Counts turns, so a second press of a button can't act on the next one. */
  step: number;
  seats: Seat[];
  dealer: string | null;
  dealerCards: string[];
  /** Whose turn it is, and which of their hands. */
  turn: string | null;
  at: number;
  deck: string[];
  /** A card has come since the last swap, so another swap is allowed. */
  fresh: boolean;
}

const rule = (t: TwentyOneState, key: string) => ruleOf("twenty-one", t.setup, key);
const buyIn = (t: TwentyOneState): number => Number(rule(t, "chips"));
const say = (t: TwentyOneState, who: string, text: string): void => writeLine(t, who, text);
const people = (t: TwentyOneState): Seat[] =>
  t.seats.filter(({ id, left }) => !left && !isComputer(id));

const dealerSeat = (t: TwentyOneState): Seat | undefined =>
  t.seats.find(({ id }) => id === t.dealer);
const dealerName = (t: TwentyOneState): string => dealerSeat(t)?.name ?? houseName(t.setup);
const dealerChips = (t: TwentyOneState): number => dealerSeat(t)?.chips ?? Infinity;
/** Everybody who plays against the dealer this round, starting left of the dealer. */
function playersOf(t: TwentyOneState): Seat[] {
  const from = t.seats.findIndex(({ id }) => id === t.dealer) + 1;
  return [...t.seats.slice(from), ...t.seats.slice(0, from)].filter(
    (seat) => seat.in && seat.id !== t.dealer,
  );
}

/** The most each of so many players can bet, so that the dealer can pay them all double. */
function mostBet(t: TwentyOneState, chips: number, players: number): number {
  const times = rule(t, "natural") || rule(t, "double") ? 2 : 1;
  return Math.min(
    t.setup.most ?? MOST_BET,
    MOST_BET,
    Math.floor(chips / (Math.max(1, players) * times)),
  );
}

/** Chips to start the next round with; a computer player always gets more. */
const chipsNext = (t: TwentyOneState, { id, chips }: Seat): number =>
  chips < 1 && isComputer(id) ? buyIn(t) : chips;
const isReady = (t: TwentyOneState, seat: Seat): boolean =>
  !seat.left && !seat.away && chipsNext(t, seat) > 0;

/** Who deals the next round; null when nobody can. */
function nextDealer(t: TwentyOneState): string | null {
  const ready = t.seats.filter((seat) => isReady(t, seat));
  if (!rule(t, "turns")) return ready.length > 0 ? HOUSE : null;
  if (ready.length < 2) return null;
  const from = t.seats.findIndex(({ id }) => id === t.dealer) + 1;
  const inOrder = [...t.seats.slice(from), ...t.seats.slice(0, from)];
  const next = inOrder.find(
    (seat) => ready.includes(seat) && mostBet(t, chipsNext(t, seat), ready.length - 1) > 0,
  );
  return next?.id ?? null;
}

/** There are enough people, but nobody has the chips to pay the others. */
const isShort = (t: TwentyOneState): boolean =>
  t.phase === "between" &&
  Boolean(rule(t, "turns")) &&
  nextDealer(t) === null &&
  t.seats.filter((seat) => isReady(t, seat)).length > 1;

const newSeat = (person: TablePerson, chips: number): Seat => ({
  ...person,
  chips,
  bought: chips,
  in: false,
  bet: null,
  hands: [],
  won: null,
  holds: false,
  away: false,
  left: false,
});
const newHand = (cards: string[], bet: number, isSplit = false): Hand => ({
  cards,
  bet,
  isSplit,
  done: null,
  isLast: false,
  won: null,
});

/** Between rounds: as many computer players as there is room for, with chips to play. */
function seatComputers(t: TwentyOneState): void {
  const wanted = computersFor(t.setup, people(t).length);
  for (const seat of t.seats) {
    if (isComputer(seat.id) && !seat.left && !wanted.some(({ id }) => id === seat.id)) {
      seat.left = true;
      say(t, seat.name, "gives up the seat.");
    }
  }
  for (const person of wanted) {
    const seat = t.seats.find(({ id }) => id === person.id);
    if (seat) seat.left = false;
    else t.seats.push(newSeat(person, buyIn(t)));
  }
}

function startRound(t: TwentyOneState): void {
  seatComputers(t);
  const dealer = nextDealer(t);
  if (dealer === null) {
    throw new TableError(
      isShort(t)
        ? "Nobody has the chips to deal. Somebody has to get more."
        : "It takes two people with chips to play.",
    );
  }
  for (const seat of t.seats) {
    if (!seat.left && seat.chips < 1 && isComputer(seat.id)) {
      seat.chips += buyIn(t);
      say(t, seat.name, `gets ${buyIn(t)} more chips.`);
    }
    Object.assign(seat, { in: isReady(t, seat), bet: null, hands: [], won: null });
  }
  Object.assign(t, { phase: "bet", dealer, dealerCards: [], turn: null, at: 0, fresh: false });
  t.rounds += 1;
  t.step += 1;
  t.deck = shuffledDeck();
  say(t, dealerName(t), "deals.");
  for (const seat of playersOf(t)) {
    if (isComputer(seat.id)) placeBet(t, seat, chooseBet(mostFor(t, seat), t.setup.hard));
  }
  dealWhenReady(t);
}

const mostFor = (t: TwentyOneState, seat: Seat): number =>
  Math.min(seat.chips, mostBet(t, dealerChips(t), playersOf(t).length));

function placeBet(t: TwentyOneState, seat: Seat, chips: number): void {
  seat.bet = chips;
  say(t, seat.name, chips ? `bets ${chips}.` : "sits this one out.");
}

/** The cards come when the last bet is in. */
function dealWhenReady(t: TwentyOneState): void {
  if (playersOf(t).some(({ bet }) => bet === null)) return;
  t.step += 1;
  const betting = playersOf(t).filter(({ bet }) => bet);
  if (betting.length === 0) {
    t.phase = "between";
    return;
  }
  for (const seat of betting) seat.hands = [newHand([t.deck.shift()!], seat.bet!)];
  t.dealerCards = [t.deck.shift()!];
  for (const { hands } of betting) hands[0]!.cards.push(t.deck.shift()!);
  t.dealerCards.push(t.deck.shift()!);
  for (const seat of betting) {
    if (!isNatural(seat.hands[0]!.cards)) continue;
    seat.hands[0]!.done = "natural";
    say(t, seat.name, "has 21 in two cards.");
  }
  t.phase = "play";
  if (isNatural(t.dealerCards)) return settle(t);
  nextHand(t);
}

/** On to the next hand that is still open, then the dealer, then the end of the round. */
function nextHand(t: TwentyOneState): void {
  t.step += 1;
  t.fresh = true;
  for (const seat of playersOf(t)) {
    const at = seat.hands.findIndex(({ done }) => done === null);
    if (at < 0) continue;
    Object.assign(t, { turn: seat.id, at });
    if (seat.away) finishHand(t);
    else stopIfDone(t);
    return;
  }
  // Everybody went over or has been beaten to it with 21 in two cards.
  if (!playersOf(t).some(({ hands }) => hands.some(({ done }) => done === "stand"))) {
    return settle(t);
  }
  Object.assign(t, { phase: "dealer", turn: t.dealer });
  say(t, dealerName(t), `turns over the ${cardName(t.dealerCards[1]!)}.`);
  const dealer = dealerSeat(t);
  if (dealer && (dealer.left || dealer.away)) playOutDealer(t);
}

const seatOnTurn = (t: TwentyOneState): Seat | undefined => t.seats.find(({ id }) => id === t.turn);
const handOnTurn = (t: TwentyOneState): Hand => seatOnTurn(t)!.hands[t.at]!;
const cardsOnTurn = (t: TwentyOneState): string[] =>
  t.phase === "dealer" ? t.dealerCards : handOnTurn(t).cards;

/** Whether the only thing left for this hand is to stop. */
function isDone(t: TwentyOneState): boolean {
  const { points } = total(cardsOnTurn(t));
  if (points >= 21) return true;
  return t.phase === "dealer" ? Boolean(rule(t, "stop17")) && points > 16 : handOnTurn(t).isLast;
}

/** Whoever could still swap a card gets to look at it first. */
function stopIfDone(t: TwentyOneState): void {
  if (isDone(t) && !(t.fresh && seatOnTurn(t)?.holds)) finishHand(t);
}

function finishHand(t: TwentyOneState): void {
  const cards = cardsOnTurn(t);
  const { points } = total(cards);
  const name = seatOnTurn(t)?.name ?? houseName(t.setup);
  say(t, name, points > 21 ? `goes over with ${points}.` : `stops at ${points}.`);
  if (t.phase === "dealer") return settle(t);
  const hand = handOnTurn(t);
  hand.done = points > 21 ? "over" : isNatural(cards) && !hand.isSplit ? "natural" : "stand";
  nextHand(t);
}

function takeCard(t: TwentyOneState): string {
  const card = t.deck.shift()!;
  cardsOnTurn(t).push(card);
  t.fresh = true;
  t.step += 1;
  return cardName(card);
}

/** The most this hand could still cost the dealer. */
function mostItPays(t: TwentyOneState, { bet, cards, done, isSplit }: Hand): number {
  if (done === "over") return 0;
  const couldBeNatural = done === "natural" || (done === null && cards.length === 2 && !isSplit);
  return bet * (couldBeNatural && rule(t, "natural") ? 2 : 1);
}

/** On two cards, whether both the player and the dealer have the chips for as much again. */
function canAdd(t: TwentyOneState): boolean {
  if (!rule(t, "double") || t.phase !== "play") return false;
  const seat = seatOnTurn(t)!;
  const hand = handOnTurn(t);
  if (hand.cards.length !== 2 || hand.isLast || hand.done || total(hand.cards).points === 21) {
    return false;
  }
  const staked = seat.hands.reduce((sum, { bet }) => sum + bet, 0);
  const others = t.seats.flatMap(({ hands }) => hands).filter((one) => one !== hand);
  const lost = others.reduce((sum, { done, bet }) => sum + (done === "over" ? bet : 0), 0);
  const risk = others.reduce((sum, one) => sum + mostItPays(t, one), 0);
  return seat.chips >= staked + hand.bet && dealerChips(t) + lost >= risk + 2 * hand.bet;
}

/** Two cards of the same rank, once a round. */
function canSplit(t: TwentyOneState): boolean {
  const cards = t.phase === "play" ? handOnTurn(t).cards : [];
  return canAdd(t) && seatOnTurn(t)!.hands.length === 1 && cards[0]![0] === cards[1]![0];
}

function play(t: TwentyOneState, what: unknown): void {
  const seat = seatOnTurn(t);
  const name = seat?.name ?? houseName(t.setup);
  if (what === "stand") {
    if (t.phase === "dealer" && rule(t, "stop17") && !isDone(t)) {
      throw new TableError("The dealer has to take a card up to 16.");
    }
    return finishHand(t);
  }
  if (what === "hit") {
    if (isDone(t)) throw new TableError("You can't take another card.");
    say(t, name, `takes the ${takeCard(t)}.`);
  } else if (what === "double" && canAdd(t)) {
    const hand = handOnTurn(t);
    hand.bet *= 2;
    hand.isLast = true;
    say(t, name, `doubles down to ${hand.bet} and takes the ${takeCard(t)}.`);
  } else if (what === "split" && canSplit(t)) {
    const { cards, bet } = handOnTurn(t);
    const [one, two] = cards as [string, string];
    say(t, name, `splits the ${cardName(one)} and the ${cardName(two)} into two hands.`);
    seat!.hands = [one, two].map((card) => newHand([card, t.deck.shift()!], bet, true));
    t.fresh = true;
    t.step += 1;
  } else {
    throw new TableError("There aren't the chips for that.");
  }
  stopIfDone(t);
}

const computerPlays = (t: TwentyOneState): void =>
  play(
    t,
    chooseMove({
      cards: cardsOnTurn(t),
      dealerShows: t.dealerCards[0]!,
      isDealer: t.phase === "dealer",
      canDouble: canAdd(t),
      canSplit: canSplit(t),
      hard: t.setup.hard,
    }),
  );

/** A dealer who isn't there plays the way the computer would. */
function playOutDealer(t: TwentyOneState): void {
  dealerSeat(t)!.holds = false;
  while (t.phase === "dealer") {
    if (isDone(t)) finishHand(t);
    else computerPlays(t);
  }
}

function settle(t: TwentyOneState): void {
  const dealt = total(t.dealerCards).points;
  const dealerNatural = isNatural(t.dealerCards);
  if (dealerNatural && t.phase === "play") say(t, dealerName(t), "has 21 in two cards.");
  let taken = 0;
  for (const seat of playersOf(t)) {
    if (seat.hands.length === 0) continue;
    for (const hand of seat.hands) {
      const { points } = total(hand.cards);
      const natural = isNatural(hand.cards) && !hand.isSplit;
      if (points > 21) hand.won = -hand.bet;
      else if (natural || dealerNatural) {
        const pays = hand.bet * (rule(t, "natural") ? 2 : 1);
        hand.won = natural ? (dealerNatural ? 0 : pays) : -hand.bet;
      } else if (dealt > 21 || points > dealt) hand.won = hand.bet;
      else hand.won = points < dealt ? -hand.bet : 0;
      hand.done ??= "stand";
    }
    seat.won = seat.hands.reduce((sum, { won }) => sum + won!, 0);
    seat.chips += seat.won;
    taken -= seat.won;
  }
  const dealer = dealerSeat(t);
  if (dealer) {
    dealer.won = taken;
    dealer.chips += taken;
  }
  for (const { name, won } of t.seats) {
    if (won !== null) {
      say(t, name, won ? `${won > 0 ? "wins" : "loses"} ${Math.abs(won)}.` : "comes out even.");
    }
  }
  Object.assign(t, { phase: "between", turn: null });
  t.step += 1;
}

function seatOf(t: TwentyOneState, id: string): Seat {
  const seat = t.seats.find((one) => one.id === id && !one.left);
  if (!seat) throw new TableError("You're not sitting at this table.");
  return seat;
}

function chipsFor(t: TwentyOneState, spare: number): number {
  if (spare < 1) {
    throw new TableError("Every local currency in your bag is already in play at a table.");
  }
  return Math.min(buyIn(t), spare);
}

/** Ids of everybody the table waits for. All bets are made at the same time. */
function waitingOn(t: TwentyOneState): string[] {
  if (t.phase === "between") return [];
  if (t.phase !== "bet") return [t.turn!];
  return playersOf(t)
    .filter(({ bet }) => bet === null)
    .map(({ id }) => id);
}

const seatView = (t: TwentyOneState, seat: Seat): TwentyOneSeatView => ({
  id: seat.id,
  name: seat.name,
  face: seat.face,
  computer: isComputer(seat.id),
  chips: seat.chips,
  in: seat.in,
  bet: seat.bet,
  hands: seat.hands.map(({ cards, bet, done, isLast, won }) => ({
    cards,
    bet,
    done,
    isLast,
    won,
  })),
  won: seat.won,
  away: seat.away,
  left: seat.left,
});

export const twentyOne: TableGame<TwentyOneState> = {
  title: "Twenty-one",
  turnMs: 60_000,
  chips: true,
  pays: ["buy"],

  create: (setup = PLAIN_SETUP) => ({
    setup,
    phase: "between",
    rounds: 0,
    step: 0,
    seats: [],
    dealer: null,
    dealerCards: [],
    turn: null,
    at: 0,
    deck: [],
    fresh: false,
    log: [],
    lines: 0,
  }),

  sit(t, person, spare) {
    let seat = t.seats.find(({ id }) => id === person.id);
    if (seat && !seat.left) return;
    if (people(t).length >= MAX_SEATS) throw new TableError("Every seat is taken.");
    if (seat) {
      // Back with the chips they left with, so nobody leaves to protect what they won.
      Object.assign(seat, person, { left: false, away: false });
    } else {
      seat = newSeat(person, chipsFor(t, spare));
      t.seats.push(seat);
    }
    say(t, seat.name, "sits down.");
    if (t.phase === "between") seatComputers(t);
  },

  /** Once there are cards the round is played out, so nobody gets away from a bad hand. */
  leave(t, id) {
    const seat = seatOf(t, id);
    seat.left = true;
    seat.holds = false;
    say(t, seat.name, "leaves the table.");
    if (t.phase === "bet" && seat.in) {
      seat.in = false;
      seat.bet = null;
      if (id === t.dealer) {
        for (const one of t.seats) one.bet = null;
        t.phase = "between";
        t.step += 1;
      } else dealWhenReady(t);
    } else if (t.phase === "dealer" && t.turn === id) {
      playOutDealer(t);
    } else if (t.phase === "play" && seat.hands.some(({ done }) => done === null)) {
      const hadTurn = t.turn === id;
      for (const hand of seat.hands) {
        hand.done ??= total(hand.cards).points > 21 ? "over" : "stand";
      }
      if (hadTurn) nextHand(t);
    }
    // Nobody is left to watch the computer play the rest.
    if (people(t).length > 0) return;
    for (let [next] = waitingOn(t); next; [next] = waitingOn(t)) twentyOne.timeOut(t, next);
  },

  act(t, id, action, spare) {
    const seat = seatOf(t, id);
    seat.away = false;
    if (action.do === "back") return;
    if (action.do === "deal") {
      // Two people pressed at the same time: the round they both wanted is on.
      if (action.game !== t.rounds) return;
      if (t.phase !== "between") throw new TableError(MOVED_ON);
      return startRound(t);
    }
    if (action.do === "buy") {
      if (seat.chips > 0 && !isShort(t)) throw new TableError("You still have chips.");
      const chips = chipsFor(t, spare);
      seat.chips += chips;
      seat.bought += chips;
      return say(t, seat.name, `gets ${chips} more chips.`);
    }
    seat.holds = action.hold === true;
    if (action.do === "bet") return takeBet(t, seat, action);
    if (t.turn !== id || action.step !== t.step) throw new TableError(MOVED_ON);
    play(t, action.do);
  },

  bend(t, id, action, call) {
    const seat = seatOf(t, id);
    if (t.turn !== id || action.step !== t.step) throw new TableError(MOVED_ON);
    if (!t.fresh) throw new TableError("You can swap one card for each card you're dealt.");
    const cards = cardsOnTurn(t);
    const spot = Number(action.card);
    const old = Number.isInteger(spot) ? cards[spot] : undefined;
    if (!old) throw new TableError("Pick one of your cards.");
    const card = t.deck.shift()!;
    cards[spot] = card;
    t.fresh = false;
    t.step += 1;
    seat.away = false;
    say(t, seat.name, `${calling(call)}swaps the ${cardName(old)} for the ${cardName(card)}.`);
    stopIfDone(t);
  },

  timeOut(t, id) {
    if (!waitingOn(t).includes(id)) return;
    if (isComputer(id)) return isDone(t) ? finishHand(t) : computerPlays(t);
    const seat = t.seats.find((one) => one.id === id)!;
    seat.away = true;
    say(t, seat.name, "runs out of time.");
    if (t.phase === "bet") {
      placeBet(t, seat, 0);
      dealWhenReady(t);
    } else if (t.phase === "dealer") playOutDealer(t);
    else finishHand(t);
  },

  turn(t) {
    const waiting = waitingOn(t);
    const isAuto = waiting.length > 0 && waiting.every(isComputer);
    return { waitingOn: waiting, number: t.step, ...(isAuto ? { ms: COMPUTER_MS } : {}) };
  },

  ended({ phase, rounds, seats }) {
    if (phase !== "between" || rounds === 0) return null;
    const played = seats.filter(({ won }) => won !== null);
    return {
      round: rounds,
      players: played.map(({ id }) => id),
      winners: played.filter(({ won }) => won! > 0).map(({ id }) => id),
    };
  },

  totals: (t): SeatTotals[] =>
    t.seats
      .filter(({ id }) => !isComputer(id))
      .map(({ id, bought, chips, left }) => ({ id, bought, balance: chips - bought, left })),

  view(t, id): TwentyOneView {
    const mine = t.seats.find((seat) => seat.id === id && !seat.left);
    const isMyTurn = mine !== undefined && t.turn === mine.id;
    const isOpen = t.phase === "dealer" || t.phase === "between";
    return {
      kind: "twenty-one",
      phase: t.phase,
      games: t.rounds,
      step: t.step,
      seats: t.seats.filter((seat) => !seat.left || seat.in).map((seat) => seatView(t, seat)),
      dealer: t.dealer === null ? null : { id: t.dealer, name: dealerName(t) },
      // Nobody sees the second card before the dealer's turn, the dealer included.
      dealerCards: t.dealerCards.map((card, i) => (i === 1 && !isOpen ? null : card)),
      turn: t.turn,
      at: t.at,
      me: mine
        ? {
            id: mine.id,
            most: t.phase === "bet" && mine.in && mine.id !== t.dealer ? mostFor(t, mine) : 0,
            canDouble: isMyTurn && canAdd(t),
            canSplit: isMyTurn && canSplit(t),
            canSwap: isMyTurn && t.fresh,
          }
        : null,
      canDeal: t.phase === "between" && nextDealer(t) !== null,
      isShort: isShort(t),
      hasFreeSeat: people(t).length < MAX_SEATS,
      log: t.log,
    };
  },

  rounds(moves) {
    const rounds = linesByRound(moves, ({ rounds: number }) => number).map(
      ({ round, at, lines, end }) => ({
        title: round ? `Round ${round}` : "Before the first round",
        at,
        lines,
        held: [
          ...(end.dealerCards.length > 0
            ? [{ name: `${dealerName(end)}, dealing`, cards: end.dealerCards }]
            : []),
          ...end.seats.flatMap(({ name, hands }) =>
            hands.map(({ cards }, i) => ({
              name: hands.length > 1 ? `${name}, hand ${i + 1}` : name,
              cards,
            })),
          ),
        ],
      }),
    );
    // Staff may be playing at this very table, so the round that is on stays closed.
    return moves.at(-1)?.state.phase === "between" ? rounds : rounds.slice(0, -1);
  },
};

function takeBet(t: TwentyOneState, seat: Seat, { chips, game }: TableAction): void {
  if (t.phase !== "bet" || game !== t.rounds || !waitingOn(t).includes(seat.id)) {
    throw new TableError(MOVED_ON);
  }
  if (typeof chips !== "number" || !Number.isInteger(chips) || chips < 0) {
    throw new TableError("Bet a whole number of chips.");
  }
  const most = mostFor(t, seat);
  if (chips > most) throw new TableError(`You can bet up to ${most} this round.`);
  placeBet(t, seat, chips);
  dealWhenReady(t);
}
