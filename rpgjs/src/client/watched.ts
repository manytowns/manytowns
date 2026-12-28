import { Container, Graphics } from "pixi.js";
import { type LurkNews, SURE_WITHIN } from "../../../packages/api/src/chat/rp-lurk-view";
import { type Point, TILE } from "../world/room";

const CALM = 0xe8b04a;
/** Awareness: Stealth doesn't help here. */
const KEEN = 0xd8452e;
const GOAL = 0x7fc97f;
/** The room says it again every second. After this long without a word it is over. */
const OLD_MS = 3500;
/** The arrow to the goal: this far from the player, until the goal is this near. */
const ARROW_PX = 46;
export const NEAR_PX = 4 * TILE;
/** The sides of a square: the neighbor over it, and its line. */
const SIDES = [
  [0, -1, 0, 0, 1, 0],
  [1, 0, 1, 0, 1, 1],
  [0, 1, 0, 1, 1, 1],
  [-1, 0, 0, 0, 0, 1],
] as const;

/** Beside the player, turned to `to`. `isShown`: once they are close they see it for themselves. */
export function wayArrow(
  me: () => Point | undefined,
  to: () => Point | undefined,
  isShown: (px: number) => boolean = (px) => px > NEAR_PX,
): Graphics {
  const arrow = new Graphics();
  arrow.poly([14, 0, -8, -10, -3, 0, -8, 10]).fill(GOAL).stroke({ color: 0x1d1a17, width: 2 });
  arrow.onRender = () => {
    const [at, goal] = [me(), to()];
    arrow.alpha = 0;
    if (!at || !goal) return;
    const [right, down] = [goal.x - at.x, goal.y - at.y];
    const way = Math.atan2(down, right);
    arrow.alpha = isShown(Math.hypot(right, down)) ? 1 : 0;
    arrow.position.set(at.x + Math.cos(way) * ARROW_PX, at.y + Math.sin(way) * ARROW_PX);
    arrow.rotation = way;
  };
  return arrow;
}
/** The square they want to get to. */
export const goalSquare = (on: Graphics, [x, y]: readonly [number, number]): Graphics =>
  on
    .rect(x * TILE + 3, y * TILE + 3, TILE - 6, TILE - 6)
    .fill({ color: GOAL, alpha: 0.35 })
    .stroke({ color: GOAL, width: 3, alpha: 0.95 });

const LOOKS = {
  calm: { color: CALM, alpha: 0.2 },
  searching: { color: CALM, alpha: 0.42 },
  keen: { color: KEEN, alpha: 0.26 },
  "keen, searching": { color: KEEN, alpha: 0.45 },
} as const;
type Kind = keyof typeof LOOKS;
const KINDS = Object.keys(LOOKS) as Kind[];
const kindOf = ({ isAlert, isKeen }: LurkNews["eyes"][number]): Kind =>
  isKeen ? (isAlert ? "keen, searching" : "keen") : isAlert ? "searching" : "calm";

interface Over {
  stand(one: Container): void;
  zIndex: number;
}

/** The ground each creature sees, and where the players want to get (packages/api scenes/prowl.ts). */
export function watchedGround(
  me: () => Point | undefined,
  /** Whether the player can see who stands on this square. */
  canSee: (cell: readonly [x: number, y: number]) => boolean = () => true,
  oldMs = OLD_MS,
) {
  let shown: Container | undefined;
  let told = "";
  /** The last word, for when the player's own light moves on. */
  let last: { ground: Container; news: LurkNews; over?: Over } | undefined;
  let fades: ReturnType<typeof setTimeout> | undefined;

  function clear(): void {
    clearTimeout(fades);
    if (shown && !shown.destroyed) shown.destroy({ children: true });
    shown = undefined;
    told = "";
    last = undefined;
  }

  function paint(
    on: Graphics,
    cells: ReadonlyMap<string, Kind>,
    kind: Kind,
    strength: number,
  ): void {
    const { color, alpha } = LOOKS[kind];
    const mine = [...cells].filter(([, one]) => one === kind).map(([cell]) => cell);
    if (mine.length === 0) return;
    const places = mine.map((cell) => cell.split(",").map(Number) as [number, number]);
    for (const [x, y] of places) on.rect(x * TILE, y * TILE, TILE, TILE);
    on.fill({ color, alpha: alpha * strength });
    for (const [x, y] of places) {
      for (const [right, down, x1, y1, x2, y2] of SIDES) {
        if (cells.get(`${x + right},${y + down}`) === kind) continue;
        on.moveTo((x + x1) * TILE, (y + y1) * TILE).lineTo((x + x2) * TILE, (y + y2) * TILE);
      }
    }
    on.stroke({ color, width: 2, alpha: 0.75 });
  }

  /** Where they notice more easily. */
  function deepen(on: Graphics, eye: LurkNews["eyes"][number], strength: number): void {
    const { color, alpha } = LOOKS[kindOf(eye)];
    const [atX, atY] = eye.at;
    for (const [x, y] of eye.cells) {
      if (Math.max(Math.abs(x - atX), Math.abs(y - atY)) > SURE_WITHIN) continue;
      on.rect(x * TILE, y * TILE, TILE, TILE);
    }
    on.fill({ color, alpha: alpha * strength });
  }

  /** `over`: puts it above the dark instead of on the ground. */
  function show(ground: Container, news: LurkNews, over?: Over): void {
    if (news.eyes.length === 0 && !news.goal) return clear();
    clearTimeout(fades);
    fades = setTimeout(clear, oldMs);
    last = { ground, news, over };
    draw();
  }

  function draw(): void {
    if (!last) return;
    const { ground, over } = last;
    const { goal } = last.news;
    const eyes = last.news.eyes.filter(({ at, isAlert }) => canSee(at) || isAlert);
    const now = JSON.stringify([eyes, goal, !!over]);
    if (now === told && shown?.parent && !shown.destroyed) return;
    if (shown && !shown.destroyed) shown.destroy({ children: true });
    told = now;
    shown = new Container();
    const marks = new Graphics();
    shown.addChild(marks);
    const cells = new Map<string, Kind>();
    // Where two of them look, the worse one shows.
    for (const kind of KINDS) {
      for (const eye of eyes.filter((one) => kindOf(one) === kind)) {
        for (const cell of eye.cells) cells.set(cell.join(), kind);
      }
    }
    // Over the dark it lies over people too.
    const strength = over ? 0.5 : 1;
    for (const kind of KINDS) paint(marks, cells, kind, strength);
    for (const eye of eyes) deepen(marks, eye, strength);
    if (goal) {
      const [x, y] = goal;
      goalSquare(marks, goal);
      const middle = { x: (x + 0.5) * TILE, y: (y + 0.5) * TILE };
      shown.addChild(wayArrow(me, () => middle));
    }
    if (over) {
      shown.zIndex = over.zIndex;
      over.stand(shown);
    } else ground.addChild(shown);
  }

  /** `look`: every frame, since creatures come out of the dark and go back into it. */
  return {
    clear,
    show,
    look: draw,
    isGoalShown: () => !!last?.news.goal && !!shown && !shown.destroyed,
  };
}
