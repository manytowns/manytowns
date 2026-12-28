/** How a computer player bids in liar's dice. It knows its own dice and how many others there are. */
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

/** A bid, or null to call the last one a lie. */
export function chooseBid({
  dice,
  others,
  bid,
  isWild,
  hard,
}: {
  dice: readonly number[];
  /** How many dice it can't see. */
  others: number;
  bid: Bid | null;
  isWild: boolean;
  hard: boolean;
}): Bid | null {
  const chance = ({ count, face }: Bid): number => {
    const own = dice.filter((die) => countsFor(die, face, isWild)).length;
    return chanceOf(count - own, others, isWild && face !== 1 ? 1 / 3 : 1 / 6);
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
  if (bid) {
    const isTrue = chance(bid);
    // An easy one only doubts what is hardly possible.
    if (hard ? 1 - isTrue > best.chance + 0.05 : isTrue < 0.2) return null;
  }
  // Now and then it bids something it doesn't have, or an easy one would be easy to read.
  if (luck < (hard ? 12 : 30)) {
    const daring = higher.filter(({ chance: likely }) => likely > 0.25);
    if (daring.length > 0) return daring[randomInt(daring.length)]!.one;
  }
  // Of what is likely enough, the most dice leave the others the least room, and get somewhere.
  const enough = Math.min(best.chance - (hard ? 0.08 : 0), LIKELY);
  return higher
    .filter(({ chance: likely }) => likely >= enough)
    .map(({ one }) => one)
    .reduce((a, b) => (b.count > a.count ? b : a));
}
