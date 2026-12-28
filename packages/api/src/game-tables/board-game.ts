/**
 * A two-player board game at a table: who sits where, whose turn it is, giving up,
 * draws and playing again. The rules of each game are in a file of their own.
 */
import { randomInt } from "node:crypto";
import type { BoardView } from "../chat/rp-board-game.ts";
import { gameKind, PLAIN_SETUP, ruleOf, type Setup } from "../chat/rp-table-games.ts";
import { chooseMove } from "./board-computer.ts";
import type { BoardMove, BoardRules, Position, Side } from "./board-rules.ts";
import { COMPUTER_MS, computersFor, isComputer } from "./computers.ts";
import {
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

/** Long enough to think; after it the other player may take the win. */
const TURN_MS = 5 * 60_000;
/** How many turns back the board is remembered, where moves can be taken back. */
const REMEMBERED = 2;

interface Seat extends TablePerson {
  wins: number;
  left: boolean;
}

/** The board as it was when somebody's turn began. */
interface Before {
  position: Position;
  last: number[];
  turns: number;
}

export interface BoardState extends TableLog {
  setup: Setup;
  phase: "waiting" | "playing" | "over";
  /** Everybody who ever sat here. */
  seats: Seat[];
  /** Counts games, and moves over all of them, so a late press can't act on the next one. */
  games: number;
  step: number;
  /** Who plays each side in the game that is on, or was last. */
  sides: [string, string] | null;
  position: Position | null;
  /** The squares of the last move. */
  last: number[];
  /** How many turns were finished in this game. */
  turns: number;
  /** Whoever has the turn ran out of time. */
  late: boolean;
  /** Who offers a draw, and whether that was already done this turn. */
  offer: string | null;
  offered: boolean;
  /** The turns before this one, and who asks to take their last move back. */
  past: Before[];
  back: string | null;
  askedBack: boolean;
  /** Who wants another game. */
  again: string[];
  /** `who` did what `why` says; without it the board ended the game. */
  result: {
    winner: string | null;
    why: string;
    who: string | null;
    line: number[];
    /** False when it stopped too soon to count. */
    counts?: false;
  } | null;
  /** Every game somebody won. */
  won: Array<{ winner: string; loser: string }>;
}

const isOn = (t: BoardState, rules: BoardRules, key: string): boolean =>
  gameKind(rules.id)!.rules.some((rule) => rule.key === key) &&
  ruleOf(rules.id, t.setup, key) === true;
const seated = (t: BoardState): Seat[] => t.seats.filter(({ left }) => !left);
const say = (t: BoardState, seat: Seat | null, text: string): void =>
  writeLine(t, seat?.name ?? "", text);
const byId = (t: BoardState, id: string): Seat => t.seats.find((seat) => seat.id === id)!;
const onTurn = (t: BoardState): string => t.sides![t.position!.turn];
const opponent = (t: BoardState, id: string): string => t.sides!.find((one) => one !== id)!;
const people = (t: BoardState): Seat[] => seated(t).filter(({ id }) => !isComputer(id));
const isPlaying = (t: BoardState, id: string): boolean =>
  t.phase === "playing" && t.sides!.includes(id);

/** The computer takes the second seat while nobody else does, and gives it up again. */
function seatComputer(t: BoardState): void {
  const wanted = computersFor(t.setup, people(t).length);
  for (const seat of seated(t)) {
    if (!isComputer(seat.id) || wanted.some(({ id }) => id === seat.id)) continue;
    seat.left = true;
    say(t, seat, "gives up the seat.");
  }
  for (const person of wanted) {
    const seat = t.seats.find(({ id }) => id === person.id);
    if (seat) seat.left = false;
    else t.seats.push({ ...person, wins: 0, left: false });
  }
}

/** The board before the first move, by the house rules. */
const firstPosition = (t: BoardState, rules: BoardRules): Position =>
  rules.create({
    ...(rules.id === "checkers" ? { mustJump: isOn(t, rules, "must") } : {}),
    ...(rules.id === "backgammon" ? { pieces: Number(ruleOf(rules.id, t.setup, "pieces")) } : {}),
    ...(rules.id === "mancala" ? { stones: Number(ruleOf(rules.id, t.setup, "stones")) } : {}),
  });

/** Start a game between the two who sit here. */
function begin(t: BoardState, rules: BoardRules): void {
  seatComputer(t);
  const ids = seated(t).map(({ id }) => id) as [string, string];
  // The same two swap sides; otherwise luck decides who starts.
  const again = t.sides !== null && ids.every((id) => t.sides!.includes(id));
  const first = again ? t.sides![1] : ids[randomInt(2)]!;
  t.sides = [first, ids.find((id) => id !== first)!];
  Object.assign(t, {
    phase: "playing",
    position: firstPosition(t, rules),
    last: [],
    past: [],
    back: null,
    askedBack: false,
    turns: 0,
    late: false,
    offer: null,
    offered: false,
    again: [],
    result: null,
  });
  t.games += 1;
  t.step += 1;
  const plays = rules.colors ? `plays ${rules.colors[0]} and starts` : "starts";
  say(t, null, `${byId(t, first).name} ${plays}.`);
}

function finish(
  t: BoardState,
  winner: string | null,
  why: string,
  who: string | null = null,
  line: number[] = [],
): void {
  Object.assign(t, { phase: "over", late: false, offer: null, back: null, past: [], again: [] });
  t.step += 1;
  // Somebody who was never really there loses nothing.
  if (who && t.turns < 2) {
    t.result = {
      ...{ winner: null, why: "stopped before both had moved", who: null, line },
      counts: false,
    };
    return say(t, null, "The game stopped before both had moved, so it doesn't count.");
  }
  t.result = { winner, why, who, line };
  if (!winner) return say(t, null, `Nobody wins: ${why}.`);
  byId(t, winner).wins += 1;
  t.won.push({ winner, loser: opponent(t, winner) });
  say(t, byId(t, winner), who ? "wins." : `wins: ${why}.`);
}

const giveUp = (t: BoardState, id: string): void => finish(t, opponent(t, id), "gave up", id);
const winOnTime = (t: BoardState): void =>
  finish(t, opponent(t, onTurn(t)), "ran out of time", onTurn(t));

function play(t: BoardState, rules: BoardRules, seat: Seat, action: TableAction): void {
  if (onTurn(t) !== seat.id || action.step !== t.step) {
    throw new TableError("The board has changed. Look again.");
  }
  const before = t.position!;
  const move: BoardMove | undefined = rules
    .moves(before)
    .find(({ from, to, up }) => from === action.from && to === action.to && up === action.up);
  if (!move) throw new TableError("That piece can't go there.");
  const told = rules.tell(before, move);
  if (told) say(t, seat, told);
  const position = rules.play(before, move);
  const wasLast = t.last;
  t.position = position;
  t.last = rules.marks?.(position) ?? (move.from === undefined ? [move.to] : [move.from, move.to]);
  t.step += 1;
  t.late = false;
  // Moving instead of answering turns a draw down.
  if (t.offer !== seat.id) t.offer = null;
  t.back = null;
  if (isOn(t, rules, "back") && !t.past.some(({ turns }) => turns === t.turns)) {
    t.past.push({ position: before, last: wasLast, turns: t.turns });
    t.past.splice(0, t.past.length - REMEMBERED);
  }
  if (position.turn !== before.turn) {
    t.turns += 1;
    t.offered = false;
    t.askedBack = false;
  }
  const over = rules.over(position);
  if (over) {
    finish(t, over.winner === null ? null : t.sides![over.winner], over.why, null, over.line);
  } else if (typeof rules.check?.(position) === "number") say(t, null, "Check.");
}

/** Where taking back `id`'s last move leads: their own last turn, or this one if it has begun. */
const beforeMoveOf = (t: BoardState, id: string): Before | undefined =>
  t.past.findLast(({ position }) => t.sides![position.turn] === id);

function takeBack(t: BoardState, id: string): void {
  const { position, last, turns } = beforeMoveOf(t, id)!;
  t.past = t.past.filter((one) => one.turns < turns);
  Object.assign(t, { position, last, turns, back: null, offer: null, late: false });
  // Once taken back, it is that player's turn again, and they may not ask twice in a row.
  t.askedBack = true;
  t.step += 1;
  say(t, byId(t, id), "takes a move back.");
}

export function boardGame(rules: BoardRules, hasDraws = true): TableGame<BoardState> {
  function seatOf(t: BoardState, id: string): Seat {
    const seat = seated(t).find((one) => one.id === id);
    if (!seat) throw new TableError("You're not sitting at this table.");
    return seat;
  }

  const canTakeBack = (t: BoardState, id: string): boolean =>
    isOn(t, rules, "back") &&
    isPlaying(t, id) &&
    !t.askedBack &&
    !t.offer &&
    beforeMoveOf(t, id) !== undefined;

  function act(t: BoardState, id: string, action: TableAction): void {
    const seat = seatOf(t, id);
    if (action.game !== t.games) throw new TableError("That game is over. Look again.");
    if (action.do === "again") {
      if (t.phase !== "over" || t.again.includes(id)) return;
      t.again.push(id);
      say(t, seat, "wants to play again.");
      const isAlone = people(t).length === 1 && t.setup.computers > 0;
      if (t.again.length === 2 || isAlone) begin(t, rules);
      return;
    }
    if (t.phase !== "playing") throw new TableError("That game is over. Look again.");
    if (!isPlaying(t, id)) throw new TableError("You play in the next game.");
    if (action.do === "move") return play(t, rules, seat, action);
    if (action.do === "give-up") {
      say(t, seat, "gives up.");
      return giveUp(t, id);
    }
    if (action.do === "claim") {
      if (!t.late || onTurn(t) === id) throw new TableError("They just moved. Look again.");
      return winOnTime(t);
    }
    if (action.do === "offer" && hasDraws) {
      if (onTurn(t) !== id || t.offered || t.back)
        throw new TableError("You can offer once each turn.");
      Object.assign(t, { offer: id, offered: true });
      return say(t, seat, "offers a draw.");
    }
    if (action.do === "take-back") {
      if (!canTakeBack(t, id)) throw new TableError("There's nothing to take back now.");
      if (isComputer(opponent(t, id))) return takeBack(t, id);
      Object.assign(t, { back: id, askedBack: true });
      return say(t, seat, "asks to take a move back.");
    }
    if (action.do === "allow" || action.do === "refuse") {
      if (!t.back || t.back === id) throw new TableError("They aren't asking any more.");
      if (action.do === "allow") return takeBack(t, t.back);
      t.back = null;
      return say(t, seat, "says no.");
    }
    if (action.do === "accept" || action.do === "decline") {
      if (!t.offer || t.offer === id) throw new TableError("There's no offer any more.");
      if (action.do === "accept") return finish(t, null, "both agreed on a draw");
      t.offer = null;
      return say(t, seat, "wants to play on.");
    }
    throw new TableError("The board has changed. Look again.");
  }

  return {
    title: rules.title,
    turnMs: TURN_MS,
    chips: false,
    pays: [],

    create: (setup = PLAIN_SETUP) => ({
      setup,
      phase: "waiting",
      seats: [],
      games: 0,
      step: 0,
      sides: null,
      position: null,
      last: [],
      turns: 0,
      late: false,
      offer: null,
      offered: false,
      past: [],
      back: null,
      askedBack: false,
      again: [],
      result: null,
      won: [],
      log: [],
      lines: 0,
    }),

    sit(t, person) {
      const seat = t.seats.find(({ id }) => id === person.id);
      if (seat && !seat.left) return;
      if (people(t).length >= 2) throw new TableError("Both seats are taken.");
      if (seat) Object.assign(seat, person, { left: false });
      else t.seats.push({ ...person, wins: 0, left: false });
      say(t, byId(t, person.id), "sits down.");
      // Somebody who takes the computer's seat waits for the game that is on.
      if (t.phase === "playing") return;
      seatComputer(t);
      if (seated(t).length === 2) begin(t, rules);
    },

    leave(t, id) {
      const seat = seatOf(t, id);
      seat.left = true;
      say(t, seat, "leaves the table.");
      t.again = [];
      if (!isPlaying(t, id)) return;
      // Nobody loses for getting up from somebody who stopped playing.
      if (t.late && onTurn(t) !== id) winOnTime(t);
      else giveUp(t, id);
    },

    act,

    timeOut(t, id) {
      if (t.phase !== "playing" || onTurn(t) !== id) return;
      if (isComputer(id)) {
        const { hard } = t.setup;
        const move = rules.choose?.(t.position!, hard) ?? chooseMove(rules, t.position!, hard);
        return play(t, rules, byId(t, id), { do: "move", step: t.step, ...move });
      }
      t.late = true;
      say(t, byId(t, id), "hasn't moved for five minutes.");
    },

    turn: (t) => ({
      waitingOn: t.phase === "playing" && !t.late ? [onTurn(t)] : [],
      number: t.step,
      ...(t.phase === "playing" && isComputer(onTurn(t))
        ? { ms: rules.computerMs ?? COMPUTER_MS }
        : {}),
    }),

    ended: ({ phase, games, result, sides }) =>
      phase === "over" && result && sides
        ? {
            round: games,
            players: result.counts === false ? [] : [...sides],
            winners: result.winner ? [result.winner] : [],
          }
        : null,

    totals: (t): SeatTotals[] =>
      t.seats
        .filter(({ id }) => !isComputer(id))
        .map(({ id, wins, left }) => ({ id, bought: 0, balance: wins, left })),

    debts: (t) =>
      countDebts(
        t.won.map(({ winner, loser }) => ({ winner, losers: [loser] })),
        (id) => byId(t, id).name,
      ),

    view(t, id): BoardView {
      const { position, sides, result } = t;
      const me = seated(t).find((seat) => seat.id === id)?.id ?? null;
      const isOnNow = t.phase === "playing";
      const isMyTurn = isOnNow && onTurn(t) === me;
      const players = sides ? sides.map((one) => byId(t, one)) : seated(t);
      return {
        kind: "board",
        phase: t.phase,
        games: t.games,
        step: t.step,
        cells: (position ?? firstPosition(t, rules)).cells,
        players: players.map(({ id: one, name, face, wins, left }, side) => ({
          id: one,
          name,
          face,
          wins,
          left,
          computer: isComputer(one),
          side: side as Side,
        })),
        me,
        turn: isOnNow ? onTurn(t) : null,
        // Only what the reader may do, so the browser needs no rules of its own.
        moves: isMyTurn ? rules.moves(position!).map(({ from, to, up }) => ({ from, to, up })) : [],
        held: isMyTurn ? (rules.held?.(position!) ?? []) : [],
        last: t.last,
        dice: position ? (rules.dice?.(position) ?? []) : [],
        check: position ? (rules.check?.(position) ?? null) : null,
        late: t.late,
        counts: t.turns >= 2,
        offer: t.offer,
        canOffer:
          hasDraws &&
          isMyTurn &&
          !t.offered &&
          !t.back &&
          t.turns >= 2 &&
          !isComputer(opponent(t, me)),
        back: t.back,
        canTakeBack: me !== null && canTakeBack(t, me),
        other: people(t).find((seat) => seat.id !== me)?.name ?? null,
        canAgain:
          t.phase === "over" &&
          people(t).length + computersFor(t.setup, people(t).length).length > 1,
        again: t.again,
        result,
        hasFreeSeat: people(t).length < 2,
        log: t.log,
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
}
