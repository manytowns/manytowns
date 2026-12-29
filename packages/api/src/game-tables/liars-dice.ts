/**
 * Liar's dice for two to five: everybody throws under a cup and bids on what is under all of
 * them together. Somebody calls a bid a lie, the cups come up, and whoever was wrong loses a die.
 * The last one with dice wins.
 *
 * What lies under a cup only leaves the server for the one it belongs to, until the cups come up.
 */
import { randomInt } from "node:crypto";
import { bidName, countsFor, isHigher, type Bid } from "../chat/rp-liars-dice-rules.ts";
import type { LiarsSeatView, LiarsView } from "../chat/rp-liars-dice.ts";
import { PLAIN_SETUP, ruleOf, type Setup } from "../chat/rp-table-games.ts";
import { COMPUTER_MS, computersFor, isComputer } from "./computers.ts";
import { chooseBid } from "./liars-dice-computer.ts";
import {
  calling,
  countDebts,
  linesByRound,
  TableError,
  writeLine,
  type SeatTotals,
  type TableAction,
  type TableGame,
  type TableLog,
  type TablePerson,
} from "./table-game.ts";

const MAX_SEATS = 5;
/** Long enough to count everybody's dice; anybody still in can go on sooner. */
const SHOWN_MS = 20_000;
/** A computer thinks a little longer here, so that people can follow the bids. */
const BID_MS = 2 * COMPUTER_MS;
const MOVED_ON = "The bidding has moved on. Look again.";

interface Seat extends TablePerson {
  /** Plays in the next game. */
  in: boolean;
  /** Missed a turn. The least that can be done is done for them until they're back. */
  away: boolean;
  left: boolean;
  wins: number;
  /** Local currency up or down. */
  net: number;
}

/** Somebody in the game that is on, or the last one. */
interface Player extends TablePerson {
  dice: number[];
  /** Their last bid this round. */
  bid: Bid | null;
  /** Has had a turn, so the game counts for them. */
  played: boolean;
  /** Has thrown a die again this round. */
  bent?: boolean;
  /** Got up before it was over. */
  out: boolean;
}

/** How the last call went. */
interface Shown {
  caller: string;
  bidder: string;
  bid: Bid;
  /** How many there were. */
  count: number;
  loser: string;
}

export interface LiarsState extends TableLog {
  setup: Setup;
  phase: "between" | "bidding" | "shown";
  /** Everybody who ever sat here; computer players only have a place in a game. */
  seats: Seat[];
  games: number;
  /** Counts turns, so a late press can't act on the next one. */
  step: number;
  players: Player[];
  /** Whose turn it is; once the cups are up, who starts the next round. */
  turn: number;
  bid: Bid | null;
  bidder: string | null;
  shown: Shown | null;
  winner: string | null;
  won: Array<{ winner: string; losers: string[] }>;
}

const rule = (t: LiarsState, key: string) => ruleOf("liars-dice", t.setup, key);
const isWild = (t: LiarsState): boolean => rule(t, "wild") === true;
const seated = (t: LiarsState): Seat[] => t.seats.filter(({ left }) => !left);
/** Everybody who still has dice. */
const still = (t: LiarsState): Player[] =>
  t.players.filter(({ dice, out }) => !out && dice.length > 0);
const current = (t: LiarsState): Player => t.players[t.turn]!;
const byId = (t: LiarsState, id: string): Player => t.players.find((one) => one.id === id)!;
const allDice = (t: LiarsState): number[] => still(t).flatMap(({ dice }) => dice);
const say = (t: LiarsState, who: { name: string } | null, text: string): void =>
  writeLine(t, who?.name ?? "", text);
const isAway = (t: LiarsState, id: string): boolean =>
  t.seats.find((seat) => seat.id === id)?.away ?? false;

/** Nobody who is at the screen is in the game, so it waits. */
const isPaused = (t: LiarsState): boolean =>
  still(t).every(({ id }) => isComputer(id) || isAway(t, id));

/** Everybody who plays when a game starts now, in the order they sit. */
function comingIn(t: LiarsState): TablePerson[] {
  const people = seated(t).filter((seat) => seat.in);
  return [...people, ...computersFor(t.setup, people.length)];
}

function begin(t: LiarsState): void {
  const coming = comingIn(t);
  if (coming.length < 2) throw new TableError("It takes two people to play.");
  const each = Number(rule(t, "dice"));
  t.players = coming.map(({ id, name, face }) => ({
    ...{ id, name, face },
    dice: Array<number>(each).fill(0),
    bid: null,
    played: false,
    out: false,
  }));
  t.winner = null;
  t.games += 1;
  for (const seat of t.seats) seat.in = false;
  t.turn = randomInt(t.players.length);
  say(t, current(t), "starts the bidding.");
  throwAll(t);
}

/** Everybody throws what they have left under their cup. */
function throwAll(t: LiarsState): void {
  for (const player of t.players) {
    player.dice = player.dice.map(() => randomInt(1, 7));
    player.bid = null;
    player.bent = false;
  }
  Object.assign(t, { phase: "bidding", bid: null, bidder: null, shown: null });
  t.step += 1;
  playForAway(t);
}

/** On to the next one round the table who still has dice. */
function passOn(t: LiarsState): void {
  do t.turn = (t.turn + 1) % t.players.length;
  while (!still(t).includes(current(t)));
}

function makeBid(t: LiarsState, bid: Bid): void {
  const player = current(t);
  Object.assign(player, { bid, played: true });
  Object.assign(t, { bid, bidder: player.id });
  say(t, player, `bids ${bidName(bid)}.`);
  passOn(t);
  t.step += 1;
}

/** The cups come up. */
function call(t: LiarsState): void {
  const caller = current(t);
  const bidder = byId(t, t.bidder!);
  const bid = t.bid!;
  caller.played = true;
  const count = allDice(t).filter((die) => countsFor(die, bid.face, isWild(t))).length;
  const loser = count >= bid.count ? caller : bidder;
  t.shown = { caller: caller.id, bidder: bidder.id, bid, count, loser: loser.id };
  t.phase = "shown";
  t.step += 1;
  say(t, caller, `calls ${bidder.name} a liar.`);
  for (const { name, dice } of still(t)) writeLine(t, name, `has ${dice.join(" ")}.`, true);
  const there = count === 1 ? "There is" : "There are";
  const found = count === 0 ? "none" : bidName({ count, face: bid.face });
  say(t, null, `${there} ${found}. ${loser.name} loses a die.`);
  // Whoever lost it starts the next round.
  t.turn = t.players.indexOf(loser);
}

/** The next round, or the end of the game once one of them is left with dice. */
function goOn(t: LiarsState): void {
  const loser = byId(t, t.shown!.loser);
  loser.dice.pop();
  if (loser.dice.length === 0 && !loser.out) say(t, loser, "is out of dice.");
  if (isOver(t)) return;
  if (!still(t).includes(current(t))) passOn(t);
  throwAll(t);
}

/** Ends the game when there is nobody left to play it out. */
function isOver(t: LiarsState): boolean {
  const left = still(t);
  const isDecided = left.length < 2 || left.every(({ id }) => isComputer(id));
  if (!isDecided) return false;
  // Nobody watches computers play out what is left: the one with the most dice has it.
  end(t, left.toSorted((a, b) => b.dice.length - a.dice.length)[0] ?? null);
  return true;
}

/** Does the least for whoever isn't there, until it is somebody's turn who is. */
function playForAway(t: LiarsState): void {
  while (t.phase === "bidding" && !isPaused(t) && isAway(t, current(t).id)) passFor(t);
}

/** Calls the bid that lies there, or opens with the lowest one that is true. */
function passFor(t: LiarsState): void {
  if (t.bid) call(t);
  else makeBid(t, { count: 1, face: Math.max(...current(t).dice) });
}

function end(t: LiarsState, winner: Player | null): void {
  const losers = t.players.filter((one) => one !== winner && (one.played || !one.out));
  Object.assign(t, { phase: "between", bid: null, bidder: null });
  t.step += 1;
  if (!winner || losers.length === 0) {
    t.winner = null;
    return say(t, null, "The game stopped, so it doesn't count.");
  }
  t.winner = winner.id;
  say(t, winner, "wins.");
  t.won.push({ winner: winner.id, losers: losers.map(({ id }) => id) });
  for (const seat of t.seats) {
    if (seat.id === winner.id) {
      seat.wins += 1;
      seat.net += t.setup.each * losers.length;
    } else if (losers.some(({ id }) => id === seat.id)) seat.net -= t.setup.each;
  }
}

function seatOf(t: LiarsState, id: string): Seat {
  const seat = seated(t).find((one) => one.id === id);
  if (!seat) throw new TableError("You're not sitting at this table.");
  return seat;
}

/** Take a place in the next game, with what it can cost still in the bag. */
function join(t: LiarsState, seat: Seat, spare: number): void {
  const { each } = t.setup;
  if (spare < each) {
    throw new TableError(`You need ${each} in your bag that isn't already in play.`);
  }
  seat.in = true;
}

function takeTurn(t: LiarsState, id: string, action: TableAction): void {
  if (t.phase === "between" || action.step !== t.step) throw new TableError(MOVED_ON);
  if (action.do === "next") {
    if (t.phase !== "shown" || !t.players.some((one) => one.id === id && !one.out)) {
      throw new TableError(MOVED_ON);
    }
    return goOn(t);
  }
  if (t.phase !== "bidding" || current(t).id !== id) throw new TableError(MOVED_ON);
  if (action.do === "call") {
    if (!t.bid) throw new TableError("There's no bid to call yet.");
    return call(t);
  }
  const { count, face } = action;
  const isWhole = (n: unknown, most: number): n is number =>
    Number.isInteger(n) && Number(n) >= 1 && Number(n) <= most;
  if (action.do !== "bid" || !isWhole(face, 6)) throw new TableError("Pick a number to bid on.");
  if (!isWhole(count, allDice(t).length)) {
    throw new TableError(`There are only ${allDice(t).length} dice.`);
  }
  if (!isHigher({ count, face }, t.bid)) {
    throw new TableError("Bid more dice, or as many of a higher number.");
  }
  makeBid(t, { count, face });
  playForAway(t);
}

function playForComputer(t: LiarsState): void {
  const { dice } = current(t);
  const bid = chooseBid({
    dice,
    rivals: [...t.players.slice(t.turn + 1), ...t.players.slice(0, t.turn)]
      .filter((player) => still(t).includes(player))
      .map((player) => ({ dice: player.dice.length, bid: player.bid })),
    bid: t.bid,
    isWild: isWild(t),
    hard: t.setup.hard,
  });
  if (bid) makeBid(t, bid);
  else call(t);
  playForAway(t);
}

/** In a game, whether or not they have dice left: they lose if somebody else wins it. */
const isPlaying = (t: LiarsState, id: string): boolean =>
  t.phase !== "between" && t.players.some((one) => one.id === id && !one.out);

/** Somebody who got up in the middle has lost, but nobody has won it yet. */
const lostAlready = (t: LiarsState, id: string): number =>
  t.phase !== "between" && t.players.some((one) => one.id === id && one.out && one.played)
    ? t.setup.each
    : 0;

function viewSeats(t: LiarsState, me: string | null): LiarsSeatView[] {
  const isOn = t.phase !== "between";
  const isOpen = t.phase !== "bidding";
  const waiting = [...seated(t), ...(isOn ? [] : comingIn(t).filter(({ id }) => isComputer(id)))];
  const view = (person: TablePerson, player?: Player): LiarsSeatView => {
    const seat = t.seats.find(({ id }) => id === person.id);
    return {
      id: person.id,
      name: person.name,
      face: person.face,
      computer: isComputer(person.id),
      dice: !player ? null : isOpen || player.id === me ? player.dice : player.dice.length,
      bid: player?.bid ?? null,
      out: player?.out ?? false,
      left: seat?.left ?? false,
      away: seat?.away ?? false,
      in: seat?.in ?? !isOn,
    };
  };
  return [
    ...t.players.map((player) => view(player, player)),
    ...waiting.filter(({ id }) => !t.players.some((one) => one.id === id)).map((one) => view(one)),
  ];
}

export const liarsDice: TableGame<LiarsState> = {
  title: "Liar's dice",
  turnMs: 60_000,
  chips: false,
  pays: ["again"],

  create: (setup = PLAIN_SETUP) => ({
    setup,
    phase: "between",
    seats: [],
    games: 0,
    step: 0,
    players: [],
    turn: 0,
    bid: null,
    bidder: null,
    shown: null,
    winner: null,
    won: [],
    log: [],
    lines: 0,
  }),

  sit(t, person, spare) {
    let seat = t.seats.find(({ id }) => id === person.id);
    if (seat && !seat.left) return;
    if (seated(t).length >= MAX_SEATS) throw new TableError("Every seat is taken.");
    if (seat) Object.assign(seat, person, { left: false, away: false });
    else {
      seat = { ...person, in: false, away: false, left: false, wins: 0, net: 0 };
      t.seats.push(seat);
    }
    join(t, seat, spare);
    say(t, seat, "sits down.");
    // Alone with the computer there is nobody to wait for.
    if (t.phase === "between" && seated(t).length === 1 && comingIn(t).length > 1) begin(t);
  },

  leave(t, id) {
    const seat = seatOf(t, id);
    Object.assign(seat, { left: true, in: false });
    say(t, seat, "leaves the table.");
    if (!isPlaying(t, id)) return;
    const player = byId(t, id);
    const hadDice = player.dice.length > 0;
    player.out = true;
    // Bids were made on dice that aren't there any more, so everybody throws again.
    if (!hadDice || isOver(t)) return;
    if (t.phase === "shown") {
      if (!still(t).includes(current(t))) passOn(t);
      return;
    }
    say(t, null, "Everybody throws again.");
    if (!still(t).includes(current(t))) passOn(t);
    throwAll(t);
  },

  act(t, id, action, spare) {
    const seat = seatOf(t, id);
    const wasAway = seat.away;
    seat.away = false;
    if (action.do === "back") {
      // The game may have waited at somebody else's turn, who still isn't there.
      if (wasAway) playForAway(t);
      return;
    }
    if (action.do === "again" || action.do === "start") {
      if (t.phase !== "between" || action.game !== t.games) {
        throw new TableError("The next game has started already.");
      }
      if (action.do === "start" && !seat.in) throw new TableError("You're not in this game.");
      if (action.do === "again" && !seat.in) {
        join(t, seat, spare);
        say(t, seat, "wants to play again.");
      }
      const isEverybodyIn = seated(t).every((one) => one.in);
      if (action.do === "start" || (isEverybodyIn && comingIn(t).length > 1)) begin(t);
      return;
    }
    takeTurn(t, id, action);
  },

  bend(t, id, action, call) {
    if (t.phase !== "bidding" || current(t).id !== id || action.step !== t.step) {
      throw new TableError(MOVED_ON);
    }
    const player = current(t);
    const place = Number(action.die);
    const was = player.dice[place];
    if (!Number.isInteger(place) || was === undefined) throw new TableError("Pick a die.");
    if (player.bent) throw new TableError("You can do that once each round.");
    const now = randomInt(1, 7);
    player.dice[place] = now;
    player.bent = true;
    t.step += 1;
    // The others hear that it was done, but not what lies there.
    say(t, player, `${calling(call)}throws one die again under the cup.`);
    writeLine(t, player.name, `threw the ${was} again. It came up ${now}.`, true);
  },

  timeOut(t, id) {
    if (t.phase === "between" || current(t).id !== id) return;
    // Nobody has to do anything while the cups are up.
    if (t.phase === "shown") return goOn(t);
    if (isComputer(id)) return playForComputer(t);
    const seat = seatOf(t, id);
    seat.away = true;
    say(t, seat, "runs out of time.");
    // With nobody else at the screen, the game waits as it is.
    if (isPaused(t)) t.step += 1;
    else {
      passFor(t);
      playForAway(t);
    }
  },

  stop(t) {
    if (t.phase !== "between") end(t, null);
  },

  turn(t) {
    const isWaiting = t.phase === "shown" || (t.phase === "bidding" && !isPaused(t));
    const isShort = t.phase === "shown" || (isWaiting && isComputer(current(t).id));
    return {
      waitingOn: isWaiting ? [current(t).id] : [],
      number: t.step,
      ...(isShort ? { ms: t.phase === "shown" ? SHOWN_MS : BID_MS } : {}),
    };
  },

  ended({ phase, games, winner, won }) {
    if (phase !== "between" || games === 0) return null;
    const losers = winner ? won.at(-1)!.losers : [];
    return {
      round: games,
      players: winner ? [winner, ...losers] : [],
      winners: winner ? [winner] : [],
    };
  },

  totals: (t): SeatTotals[] =>
    t.seats.map((seat) => {
      const net = seat.net - lostAlready(t, seat.id);
      const atStake = (Number(seat.in) + Number(isPlaying(t, seat.id))) * t.setup.each;
      return {
        id: seat.id,
        bought: Math.max(0, -net) + atStake,
        balance: t.setup.each ? net : seat.wins,
        left: seat.left,
      };
    }),

  debts(t) {
    if (t.setup.each) return null;
    return countDebts(t.won, (id) => t.seats.find((seat) => seat.id === id)?.name ?? id);
  },

  view(t, id): LiarsView {
    const isOn = t.phase !== "between";
    const me = seated(t).find((seat) => seat.id === id);
    const player = me && isPlaying(t, me.id) ? byId(t, me.id) : undefined;
    return {
      kind: "liars-dice",
      phase: t.phase,
      games: t.games,
      step: t.step,
      seats: viewSeats(t, me?.id ?? null),
      me: me
        ? {
            ...{ id: me.id, in: me.in, away: me.away },
            ...{ isPlaying: !!player, owes: !!player?.played, bent: !!player?.bent },
          }
        : null,
      turn: isOn ? current(t).id : null,
      isPaused: isOn && isPaused(t),
      bid: t.bid,
      bidder: t.bidder,
      shown: t.shown,
      dice: isOn ? allDice(t).length : 0,
      winner: isOn ? null : t.winner,
      canStart: !isOn && comingIn(t).length > 1,
      hasFreeSeat: seated(t).length < MAX_SEATS,
      log: t.log.filter(({ staffOnly }) => !staffOnly),
    };
  },

  rounds: (moves) =>
    linesByRound(moves, ({ games }) => games).map(({ round, at, lines }) => ({
      title: round ? `Game ${round}` : "Before the first game",
      at,
      lines,
      held: [],
    })),
};
