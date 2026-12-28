/**
 * Crown and anchor: put chips on six symbols, and three dice with those symbols are thrown.
 * Each die that shows a symbol pays what lies on it, and what lies on the others is lost.
 *
 * The bank goes round the table and pays the others, so bets are held to what it can pay. At a
 * table for fun the computer can hold it instead, and then one person can play alone.
 */
import { randomInt } from "node:crypto";
import { SYMBOLS, symbolName, type AnchorView } from "../chat/rp-crown-and-anchor.ts";
import { PLAIN_SETUP, ruleOf, type Setup } from "../chat/rp-table-games.ts";
import { COMPUTER_MS, computersFor, isComputer } from "./computers.ts";
import { MAX_SEATS } from "./draw-poker.ts";
import {
  linesByRound,
  TableError,
  writeLine,
  type SeatTotals,
  type TableAction,
  type TableGame,
  type TableLog,
  type TablePerson,
} from "./table-game.ts";

/** The bank when nobody at the table holds it: the computer, who can always pay. */
const HOUSE = "computer-bank";
const HOUSE_NAME = "The computer";
export const MOST_BET = 10;
const DICE = 3;
const MOVED_ON = "The table has moved on. Look again.";

interface Seat extends TablePerson {
  chips: number;
  bought: number;
  /** In this round, with a bet or with the bank. */
  in: boolean;
  /** Chips on each symbol; null until they bet, and all zero to sit the round out. */
  bets: number[] | null;
  won: number | null;
  /** Missed a round, and isn't asked again until they're back. */
  away: boolean;
  left: boolean;
}

export interface AnchorState extends TableLog {
  setup: Setup;
  phase: "between" | "bet";
  rounds: number;
  /** Counts rounds and throws. A bet doesn't, since everybody bets at the same time. */
  step: number;
  seats: Seat[];
  bank: string | null;
  /** The last throw, as places in SYMBOLS. */
  dice: number[];
}

const rule = (t: AnchorState, key: string) => ruleOf("crown-and-anchor", t.setup, key);
const buyIn = (t: AnchorState): number => Number(rule(t, "chips"));
const say = (t: AnchorState, who: string, text: string): void => writeLine(t, who, text);
const totalOf = (bets: readonly number[] | null): number =>
  (bets ?? []).reduce((sum, chips) => sum + chips, 0);
const people = (t: AnchorState): Seat[] =>
  t.seats.filter(({ id, left }) => !left && !isComputer(id));
const bankSeat = (t: AnchorState): Seat | undefined => t.seats.find(({ id }) => id === t.bank);
const bankName = (t: AnchorState): string => bankSeat(t)?.name ?? HOUSE_NAME;
const playersOf = (t: AnchorState): Seat[] =>
  t.seats.filter((seat) => seat.in && seat.id !== t.bank);

/** The most each of so many can bet, so that the bank can pay when all three dice show it. */
const mostBet = (chips: number, players: number): number =>
  Math.min(MOST_BET, Math.floor(chips / (Math.max(1, players) * DICE)));

/** Chips to start the next round with; a computer player always gets more. */
const chipsNext = (t: AnchorState, { id, chips }: Seat): number =>
  chips < 1 && isComputer(id) ? buyIn(t) : chips;
const isReady = (t: AnchorState, seat: Seat): boolean =>
  !seat.left && !seat.away && chipsNext(t, seat) > 0;

/** Who holds the bank next; null when nobody can. */
function nextBank(t: AnchorState): string | null {
  const ready = t.seats.filter((seat) => isReady(t, seat));
  if (!rule(t, "turns")) return ready.length > 0 ? HOUSE : null;
  if (ready.length < 2) return null;
  const from = t.seats.findIndex(({ id }) => id === t.bank) + 1;
  const inOrder = [...t.seats.slice(from), ...t.seats.slice(0, from)];
  const next = inOrder.find(
    (seat) => ready.includes(seat) && mostBet(chipsNext(t, seat), ready.length - 1) > 0,
  );
  return next?.id ?? null;
}

/** There are enough people, but nobody has the chips to pay the others. */
const isShort = (t: AnchorState): boolean =>
  t.phase === "between" &&
  Boolean(rule(t, "turns")) &&
  nextBank(t) === null &&
  t.seats.filter((seat) => isReady(t, seat)).length > 1;

const newSeat = (person: TablePerson, chips: number): Seat => ({
  ...person,
  chips,
  bought: chips,
  in: false,
  bets: null,
  won: null,
  away: false,
  left: false,
});

/** Between rounds: as many computer players as there is room for. */
function seatComputers(t: AnchorState): void {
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

const mostFor = (t: AnchorState, seat: Seat): number =>
  Math.min(seat.chips, mostBet(bankSeat(t)?.chips ?? Infinity, playersOf(t).length));

function startRound(t: AnchorState): void {
  seatComputers(t);
  const bank = nextBank(t);
  if (bank === null) {
    throw new TableError(
      isShort(t)
        ? "Nobody has the chips to hold the bank. Somebody has to get more."
        : "It takes two people with chips to play.",
    );
  }
  for (const seat of t.seats) {
    if (!seat.left && seat.chips < 1 && isComputer(seat.id)) {
      seat.chips += buyIn(t);
      say(t, seat.name, `gets ${buyIn(t)} more chips.`);
    }
    Object.assign(seat, { in: isReady(t, seat), bets: null, won: null });
  }
  Object.assign(t, { phase: "bet", bank, dice: [] });
  t.rounds += 1;
  t.step += 1;
  say(t, bankName(t), "holds the bank.");
  for (const seat of playersOf(t)) {
    if (!isComputer(seat.id)) continue;
    const bets = SYMBOLS.map(() => 0);
    for (let chips = randomInt(1, Math.min(4, mostFor(t, seat)) + 1); chips > 0; chips -= 1) {
      bets[randomInt(bets.length)]! += 1;
    }
    placeBet(t, seat, bets);
  }
  throwWhenReady(t);
}

function placeBet(t: AnchorState, seat: Seat, bets: number[]): void {
  seat.bets = bets;
  const on = bets.flatMap((chips, i) => (chips ? [`${chips} on the ${symbolName(i)}`] : []));
  say(t, seat.name, on.length > 0 ? `puts ${on.join(", ")}.` : "sits this one out.");
}

/** The dice are thrown when the last bet is in. */
function throwWhenReady(t: AnchorState): void {
  if (playersOf(t).some(({ bets }) => bets === null)) return;
  t.step += 1;
  t.phase = "between";
  if (playersOf(t).every(({ bets }) => totalOf(bets) === 0)) return;
  t.dice = Array.from({ length: DICE }, () => randomInt(SYMBOLS.length));
  say(t, "", `The dice show ${t.dice.map(symbolName).join(", ")}.`);
  let taken = 0;
  for (const seat of playersOf(t)) {
    if (totalOf(seat.bets) === 0) continue;
    seat.won = seat.bets!.reduce((sum, chips, i) => {
      const hits = t.dice.filter((die) => die === i).length;
      return sum + (hits > 0 ? chips * hits : -chips);
    }, 0);
    seat.chips += seat.won;
    taken -= seat.won;
  }
  const bank = bankSeat(t);
  if (bank) {
    bank.won = taken;
    bank.chips += taken;
  }
  for (const { name, won } of t.seats) {
    if (won === null) continue;
    say(t, name, won ? `${won > 0 ? "wins" : "loses"} ${Math.abs(won)}.` : "comes out even.");
  }
}

function seatOf(t: AnchorState, id: string): Seat {
  const seat = t.seats.find((one) => one.id === id && !one.left);
  if (!seat) throw new TableError("You're not sitting at this table.");
  return seat;
}

function chipsFor(t: AnchorState, spare: number): number {
  if (spare < 1) {
    throw new TableError("Every local currency in your bag is already in play at a table.");
  }
  return Math.min(buyIn(t), spare);
}

/** Ids of everybody the table waits for. All bets are made at the same time. */
const waitingOn = (t: AnchorState): string[] =>
  t.phase === "between"
    ? []
    : playersOf(t)
        .filter(({ bets }) => bets === null)
        .map(({ id }) => id);

function takeBet(t: AnchorState, seat: Seat, { bets, game }: TableAction): void {
  if (t.phase !== "bet" || game !== t.rounds || !waitingOn(t).includes(seat.id)) {
    throw new TableError(MOVED_ON);
  }
  const chips = Array.isArray(bets) ? (bets as unknown[]) : [];
  const valid = chips.filter((n): n is number => Number.isInteger(n) && Number(n) >= 0);
  if (chips.length !== SYMBOLS.length || valid.length !== chips.length) {
    throw new TableError("Put your chips down again.");
  }
  const most = mostFor(t, seat);
  if (totalOf(valid) > most) throw new TableError(`You can bet up to ${most} this round.`);
  placeBet(t, seat, valid);
  throwWhenReady(t);
}

export const crownAndAnchor: TableGame<AnchorState> = {
  title: "Crown and anchor",
  turnMs: 60_000,
  chips: true,
  pays: ["buy"],

  create: (setup = PLAIN_SETUP) => ({
    setup,
    phase: "between",
    rounds: 0,
    step: 0,
    seats: [],
    bank: null,
    dice: [],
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

  leave(t, id) {
    const seat = seatOf(t, id);
    seat.left = true;
    say(t, seat.name, "leaves the table.");
    if (t.phase !== "bet" || !seat.in) return;
    // Nothing was thrown yet, so whoever leaves takes their chips along.
    seat.in = false;
    seat.bets = null;
    if (id !== t.bank) return throwWhenReady(t);
    for (const one of t.seats) one.bets = null;
    t.phase = "between";
    t.step += 1;
    say(t, "", "Without a bank, nobody's bet counts.");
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
      if (t.phase !== "between" && seat.in) throw new TableError(MOVED_ON);
      const chips = chipsFor(t, spare);
      seat.chips += chips;
      seat.bought += chips;
      return say(t, seat.name, `gets ${chips} more chips.`);
    }
    if (action.do !== "bet") throw new TableError(MOVED_ON);
    takeBet(t, seat, action);
  },

  timeOut(t, id) {
    if (!waitingOn(t).includes(id)) return;
    const seat = t.seats.find((one) => one.id === id)!;
    seat.away = true;
    say(t, seat.name, "runs out of time.");
    placeBet(
      t,
      seat,
      SYMBOLS.map(() => 0),
    );
    throwWhenReady(t);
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

  view(t, id): AnchorView {
    const mine = t.seats.find((seat) => seat.id === id && !seat.left);
    return {
      kind: "crown-and-anchor",
      phase: t.phase,
      games: t.rounds,
      step: t.step,
      seats: t.seats
        .filter((seat) => !seat.left || seat.in)
        .map(({ bought: _bought, ...seat }) => ({ ...seat, computer: isComputer(seat.id) })),
      bank: t.bank === null ? null : { id: t.bank, name: bankName(t) },
      dice: t.dice,
      me: mine
        ? {
            id: mine.id,
            most: waitingOn(t).includes(mine.id) ? mostFor(t, mine) : 0,
          }
        : null,
      canDeal: t.phase === "between" && nextBank(t) !== null,
      isShort: isShort(t),
      hasFreeSeat: people(t).length < MAX_SEATS,
      log: t.log,
    };
  },

  rounds: (moves) =>
    linesByRound(moves, ({ rounds }) => rounds).map(({ round, at, lines }) => ({
      title: round ? `Round ${round}` : "Before the first round",
      at,
      lines,
      held: [],
    })),
};
