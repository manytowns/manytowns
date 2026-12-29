/**
 * Games where everybody bets at the same time against one bank: crown and anchor, and roulette.
 *
 * The bank goes round the table and pays the others, so bets are held to what it can pay. At a
 * table for fun the computer can hold it instead, and then one person can play alone. What there
 * is to bet on, and what it pays, is with each game.
 */
import { randomInt } from "node:crypto";
import type { BankView } from "../chat/rp-bank-game.ts";
import type { GameView } from "../chat/rp-game-table.ts";
import { PLAIN_SETUP, ruleOf, type GameId, type Setup } from "../chat/rp-table-games.ts";
import { COMPUTER_MS, computersFor, houseName, isComputer } from "./computers.ts";
import { MAX_SEATS } from "./draw-poker.ts";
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

/** The bank when nobody at the table holds it: the computer, who can always pay. */
const HOUSE = "computer-bank";
/** How long the dice lie there while somebody can still throw one again. */
const LOOK_MS = 15_000;
const MOVED_ON = "The table has moved on. Look again.";

interface Seat extends TablePerson {
  chips: number;
  bought: number;
  /** In this round, with a bet or with the bank. */
  in: boolean;
  /** Chips on each place; null until they bet, and all zero to sit the round out. */
  bets: number[] | null;
  won: number | null;
  /** Has the skill to throw a die again after this throw, and hasn't said yet whether they do. */
  canBend?: boolean;
  /** Missed a round, and isn't asked again until they're back. */
  away: boolean;
  left: boolean;
}

export interface BankState extends TableLog {
  setup: Setup;
  /** `thrown`: the dice lie there, but nothing is paid until nobody can change them any more. */
  phase: "between" | "bet" | "thrown";
  rounds: number;
  /** Counts rounds and throws. A bet doesn't, since everybody bets at the same time. */
  step: number;
  seats: Seat[];
  bank: string | null;
  /** The most the house can lose this round, where it holds the bank for currency. */
  house?: number;
  /** How the last round fell, in the game's own numbers. */
  dice: number[];
}

/** What sets one of these games apart. */
export interface BankRules {
  id: GameId;
  title: string;
  turnMs?: number;
  /** How many places there are to bet on. */
  spots: number;
  /** The most somebody can bet in one round. */
  mostBet: number;
  /** What the bank needs for each player, so that everybody can bet at least one chip. */
  leastRisk: number;
  /** Nobody can bet on this place at this table. */
  isOff?(setup: Setup, spot: number): boolean;
  /** A place after its number of chips, such as "on the crown". */
  on(spot: number): string;
  /** The dice, or the ball. */
  fall(setup: Setup): number[];
  /** How it fell, in a sentence. */
  said(dice: readonly number[]): string;
  /** Chips won with these bets, or lost when below zero. */
  settle(bets: readonly number[], dice: readonly number[]): number;
  /** The most the bank could have to pay for these bets. */
  risk(bets: readonly number[]): number;
  /** Where one die can be thrown again by a skill: how many sides it has, and what each is called. */
  die?: { sides: number; name(side: number): string };
}

export function bankGame<View extends BankView & GameView>(
  game: BankRules,
  kind: View["kind"],
): TableGame<BankState> {
  const rule = (t: BankState, key: string) => ruleOf(game.id, t.setup, key);
  const buyIn = (t: BankState): number => Number(rule(t, "chips"));
  const say = (t: BankState, who: string, text: string): void => writeLine(t, who, text);
  const totalOf = (bets: readonly number[] | null): number =>
    (bets ?? []).reduce((sum, chips) => sum + chips, 0);
  const people = (t: BankState): Seat[] =>
    t.seats.filter(({ id, left }) => !left && !isComputer(id));
  const bankSeat = (t: BankState): Seat | undefined => t.seats.find(({ id }) => id === t.bank);
  const bankName = (t: BankState): string => bankSeat(t)?.name ?? houseName(t.setup);
  const playersOf = (t: BankState): Seat[] =>
    t.seats.filter((seat) => seat.in && seat.id !== t.bank);

  /** What the bank can lose to each of so many players. */
  const coverFor = (chips: number, players: number): number =>
    Math.floor(chips / Math.max(1, players));

  /** Chips to start the next round with; a computer player always gets more. */
  const chipsNext = (t: BankState, { id, chips }: Seat): number =>
    chips < 1 && isComputer(id) ? buyIn(t) : chips;
  const isReady = (t: BankState, seat: Seat): boolean =>
    !seat.left && !seat.away && chipsNext(t, seat) > 0;

  /** Who holds the bank next; null when nobody can. */
  function nextBank(t: BankState): string | null {
    const ready = t.seats.filter((seat) => isReady(t, seat));
    if (!rule(t, "turns")) return ready.length > 0 ? HOUSE : null;
    if (ready.length < 2) return null;
    const from = t.seats.findIndex(({ id }) => id === t.bank) + 1;
    const inOrder = [...t.seats.slice(from), ...t.seats.slice(0, from)];
    const next = inOrder.find(
      (seat) =>
        ready.includes(seat) && coverFor(chipsNext(t, seat), ready.length - 1) >= game.leastRisk,
    );
    return next?.id ?? null;
  }

  /** There are enough people, but nobody has the chips to pay the others. */
  const isShort = (t: BankState): boolean =>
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
  function seatComputers(t: BankState): void {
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

  /** What the bank can lose to one player this round. */
  const cover = (t: BankState): number =>
    coverFor(bankSeat(t)?.chips ?? t.house ?? Number.MAX_SAFE_INTEGER, playersOf(t).length);
  const mostFor = (t: BankState, seat: Seat): number =>
    Math.min(
      seat.chips,
      t.setup.most ?? game.mostBet,
      game.mostBet,
      Math.floor(cover(t) / game.leastRisk),
    );

  /** A few chips here and there, as far as the bank can pay for them. */
  function computerBets(t: BankState, seat: Seat): number[] {
    const open = Array.from({ length: game.spots }, (_, i) => i).filter(
      (spot) => !game.isOff?.(t.setup, spot),
    );
    let bets = Array<number>(game.spots).fill(0);
    for (let chips = randomInt(1, Math.min(4, mostFor(t, seat)) + 1); chips > 0; chips -= 1) {
      const more = [...bets];
      more[open[randomInt(open.length)]!]! += 1;
      if (game.risk(more) <= cover(t)) bets = more;
    }
    return bets;
  }

  function startRound(t: BankState, house: number): void {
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
      Object.assign(seat, { in: isReady(t, seat), bets: null, won: null, canBend: false });
    }
    Object.assign(t, { phase: "bet", bank, dice: [] });
    if (Number.isFinite(house)) t.house = house;
    if (cover(t) < game.leastRisk) {
      throw new TableError(`${bankName(t)} can't pay out anything right now. Try again later.`);
    }
    t.rounds += 1;
    t.step += 1;
    say(t, bankName(t), "holds the bank.");
    for (const seat of playersOf(t)) {
      if (!isComputer(seat.id)) continue;
      placeBet(t, seat, computerBets(t, seat));
    }
    throwWhenReady(t);
  }

  function placeBet(t: BankState, seat: Seat, bets: number[]): void {
    seat.bets = bets;
    const on = bets.flatMap((chips, i) => (chips ? [`${chips} ${game.on(i)}`] : []));
    say(t, seat.name, on.length > 0 ? `puts ${on.join(", ")}.` : "sits this one out.");
  }

  /** The dice are thrown when the last bet is in. */
  function throwWhenReady(t: BankState): void {
    if (t.phase !== "bet" || playersOf(t).some(({ bets }) => bets === null)) return;
    t.step += 1;
    t.phase = "between";
    if (playersOf(t).every(({ bets }) => totalOf(bets) === 0)) return;
    t.dice = game.fall(t.setup);
    say(t, "", game.said(t.dice));
    t.phase = "thrown";
    payWhenReady(t);
  }

  /** What a seat wins or loses as the dice lie now; null when it has no part in it. */
  function wonBy(t: BankState, seat: Seat): number | null {
    if (seat.in && seat.id === t.bank) {
      return playersOf(t).reduce((taken, one) => taken - (wonBy(t, one) ?? 0), 0);
    }
    return seat.in && totalOf(seat.bets) > 0 ? game.settle(seat.bets!, t.dice) : null;
  }

  /** The bets are settled once nobody can throw a die again. */
  function payWhenReady(t: BankState): void {
    if (t.seats.some(({ canBend }) => canBend)) return;
    t.phase = "between";
    const won = t.seats.map((seat) => wonBy(t, seat));
    t.seats.forEach((seat, i) => {
      seat.won = won[i]!;
      seat.chips += won[i] ?? 0;
    });
    for (const { name, won } of t.seats) {
      if (won === null) continue;
      say(t, name, won ? `${won > 0 ? "wins" : "loses"} ${Math.abs(won)}.` : "comes out even.");
    }
  }

  function seatOf(t: BankState, id: string): Seat {
    const seat = t.seats.find((one) => one.id === id && !one.left);
    if (!seat) throw new TableError("You're not sitting at this table.");
    return seat;
  }

  function chipsFor(t: BankState, spare: number): number {
    if (spare < 1) {
      throw new TableError("All you have in your bag is already in play at a table.");
    }
    return Math.min(buyIn(t), spare);
  }

  /** Ids of everybody the table waits for. All bets are made at the same time. */
  const waitingOn = (t: BankState): string[] =>
    t.phase !== "bet"
      ? t.seats.filter(({ canBend }) => t.phase === "thrown" && canBend).map(({ id }) => id)
      : playersOf(t)
          .filter(({ bets }) => bets === null)
          .map(({ id }) => id);

  function takeBet(t: BankState, seat: Seat, action: TableAction, canBend: boolean): void {
    if (t.phase !== "bet" || action.game !== t.rounds || !waitingOn(t).includes(seat.id)) {
      throw new TableError(MOVED_ON);
    }
    const chips = Array.isArray(action.bets) ? (action.bets as unknown[]) : [];
    const valid = chips.filter((n): n is number => Number.isInteger(n) && Number(n) >= 0);
    if (chips.length !== game.spots || valid.length !== chips.length) {
      throw new TableError("Put your chips down again.");
    }
    if (valid.some((n, spot) => n > 0 && game.isOff?.(t.setup, spot))) {
      throw new TableError("Put your chips down again.");
    }
    const most = mostFor(t, seat);
    if (totalOf(valid) > most) throw new TableError(`You can bet up to ${most} this round.`);
    if (game.risk(valid) > cover(t)) {
      throw new TableError("The bank couldn't pay that if you won. Put down fewer chips.");
    }
    placeBet(t, seat, valid);
    seat.canBend = canBend && totalOf(valid) > 0;
    throwWhenReady(t);
  }

  /** Somebody who can still throw a die again, at this throw. */
  function lookingSeat(t: BankState, id: string, { step }: TableAction): Seat {
    const seat = t.seats.find((one) => one.id === id && !one.left);
    if (t.phase !== "thrown" || !seat?.canBend || step !== t.step) throw new TableError(MOVED_ON);
    return seat;
  }

  function throwAgain(t: BankState, id: string, action: TableAction, call?: string): void {
    const seat = lookingSeat(t, id, action);
    const { sides, name } = game.die!;
    const place = Number(action.die);
    const was = t.dice[place];
    if (!Number.isInteger(place) || was === undefined) throw new TableError("Pick a die.");
    const now = randomInt(sides);
    t.dice[place] = now;
    t.step += 1;
    const again = now === was ? " again" : "";
    say(
      t,
      seat.name,
      `${calling(call)}throws the ${name(was)} again. It comes up ${name(now)}${again}.`,
    );
    // One die for each throw, whoever is first.
    for (const one of t.seats) one.canBend = false;
    payWhenReady(t);
  }

  return {
    title: game.title,
    turnMs: game.turnMs ?? 60_000,
    chips: true,
    house: true,
    pays: ["buy"],
    ...(game.die ? { waitsForBend: true as const, bend: throwAgain } : {}),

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
      seat.canBend = false;
      // Once the dice are down, their bet stays.
      if (t.phase === "thrown") return payWhenReady(t);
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

    act(t, id, action, spare, house = Infinity, canBend = false) {
      const seat = seatOf(t, id);
      seat.away = false;
      if (action.do === "back") return;
      if (action.do === "deal") {
        // Two people pressed at the same time: the round they both wanted is on.
        if (action.game !== t.rounds) return;
        if (t.phase !== "between") throw new TableError(MOVED_ON);
        return startRound(t, house);
      }
      if (action.do === "buy") {
        if (seat.chips > 0 && !isShort(t)) throw new TableError("You still have chips.");
        if (t.phase !== "between" && seat.in) throw new TableError(MOVED_ON);
        const chips = chipsFor(t, spare);
        seat.chips += chips;
        seat.bought += chips;
        return say(t, seat.name, `gets ${chips} more chips.`);
      }
      if (action.do === "stand") {
        lookingSeat(t, id, action).canBend = false;
        return payWhenReady(t);
      }
      if (action.do !== "bet") throw new TableError(MOVED_ON);
      takeBet(t, seat, action, canBend);
    },

    timeOut(t, id) {
      if (!waitingOn(t).includes(id)) return;
      const seat = t.seats.find((one) => one.id === id)!;
      if (t.phase === "thrown") {
        seat.canBend = false;
        return payWhenReady(t);
      }
      seat.away = true;
      say(t, seat.name, "runs out of time.");
      placeBet(t, seat, Array<number>(game.spots).fill(0));
      throwWhenReady(t);
    },

    turn(t) {
      const waiting = waitingOn(t);
      const isAuto = waiting.length > 0 && waiting.every(isComputer);
      const ms = t.phase === "thrown" ? LOOK_MS : isAuto ? COMPUTER_MS : null;
      return { waitingOn: waiting, number: t.step, ...(ms ? { ms } : {}) };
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
        .map((seat) => {
          const { id, bought, chips, left } = seat;
          // Whoever left can't stake elsewhere what they are about to lose here.
          const due = left && t.phase === "thrown" ? (wonBy(t, seat) ?? 0) : 0;
          return { id, bought, balance: chips + due - bought, left };
        }),

    view(t, id) {
      const mine = t.seats.find((seat) => seat.id === id && !seat.left);
      return {
        kind,
        phase: t.phase,
        games: t.rounds,
        step: t.step,
        seats: t.seats
          .filter((seat) => !seat.left || seat.in)
          .map(({ bought: _bought, canBend, ...seat }) => ({
            ...seat,
            computer: isComputer(seat.id),
            // Nobody hears before the throw who has the skill.
            looks: t.phase === "thrown" && Boolean(canBend),
          })),
        bank: t.bank === null ? null : { id: t.bank, name: bankName(t) },
        dice: t.dice,
        me: mine
          ? {
              id: mine.id,
              most: t.phase === "bet" && waitingOn(t).includes(mine.id) ? mostFor(t, mine) : 0,
              cover: cover(t),
              stands: t.phase === "thrown" ? wonBy(t, mine) : null,
            }
          : null,
        canDeal: t.phase === "between" && nextBank(t) !== null,
        isShort: isShort(t),
        hasFreeSeat: people(t).length < MAX_SEATS,
        log: t.log,
      } as unknown as View;
    },

    rounds: (moves) =>
      linesByRound(moves, ({ rounds }) => rounds).map(({ round, at, lines }) => ({
        title: round ? `Round ${round}` : "Before the first round",
        at,
        lines,
        held: [],
      })),
  };
}
