/** Up ladders and over ropes, ziplines and rubble. Our server does the moving (src/server/game.ts). */
import { type Crossed, howOver, onWay, type Way, wayAt, wordsFor } from "../world/crossings.ts";
import type { Point, TiledMap } from "../world/room.ts";
import type { GameScreen } from "./ui";

const KEY = "crossing";
const LOOK_MS = 100;
/** Asked again only when nothing came of it for this long. */
const ANSWERS_MS = 1500;

/** They set out over it, or are told why they can't. */
export type CrossNote = Crossed | { why: string };

export function crossings(world: {
  map(): TiledMap;
  /** Where their feet are; none between two rooms. */
  feet(): Point | undefined;
  /** Lying, held or seated, nobody goes anywhere. */
  isHeld(): boolean;
  /** While they cross, nothing else moves them. */
  held(on: boolean): void;
  /** Puts them there without telling the server, which has them there too. */
  put(at: Point): void;
  send(id: string): void;
  screen: Pick<GameScreen, "offer" | "withdraw" | "openBanner">;
}) {
  let offered = "";
  let asked: { until: number; done(isThere: boolean): void } | undefined;
  let crossing = 0;
  /** Nothing came of it: until then they walk on, or they would stand there for good. */
  let walksUntil = 0;

  const here = (id?: string): Way | undefined => {
    const at = world.feet();
    return at && wayAt(world.map(), at, 0, id);
  };
  function answer(isThere: boolean): void {
    const before = asked;
    asked = undefined;
    before?.done(isThere);
  }
  /** Whether they came out at the other end. */
  function cross(id?: string): Promise<boolean> {
    const way = asked || crossing || world.isHeld() ? undefined : here(id);
    if (!way) return Promise.resolve(false);
    return new Promise((done) => {
      asked = { until: Date.now() + ANSWERS_MS, done };
      world.send(way.crossing.id);
    });
  }
  function stop(): void {
    if (crossing) {
      cancelAnimationFrame(crossing);
      crossing = 0;
      world.held(false);
    }
    answer(false);
  }

  setInterval(() => {
    if (asked && !crossing && Date.now() > asked.until) {
      walksUntil = Date.now() + ANSWERS_MS;
      answer(false);
    }
    const now = crossing || world.isHeld() ? undefined : here();
    const words = now ? wordsFor(now) : "";
    if (words === offered) return;
    offered = words;
    if (!words) return world.screen.withdraw(KEY);
    const text = `Press SPACE or touch here to ${words}`;
    world.screen.offer(KEY, text, () => void cross(), "last");
  }, LOOK_MS);

  return {
    cross,
    /** They walk against the ladder they stand at. True when that takes them up or down it. */
    walks({ x, y }: Point): boolean {
      if (Math.abs(y) < 2 * Math.abs(x) || Date.now() < walksUntil) return false;
      const now = here();
      if (!now || howOver(now) !== "climbs") return false;
      if (now.far.cell[1] < now.near.cell[1] !== y < 0) return false;
      void cross(now.crossing.id);
      return true;
    },
    told(note: CrossNote): void {
      if ("why" in note) {
        world.screen.openBanner({ text: note.why, timeToClose: 5000 });
        walksUntil = Date.now() + 5000;
        return answer(false);
      }
      const since = performance.now();
      world.held(true);
      const step = () => {
        const part = Math.min(1, (performance.now() - since) / note.ms);
        world.put(onWay(note, part));
        crossing = requestAnimationFrame(step);
        if (part < 1) return;
        cancelAnimationFrame(crossing);
        crossing = 0;
        world.held(false);
        answer(true);
      };
      cancelAnimationFrame(crossing);
      crossing = requestAnimationFrame(step);
    },
    /** Something else moved them, or they left the room. */
    stop,
  };
}
