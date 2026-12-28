/**
 * Backgammon: race every piece home and off the board, and send single pieces of the other side
 * back to the start on the way.
 *
 * Cells 0 to 23 are the points, counted from the home of the side that starts. That side moves
 * down to 0, the other one up to 23. Then come the pieces that were hit (24 and 25) and the ones
 * that are off (26 and 27), of each side. A cell holds the side and how many pieces, such as "05".
 *
 * A turn is several moves: a piece for each die, which can be taken back until it is done.
 */
import { randomInt } from "node:crypto";
import type { BoardDie } from "../chat/rp-board-game.ts";
import { BAR, DONE, OFF, UNDO } from "../chat/rp-backgammon.ts";
import { chooseSteps } from "./backgammon-computer.ts";
import {
  other,
  type BoardMove,
  type BoardRules,
  type Cells,
  type Position,
  type Side,
} from "./board-rules.ts";

export const POINTS = 24;
const HOME = 6;
/** Where everybody's pieces start, counted from their own home. */
const START: Record<number, ReadonlyArray<readonly [point: number, pieces: number]>> = {
  15: [
    [24, 2],
    [13, 5],
    [8, 3],
    [6, 5],
  ],
  3: [
    [24, 1],
    [23, 1],
    [22, 1],
  ],
};

export interface BackgammonPosition extends Position {
  dice: BoardDie[];
  /** This turn's moves, each with how it was before. */
  past: Array<{ cells: Cells; dice: BoardDie[]; hit: boolean }>;
  /** Where the pieces of this turn went, or of the last one: from, to, from, to. */
  went: number[];
}

/**
 * The board as one side sees it: `mine[p]` and `theirs[p]` are the pieces on point p, counted
 * from this side's own home. 25 is where my pieces wait after a hit, and 0 is off the board.
 */
export interface Sides {
  mine: number[];
  /** Counted from my home as well; theirs that were hit wait at 0, and are off at 25. */
  theirs: number[];
}

export interface Step {
  from: number;
  to: number;
  die: number;
}

const cellOf = (side: Side, point: number): number =>
  point === 25 ? BAR + side : point <= 0 ? OFF + side : side === 0 ? point - 1 : POINTS - point;

export function sidesOf(cells: Cells, side: Side): Sides {
  const count = (cell: number, of: Side): number =>
    cells[cell]?.[0] === String(of) ? Number(cells[cell]!.slice(1)) : 0;
  const them = other(side);
  const all = Array.from({ length: 26 }, (_, point) => point);
  return {
    mine: all.map((point) => count(cellOf(side, point), side)),
    theirs: all.map((point) => count(cellOf(them, 25 - point), them)),
  };
}

function cellsOf({ mine, theirs }: Sides, side: Side): Cells {
  const cells: Cells = Array<string | null>(POINTS + 4).fill(null);
  const them = other(side);
  mine.forEach((count, point) => {
    if (count > 0) cells[cellOf(side, point)] = `${side}${count}`;
  });
  theirs.forEach((count, point) => {
    if (count > 0) cells[cellOf(them, 25 - point)] = `${them}${count}`;
  });
  return cells;
}

/** Everywhere one piece can go with this die. */
export function stepsWith({ mine, theirs }: Sides, die: number): Step[] {
  const steps: Step[] = [];
  const top = mine.findLastIndex((count) => count > 0);
  // Whoever has a piece waiting brings that one in first.
  for (let from = top; from > (mine[25]! > 0 ? 24 : 0); from -= 1) {
    if (mine[from] === 0) continue;
    const to = from - die;
    if (to > 0) {
      if (theirs[to]! < 2) steps.push({ from, to, die });
    } else if (top <= HOME && (to === 0 || from === top)) steps.push({ from, to: 0, die });
  }
  return steps;
}

export function after({ mine, theirs }: Sides, { from, to }: Step): Sides {
  const next = { mine: [...mine], theirs: [...theirs] };
  next.mine[from]! -= 1;
  next.mine[to]! += 1;
  if (to > 0 && theirs[to] === 1) {
    next.theirs[to] = 0;
    next.theirs[0]! += 1;
  }
  return next;
}

const without = (dice: readonly number[], die: number): number[] => {
  const at = dice.indexOf(die);
  return dice.filter((_, i) => i !== at);
};

/** How many of these dice can be used at most. */
function mostUsed(sides: Sides, dice: readonly number[]): number {
  let most = 0;
  for (const die of new Set(dice)) {
    for (const step of stepsWith(sides, die)) {
      most = Math.max(most, 1 + mostUsed(after(sides, step), without(dice, die)));
      if (most === dice.length) return most;
    }
  }
  return most;
}

/**
 * The steps that may be made now. As many dice have to be used as can be, and the higher one when
 * it is one or the other.
 */
export function legalSteps(sides: Sides, dice: readonly number[]): Step[] {
  const most = mostUsed(sides, dice);
  if (most === 0) return [];
  const steps = [...new Set(dice)]
    .toSorted((a, b) => a - b)
    .flatMap((die) => stepsWith(sides, die))
    .filter((step) => 1 + mostUsed(after(sides, step), without(dice, step.die)) === most);
  const high = Math.max(...steps.map(({ die }) => die));
  const only = most === 1 && dice.length === 2 ? steps.filter(({ die }) => die === high) : steps;
  // Going off the board with either die is one move; the higher die is worth keeping.
  return only.filter(
    (step, i) => only.findIndex(({ from, to }) => from === step.from && to === step.to) === i,
  );
}

const leftOf = (dice: readonly BoardDie[]): number[] =>
  dice.filter(({ used }) => !used).map(({ die }) => die);

function throwDice(isFirst = false): BoardDie[] {
  const a = randomInt(1, 7);
  // Each side throws one die to see who starts, so the first throw is never a double.
  const b = isFirst ? ((a + randomInt(5)) % 6) + 1 : randomInt(1, 7);
  return (a === b ? [a, a, a, a] : [a, b]).map((die) => ({ die, used: false }));
}

const stepsNow = ({ cells, turn, dice }: BackgammonPosition): Step[] =>
  legalSteps(sidesOf(cells, turn), leftOf(dice));

const isWon = (cells: Cells, side: Side): boolean =>
  sidesOf(cells, side)
    .mine.slice(1)
    .every((count) => count === 0);

/** "5 and 3", or "double 4". */
const thrown = (dice: readonly BoardDie[]): string =>
  dice.length === 4 ? `double ${dice[0]!.die}` : `${dice[0]!.die} and ${dice[1]!.die}`;

/** The whole turn in words, with points counted from the home of whoever moves. */
function tellTurn({ turn, dice, past, went }: BackgammonPosition): string {
  const pointOf = (cell: number): string =>
    cell >= OFF ? "off" : cell >= BAR ? "the bar" : String(turn === 0 ? cell + 1 : POINTS - cell);
  const moves = past.map(({ hit }, i) => {
    const [from, to] = [went[i * 2]!, went[i * 2 + 1]!];
    return `${pointOf(from)} to ${pointOf(to)}${hit ? " with a hit" : ""}`;
  });
  return `throws ${thrown(dice)}${moves.length ? `: ${moves.join(", ")}` : " and can't move"}.`;
}

export const backgammon: BoardRules<BackgammonPosition> = {
  id: "backgammon",
  title: "Backgammon",
  colors: ["white", "red"],
  depth: 0,
  computerMs: 1_000,

  create({ pieces = 15 } = {}) {
    const mine = Array<number>(26).fill(0);
    const theirs = Array<number>(26).fill(0);
    for (const [point, count] of START[pieces]!) {
      mine[point] = count;
      theirs[25 - point] = count;
    }
    return {
      cells: cellsOf({ mine, theirs }, 0),
      turn: 0,
      dice: throwDice(true),
      past: [],
      went: [],
    };
  },

  moves(position): BoardMove[] {
    const { cells, turn, past } = position;
    if (isWon(cells, 0) || isWon(cells, 1)) return [];
    const steps = stepsNow(position).map(({ from, to }) => ({
      from: cellOf(turn, from),
      to: cellOf(turn, to),
    }));
    return [
      ...steps,
      ...(steps.length === 0 ? [{ to: DONE }] : []),
      ...(past.length > 0 ? [{ to: UNDO }] : []),
    ];
  },

  play(position, { from, to }) {
    const { cells, turn, dice, past, went } = position;
    if (to === DONE) {
      return { cells, turn: other(turn), dice: throwDice(), past: [], went };
    }
    if (to === UNDO) {
      const { cells: was, dice: had } = past.at(-1)!;
      return { cells: was, turn, dice: had, past: past.slice(0, -1), went: went.slice(0, -2) };
    }
    const step = stepsNow(position).find(
      (one) => cellOf(turn, one.from) === from && cellOf(turn, one.to) === to,
    )!;
    const sides = sidesOf(cells, turn);
    const at = dice.findIndex(({ die, used }) => !used && die === step.die);
    return {
      cells: cellsOf(after(sides, step), turn),
      turn,
      dice: dice.map((one, i) => (i === at ? { ...one, used: true } : one)),
      past: [...past, { cells, dice, hit: step.to > 0 && sides.theirs[step.to] === 1 }],
      went: [...(past.length > 0 ? went : []), from!, to],
    };
  },

  over({ cells }) {
    const winner = ([0, 1] as const).find((side) => isWon(cells, side));
    if (winner === undefined) return null;
    const left = sidesOf(cells, other(winner))
      .mine.slice(1)
      .reduce((sum, count) => sum + count, 0);
    return { winner, why: `every piece is off the board, with ${left} of the other side left` };
  },

  tell(position, move) {
    if (move.to === DONE) return tellTurn(position);
    if (move.to === UNDO) return "";
    // The last piece ends the game, so there is no "done" after it.
    const next = this.play(position, move);
    return isWon(next.cells, position.turn) ? tellTurn(next) : "";
  },

  marks: ({ went }) => went,
  dice: ({ dice }) => dice,

  worth({ cells }) {
    const { mine, theirs } = sidesOf(cells, 0);
    return (
      theirs.reduce((sum, count, point) => sum + count * (25 - point), 0) -
      mine.reduce((sum, count, point) => sum + count * point, 0)
    );
  },

  choose({ cells, turn, dice }, hard) {
    const [step] = chooseSteps(sidesOf(cells, turn), leftOf(dice), hard);
    return step ? { from: cellOf(turn, step.from), to: cellOf(turn, step.to) } : { to: DONE };
  },
};
