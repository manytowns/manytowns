/**
 * What a two-player board game needs to be played at a table (board-game.ts).
 *
 * Squares are numbered row by row from the top left. A piece is two characters: the
 * side it belongs to (0 starts, and sits at the bottom) and its kind.
 */
import type { GameId } from "../chat/rp-table-games.ts";

export type Side = 0 | 1;
export type Cells = Array<string | null>;

export interface BoardMove {
  /** Not there when a new piece is put down. */
  from?: number;
  to: number;
  /** What a chess pawn becomes. */
  up?: string;
}

export interface Position {
  cells: Cells;
  turn: Side;
}

export interface Ending {
  winner: Side | null;
  why: string;
  /** The squares that won it, where there are any. */
  line?: number[];
}

/** The house rules a board game can be played by. */
export interface BoardOptions {
  /** Checkers: whoever can jump, has to. */
  mustJump?: boolean;
  /** Mancala: how many stones each pit starts with. */
  stones?: number;
}

/** Plain functions: `play` answers with a new position and leaves the old one alone. */
export interface BoardRules<P extends Position = Position, M extends BoardMove = BoardMove> {
  id: GameId;
  title: string;
  /** What the two sides are called, when their pieces look different. */
  colors?: readonly [string, string];
  create(options?: BoardOptions): P;
  /** Every move the side to move may make. */
  moves(position: P): M[];
  play(position: P, move: M): P;
  over(position: P): Ending | null;
  /** The move in words, before it is played. */
  tell(position: P, move: M): string;
  /** Where the king of the side to move stands, when it is in check. */
  check?(position: P): number | null;
  /** Pieces that could move if that didn't leave the king in check. */
  held?(position: P): number[];
  /** For the computer: how well side 0 stands, in pieces' worth. */
  worth(position: P): number;
  /** How many turns ahead the computer looks when it plays well. */
  depth: number;
  /** A game can end while there are still moves to make, in a way worth looking ahead for. */
  endsEarly?: boolean;
}

export const sideOf = (piece: string): Side => (piece[0] === "0" ? 0 : 1);
export const other = (side: Side): Side => (side === 0 ? 1 : 0);

export const DIAGONALS = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;

/** The square that many steps away on a board eight wide, or -1 when that is off it. */
export function step8(from: number, dx: number, dy: number): number {
  const x = (from % 8) + dx;
  const y = Math.floor(from / 8) + dy;
  return x < 0 || x > 7 || y < 0 || y > 7 ? -1 : y * 8 + x;
}

/** "e4", counted from the side that starts. */
export const squareName = (square: number): string =>
  `${"abcdefgh"[square % 8]}${8 - Math.floor(square / 8)}`;
