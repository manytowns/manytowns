/**
 * How a computer player bids in liar's dice. It knows what a person in its seat would: its own dice,
 * how many the others have, and what they bid.
 */
import { randomInt } from "node:crypto";
import { countsFor, leastOf, type Bid } from "../chat/rp-liars-dice-rules.ts";

/** As sure as it needs to be of a bid. */
const LIKELY = 0.75;

/** How likely it is that at least `need` of so many hidden dice count, each with this chance. */
export function chanceOf(need: number, dice: number, each: number): number {
  if (need <= 0) return 1;
  let all = 0;
  let ways = 1;
  for (let hits = 0; hits <= dice; hits += 1) {
    if (hits > 0) ways = (ways * (dice - hits + 1)) / hits;
    if (hits >= need) all += ways * each ** hits * (1 - each) ** (dice - hits);
  }
  return all;
}

/** Somebody else who still has dice, and the last thing they bid this round. */
export interface Rival {
  dice: number;
  bid: Bid | null;
}

export interface Bidding {
  dice: readonly number[];
  /** In the order of their turns, so the first one answers this bid. */
  rivals: readonly Rival[];
  bid: Bid | null;
  isWild: boolean;
}

const hiddenDice = (rivals: readonly Rival[]): number =>
  rivals.reduce((sum, rival) => sum + rival.dice, 0);
const chanceEach = (face: number, isWild: boolean): number =>
  isWild && face !== 1 ? 1 / 3 : 1 / 6;

/** A bid, or null to call the last one a lie. */
export const chooseBid = ({ hard, ...bidding }: Bidding & { hard: boolean }): Bid | null =>
  hard ? bestBid(bidding) : easyBid(bidding);

/** Counts only its own dice, and takes every bid as if nothing had been said. */
function easyBid({ dice, rivals, bid, isWild }: Bidding): Bid | null {
  const others = hiddenDice(rivals);
  const chance = ({ count, face }: Bid): number => {
    const own = dice.filter((die) => countsFor(die, face, isWild)).length;
    return chanceOf(count - own, others, chanceEach(face, isWild));
  };
  const all = dice.length + others;
  const higher = [1, 2, 3, 4, 5, 6]
    .flatMap((face) => [0, 1, 2, 3].map((more) => ({ face, count: leastOf(face, bid) + more })))
    .filter(({ count }) => count <= all)
    .map((one) => ({ one, chance: chance(one) }))
    .toSorted((a, b) => b.chance - a.chance);
  const best = higher[0];
  if (!best) return null;
  const luck = randomInt(100);
  // It only doubts what is hardly possible.
  if (bid && chance(bid) < 0.2) return null;
  // Now and then it bids something it doesn't have, or it would be easy to read.
  if (luck < 30) {
    const daring = higher.filter(({ chance: likely }) => likely > 0.25);
    if (daring.length > 0) return daring[randomInt(daring.length)]!.one;
  }
  // Of what is likely enough, the most dice leave the others the least room, and get somewhere.
  const enough = Math.min(best.chance, LIKELY);
  return higher
    .filter(({ chance: likely }) => likely >= enough)
    .map(({ one }) => one)
    .reduce((a, b) => (b.count > a.count ? b : a));
}

/**
 * How much more likely a die is to count for a number once its owner bid on it, and for the others.
 * People mostly bid on what they have. More than this, and a bluff would fool it too easily.
 */
const SAID = 3;
const NOT_SAID = 0.9;
/** Below this chance, as the next one sees it, a bid is more often called than not. */
const DOUBTED = 0.3;

/** The chance of each number of hits, from none to all, among so many dice. */
function hitsAmong(dice: number, each: number): number[] {
  return Array.from({ length: dice }, () => each).reduce(
    (chances, chance) =>
      [...chances, 0].map((one, i) => one * (1 - chance) + (chances[i - 1] ?? 0) * chance),
    [1],
  );
}
const together = (a: readonly number[], b: readonly number[]): number[] =>
  Array.from({ length: a.length + b.length - 1 }, (_, sum) =>
    a.reduce((all, one, i) => all + one * (b[sum - i] ?? 0), 0),
  );
const atLeast = (chances: readonly number[], need: number): number =>
  chances.reduce((all, one, hits) => all + (hits >= need ? one : 0), 0);

/**
 * Listens to the bids, and picks what is least likely to cost it a die: calling the last bid, or one
 * of its own, which the next one may believe or call.
 */
function bestBid({ dice, rivals, bid, isWild }: Bidding): Bid | null {
  const others = hiddenDice(rivals);
  const ownOf = (face: number): number => dice.filter((die) => countsFor(die, face, isWild)).length;
  /** What each of the others may have of a number, after what they said. */
  const hiddenOf = (face: number): number[][] =>
    rivals.map((rival) => {
      const each = chanceEach(face, isWild);
      const weight = !rival.bid ? 1 : rival.bid.face === face ? SAID : NOT_SAID;
      return hitsAmong(rival.dice, (each * weight) / (each * weight + 1 - each));
    });
  let best: Bid | null = null;
  // How likely it is not to lose a die.
  let safest = -1;
  if (bid) {
    const all = hiddenOf(bid.face).reduce(together, [1]);
    safest = 1 - atLeast(all, bid.count - ownOf(bid.face));
  }
  // Once a bid is believed, somebody else has to find a better one: anybody may lose that round.
  const believed = 1 - 0.9 / (rivals.length + 1);
  for (const face of [1, 2, 3, 4, 5, 6]) {
    const [next = [1], ...rest] = hiddenOf(face);
    const behind = rest.reduce(together, [1]);
    const own = ownOf(face);
    const each = chanceEach(face, isWild);
    const least = leastOf(face, bid);
    for (let count = least; count <= Math.min(least + 3, dice.length + others); count += 1) {
      const safe = next.reduce((sum, chance, hits) => {
        // The next one counts their own dice, and doesn't know these.
        const seen = chanceOf(count - hits, dice.length + others - (next.length - 1), each);
        const isCalled = 1 / (1 + Math.exp((seen - DOUBTED) * 12));
        const isTrue = atLeast(behind, count - own - hits);
        return sum + chance * (isCalled * isTrue + (1 - isCalled) * believed);
      }, 0);
      // Among bids that are about as good it isn't always the same one, or it would be easy to read.
      const value = safe + randomInt(1000) / 25_000;
      if (value > safest) {
        safest = value;
        best = { count, face };
      }
    }
  }
  return best;
}
