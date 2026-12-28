/** The computer at a board game: it looks a few turns ahead and takes the best it finds. */
import { randomInt } from "node:crypto";
import type { BoardMove, BoardRules, Position } from "./board-rules.ts";

const WIN = 1_000;
/** After this many positions it stops looking further, so that no move takes long. */
const MOST_LOOKED_AT = 3_000;
/** Moves this close to the best are as good to it, so that it doesn't always play the same. */
const CLOSE = 0.12;
/** An easy one often misses that a move is bad. */
const EASY_CLOSE = 1.2;

export function chooseMove<P extends Position, M extends BoardMove>(
  rules: BoardRules<P, M>,
  position: P,
  hard: boolean,
): M {
  let looked = 0;
  const isTired = (): boolean => looked > MOST_LOOKED_AT;
  /** What the side to move in `at` can count on. */
  function search(at: P, depth: number, low: number, high: number): number {
    looked += 1;
    const moves = rules.moves(at);
    if (moves.length === 0 || rules.endsEarly) {
      const over = rules.over(at);
      // A win now is better than a win later.
      if (over)
        return over.winner === null ? 0 : (WIN + depth) * (over.winner === at.turn ? 1 : -1);
    }
    if (depth <= 0 || isTired()) {
      return rules.worth(at) * (at.turn === 0 ? 1 : -1);
    }
    let best = -Infinity;
    for (const move of inOrder(at, moves)) {
      const value = after(rules.play(at, move), at, depth, Math.max(low, best), high);
      if (value > best) best = value;
      if (best >= high) break;
    }
    return best;
  }
  /** The same for a position that comes after a move by `from.turn`, who may still be on. */
  function after(next: P, from: P, depth: number, low: number, high: number): number {
    return next.turn === from.turn
      ? search(next, depth, low, high)
      : -search(next, depth - 1, -high, -low);
  }
  /** Taking something first finds good answers sooner. */
  const inOrder = (at: P, moves: M[]): M[] =>
    moves.toSorted((a, b) => Number(!!at.cells[b.to]) - Number(!!at.cells[a.to]));

  const close = hard ? CLOSE : EASY_CLOSE;
  let moves = inOrder(position, rules.moves(position));
  /** The best moves when it looks this many turns ahead. */
  function pick(depth: number): M[] {
    let best = -Infinity;
    const rated = moves.map((move) => {
      const next = rules.play(position, move);
      const over = rules.over(next);
      const value = over
        ? over.winner === null
          ? 0
          : WIN * 2 * (over.winner === position.turn ? 1 : -1)
        : after(next, position, depth, best - close, Infinity);
      best = Math.max(best, value);
      return { move, value };
    });
    // What was good a turn less deep goes first next time, which finds good answers sooner.
    moves = rated.toSorted((a, b) => b.value - a.value).map(({ move }) => move);
    return rated.filter(({ value }) => value >= best - close).map(({ move }) => move);
  }

  // One turn deeper each time. An answer cut short halfway missed something, so it doesn't count.
  let good = pick(1);
  for (let depth = 2; hard && depth <= rules.depth && moves.length > 1; depth += 1) {
    const deeper = pick(depth);
    if (isTired()) break;
    good = deeper;
  }
  return good[randomInt(good.length)]!;
}
