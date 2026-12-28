/** How a computer player moves in backgammon: it tries the whole turn and compares the boards. */
import { randomInt } from "node:crypto";
import { after, legalSteps, type Sides, type Step } from "./backgammon.ts";

/** Out of 36 throws, how many hit a single piece from this far away. */
const SHOTS = [0, 11, 12, 14, 15, 15, 17, 6, 6, 5, 3, 2, 3];
/** What it is worth to hold a point with two or more, counted from its own home. */
const HELD: Record<number, number> = {
  ...{ 1: 1, 2: 2, 3: 4, 4: 6, 5: 7, 6: 5, 7: 5, 8: 2, 9: 1 },
  // A safe place in the other one's home.
  ...{ 18: 3, 20: 5, 21: 4, 22: 2 },
};
const EASY_MISS = 14;

/** How well a side stands once its turn is over. */
export function rate({ mine, theirs }: Sides): number {
  const pips = mine.reduce((sum, count, point) => sum + count * point, 0);
  const theirPips = theirs.reduce((sum, count, point) => sum + count * (25 - point), 0);
  let good = theirPips - pips + mine[0]! * 4;
  const farthest = mine.findLastIndex((count) => count > 0);
  const theirBack = theirs.findIndex((count) => count > 0);
  // Once they have passed each other it is only a race.
  if (theirBack > farthest) return good - mine[1]! - mine[2]! * 0.5;
  const held = [1, 2, 3, 4, 5, 6].filter((point) => mine[point]! > 1).length;
  let row = 0;
  for (let point = 1; point < 25; point += 1) {
    const count = mine[point]!;
    row = count > 1 ? row + 1 : 0;
    if (count > 1) good += HELD[point] ?? 0;
    if (row > 3) good += 4;
    if (count > 3) good -= (count - 3) * 1.5;
    if (count !== 1) continue;
    let safe = 1;
    for (let from = 0; from < point; from += 1) {
      if (theirs[from]! > 0) safe *= 1 - (SHOTS[point - from] ?? 0.5) / 36;
    }
    // A hit costs the way it has come, and more when it is hard to get back in.
    good -= (1 - safe) * (25 - point + 6);
  }
  return good + theirs[0]! * (6 + held * held);
}

/** The steps of the best turn it finds. */
export function chooseSteps(sides: Sides, dice: readonly number[], hard: boolean): Step[] {
  let best: { steps: Step[]; value: number } = { steps: [], value: -Infinity };
  const seen = new Set<string>();
  const look = (now: Sides, left: readonly number[], steps: Step[]): void => {
    const key = `${now.mine.join()} ${now.theirs.join()} ${left.join()}`;
    if (seen.has(key)) return;
    seen.add(key);
    const legal = legalSteps(now, left);
    if (legal.length === 0) {
      const value = rate(now) + (hard ? 0 : randomInt(EASY_MISS));
      if (value > best.value) best = { steps, value };
      return;
    }
    for (const step of legal) {
      const at = left.indexOf(step.die);
      look(
        after(now, step),
        left.filter((_, i) => i !== at),
        [...steps, step],
      );
    }
  };
  look(sides, dice, []);
  return best.steps;
}
