/** Where a prop goes, and which one was pressed, for whoever is changing the room. */
import { type Box, type Point, type Prop, TILE, type Wam } from "./room.ts";

/** What nobody bumps into can stand between the squares. */
const FINE_PX = 8;
/** What has a top that small things can stand on. */
const TOPS =
  /:(?:CARD_TABLE|TABLE_(?:ROUND|SMALL)|END_TABLE|HOME_FURNISHING_(?:CABINET|DRESSER|END_TABLE|HOME_ENDTABLE|WRITINGDESK)|WOODEN_(?:COUNTER|MARKET_TABLE)|WOOD_(?:OLD_TABLE|CABINET)|WOOD_MISC_COUNTER|CARPENTER_BENCH|SMITH_BENCH|CRATE_|BREW_CRATE|BARREL_|WATER_BARREL)/u;
/** How far below the middle of its picture a table's top still reaches. */
const TOP_PX = 4;
/** The town's own rugs are listed without a depth. People walk over them, as over a player's own. */
export const isRug = (prefab: string): boolean => /:RUG_/u.test(prefab);
export const isSolid = (prop?: Prop): boolean =>
  !!prop?.collisionGrid?.some((line) => line.some(Boolean));
const HOME = "personalAreaPropertyData";

export const has = ({ x, y, width, height }: Box, at: Point) =>
  at.x >= x && at.y >= y && at.x < x + width && at.y < y + height;
/** Where a prop goes when its middle is held over this spot. Solid ones fill whole squares. */
export function spotFor(
  over: Point,
  size: { width: number; height: number },
  isSolid: boolean,
): Point {
  const step = isSolid ? TILE : FINE_PX;
  const snap = (value: number) => Math.round(value / step) * step + 0;
  return { x: snap(over.x - size.width / 2), y: snap(over.y - size.height / 2) };
}

/** The nearest spot whose squares are all inside this home. One too big for it stays at its start. */
export function inHome(home: Box, box: Box, isSolid: boolean): Point {
  const step = isSolid ? TILE : FINE_PX;
  const along = (at: number, size: number, from: number, room: number) =>
    from + Math.max(0, Math.min(at - from, Math.floor((room - size) / step) * step));
  return {
    x: along(box.x, box.width, home.x, home.width),
    y: along(box.y, box.height, home.y, home.height),
  };
}

/** One press of an arrow. Small things go where the squares wouldn't have them: off a table, too. */
export const nudged = ({ x, y }: Point, way: Point, isSolid: boolean): Point => {
  const step = isSolid ? TILE : FINE_PX;
  return { x: x + way.x * step, y: y + way.y * step };
};

/** The table, crate or barrel a small thing stands on: the front one it is over. */
export function topUnder<T extends Box & { prefab: string }>(
  { x, y, width, height }: Box,
  placed: readonly T[],
): T | undefined {
  // Its foot, or its middle: that is where the pointer holds it, give or take half a step.
  const [middle, loose] = [x + width / 2, FINE_PX / 2];
  const isOver = (one: Box) =>
    middle >= one.x - loose &&
    middle <= one.x + one.width + loose &&
    [height - 1, height / 2].some((down) => has({ ...one, x: middle }, { x: middle, y: y + down }));
  return placed
    .filter((one) => TOPS.test(one.prefab) && isOver(one))
    .sort((a, b) => b.y + b.height - (a.y + a.height))[0];
}

/** Where a small thing goes: up from the legs of the table that is there onto its top. */
export function onTop(box: Box, placed: readonly (Box & { prefab: string })[]): Point {
  const top = topUnder(box, placed);
  // A picture shows the top of a table in its upper half.
  if (!top) return { x: box.x, y: box.y };
  const y = Math.min(box.y, top.y + top.height / 2 + TOP_PX - box.height);
  // Its foot stands in from the edge.
  const [half, edge] = [box.width / 2, Math.min(FINE_PX * 1.5, top.width / 2)];
  const middle = Math.max(top.x + edge, Math.min(top.x + top.width - edge, box.x + half));
  return { x: middle - half, y };
}

/** What stands on this spot, the one in front first. After `last` comes the one behind it. */
export function pressedProp<T extends Box & { id: string; depth: number }>(
  placed: readonly T[],
  at: Point,
  last?: string,
): T | undefined {
  const here = placed.filter((one) => has(one, at)).sort((a, b) => b.depth - a.depth);
  return here[(here.findIndex(({ id }) => id === last) + 1) % (here.length || 1)];
}

/** How far up the wall behind it a tall thing may reach. Our server allows no more either. */
const MOST_UP_PX = 2 * TILE;
/**
 * Whether a prop is inside this home. Its foot is what counts: a shelf stands against the back
 * wall and rises over it. Rugs lie flat, and only a bed's headboard goes up.
 */
export function fitsIn(home: Box, box: Box, prefab: string, prop?: Prop): boolean {
  const solid = prop?.collisionGrid?.filter((line) => line.some(Boolean)).length ?? 0;
  const most = isRug(prefab) ? 0 : /:BED_/u.test(prefab) ? TILE : MOST_UP_PX;
  const up = Math.max(0, Math.min(most, box.height - Math.max(solid * TILE, 1)));
  return (
    box.x >= home.x &&
    box.y >= home.y - up &&
    box.x + box.width <= home.x + home.width &&
    box.y + box.height <= home.y + home.height
  );
}
/** Whose home a prop is in goes by its foot too. */
export const standsIn = (home: Box, { x, y, height }: Box): boolean =>
  has(home, { x, y: y + Math.max(height, 1) - 1 });

export const homesOf = ({ areas }: Pick<Wam, "areas">, uuid: string): Box[] =>
  areas.filter(({ properties }) =>
    properties.some((one) => one.type === HOME && one.ownerId === uuid),
  );
