import type { BlockCell } from "../../../packs/building-assembly.ts";
import type { BentArt } from "../../../packs/bent-walls.ts";
import { brokenTile } from "../../../packs/broken-walls.ts";

/** Behind whoever stands before the building, and over whoever stands behind it. What has come down
 * takes the place of all else there, so its pieces have these for themselves. */
const BELOW = ["structures", "structures-detail", "structures-trim"];
const ABOVE = ["above-props", "above-props-detail", "above-props-chimneys", "above-props-dormers"];
/** Over what still stands. */
const TORN = ["above-props-railing", "above-props-posts"];

/** Draws what is damaged of flat blocks. `used` counts the pieces on each tile so far. */
export function stampBroken(
  stamp: (
    layer: string,
    at: { x: number; y: number },
    tile: ReturnType<typeof brokenTile>,
  ) => void,
  { x, y, kind, raised, broken = [], gone, crack }: BlockCell,
  row: number,
  wall: BentArt,
  used: Map<string, number>,
): void {
  const isAbove = kind === "roof" || raised === true;
  const put = (piece: (typeof broken)[number], layer: string | undefined) => {
    if (!layer) throw new Error(`stampBroken: too much lies at (${x},${y})`);
    stamp(`${layer}@${row}`, { x, y }, brokenTile(piece, wall));
  };
  if (crack) put(crack, isAbove ? "above-props-detail" : "structures-detail");
  broken.forEach((piece, i) => {
    if (!gone) return put(piece, TORN[i]);
    const at = `${x},${y}`;
    const nth = used.get(at) ?? 0;
    used.set(at, nth + 1);
    put(piece, (isAbove ? ABOVE : BELOW)[nth]);
  });
}
