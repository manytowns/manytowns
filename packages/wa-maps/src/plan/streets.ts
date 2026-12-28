/** The ground of a modern street: what runs on under what, and what is painted on it. */
import { MARKING_TILES, markingLineTile } from "../../packs/city-streets.ts";
import { rectTiles, type MarkingPlan } from "./map-plan.ts";
import { ASPHALTS, SIDEWALK } from "./overlays.ts";

/**
 * Where each asphalt is laid, as a 1 or a 0 at every corner. The road runs on under the edge of a
 * sidewalk beside it, so that the curb meets it and not the bare ground, and the light asphalt
 * under the edge of the dark.
 */
export function asphaltCorners(
  tracks: readonly (readonly string[])[],
  paving: readonly (readonly string[])[] | undefined,
): Readonly<Record<string, number[][]>> {
  const [dark, light] = ASPHALTS as [string, string];
  const near = (x: number, y: number) =>
    [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => tracks[y + dy]?.[x + dx] ?? ""));
  const under = (name: string) => (row: readonly string[], y: number) =>
    row.map((own, x) => {
      if (own === name) return 1;
      if (own ? own !== dark || name !== light : paving?.[y]?.[x] !== SIDEWALK) return 0;
      const around = near(x, y);
      // A path has no tile to meet the road on.
      const meetsPath = around.some((one) => one && !ASPHALTS.includes(one));
      return around.includes(name) && !meetsPath ? 1 : 0;
    });
  return { [dark]: tracks.map(under(dark)), [light]: tracks.map(under(light)) };
}

const isAcross = ({ w, h }: MarkingPlan): boolean => w >= h;

/** The tile of the street sheet at each spot that is painted. */
export function markingTiles(
  markings: readonly MarkingPlan[],
): { x: number; y: number; tile: number }[] {
  const at = new Map<string, { x: number; y: number; tile: number }>();
  const lines = new Map<string, number>();
  for (const marking of markings) {
    const { kind } = marking;
    const across = isAcross(marking);
    const spots = rectTiles(marking);
    spots.forEach(({ x, y }, i) => {
      const put = (tile: number) => at.set(`${x},${y}`, { x, y, tile });
      if (kind === "crosswalk-north-south") put(MARKING_TILES.crossingNorthSouth);
      else if (kind === "crosswalk-east-west") put(MARKING_TILES.crossingEastWest);
      else if (kind === "dashes-white") {
        put(across ? MARKING_TILES.whiteDashEastWest : MARKING_TILES.whiteDashNorthSouth);
      } else if (kind === "dashes-yellow") {
        put(across ? MARKING_TILES.yellowDashEastWest : MARKING_TILES.yellowDashNorthSouth);
      } else if (kind === "line-white" || kind === "line-yellow") {
        // An end runs to its tile's edge, or to the middle where it meets another line.
        const meets = markings.some(
          (other) =>
            other.kind === kind &&
            isAcross(other) !== across &&
            x >= other.x &&
            x < other.x + other.w &&
            y >= other.y &&
            y < other.y + other.h,
        );
        const back = i > 0 || !meets;
        const on = i < spots.length - 1 || !meets;
        const sides = across ? (back ? 8 : 0) + (on ? 2 : 0) : (back ? 1 : 0) + (on ? 4 : 0);
        const all = (lines.get(`${kind},${x},${y}`) ?? 0) | sides;
        lines.set(`${kind},${x},${y}`, all);
        if (all) put(markingLineTile(kind === "line-white" ? "white" : "yellow", all));
      } else throw new Error(`unknown marking ${JSON.stringify(kind)}`);
    });
  }
  return [...at.values()];
}
