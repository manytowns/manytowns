/** Up and down the ladders on a building. Our server does the moving (src/server/game.ts). */
import { type Climb, climbAt, onWay } from "../world/roofs.ts";
import type { Point, TiledMap } from "../world/room.ts";
import type { GameScreen } from "./ui";

const KEY = "ladder";
const LOOK_MS = 100;
/** Asked again only when nothing came of it for this long. */
const ANSWERS_MS = 1500;

/** They start up it, or are told why they can't. */
export type ClimbNote = { from: Point; to: Point; ms: number } | { why: string };

export function ladders(world: {
  map(): TiledMap;
  /** Where their feet are; none between two rooms. */
  feet(): Point | undefined;
  /** Lying, held or seated, nobody climbs. */
  isHeld(): boolean;
  /** While they climb, nothing else moves them. */
  held(on: boolean): void;
  /** Puts them there without telling the server, which has them there too. */
  put(at: Point): void;
  send(): void;
  screen: Pick<GameScreen, "offer" | "withdraw" | "openBanner">;
}) {
  let offered = "";
  let asked: { until: number; done(isThere: boolean): void } | undefined;
  let climbing = 0;
  /** Nothing came of it: until then they walk on, or they would stand there for good. */
  let walksUntil = 0;

  const here = (): Climb | undefined => {
    const at = world.feet();
    return at && climbAt(world.map(), at);
  };
  function answer(isThere: boolean): void {
    const before = asked;
    asked = undefined;
    before?.done(isThere);
  }
  /** Whether they came out at the other end. */
  function climb(): Promise<boolean> {
    if (asked || climbing || world.isHeld() || !here()) return Promise.resolve(false);
    return new Promise((done) => {
      asked = { until: Date.now() + ANSWERS_MS, done };
      world.send();
    });
  }
  function stop(): void {
    if (climbing) {
      cancelAnimationFrame(climbing);
      climbing = 0;
      world.held(false);
    }
    answer(false);
  }

  setInterval(() => {
    if (asked && !climbing && Date.now() > asked.until) {
      walksUntil = Date.now() + ANSWERS_MS;
      answer(false);
    }
    const now = climbing || world.isHeld() ? undefined : here();
    const way = now ? (now.isUp ? "up" : "down") : "";
    if (way === offered) return;
    offered = way;
    if (!way) return world.screen.withdraw(KEY);
    const words = `Press SPACE or touch here to climb ${way}`;
    world.screen.offer(KEY, words, () => void climb(), "last");
  }, LOOK_MS);

  return {
    climb,
    /** They walk against the ladder they stand at. True when that takes them up or down it. */
    walks({ x, y }: Point): boolean {
      if (Math.abs(y) < 2 * Math.abs(x) || Date.now() < walksUntil) return false;
      const now = here();
      if (!now || now.isUp !== y < 0) return false;
      void climb();
      return true;
    },
    told(note: ClimbNote): void {
      if ("why" in note) {
        world.screen.openBanner({ text: note.why, timeToClose: 5000 });
        walksUntil = Date.now() + 5000;
        return answer(false);
      }
      const { from, to, ms } = note;
      const since = performance.now();
      world.held(true);
      const step = () => {
        const part = Math.min(1, (performance.now() - since) / ms);
        world.put(onWay(from, to, part));
        climbing = requestAnimationFrame(step);
        if (part < 1) return;
        cancelAnimationFrame(climbing);
        climbing = 0;
        world.held(false);
        answer(true);
      };
      cancelAnimationFrame(climbing);
      climbing = requestAnimationFrame(step);
    },
    isClimbing: () => climbing > 0,
    /** Something else moved them, or they left the room. */
    stop,
  };
}
