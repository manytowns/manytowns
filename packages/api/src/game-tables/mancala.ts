/**
 * Mancala, by the rules most people know as Kalah: sow the stones of one pit round the board,
 * go again from your store, and take what lies across from your own empty pit.
 *
 * Pits are numbered the way stones go: 0 to 5 and the store 6 of the side that starts, then
 * 7 to 12 and the store 13. A cell holds the side and how many stones, such as "04".
 */
import {
  other,
  type BoardMove,
  type BoardRules,
  type Cells,
  type Position,
  type Side,
} from "./board-rules.ts";

const PITS = 6;
const ALL = 14;
const USUAL_STONES = 4;

const storeOf = (side: Side): number => (side === 0 ? PITS : ALL - 1);
const firstOf = (side: Side): number => (side === 0 ? 0 : PITS + 1);
const pitsOf = (side: Side): number[] => Array.from({ length: PITS }, (_, i) => firstOf(side) + i);
const sideAt = (pit: number): Side => (pit <= PITS ? 0 : 1);
const read = (cells: Cells): number[] => cells.map((cell) => Number(cell!.slice(1)));
const write = (stones: readonly number[]): Cells =>
  stones.map((count, pit) => `${sideAt(pit)}${count}`);
const sum = (stones: readonly number[], pits: readonly number[]): number =>
  pits.reduce((all, pit) => all + stones[pit]!, 0);

/** Sow one pit: where the last stone lands, and what that takes. */
function sow(position: Position, from: number) {
  const { turn } = position;
  const stones = read(position.cells);
  const count = stones[from]!;
  stones[from] = 0;
  let at = from;
  for (let left = count; left > 0; left -= 1) {
    at = (at + 1) % ALL;
    // Nobody puts stones in the other one's store.
    if (at === storeOf(other(turn))) at = (at + 1) % ALL;
    stones[at]! += 1;
  }
  const goesAgain = at === storeOf(turn);
  const across = ALL - 2 - at;
  let taken = 0;
  if (!goesAgain && sideAt(at) === turn && stones[at] === 1 && stones[across]! > 0) {
    taken = stones[across]! + 1;
    stones[storeOf(turn)]! += taken;
    stones[at] = 0;
    stones[across] = 0;
  }
  return { stones, count, to: at, goesAgain, taken };
}

export const mancala: BoardRules = {
  id: "mancala",
  title: "Mancala",

  create: ({ stones = USUAL_STONES } = {}): Position => ({
    cells: write(
      Array.from({ length: ALL }, (_, pit) => (pit === PITS || pit === ALL - 1 ? 0 : stones)),
    ),
    turn: 0,
  }),

  moves(position): BoardMove[] {
    const stones = read(position.cells);
    return pitsOf(position.turn)
      .filter((pit) => stones[pit]! > 0)
      .map((from) => ({ from, to: sow(position, from).to }));
  },

  play(position, { from }) {
    const { turn } = position;
    const { stones, goesAgain } = sow(position, from!);
    const sides = [0, 1] as const;
    // Once one side has nothing left to sow, the other keeps what is still on theirs.
    if (sides.some((side) => sum(stones, pitsOf(side)) === 0)) {
      for (const side of sides) {
        stones[storeOf(side)]! += sum(stones, pitsOf(side));
        for (const pit of pitsOf(side)) stones[pit] = 0;
      }
    }
    return { cells: write(stones), turn: goesAgain ? turn : other(turn) };
  },

  over({ cells }) {
    const stones = read(cells);
    if (sum(stones, [...pitsOf(0), ...pitsOf(1)]) > 0) return null;
    const [mine, theirs] = [stones[storeOf(0)]!, stones[storeOf(1)]!];
    if (mine === theirs) return { winner: null, why: `${mine} stones each` };
    const [most, least] = [Math.max(mine, theirs), Math.min(mine, theirs)];
    return { winner: mine > theirs ? 0 : 1, why: `${most} stones to ${least}` };
  },

  tell(position, { from }) {
    const { count, goesAgain, taken } = sow(position, from!);
    const what = `sows ${count} from pit ${from! - firstOf(position.turn) + 1}`;
    if (goesAgain) return `${what}, and goes again.`;
    return taken ? `${what}, and takes ${taken}.` : `${what}.`;
  },

  worth({ cells }) {
    const stones = read(cells);
    const onBoard = sum(stones, pitsOf(0)) - sum(stones, pitsOf(1));
    return stones[storeOf(0)]! - stones[storeOf(1)]! + onBoard * 0.1;
  },

  depth: 6,
};
