/** Checkers, the way it is played on an eight by eight board in the United States. */
import {
  DIAGONALS,
  other,
  sideOf,
  squareName,
  step8,
  type BoardMove,
  type BoardRules,
  type Position,
} from "./board-rules.ts";

export interface CheckersPosition extends Position {
  /** The piece in the middle of a run of jumps, or -1. */
  jumping: number;
  /** Turns since something was taken or a plain piece moved. */
  quiet: number;
  /** Nobody has to jump, and a run of jumps may stop early. */
  isFree?: boolean;
}

export interface CheckersMove extends BoardMove {
  from: number;
  /** The square of the piece it takes. */
  over?: number;
}

function moves({ cells, turn, jumping, isFree }: CheckersPosition): CheckersMove[] {
  const steps: CheckersMove[] = [];
  const jumps: CheckersMove[] = [];
  cells.forEach((piece, from) => {
    if (!piece || sideOf(piece) !== turn || (jumping >= 0 && from !== jumping)) return;
    for (const [dx, dy] of DIAGONALS) {
      if (piece[1] === "m" && dy !== (turn === 1 ? 1 : -1)) continue;
      const next = step8(from, dx, dy);
      const beyond = step8(from, 2 * dx, 2 * dy);
      if (next < 0) continue;
      const met = cells[next];
      if (!met) steps.push({ from, to: next });
      else if (sideOf(met) !== turn && beyond >= 0 && !cells[beyond]) {
        jumps.push({ from, to: beyond, over: next });
      }
    }
  });
  // Staying where it is ends a run of jumps.
  if (jumping >= 0) {
    return isFree && jumps.length > 0 ? [...jumps, { from: jumping, to: jumping }] : jumps;
  }
  if (isFree) return [...jumps, ...steps];
  return jumps.length > 0 ? jumps : steps;
}

export const checkers: BoardRules<CheckersPosition, CheckersMove> = {
  id: "checkers",
  title: "Checkers",
  colors: ["white", "red"],

  create: (options) => ({
    cells: Array.from({ length: 64 }, (_, square) => {
      const row = Math.floor(square / 8);
      if ((square + row) % 2 === 0 || row === 3 || row === 4) return null;
      return row < 3 ? "1m" : "0m";
    }),
    turn: 0,
    jumping: -1,
    quiet: 0,
    ...(options?.mustJump === false ? { isFree: true } : {}),
  }),

  moves,

  play(before, { from, to, over }) {
    const { cells, turn, quiet } = before;
    if (from === to) return { ...before, turn: other(turn), jumping: -1 };
    const piece = cells[from]!;
    const crowned = piece[1] === "m" && Math.floor(to / 8) === (turn === 1 ? 7 : 0);
    const next = [...cells];
    next[from] = null;
    next[to] = crowned ? `${turn}k` : piece;
    if (over !== undefined) next[over] = null;
    const taking = over !== undefined;
    const position = {
      ...before,
      cells: next,
      turn,
      jumping: to,
      quiet: taking || piece[1] === "m" ? 0 : quiet + 1,
    };
    // A piece that took goes on taking, unless it was crowned just now.
    if (taking && !crowned && moves(position).length > 0) return position;
    return { ...position, turn: other(turn), jumping: -1 };
  },

  over(position) {
    if (moves(position).length === 0) {
      const hasPieces = position.cells.some((piece) => piece && sideOf(piece) === position.turn);
      return {
        winner: other(position.turn),
        why: hasPieces ? "no move left" : "every piece taken",
      };
    }
    return position.quiet >= 80
      ? { winner: null, why: "forty moves each with nothing taken and only kings moved" }
      : null;
  },

  tell: (_position, { from, to, over }) =>
    from === to
      ? "stops there."
      : over === undefined
        ? `moves ${squareName(from)} to ${squareName(to)}.`
        : `jumps from ${squareName(from)} to ${squareName(to)}.`,

  worth: ({ cells }) =>
    cells.reduce((sum, piece, square) => {
      if (!piece) return sum;
      const side = sideOf(piece);
      const row = Math.floor(square / 8);
      // A plain piece is worth a little more the closer it is to being crowned.
      const value = piece[1] === "k" ? 1.6 : 1 + (side === 1 ? row : 7 - row) * 0.03;
      return sum + (side === 0 ? value : -value);
    }, 0),

  depth: 6,
};
