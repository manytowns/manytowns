/**
 * The seats of a game that has one winner: who sits here, who plays in the next game, and who
 * owes whom once somebody has won. How it is played is with each game (darts.ts, arm-wrestling.ts).
 */
import type { OneWinnerSeat, OneWinnerView } from "../chat/rp-one-winner.ts";
import type { Setup } from "../chat/rp-table-games.ts";
import { computersFor, isComputer } from "./computers.ts";
import {
  countDebts,
  linesByRound,
  TableError,
  writeLine,
  type Ended,
  type PastMove,
  type Round,
  type SeatTotals,
  type TableAction,
  type TableLog,
  type TablePerson,
} from "./table-game.ts";

export interface Seat extends TablePerson {
  /** Plays in the next game. */
  in: boolean;
  /** Missed a turn, and hasn't been back. */
  away: boolean;
  left: boolean;
  wins: number;
  /** Local currency up or down. */
  net: number;
}

/** Somebody in the game that is on, or the last one. */
export interface Player extends TablePerson {
  /** Has done something, so the game counts for them. */
  played: boolean;
  /** Got up before it was over. */
  out: boolean;
}

export interface OneWinner<P extends Player = Player> extends TableLog {
  setup: Setup;
  isOn: boolean;
  /** Everybody who ever sat here; computer players only have a place in a game. */
  seats: Seat[];
  games: number;
  /** Counts turns, so a late press can't act on the next one. */
  step: number;
  players: P[];
  winner: string | null;
  won: Array<{ winner: string; losers: string[] }>;
}

/** What a game adds: how many can play, and how one begins. */
export interface Playing<T> {
  seats: number;
  begin(t: T, coming: TablePerson[]): void;
}

export const emptyTable = (setup: Setup): OneWinner<never> => ({
  setup,
  isOn: false,
  seats: [],
  games: 0,
  step: 0,
  players: [],
  winner: null,
  won: [],
  log: [],
  lines: 0,
});

export const say = (t: TableLog, who: { name: string } | null, text: string): void =>
  writeLine(t, who?.name ?? "", text);

export const seated = (t: OneWinner): Seat[] => t.seats.filter(({ left }) => !left);

export const still = <P extends Player>(t: OneWinner<P>): P[] =>
  t.players.filter(({ out }) => !out);

export const isAway = (t: OneWinner, id: string): boolean =>
  t.seats.some((seat) => seat.id === id && seat.away);

/** Nobody who is at the screen is in the game, so it waits. */
export const isPaused = (t: OneWinner): boolean =>
  still(t).every(({ id }) => isComputer(id) || isAway(t, id));

export function seatOf(t: OneWinner, id: string): Seat {
  const seat = seated(t).find((one) => one.id === id);
  if (!seat) throw new TableError("You're not sitting at this table.");
  return seat;
}

/** Everybody who plays when a game starts now, in the order they sit. */
function comingIn(t: OneWinner): TablePerson[] {
  const people = seated(t).filter((seat) => seat.in);
  return [...people, ...computersFor(t.setup, people.length)].map(({ id, name, face }) => ({
    id,
    name,
    face,
  }));
}

function begin<T extends OneWinner>(t: T, how: Playing<T>): void {
  const coming = comingIn(t);
  if (coming.length < 2) throw new TableError("It takes two people to play.");
  Object.assign(t, { isOn: true, winner: null });
  t.games += 1;
  t.step += 1;
  for (const seat of t.seats) seat.in = false;
  how.begin(t, coming);
}

/** Whoever plays needs what it can cost still in the bag. */
function needSpare({ setup: { each } }: OneWinner, spare: number): void {
  if (spare < each) {
    throw new TableError(`You need ${each} local currency in your bag that isn't already in play.`);
  }
}

export function sitDown<T extends OneWinner>(
  t: T,
  { id, name, face }: TablePerson,
  spare: number,
  how: Playing<T>,
): void {
  let seat = t.seats.find((one) => one.id === id);
  if (seat && !seat.left) return;
  if (seated(t).length >= how.seats) throw new TableError("Every seat is taken.");
  needSpare(t, spare);
  if (seat) Object.assign(seat, { name, face, in: true, left: false, away: false });
  else {
    seat = { id, name, face, in: true, away: false, left: false, wins: 0, net: 0 };
    t.seats.push(seat);
  }
  say(t, seat, "sits down.");
  // Alone with the computer there is nobody to wait for.
  if (!t.isOn && seated(t).length === 1 && comingIn(t).length > 1) begin(t, how);
}

/** Somebody gets up. Their place in the game, if they were still in it. */
export function standUp<P extends Player>(t: OneWinner<P>, id: string): P | undefined {
  const seat = seatOf(t, id);
  Object.assign(seat, { left: true, in: false });
  say(t, seat, "leaves the table.");
  const player = t.isOn ? still(t).find((one) => one.id === id) : undefined;
  if (player) player.out = true;
  return player;
}

/** Playing again, and starting. False when it was some other move. */
export function betweenGames<T extends OneWinner>(
  t: T,
  seat: Seat,
  action: TableAction,
  spare: number,
  how: Playing<T>,
): boolean {
  if (action.do !== "again" && action.do !== "start") return false;
  if (t.isOn || action.game !== t.games) {
    throw new TableError("The next game has started already.");
  }
  if (action.do === "start" && !seat.in) throw new TableError("You're not in this game.");
  if (action.do === "again" && !seat.in) {
    needSpare(t, spare);
    seat.in = true;
    say(t, seat, "wants to play again.");
  }
  const isEverybodyIn = seated(t).every((one) => one.in);
  if (action.do === "start" || (isEverybodyIn && comingIn(t).length > 1)) begin(t, how);
  return true;
}

export function end(t: OneWinner, winner: Player | null): void {
  const losers = t.players.filter((one) => one !== winner && (one.played || !one.out));
  t.isOn = false;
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

export function endedOf({ isOn, games, winner, won }: OneWinner): Ended | null {
  if (isOn || games === 0) return null;
  return {
    round: games,
    players: winner ? [winner, ...won.at(-1)!.losers] : [],
    winners: winner ? [winner] : [],
  };
}

export const totalsOf = (t: OneWinner): SeatTotals[] =>
  t.seats.map(({ id, in: isIn, net, wins, left }) => {
    const { each } = t.setup;
    const player = t.isOn ? t.players.find((one) => one.id === id) : undefined;
    // Somebody who got up in the middle has lost, but nobody has won it yet.
    const balance = net - (player?.out && player.played ? each : 0);
    const atStake = (Number(isIn) + Number(player?.out === false)) * each;
    return {
      id,
      bought: Math.max(0, -balance) + atStake,
      balance: each ? balance : wins,
      left,
    };
  });

export const debtsOf = (t: OneWinner) =>
  t.setup.each
    ? null
    : countDebts(t.won, (id) => t.seats.find((seat) => seat.id === id)?.name ?? id);

/** What every one of these games shows of its seats. `more` is what a game adds to a player. */
export function viewOf<P extends Player, More extends object>(
  t: OneWinner<P>,
  id: string | null,
  how: { seats: number },
  more: (player: P) => More,
): OneWinnerView<More> {
  const lost = !t.isOn && t.winner ? t.won.at(-1)!.losers : [];
  const view = (person: TablePerson, player?: P): OneWinnerSeat<More> => {
    const seat = t.seats.find((one) => one.id === person.id);
    return {
      id: person.id,
      name: person.name,
      face: person.face,
      computer: isComputer(person.id),
      out: player?.out ?? false,
      left: seat?.left ?? false,
      away: seat?.away ?? false,
      in: seat?.in ?? !t.isOn,
      lost: lost.includes(person.id),
      has: player ? more(player) : null,
    };
  };
  const coming = t.isOn ? [] : comingIn(t).filter((one) => isComputer(one.id));
  const waiting = [...seated(t), ...coming];
  const me = seated(t).find((seat) => seat.id === id);
  const player = t.isOn ? still(t).find((one) => one.id === me?.id) : undefined;
  return {
    isOn: t.isOn,
    games: t.games,
    step: t.step,
    seats: [
      ...t.players.map((one) => view(one, one)),
      ...waiting.filter((one) => !t.players.some((p) => p.id === one.id)).map((one) => view(one)),
    ],
    me: me
      ? { id: me.id, in: me.in, away: me.away, isPlaying: !!player, owes: !!player?.played }
      : null,
    isPaused: t.isOn && isPaused(t),
    winner: t.isOn ? null : t.winner,
    canStart: !t.isOn && comingIn(t).length > 1,
    hasFreeSeat: seated(t).length < how.seats,
    log: t.log.filter(({ staffOnly }) => !staffOnly),
  };
}

export const roundsOf = <T extends OneWinner>(moves: ReadonlyArray<PastMove<T>>): Round[] =>
  linesByRound(moves, ({ games }) => games).map(({ round, at, lines }) => ({
    title: round ? `Game ${round}` : "Before the first game",
    at,
    lines,
    held: [],
  }));
