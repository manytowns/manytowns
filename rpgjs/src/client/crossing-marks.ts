/** The ropes people cross on, and what shows where a crossing starts. */
import { Container, Graphics } from "pixi.js";
import {
  type Crossing,
  crossingsOf,
  type End,
  isUpright,
  OVER_ALL,
  sagOf,
  type Way,
  waysOver,
} from "../world/crossings.ts";
import { zOf } from "../world/roofs.ts";
import { type Point, TILE, type TiledMap } from "../world/room.ts";

/** Over their heads, on a post at each end. */
const POST_PX = 54;
const POST = { color: 0x5b4630, light: 0x7d6344, width: 5 };
const LOOKS = {
  zipline: { color: 0x4a4e55, light: 0x9aa1ab, width: 2 },
  rope: { color: 0x7a5c33, light: 0xb08d57, width: 4 },
};
const MARK = { color: 0x8fd0ff, edge: 0x1d1a17, px: 11 };
const PULSE_MS = 1800;
const LOOK_MS = 250;

/** Where the feet are of whoever stands there. */
const footOf = ({ cell: [column, row] }: End): Point => ({
  x: (column + 0.5) * TILE,
  y: (row + 0.8) * TILE,
});
const depthOf = ({ cell: [, row], height }: End): number => row * TILE + zOf(height);

function postAt(end: End): Container {
  const { x, y } = footOf(end);
  const { color, light, width } = POST;
  const post = new Graphics();
  post.rect(x - width / 2, y - POST_PX - 3, width, POST_PX + 3).fill(color);
  post.rect(x - width / 2, y - POST_PX - 3, 2, POST_PX + 3).fill(light);
  post.zIndex = depthOf(end);
  return post;
}
function ropeOf(crossing: Crossing, look: (typeof LOOKS)["rope"]): Container[] {
  const { from, to } = crossing;
  const isHanging = isUpright(crossing);
  const [a, b] = [footOf(from), footOf(to)];
  const up = isHanging ? 6 : POST_PX;
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - up + 2 * sagOf(crossing) };
  const rope = new Graphics();
  for (const [color, width, over] of [
    [look.color, look.width, 0],
    [look.light, look.width / 2, 0.5],
  ] as const) {
    rope.moveTo(a.x, a.y - up - over);
    rope.quadraticCurveTo(middle.x, middle.y - over, b.x, b.y - up - over).stroke({ color, width });
  }
  const low = a.y > b.y ? from : to;
  // Over everything, and behind the face of whoever hangs on it.
  rope.zIndex = isHanging ? depthOf(low) : OVER_ALL;
  return isHanging ? [rope] : [postAt(from), postAt(to), rope];
}
/** What the map's own tiles don't show. The map maker draws the same. */
export const ropesOf = (map: TiledMap): Container[] =>
  crossingsOf(map).flatMap((one) =>
    one.kind === "zipline" || one.kind === "rope" ? ropeOf(one, LOOKS[one.kind]) : [],
  );

function markAt({ near, far }: Way): Container {
  const [at, to] = [near, far].map(({ cell: [column, row] }) => ({
    x: (column + 0.5) * TILE,
    y: (row + 0.5) * TILE,
  })) as [Point, Point];
  const mark = new Graphics();
  const { color, edge, px } = MARK;
  mark.circle(0, 0, px).fill({ color, alpha: 0.35 }).stroke({ color, width: 2 });
  mark.poly([8, 0, -5, -6, -5, 6]).fill(color).stroke({ color: edge, width: 1 });
  mark.position.copyFrom(at);
  mark.rotation = Math.atan2(to.y - at.y, to.x - at.x);
  mark.zIndex = depthOf(near);
  const since = performance.now();
  mark.onRender = () => {
    const part = ((performance.now() - since) / PULSE_MS) * 2 * Math.PI;
    mark.alpha = 0.7 + 0.25 * Math.sin(part);
  };
  return mark;
}

/** Marks where each crossing starts. Those on buildings show for themselves. */
export function crossingMarks(world: {
  here(): { map: TiledMap; ground: Container; stand(one: Container): void } | undefined;
  /** In a fight, or while the game keeps them where they are. */
  isHidden(): boolean;
}) {
  let shown: { map: TiledMap; marks: Container[] } | undefined;
  function clear(): void {
    for (const mark of shown?.marks ?? []) if (!mark.destroyed) mark.destroy();
    shown = undefined;
  }
  const waysFrom = (map: TiledMap) => waysOver(map).filter((way) => !way.crossing.isOfBuilding);
  function look(): void {
    const now = world.isHidden() ? undefined : world.here();
    const isUp = shown?.marks.every((mark) => mark.parent && !mark.destroyed);
    if (now?.map === shown?.map && (isUp || !shown)) return;
    clear();
    if (!now) return;
    const marks = waysFrom(now.map).map((way) => {
      const mark = markAt(way);
      if (way.near.height) now.stand(mark);
      else now.ground.addChild(mark);
      return mark;
    });
    shown = { map: now.map, marks };
  }
  setInterval(look, LOOK_MS);
  return {
    /** The crossing whose mark is on this spot of the map. */
    at(spot: Point): Way | undefined {
      const [column, row] = [Math.floor(spot.x / TILE), Math.floor(spot.y / TILE)];
      return (
        shown &&
        waysFrom(shown.map).find(({ near: { cell } }) => cell[0] === column && cell[1] === row)
      );
    },
  };
}
