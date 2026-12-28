/** Chess, with the usual rules. A draw by repetition or by fifty quiet moves is called at once. */
import {
  DIAGONALS,
  other,
  sideOf,
  squareName,
  step8,
  type BoardMove,
  type BoardRules,
  type Cells,
  type Position,
  type Side,
} from "./board-rules.ts";

export interface ChessPosition extends Position {
  /** Castling still open: K and Q for the side that starts, k and q for the other. */
  castle: string;
  /** The square a pawn just jumped over, or -1. */
  passed: number;
  /** Moves by either side since a pawn moved or something was taken. */
  quiet: number;
  /** How often each position since then came up. */
  seen: Record<string, number>;
}

export interface ChessMove extends BoardMove {
  from: number;
  /** Takes a pawn in passing. */
  passing?: boolean;
  /** The rook that castles, from and to. */
  rook?: [number, number];
}

const STRAIGHTS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
const ALL_WAYS = [...STRAIGHTS, ...DIAGONALS];
const KNIGHT = [
  [1, 2],
  [2, 1],
  [-1, 2],
  [-2, 1],
  [1, -2],
  [2, -1],
  [-1, -2],
  [-2, -1],
] as const;
const NAMES: Record<string, string> = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king",
};
const WORTH: Record<string, number> = { p: 1, n: 3, b: 3.2, r: 5, q: 9, k: 0 };
/** Which castling is gone once something moves from or to these squares. */
const CASTLE_SQUARES: Record<number, string> = {
  0: "q",
  4: "kq",
  7: "k",
  56: "Q",
  60: "KQ",
  63: "K",
};

/** Down the board for the side at the top, up it for the other. */
const ahead = (side: Side): 1 | -1 => (side === 1 ? 1 : -1);

function isAttacked(cells: Cells, square: number, by: Side): boolean {
  const holds = (at: number, kinds: string): boolean => {
    const piece = at < 0 ? null : cells[at];
    return !!piece && sideOf(piece) === by && kinds.includes(piece[1]!);
  };
  if ([-1, 1].some((dx) => holds(step8(square, dx, -ahead(by)), "p"))) return true;
  if (KNIGHT.some(([dx, dy]) => holds(step8(square, dx, dy), "n"))) return true;
  return ALL_WAYS.some(([dx, dy]) => {
    if (holds(step8(square, dx, dy), "k")) return true;
    let at = step8(square, dx, dy);
    while (at >= 0 && !cells[at]) at = step8(at, dx, dy);
    return holds(at, dx && dy ? "bq" : "rq");
  });
}

const isInCheck = (cells: Cells, side: Side): boolean =>
  isAttacked(cells, cells.indexOf(`${side}k`), other(side));

function put(cells: Cells, { from, to, up, passing, rook }: ChessMove): Cells {
  const next = [...cells];
  const piece = cells[from]!;
  next[to] = up ? piece[0] + up : piece;
  next[from] = null;
  if (passing) next[to - 8 * ahead(sideOf(piece))] = null;
  if (rook) {
    next[rook[1]] = next[rook[0]]!;
    next[rook[0]] = null;
  }
  return next;
}

function pawnMoves({ cells, turn, passed }: ChessPosition, from: number): ChessMove[] {
  const way = ahead(turn);
  const row = Math.floor(from / 8);
  const found: ChessMove[] = [];
  const add = (to: number, passing = false): void => {
    const across = Math.floor(to / 8) === (turn === 1 ? 7 : 0);
    if (across) found.push(...[..."qrbn"].map((up) => ({ from, to, up })));
    else found.push(passing ? { from, to, passing } : { from, to });
  };
  const next = step8(from, 0, way);
  if (!cells[next]) {
    add(next);
    const jump = step8(from, 0, 2 * way);
    if (row === (turn === 1 ? 1 : 6) && !cells[jump]) add(jump);
  }
  for (const dx of [-1, 1]) {
    const to = step8(from, dx, way);
    if (to < 0) continue;
    const taken = cells[to];
    if (taken ? sideOf(taken) !== turn : to === passed) add(to, !taken);
  }
  return found;
}

function castlingMoves({ cells, turn, castle }: ChessPosition, from: number): ChessMove[] {
  const isOpen = (letter: string, between: number[], walked: number[]): boolean =>
    castle.includes(turn === 0 ? letter.toUpperCase() : letter) &&
    between.every((square) => !cells[square]) &&
    walked.every((square) => !isAttacked(cells, square, other(turn)));
  const found: ChessMove[] = [];
  if (isOpen("k", [from + 1, from + 2], [from, from + 1, from + 2])) {
    found.push({ from, to: from + 2, rook: [from + 3, from + 1] });
  }
  if (isOpen("q", [from - 1, from - 2, from - 3], [from, from - 1, from - 2])) {
    found.push({ from, to: from - 2, rook: [from - 4, from - 1] });
  }
  return found;
}

/** Every move there would be if leaving the king in check were allowed. */
function looseMoves(position: ChessPosition): ChessMove[] {
  const { cells, turn } = position;
  return cells.flatMap((piece, from) => {
    if (!piece || sideOf(piece) !== turn) return [];
    const kind = piece[1]!;
    if (kind === "p") return pawnMoves(position, from);
    const found: ChessMove[] = kind === "k" ? castlingMoves(position, from) : [];
    const ways = { n: KNIGHT, b: DIAGONALS, r: STRAIGHTS }[kind] ?? ALL_WAYS;
    for (const [dx, dy] of ways) {
      for (let to = step8(from, dx, dy); to >= 0; to = step8(to, dx, dy)) {
        const taken = cells[to];
        if (!taken || sideOf(taken) !== turn) found.push({ from, to });
        if (taken || kind === "n" || kind === "k") break;
      }
    }
    return found;
  });
}

const moves = (position: ChessPosition): ChessMove[] =>
  looseMoves(position).filter((move) => !isInCheck(put(position.cells, move), position.turn));

function positionKey(position: ChessPosition): string {
  const { cells, turn, castle, passed } = position;
  // A pawn nobody can take in passing doesn't make a position a new one.
  const canPass = passed >= 0 && moves(position).some(({ passing }) => passing);
  return [cells.map((piece) => piece ?? ".").join(""), turn, castle, canPass ? passed : ""].join();
}

/** Nobody can win with this little left: bare kings, one minor piece, or bishops on one color. */
function isTooLittle(cells: Cells): boolean {
  const left = cells.flatMap((piece, square) =>
    piece && piece[1] !== "k" ? [{ kind: piece[1]!, color: (square + (square >> 3)) % 2 }] : [],
  );
  if (left.length <= 1) return left.every(({ kind }) => "bn".includes(kind));
  return left.every(({ kind, color }) => kind === "b" && color === left[0]!.color);
}

function count(position: ChessPosition): ChessPosition {
  const key = positionKey(position);
  return { ...position, seen: { ...position.seen, [key]: (position.seen[key] ?? 0) + 1 } };
}

export const chess: BoardRules<ChessPosition, ChessMove> = {
  id: "chess",
  title: "Chess",
  colors: ["white", "black"],

  create() {
    const row = (side: Side, kinds: string): Cells => [...kinds].map((kind) => `${side}${kind}`);
    const cells = [
      ...row(1, "rnbqkbnr"),
      ...row(1, "pppppppp"),
      ...Array<null>(32).fill(null),
      ...row(0, "pppppppp"),
      ...row(0, "rnbqkbnr"),
    ];
    return count({ cells, turn: 0, castle: "KQkq", passed: -1, quiet: 0, seen: {} });
  },

  moves,

  play(position, move) {
    const { cells, turn } = position;
    const isPawn = cells[move.from]![1] === "p";
    const isQuiet = !isPawn && !cells[move.to];
    const gone = (CASTLE_SQUARES[move.from] ?? "") + (CASTLE_SQUARES[move.to] ?? "");
    return count({
      cells: put(cells, move),
      turn: other(turn),
      castle: [...position.castle].filter((letter) => !gone.includes(letter)).join(""),
      passed: isPawn && Math.abs(move.to - move.from) === 16 ? (move.from + move.to) / 2 : -1,
      quiet: isQuiet ? position.quiet + 1 : 0,
      // Nothing from before a pawn move or a capture can come up again.
      seen: isQuiet ? position.seen : {},
    });
  },

  over(position) {
    if (moves(position).length === 0) {
      return isInCheck(position.cells, position.turn)
        ? { winner: other(position.turn), why: "checkmate" }
        : { winner: null, why: "no move left, and no check" };
    }
    if (isTooLittle(position.cells)) {
      return { winner: null, why: "neither side has enough left to win" };
    }
    if (position.quiet >= 100) {
      return { winner: null, why: "fifty moves each with nothing taken and no pawn moved" };
    }
    // Counting only up to the last quiet move, so this never holds more than a hundred.
    return Object.values(position.seen).some((times) => times >= 3)
      ? { winner: null, why: "the same position three times" }
      : null;
  },

  tell({ cells }, move) {
    if (move.rook) return "castles.";
    const piece = NAMES[cells[move.from]![1]!]!;
    const taken = move.passing ? "pawn" : NAMES[cells[move.to]?.[1] ?? ""];
    const what = taken
      ? `takes ${taken} on ${squareName(move.to)} with ${piece}`
      : `moves ${piece} to ${squareName(move.to)}`;
    return `${what}${move.up ? `, now a ${NAMES[move.up]}` : ""}.`;
  },

  check: ({ cells, turn }) => (isInCheck(cells, turn) ? cells.indexOf(`${turn}k`) : null),

  held(position) {
    const free = new Set(moves(position).map(({ from }) => from));
    const all = new Set(looseMoves(position).map(({ from }) => from));
    return [...all].filter((square) => !free.has(square));
  },

  worth: ({ cells }) =>
    cells.reduce((sum, piece, square) => {
      if (!piece) return sum;
      const [side, kind] = [sideOf(piece), piece[1]!];
      const row = Math.floor(square / 8);
      const middle = 3.5 - Math.max(Math.abs((square % 8) - 3.5), Math.abs(row - 3.5));
      // Out in the middle is good for anything but the king and queen; pawns want to walk.
      const place =
        kind === "p"
          ? (side === 1 ? row : 7 - row) * 0.04 + middle * 0.05
          : "nbr".includes(kind)
            ? middle * (kind === "r" ? 0.02 : 0.1)
            : 0;
      return sum + (side === 0 ? 1 : -1) * (WORTH[kind]! + place);
    }, 0),

  depth: 3,
};
