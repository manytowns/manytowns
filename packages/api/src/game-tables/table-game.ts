/** What a game needs to be played at a live table (live-tables.ts). */

import type { Might } from "../chat/rp-arm-wrestling-rules.ts";
import type { Debt, GameView, StackView, TableLine } from "../chat/rp-game-table.ts";
import type { Setup } from "../chat/rp-table-games.ts";
import { Refusal } from "../game/town.ts";

const LOG_LINES = 40;

/** A move that isn't allowed, with the line the player sees. */
export class TableError extends Refusal {}

export interface TablePerson {
  /** The character. */
  id: string;
  name: string;
  /** Address of their picture. */
  face: string | null;
  /** How strong their arm is, as they sit down to a game that asks for it. */
  might?: Might;
}

export type TableAction = { do: string } & Record<string, unknown>;

/**
 * One kind of game. `state` is plain JSON, kept in the database between moves. The
 * functions change it in place, and throw TableError when a move isn't allowed: the
 * caller works on a copy and drops it then.
 */
export interface TableGame<State = unknown> {
  title: string;
  turnMs: number;
  /** Played for chips, which can stand for currency; else each game has one winner. */
  chips: boolean;
  /** Strength counts, so the game is asked how strong somebody is as they sit down. */
  asksMight?: true;
  /**
   * Everybody plays against the house, or somebody can. `house` below is then the most it can still
   * lose: for a table without currency there is no end to it.
   */
  house?: true;
  /** Moves that put more at stake, so what the person can pay for has to be known. */
  pays: readonly string[];
  /** The state keeps the setup as `setup`. */
  create(setup?: Setup): State;
  /** `spare` is how many more chips the person can pay for. */
  sit(state: State, person: TablePerson, spare: number): void;
  leave(state: State, id: string): void;
  /** `canBend` is only asked for with `waitsForBend`. */
  act(
    state: State,
    id: string,
    action: TableAction,
    spare: number,
    house?: number,
    canBend?: boolean,
  ): void;
  /**
   * A skill of the game's that swaps a card or throws a die again, right after the draw or the
   * throw. Throws when it can't be used now; the caller takes its price in between. `call` is
   * what they call out.
   */
  bend?(state: State, id: string, action: TableAction, call?: string): void;
  /**
   * The throw settles everything, so it has to wait for whoever could still change it. `act` is then
   * told with each bet whether the person has something left to pay for the skill with.
   */
  waitsForBend?: true;
  /**
   * Staff say which cards come up next, for a scene. `name` is who did, for the lines that only
   * staff see. Throws when it can't be done now.
   */
  stack?(state: State, name: string, cards: unknown): void;
  /** What staff can set, and what is set already. Never shown to anybody else. */
  stacked?(state: State): StackView;
  /** The clock ran out on this seat; for a computer player, it makes its move. */
  timeOut(state: State, id: string): void;
  /**
   * How long nobody has to touch the table before it closes, while it waits for people who come
   * and go; null for the usual hour. Not on an open site, where nobody comes back.
   */
  idleMs?(state: State): number | null;
  /** Nobody is there any more: end what is on, before everybody is made to leave. */
  stop?(state: State): void;
  /** Who is being waited for, a number that changes with every turn, and for how long. */
  turn(state: State): { waitingOn: string[]; number: number; ms?: number };
  /**
   * The round that is over, while the next one hasn't begun; else null. Asked after every change:
   * a new number means that `totals` now counts it, so the engine pays and tells who won. With
   * currency, what `totals` doesn't add up to is what the house won or lost.
   */
  ended(state: State): Ended | null;
  /**
   * Now nothing at the table may show that somebody did something, only that the time ran out: no
   * count of moves goes up, and no other screen is told to look. Default: never.
   */
  isQuiet?(state: State): boolean;
  /** Two people who can write to each other now without the others knowing. Default: nobody. */
  pair?(state: State): readonly [string, string] | null;
  /** Everybody who ever sat here, also after they left, without the computer players. */
  totals(state: State): SeatTotals[];
  /** Who owes whom, or null when that is simply how the balances stand. */
  debts?(state: State): Debt[] | null;
  /** What this seat may see; null for somebody watching. */
  view(state: State, id: string | null): GameView;
  /** What happened, for staff to look back on. Never what is still hidden. */
  rounds(moves: ReadonlyArray<PastMove<State>>): Round[];
}

/** A hand, a throw or a game that is over. Computer players are in it too. */
export interface Ended {
  /** Counts from 1 at this table, and never comes back. */
  round: number;
  /** Everybody who played in it. Empty when it doesn't count. */
  players: string[];
  /** Nobody after a draw. */
  winners: string[];
  /** What they won it with, such as "a full house". */
  with?: string;
}

export interface PastMove<State> {
  at: Date;
  state: State;
}

/** One hand or one game, with what everybody held at the end. */
export interface Round {
  title: string;
  at: Date;
  lines: TableLine[];
  held: Array<{ name: string; cards: string[] }>;
}

export interface SeatTotals {
  id: string;
  bought: number;
  /** Chips or currency up or down, or games won. */
  balance: number;
  left: boolean;
}

/** What was said and done at the table. */
export interface TableLog {
  log: TableLine[];
  /** How many lines were ever written; the log keeps only the last ones. */
  lines: number;
}

export function writeLine(t: TableLog, who: string, text: string, staffOnly = false): void {
  t.log.push(staffOnly ? { who, text, staffOnly } : { who, text });
  t.lines += 1;
  t.log.splice(0, t.log.length - LOG_LINES);
}

/** The lines of each round, put together from the table as it stood after every move. */
export function linesByRound<State extends TableLog>(
  moves: ReadonlyArray<PastMove<State>>,
  roundOf: (state: State) => number,
) {
  const rounds: Array<{ round: number; at: Date; lines: TableLine[]; end: State }> = [];
  let seen = 0;
  for (const { at, state } of moves) {
    const round = roundOf(state);
    let current = rounds.at(-1);
    if (current?.round !== round) {
      current = { round, at, lines: [], end: state };
      rounds.push(current);
    }
    current.lines.push(...state.log.slice(Math.max(0, state.log.length - (state.lines - seen))));
    current.end = state;
    seen = state.lines;
  }
  return rounds;
}

/** Who owes whom for games that each had one winner, with how many times. */
export function countDebts(
  won: ReadonlyArray<{ winner: string; losers: readonly string[] }>,
  nameOf: (id: string) => string,
): Debt[] {
  const debts = new Map<string, Debt>();
  for (const { winner, losers } of won) {
    for (const loser of losers) {
      const debt = debts.get(`${loser} ${winner}`) ?? {
        from: nameOf(loser),
        to: nameOf(winner),
        chips: 0,
      };
      debt.chips += 1;
      debts.set(`${loser} ${winner}`, debt);
    }
  }
  return [...debts.values()];
}

/** The start of the line for a `bend`. */
export const calling = (call: string | undefined): string => (call ? `calls "${call}" and ` : "");
