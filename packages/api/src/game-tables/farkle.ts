/**
 * Farkle for two to five: throw, set aside what scores, and keep the points or push on.
 *
 * Whoever passes the goal starts the last round: everybody else has one more turn to
 * beat them. People who sit down while a game is on play from the next one.
 */
import { randomInt } from "node:crypto";
import { score, scoring } from "../chat/rp-farkle-rules.ts";
import type { FarkleSeatView, FarkleView } from "../chat/rp-farkle.ts";
import { FIRST_POINTS, num, PLAIN_SETUP, ruleOf, type Setup } from "../chat/rp-table-games.ts";
import { COMPUTER_MS, computersFor, isComputer } from "./computers.ts";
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
const STRIKES = 3;
const STRIKE_COST = 500;
/** A throw that scored nothing can still be saved; after this it is over. */
const BUST_MS = 20_000;

interface Seat extends TablePerson {
  /** Plays in the next game. */
  in: boolean;
  /** Missed a turn. Their turns pass until they're back. */
  away: boolean;
  left: boolean;
  wins: number;
  /** Local currency up or down. */
  net: number;
}

/** Somebody in the game that is on, or the last one. */
interface Player extends TablePerson {
  points: number;
  farkles: number;
  /** Has thrown, so the game counts for them. */
  threw: boolean;
  /** Got up before it was over. */
  out: boolean;
}

export interface FarkleState extends TableLog {
  setup: Setup;
  phase: "between" | "playing";
  /** Everybody who ever sat here; computer players only have a place in a game. */
  seats: Seat[];
  games: number;
  /** Counts everything that happens to the dice, so a late press can't act on the next throw. */
  step: number;
  players: Player[];
  turn: number;
  dice: number[];
  aside: number[];
  pot: number;
  /** One die of this throw was changed already. */
  bent: boolean;
  /** Who passed the goal first, once somebody has. */
  leader: number | null;
  winner: string | null;
  won: Array<{ winner: string; losers: string[] }>;
}

const rule = (t: FarkleState, key: string) => ruleOf("farkle", t.setup, key);
const allDice = (t: FarkleState): number => Number(rule(t, "dice"));
const roll = (count: number): number[] => Array.from({ length: count }, () => randomInt(1, 7));
const isBust = ({ dice }: FarkleState): boolean => dice.length > 0 && scoring(dice).length === 0;
const seated = (t: FarkleState): Seat[] => t.seats.filter(({ left }) => !left);
const still = (t: FarkleState): Player[] => t.players.filter(({ out }) => !out);
const current = (t: FarkleState): Player => t.players[t.turn]!;
const best = (t: FarkleState): number => Math.max(0, ...still(t).map(({ points }) => points));
const say = (t: FarkleState, who: { name: string } | null, text: string): void =>
  writeLine(t, who?.name ?? "", text);

/** What this turn has to reach before it can be kept; 0 when anything will do. */
function need(t: FarkleState): number {
  const { points } = current(t);
  if (t.leader !== null) return best(t) + 1 - points;
  return points === 0 && rule(t, "start") ? FIRST_POINTS : 0;
}

/** Nobody who is at the screen is in the game, so it waits. */
const isPaused = (t: FarkleState): boolean =>
  still(t).every(({ id }) => isComputer(id) || t.seats.find((seat) => seat.id === id)!.away);

/** Everybody who plays when a game starts now, in the order they sit. */
function comingIn(t: FarkleState): TablePerson[] {
  const people = seated(t).filter((seat) => seat.in);
  return [...people, ...computersFor(t.setup, people.length)];
}

function begin(t: FarkleState): void {
  const coming = comingIn(t);
  if (coming.length < 2) throw new TableError("It takes two people to play.");
  // Whoever sat after the last one to start goes first; the first time luck decides.
  const starters = t.players.map(({ id }) => id);
  const next = starters.slice(1).find((id) => coming.some((one) => one.id === id));
  const first = next ? coming.findIndex(({ id }) => id === next) : randomInt(coming.length);
  t.players = [...coming.slice(first), ...coming.slice(0, first)].map(({ id, name, face }) => ({
    ...{ id, name, face },
    points: 0,
    farkles: 0,
    threw: false,
    out: false,
  }));
  Object.assign(t, { phase: "playing", turn: 0, leader: null, winner: null });
  t.games += 1;
  for (const seat of t.seats) seat.in = false;
  say(t, current(t), "throws first.");
  clearDice(t);
  skipAway(t);
}

function clearDice(t: FarkleState): void {
  Object.assign(t, { dice: [], aside: [], pot: 0, bent: false });
  t.step += 1;
}

function throwDice(t: FarkleState): void {
  const player = current(t);
  // With every die set aside, all of them are thrown again.
  if (t.aside.length === allDice(t)) t.aside = [];
  t.dice = roll(allDice(t) - t.aside.length);
  t.bent = false;
  player.threw = true;
  t.step += 1;
  writeLine(t, player.name, `throws ${t.dice.join(" ")}.`, true);
}

function setAside(t: FarkleState, places: readonly number[]): void {
  const picked = places.map((place) => t.dice[place]!);
  const points = score(picked);
  if (points === 0) throw new TableError("Those dice don't score together.");
  t.aside.push(...picked);
  t.pot += points;
  t.dice = [];
}

function keep(t: FarkleState): void {
  const player = current(t);
  player.points += t.pot;
  player.farkles = 0;
  say(t, player, `keeps ${num(t.pot)}.`);
  if (t.leader === null && player.points >= Number(rule(t, "goal"))) {
    t.leader = t.turn;
    say(t, null, `Last round. Beat ${num(player.points)}.`);
  }
  passOn(t);
}

/** Nothing scored, and nobody saved it. */
function lose(t: FarkleState): void {
  const player = current(t);
  say(t, player, `farkles${t.pot ? ` and loses ${num(t.pot)}` : ""}.`);
  player.farkles += 1;
  if (rule(t, "strikes") && player.farkles === STRIKES) {
    const cost = Math.min(STRIKE_COST, player.points);
    Object.assign(player, { farkles: 0, points: player.points - cost });
    say(t, player, `farkled three times in a row${cost ? `, so ${num(cost)} more are gone` : ""}.`);
  }
  passOn(t);
}

/** On to the next seat. The last round ends when it comes back to whoever started it. */
function passOn(t: FarkleState): void {
  clearDice(t);
  do {
    t.turn = (t.turn + 1) % t.players.length;
    if (t.turn === t.leader) {
      const winner = still(t).find(({ points }) => points === best(t));
      return end(t, winner ?? null);
    }
  } while (current(t).out);
  skipAway(t);
}

function skipAway(t: FarkleState): void {
  if (t.phase !== "playing" || isPaused(t)) return;
  if (t.seats.some(({ id, away }) => away && id === current(t).id)) passOn(t);
}

function end(t: FarkleState, winner: Player | null): void {
  const losers = t.players.filter((one) => one !== winner && (one.threw || !one.out));
  t.phase = "between";
  t.leader = null;
  clearDice(t);
  if (!winner || losers.length === 0) {
    return say(t, null, "The game stopped, so it doesn't count.");
  }
  t.winner = winner.id;
  say(t, winner, `wins with ${num(winner.points)}.`);
  t.won.push({ winner: winner.id, losers: losers.map(({ id }) => id) });
  for (const seat of t.seats) {
    if (seat.id === winner.id) {
      seat.wins += 1;
      seat.net += t.setup.each * losers.length;
    } else if (losers.some(({ id }) => id === seat.id)) seat.net -= t.setup.each;
  }
}

function seatOf(t: FarkleState, id: string): Seat {
  const seat = seated(t).find((one) => one.id === id);
  if (!seat) throw new TableError("You're not sitting at this table.");
  return seat;
}

/** Take a place in the next game, with what it can cost still in the bag. */
function join(t: FarkleState, seat: Seat, spare: number): void {
  const { each } = t.setup;
  if (spare < each) {
    throw new TableError(`You need ${each} local currency in your bag that isn't already in play.`);
  }
  seat.in = true;
}

function readPlaces(t: FarkleState, value: unknown): number[] {
  const places = Array.isArray(value) ? (value as unknown[]) : [];
  const valid = places.filter(
    (place): place is number => Number.isInteger(place) && t.dice[Number(place)] !== undefined,
  );
  if (valid.length !== places.length || new Set(valid).size !== valid.length) {
    throw new TableError("Pick the dice to set aside again.");
  }
  return valid;
}

function checkTurn(t: FarkleState, id: string, action: TableAction): void {
  if (t.phase !== "playing" || current(t).id !== id || action.step !== t.step) {
    throw new TableError("The dice have moved on. Look again.");
  }
}

function takeTurn(t: FarkleState, id: string, action: TableAction): void {
  checkTurn(t, id, action);
  if (isBust(t)) {
    if (action.do !== "pass") throw new TableError("Nothing scores in this throw.");
    return lose(t);
  }
  if (action.do !== "throw" && action.do !== "keep") throw new TableError("It's time to throw.");
  if (t.dice.length > 0) setAside(t, readPlaces(t, action.picked));
  if (action.do === "throw") return throwDice(t);
  if (t.pot === 0) throw new TableError("There's nothing to keep yet.");
  if (t.pot < need(t)) throw new TableError(`You need ${num(need(t))} in this turn.`);
  keep(t);
}

/** Somebody isn't there: what they have so far is kept for them, if it is enough. */
function finishFor(t: FarkleState): void {
  if (isBust(t)) return lose(t);
  if (t.dice.length > 0) setAside(t, scoring(t.dice));
  if (t.pot > 0 && t.pot >= need(t)) keep(t);
  else passOn(t);
}

/** Points worth stopping at, by how many dice there are to throw next. */
const ENOUGH = [0, 250, 250, 350, 650, 1_200, 2_200] as const;
const EASY_ENOUGH = 150;
/** What it is worth to have that many dice left to throw. */
const LEFT_WORTH = [300, -120, -80, 0, 60, 130, 0] as const;

function playForComputer(t: FarkleState): void {
  const { dice, setup } = t;
  if (isBust(t)) return lose(t);
  if (dice.length === 0) return throwDice(t);
  // Every way to set dice aside; an easy one simply takes all it can.
  let top = { places: scoring(dice), worth: -Infinity };
  for (let mask = 1; !setup.hard ? false : mask < 1 << dice.length; mask += 1) {
    const places = dice.map((_, i) => i).filter((i) => mask & (1 << i));
    const points = score(places.map((i) => dice[i]!));
    const worth = points + LEFT_WORTH[dice.length - places.length]!;
    if (points > 0 && worth > top.worth) top = { places, worth };
  }
  setAside(t, top.places);
  const left = allDice(t) - t.aside.length || allDice(t);
  const wins = t.leader !== null || current(t).points + t.pot >= Number(rule(t, "goal"));
  const isEnough = wins || t.pot >= (setup.hard ? ENOUGH[left]! : EASY_ENOUGH);
  if (isEnough && t.pot >= need(t)) keep(t);
  else throwDice(t);
}

/** What they can still lose: the next game or this one, on top of what is lost already. */
function atStake(t: FarkleState, { id, in: isIn }: Seat): number {
  const player = t.phase === "playing" ? t.players.find((one) => one.id === id) : undefined;
  const isPlaying = player !== undefined && !player.out;
  return (Number(isIn) + Number(isPlaying)) * t.setup.each;
}

/** Somebody who got up in the middle has lost, but nobody has won it yet. */
const lostAlready = (t: FarkleState, id: string): number =>
  t.phase === "playing" && t.players.some((one) => one.id === id && one.out && one.threw)
    ? t.setup.each
    : 0;

function viewSeats(t: FarkleState): FarkleSeatView[] {
  const isOn = t.phase === "playing";
  const played = t.games > 0 ? t.players : [];
  const waiting = [...seated(t), ...(isOn ? [] : comingIn(t).filter(({ id }) => isComputer(id)))];
  const view = (person: TablePerson, player?: Player): FarkleSeatView => {
    const seat = t.seats.find(({ id }) => id === person.id);
    return {
      id: person.id,
      name: person.name,
      face: person.face,
      computer: isComputer(person.id),
      points: player ? player.points : null,
      farkles: rule(t, "strikes") ? (player?.farkles ?? 0) : 0,
      out: player?.out ?? false,
      left: seat?.left ?? false,
      away: seat?.away ?? false,
      in: seat?.in ?? !isOn,
    };
  };
  return [
    ...played.map((player) => view(player, player)),
    ...waiting.filter(({ id }) => !played.some((one) => one.id === id)).map((one) => view(one)),
  ];
}

export const farkle: TableGame<FarkleState> = {
  title: "Farkle",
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
    dice: [],
    aside: [],
    pot: 0,
    bent: false,
    leader: null,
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
    if (t.phase !== "playing") return;
    const player = still(t).find((one) => one.id === id);
    if (!player) return;
    player.out = true;
    const left = still(t);
    if (left.every((one) => isComputer(one.id))) return end(t, null);
    if (left.length === 1) return end(t, left[0]!);
    if (current(t) === player) passOn(t);
    else skipAway(t);
  },

  act(t, id, action, spare) {
    const seat = seatOf(t, id);
    const wasAway = seat.away;
    seat.away = false;
    if (action.do === "back") {
      // The game may have waited at somebody else's turn, who still isn't there.
      if (wasAway) skipAway(t);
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
    checkTurn(t, id, action);
    const place = Number(action.die);
    const was = t.dice[place];
    if (!Number.isInteger(place) || was === undefined) throw new TableError("Pick a die.");
    if (t.bent) throw new TableError("You can do that once each throw.");
    const [now = was] = roll(1);
    t.dice[place] = now;
    t.bent = true;
    t.step += 1;
    const again = now === was ? ` It comes up ${now} again.` : ` It comes up ${now}.`;
    say(t, current(t), `${calling(call)}throws the ${was} again.${again}`);
  },

  timeOut(t, id) {
    if (t.phase !== "playing" || current(t).id !== id) return;
    if (isComputer(id)) return playForComputer(t);
    // Somebody who only watched their farkle is still there.
    if (!isBust(t)) {
      const seat = seatOf(t, id);
      seat.away = true;
      say(t, seat, "runs out of time.");
    }
    finishFor(t);
  },

  stop(t) {
    if (t.phase === "playing") end(t, null);
  },

  turn(t) {
    const isWaiting = t.phase === "playing" && !isPaused(t);
    const ms = isWaiting && isComputer(current(t).id) ? COMPUTER_MS : BUST_MS;
    const isShort = isWaiting && (isComputer(current(t).id) || isBust(t));
    return {
      waitingOn: isWaiting ? [current(t).id] : [],
      number: t.step,
      ...(isShort ? { ms } : {}),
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
      return {
        id: seat.id,
        bought: Math.max(0, -net) + atStake(t, seat),
        balance: t.setup.each ? net : seat.wins,
        left: seat.left,
      };
    }),

  debts(t) {
    if (t.setup.each) return null;
    return countDebts(t.won, (id) => t.seats.find((seat) => seat.id === id)?.name ?? id);
  },

  view(t, id): FarkleView {
    const isOn = t.phase === "playing";
    const me = seated(t).find((seat) => seat.id === id);
    const player = isOn ? still(t).find((one) => one.id === id) : undefined;
    return {
      kind: "farkle",
      phase: t.phase,
      games: t.games,
      step: t.step,
      seats: viewSeats(t),
      me: me
        ? { id: me.id, in: me.in, away: me.away, isPlaying: !!player, owes: !!player?.threw }
        : null,
      turn: isOn ? current(t).id : null,
      isPaused: isOn && isPaused(t),
      dice: t.dice,
      aside: t.aside,
      pot: t.pot,
      isBust: isBust(t),
      isBent: t.bent,
      need: isOn ? need(t) : 0,
      leader: t.leader === null ? null : t.players[t.leader]!.id,
      best: best(t),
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
