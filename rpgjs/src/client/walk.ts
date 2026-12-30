/** How the player's figure gets about by itself, and how fast it goes. */
import { paceOf, RUN, SCRIPT_WALK } from "../world/pace";
import { type Way, waysThere } from "../world/crossings";
import { type Cell, findWay, reaching } from "../world/paths";
import { heightOf, onSquare, zOf } from "../world/roofs";
import { cellOf, middleOf, type Point, TILE, type TiledMap, toMiddle } from "../world/room";

/** Nearer than this counts as there. */
const THERE_PX = 4;
/** Somebody who gets no nearer for this long is held up. */
const HELD_UP_MS = 700;
/** And for this many steps: a slow computer takes few in that time. */
const HELD_UP_STEPS = 8;
/** Who follows somebody stays this far behind, and looks again this often. */
const BEHIND_PX = 44;
const LOOK_AGAIN_MS = 300;

/** Places are a figure's middle, as the game's scripts count them. */
interface Body {
  at(): Point | undefined;
  map(): TiledMap;
  /** What stops people this high now: walls and shut doors. */
  grid(height: number): number[][];
  /** Over the crossing they stand at. Says whether they came out at its other end. */
  cross(id: string): Promise<boolean>;
  /** One frame's walking that way. */
  step(way: Point): void;
  setPace(pace: number): void;
  put(to: Point): void;
  placeOf(id: string): Point | undefined;
}
export interface Walked extends Point {
  cancelled: boolean;
}
interface Walk {
  points: Point[];
  nearest: number;
  since: number;
  /** Steps since then. */
  tried: number;
  /** The way of the step before, to see when they are past a point. */
  way?: Point;
  pace?: number;
  done(cancelled: boolean): void;
}

/** Near it, or past it: a slow computer takes long steps. */
const isThere = (me: Point, to: Point, before?: Point) => {
  const [x, y] = [to.x - me.x, to.y - me.y];
  return Math.hypot(x, y) < THERE_PX || (!!before && x * before.x + y * before.y <= 0);
};

export function walking(body: Body) {
  let walk: Walk | undefined;
  let leader: string | undefined;
  let lookedAt = 0;
  let isRunning = false;
  let isDragging = false;
  let hurt = 1;
  let paceNow = 1;
  let isCrossing = false;
  /** Each way they set out on has a number: a new one ends the one before. */
  let trip = 0;

  function showPace(): void {
    const asked = walk?.pace ?? hurt * (isRunning ? RUN : 1);
    const pace = paceOf(isDragging ? Math.min(asked, 1) : asked);
    if (pace === paceNow) return;
    paceNow = pace;
    body.setPace(pace);
  }
  function end(cancelled: boolean): void {
    const ended = walk;
    walk = undefined;
    showPace();
    ended?.done(cancelled);
  }
  function setOut(points: Point[], pace?: number): Promise<boolean> {
    end(true);
    return new Promise((done) => {
      walk = { points, nearest: Infinity, since: performance.now(), tried: 0, pace, done };
      showPace();
    });
  }
  function wayTo(me: Point, to: Point): Point[] {
    const height = heightOf(me);
    // The edge of a roof keeps people from the middle of the squares along it.
    const spotOf = (cell: Cell) =>
      height ? toMiddle(onSquare(body.map(), cell, height)) : middleOf(cell);
    return findWay(body.grid(height), cellOf(me), cellOf(to)).map(spotOf);
  }
  /** The crossings on the way there, from here. */
  function waysOn(me: Point, to: Point): Way[] {
    const [from, end] = [me, to].map((at) => ({ cell: cellOf(at), height: heightOf(at) }));
    return waysThere(body.map(), from!, end!, reaching(body.grid)) ?? [];
  }
  /** Over the crossings the way there needs, then along `last`. Says whether it was cut short. */
  async function go(
    me: Point,
    to: Point,
    last: (from: Point) => Point[],
    pace?: number,
    ways = waysOn(me, to),
  ): Promise<boolean> {
    const mine = ++trip;
    let from = me;
    for (const { crossing, near } of ways) {
      const start = { ...middleOf(near.cell), z: zOf(near.height) };
      if (await setOut(wayTo(from, start), pace)) return true;
      isCrossing = true;
      const isOver = await body.cross(crossing.id).finally(() => (isCrossing = false));
      const now = body.at();
      if (!isOver || !now || mine !== trip) return true;
      from = now;
    }
    return setOut(last(from), pace);
  }

  function follow(): void {
    const now = performance.now();
    if (!leader || isCrossing || now - lookedAt < LOOK_AGAIN_MS) return;
    lookedAt = now;
    const [me, them] = [body.at(), body.placeOf(leader)];
    if (!them) leader = undefined;
    if (!me || !them) return;
    const isLevel = heightOf(me) === heightOf(them);
    if (isLevel && Math.hypot(them.x - me.x, them.y - me.y) <= BEHIND_PX) end(true);
    else void go(me, them, (from) => wayTo(from, them));
  }

  function tick(): void {
    requestAnimationFrame(tick);
    follow();
    const me = body.at();
    if (!walk || !me) return;
    let to = walk.points[0];
    while (to && isThere(me, to, walk.way)) {
      walk.points.shift();
      Object.assign(walk, { nearest: Infinity, way: undefined });
      to = walk.points[0];
    }
    if (!to) return end(false);
    const way = { x: to.x - me.x, y: to.y - me.y };
    const left = Math.hypot(way.x, way.y);
    const now = performance.now();
    if (left < walk.nearest - 0.5) Object.assign(walk, { nearest: left, since: now, tried: 0 });
    else if (++walk.tried > HELD_UP_STEPS && now - walk.since > HELD_UP_MS) return end(true);
    walk.way = way;
    body.step(way);
  }
  tick();

  return {
    /** Shift is down. */
    run(on: boolean): void {
      isRunning = on;
      showPace();
    },
    /** With somebody in tow nobody runs. */
    drag(on: boolean): void {
      isDragging = on;
      showPace();
    },
    /** A mangled leg: 0.5 is half as fast. */
    slow(pace: unknown): void {
      hurt = Math.min(paceOf(pace), 1);
      showPace();
    },
    /** For the game's scripts: right there, at their own speed if they name one. */
    async to(end: Point, speed?: number): Promise<Walked> {
      leader = undefined;
      const me = body.at();
      if (!me) return { ...end, cancelled: true };
      const pace = typeof speed === "number" && speed > 0 ? speed / SCRIPT_WALK : undefined;
      const last = (from: Point) => [...wayTo(from, end).slice(0, -1), end];
      const cancelled = await go(me, end, last, pace);
      if (cancelled) return { ...(body.at() ?? end), cancelled };
      // Or they would glide on past it.
      body.put(end);
      return { ...end, cancelled };
    },
    /** To the spot they pressed, or as near as they can get. `door`: they pressed a front door. */
    near(spot: Point, door?: boolean): void {
      leader = undefined;
      const me = body.at();
      if (!me) return;
      const before = door ? { ...spot, y: spot.y + TILE } : spot;
      void go(me, before, (from) => {
        const way = wayTo(from, spot);
        const [column, row] = cellOf(spot);
        const [atColumn, atRow] = cellOf(way.at(-1) ?? from);
        // Right up against it, or it wouldn't open.
        if (door && atColumn === column && atRow === row + 1) way.push(middleOf([column, row]));
        return way;
      });
    },
    /** To this end of a crossing, and over it. */
    over(way: Way): void {
      leader = undefined;
      const me = body.at();
      if (!me) return;
      const { cell, height } = way.near;
      const start = { ...middleOf(cell), z: zOf(height) };
      const before = waysOn(me, start);
      // From across, it has brought them here already.
      const isOver = before.at(-1)?.crossing === way.crossing;
      void go(me, start, () => [], undefined, isOver ? before : [...before, way]);
    },
    /** Right beside this square, whichever side is the shortest way. */
    async beside([column, row]: Cell): Promise<void> {
      leader = undefined;
      trip++;
      const me = body.at();
      if (!me) return;
      const sides: Cell[] = [
        [column, row + 1],
        [column, row - 1],
        [column - 1, row],
        [column + 1, row],
      ];
      const [way] = sides
        .map((side) => ({ side, way: wayTo(me, middleOf(side)) }))
        // A way ends as near as it can, which may be on the other side of a wall.
        .filter(({ side, way }) => {
          const [atColumn, atRow] = cellOf(way.at(-1) ?? me);
          return atColumn === side[0] && atRow === side[1];
        })
        .sort((a, b) => a.way.length - b.way.length);
      if (way) await setOut(way.way);
    },
    follow(id: string): void {
      leader = id;
      lookedAt = 0;
    },
    /** They took over, or left the room. */
    stop(): void {
      leader = undefined;
      trip++;
      end(true);
    },
    /** In a new room everybody walks as usual until its scripts say otherwise. */
    arrive(): void {
      hurt = paceNow = 1;
      showPace();
    },
  };
}
