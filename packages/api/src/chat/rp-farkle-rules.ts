/** What scores in Farkle. The server decides with it, and the screen only marks dice. */

/** Points for dice set aside together, or 0 if any of them doesn't score. */
export function score(dice: readonly number[]): number {
  const count = [0, 0, 0, 0, 0, 0, 0];
  for (const die of dice) count[die]! += 1;
  let points = 0;
  let isClean = true;
  for (let face = 1; face <= 6; face += 1) {
    const n = count[face]!;
    if (n >= 3) points += (face === 1 ? 1_000 : face * 100) * 2 ** (n - 3);
    else if (face === 1) points += n * 100;
    else if (face === 5) points += n * 50;
    else if (n > 0) isClean = false;
  }
  if (!isClean) points = 0;
  if (dice.length !== 6) return points;
  const isStraight = count.slice(1).every((n) => n === 1);
  const isPairs = count.every((n) => n % 2 === 0);
  return isStraight || isPairs ? Math.max(points, 1_500) : points;
}

/** The places of the dice that go together with this one, or null if it can't score. */
export function group(dice: readonly number[], place: number): number[] | null {
  const places = dice.map((_, i) => i);
  if (dice[place] === 1 || dice[place] === 5) return [place];
  const same = places.filter((i) => dice[i] === dice[place]);
  if (same.length >= 3) return same;
  return score(dice) ? places : null;
}

/** Every place in the throw that can score. */
export const scoring = (dice: readonly number[]): number[] =>
  dice.map((_, i) => i).filter((i) => group(dice, i));

/** Tap a die: it goes in or out together with whatever it needs to score. */
export function toggle(dice: readonly number[], picked: readonly number[], place: number) {
  const together = group(dice, place);
  if (!together) return [...picked];
  if (!picked.includes(place)) {
    return [...new Set([...picked, ...together])].sort((a, b) => a - b);
  }
  const rest = picked.filter((i) => !together.includes(i));
  if (rest.length === 0 || score(rest.map((i) => dice[i]!))) return rest;
  // A straight or three pairs broke up: only what scores without it stays.
  return rest.filter(
    (i) =>
      dice[i] === 1 || dice[i] === 5 || rest.filter((other) => dice[other] === dice[i]).length >= 3,
  );
}
