/** Four in a row: drop a piece in a column, first to line up four wins. */
import { other, type BoardRules, type Cells, type Position } from "./board-rules.ts";

const WIDTH = 7;
const HEIGHT = 6;
const WAYS = [
  [1, 0],
  [0, 1],
  [1, 1],
  [-1, 1],
] as const;

function findLine(cells: Cells): number[] | null {
  for (let square = 0; square < cells.length; square += 1) {
    const x = square % WIDTH;
    const y = Math.floor(square / WIDTH);
    for (const [dx, dy] of WAYS) {
      const end = x + 3 * dx;
      if (!cells[square] || end < 0 || end >= WIDTH || y + 3 * dy >= HEIGHT) continue;
      const line = [0, 1, 2, 3].map((i) => square + i * (dy * WIDTH + dx));
      if (line.every((at) => cells[at] === cells[square])) return line;
    }
  }
  return null;
}

export const fourInARow: BoardRules = {
  id: "four-in-a-row",
  title: "Four in a row",
  colors: ["white", "red"],

  create: (): Position => ({ cells: Array<null>(WIDTH * HEIGHT).fill(null), turn: 0 }),

  moves: ({ cells }) =>
    Array.from({ length: WIDTH }, (_, column) => {
      let to = column + WIDTH * (HEIGHT - 1);
      while (to >= 0 && cells[to]) to -= WIDTH;
      return { to };
    }).filter(({ to }) => to >= 0),

  play({ cells, turn }, { to }) {
    const next = [...cells];
    next[to] = `${turn}d`;
    return { cells: next, turn: other(turn) };
  },

  over({ cells, turn }) {
    const line = findLine(cells);
    if (line) return { winner: other(turn), why: "four in a row", line };
    return cells.every(Boolean) ? { winner: null, why: "the board is full" } : null;
  },

  tell: (_position, { to }) => `drops one in column ${(to % WIDTH) + 1}.`,

  // Pieces near the middle column are part of more lines.
  worth: ({ cells }) =>
    cells.reduce((sum, piece, square) => {
      const value = piece ? (3 - Math.abs(3 - (square % WIDTH))) * 0.1 : 0;
      return sum + (piece?.[0] === "0" ? value : -value);
    }, 0),

  depth: 6,
  endsEarly: true,
};
