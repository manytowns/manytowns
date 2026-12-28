/**
 * Darts for two to five: three darts each, down from 301 to exactly nothing.
 *
 * Where a dart lands is worked out here, from what was aimed at, how well it was thrown and luck
 * (chat/rp-darts-rules.ts).
 */
import { randomInt } from "node:crypto";
import type { DartsPlayerView, DartsView } from "../chat/rp-darts.ts";
import {
  DARTS,
  EDGE,
  FILL_MS,
  goodAim,
  landing,
  leftAfter,
  middleOf,
  spotAt,
  spotName,
  SWAY_MS,
  worth,
  type Point,
  type Spot,
  type Throw,
} from "../chat/rp-darts-rules.ts";
import { PLAIN_SETUP, ruleOf } from "../chat/rp-table-games.ts";
import { COMPUTER_MS, isComputer } from "./computers.ts";
import {
  betweenGames,
  debtsOf,
  emptyTable,
  end,
  endedOf,
  isAway,
  isPaused,
  roundsOf,
  say,
  seatOf,
  sitDown,
  standUp,
  still,
  totalsOf,
  viewOf,
  type OneWinner,
  type Player,
  type Playing,
} from "./one-winner.ts";
import { TableError, writeLine, type TableAction, type TableGame } from "./table-game.ts";

/** Nobody holds a dart for longer than this. */
const LONGEST_MS = 10 * 60_000;
/** The right power is somewhere here, and somewhere else for every dart. */
const MARKS = { from: 55, to: 85 } as const;
/** How far off a computer lets go, in milliseconds. */
const OFF_BY = { easy: 330, hard: 110 } as const;

export interface Dart extends Spot, Point {}

interface Thrower extends Player {
  left: number;
}

export interface DartsState extends OneWinner<Thrower> {
  /** Whose turn it is. */
  turn: number;
  /** What they had when their turn began: going over puts it back. */
  before: number;
  /** In the board since this turn began. */
  darts: Dart[];
  /** The turn before this one, to look back on. */
  last: { id: string; darts: Dart[]; isOver: boolean } | null;
  /** How much power the next dart needs, from 0 to 1. */
  mark: number;
}

const rule = (t: DartsState, key: string) => ruleOf("darts", t.setup, key);
const current = (t: DartsState): Thrower => t.players[t.turn]!;
const luck = (): number => randomInt(1_000_000) / 1_000_000;

const HOW: Playing<DartsState> = {
  seats: 5,
  begin(t, coming) {
    // They take turns at going first; the first time luck decides.
    const starters = t.players.map(({ id }) => id);
    const next = starters.slice(1).find((id) => coming.some((one) => one.id === id));
    const first = next ? coming.findIndex(({ id }) => id === next) : randomInt(coming.length);
    const left = Number(rule(t, "from"));
    t.players = [...coming.slice(first), ...coming.slice(0, first)].map((person) => ({
      ...person,
      left,
      played: false,
      out: false,
    }));
    Object.assign(t, { turn: 0, last: null });
    say(t, current(t), "throws first.");
    startTurn(t);
  },
};

function startTurn(t: DartsState): void {
  t.darts = [];
  t.before = current(t).left;
  t.mark = randomInt(MARKS.from, MARKS.to + 1) / 100;
  t.step += 1;
  if (!isPaused(t) && isAway(t, current(t).id)) passOn(t);
}

function passOn(t: DartsState, isOver = false): void {
  if (t.darts.length > 0) t.last = { id: current(t).id, darts: t.darts, isOver };
  do t.turn = (t.turn + 1) % t.players.length;
  while (current(t).out);
  startTurn(t);
}

function throwAt(t: DartsState, aim: Point, thrown: Throw): void {
  const player = current(t);
  player.played = true;
  const point = landing(aim, thrown, t.mark, luck(), luck());
  const spot = spotAt(point);
  const at = (value: number): number => Math.round(value * 10) / 10;
  t.darts.push({ ...spot, x: at(point.x), y: at(point.y) });
  writeLine(t, player.name, `aims at ${spotName(spotAt(aim))} and hits ${spotName(spot)}.`, true);
  const left = leftAfter(player.left, spot, rule(t, "double") === true);
  const total = t.darts.reduce((sum, dart) => sum + worth(dart), 0);
  if (left === null) {
    player.left = t.before;
    say(t, player, `goes over, and is back at ${t.before}.`);
    return passOn(t, true);
  }
  player.left = left;
  if (left === 0) {
    t.last = { id: player.id, darts: t.darts, isOver: false };
    t.darts = [];
    say(t, player, `finishes on ${spotName(spot)}.`);
    return end(t, player);
  }
  if (t.darts.length === DARTS) {
    say(t, player, `scores ${total}. ${left} left.`);
    return passOn(t);
  }
  t.mark = randomInt(MARKS.from, MARKS.to + 1) / 100;
  t.step += 1;
}

/** The point they picked, from the middle of the board. */
function readAim({ x, y }: TableAction): Point {
  const isNear = (far: unknown): far is number => typeof far === "number" && Math.abs(far) <= EDGE;
  if (!isNear(x) || !isNear(y)) throw new TableError("Aim at the board.");
  return { x, y };
}

/** When it was pressed and for how long; null for a throw that wasn't timed. */
function readThrow({ at, held }: TableAction): Throw {
  if (at === null) return null;
  const isTime = (ms: unknown): ms is number =>
    typeof ms === "number" && ms >= 0 && ms <= LONGEST_MS;
  if (!isTime(at) || !isTime(held)) throw new TableError("Throw that one again.");
  return { at, held };
}

export const darts: TableGame<DartsState> = {
  title: "Darts",
  turnMs: 60_000,
  chips: false,
  pays: ["again"],

  create: (setup = PLAIN_SETUP) => ({
    ...emptyTable(setup),
    turn: 0,
    before: 0,
    darts: [],
    last: null,
    mark: 0,
  }),

  sit: (t, person, spare) => sitDown(t, person, spare, HOW),

  leave(t, id) {
    const isTurn = t.isOn && current(t).id === id;
    if (!standUp(t, id)) return;
    const left = still(t);
    if (left.every((one) => isComputer(one.id))) return end(t, null);
    if (left.length === 1) return end(t, left[0]!);
    if (isTurn) passOn(t);
    else if (!isPaused(t) && isAway(t, current(t).id)) passOn(t);
  },

  act(t, id, action, spare) {
    const seat = seatOf(t, id);
    const wasAway = seat.away;
    seat.away = false;
    if (action.do === "back") {
      // The game may have waited at somebody else's turn, who still isn't there.
      if (wasAway && t.isOn) {
        if (isAway(t, current(t).id)) passOn(t);
        else t.step += 1;
      }
      return;
    }
    if (betweenGames(t, seat, action, spare, HOW)) return;
    if (!t.isOn || current(t).id !== id || action.step !== t.step || action.do !== "throw") {
      throw new TableError("The game has moved on. Look again.");
    }
    throwAt(t, readAim(action), readThrow(action));
  },

  timeOut(t, id) {
    if (!t.isOn || current(t).id !== id) return;
    if (isComputer(id)) {
      const off = OFF_BY[t.setup.hard ? "hard" : "easy"];
      const { at, held } = computerThrow(t.mark, off);
      const aim = middleOf(goodAim(current(t).left, rule(t, "double") === true));
      return throwAt(t, aim, { at, held });
    }
    const seat = seatOf(t, id);
    seat.away = true;
    say(t, seat, "runs out of time.");
    // With nobody else at the screen, the game waits as it is.
    if (isPaused(t)) t.step += 1;
    else passOn(t);
  },

  stop(t) {
    if (t.isOn) end(t, null);
  },

  turn(t) {
    const isWaiting = t.isOn && !isPaused(t);
    return {
      waitingOn: isWaiting ? [current(t).id] : [],
      number: t.step,
      ...(isWaiting && isComputer(current(t).id) ? { ms: COMPUTER_MS } : {}),
    };
  },

  ended: endedOf,
  totals: totalsOf,
  debts: debtsOf,

  view(t, id): DartsView {
    return {
      ...viewOf(t, id, HOW, ({ left }): DartsPlayerView => ({ left })),
      kind: "darts",
      turn: t.isOn ? current(t).id : null,
      darts: t.darts,
      last: t.last,
      mark: t.mark,
    };
  },

  rounds: roundsOf,
};

/** A throw that is up to `off` milliseconds from the best one, both ways. */
function computerThrow(mark: number, off: number): { at: number; held: number } {
  const miss = (): number => (luck() + luck() - 1) * off;
  // Each time through the middle comes from another side.
  return { at: SWAY_MS * randomInt(1, 20) + miss(), held: mark * FILL_MS + miss() };
}
