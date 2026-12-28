/** How a computer player plays dominoes. It knows its own tiles and who had nothing for what. */
import { randomInt } from "node:crypto";
import { isDouble, openAt, pipsOf, type End } from "../chat/rp-dominoes-rules.ts";

export function chooseTile({
  fits,
  hand,
  line,
  nextLacks,
  hard,
}: {
  fits: ReadonlyArray<{ tile: string; ends: End[] }>;
  hand: readonly string[];
  line: readonly string[];
  /** Numbers the next player had nothing for. */
  nextLacks: readonly string[];
  hard: boolean;
}): { tile: string; end: End } {
  const all = fits.flatMap(({ tile, ends }) => ends.map((end) => ({ tile, end })));
  // An easy one often just takes the first that fits.
  if (!hard && randomInt(100) < 50) return all[randomInt(all.length)]!;
  const value = ({ tile, end }: { tile: string; end: End }): number => {
    // Heavy tiles count against it, and doubles fit in the fewest places.
    let good = pipsOf(tile) * 0.4 + (isDouble(tile) ? 3 : 0);
    if (!hard || line.length === 0) return good;
    const at = openAt(line, end);
    const open = tile[0] === at ? tile[1]! : tile[0]!;
    const far = openAt(line, end === "left" ? "right" : "left");
    const rest = hand.filter((one) => one !== tile);
    // Something for its own next turn, and nothing for whoever comes after it.
    good += Math.min(3, rest.filter((one) => one.includes(open) || one.includes(far)).length) * 1.6;
    for (const number of new Set([open, far])) if (nextLacks.includes(number)) good += 2.5;
    return good;
  };
  return all.reduce((a, b) => (value(b) > value(a) ? b : a));
}
