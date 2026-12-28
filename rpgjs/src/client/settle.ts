/**
 * While somebody walks, their own screen and the server may differ by a few pixels, and nobody puts
 * that right: it would show as a jerk. Once they stand, everybody else sees them where the server has
 * them, so their own screen moves them there, too gently to notice.
 */
import type { Point } from "../world/room";

/** This much of the way that is left, in each picture. */
const SHARE = 0.2;
const NEAR_PX = 1;
const MOST_PICTURES = 60;

interface World {
  /** The number of the last step they took. */
  lastStep(): number;
  /** Where they are, unless something else moves them. */
  at(): Point | undefined;
  put(spot: Point): void;
  /** RPG-JS itself puts right whoever is further off. */
  furthest: number;
  nextPicture(go: () => void): void;
}

export function settle(world: World) {
  let forgotten = -1;
  return {
    /** They were put somewhere else: what the server said of their steps so far is out of date. */
    forget(): void {
      forgotten = world.lastStep();
    },
    /** Where the server has them after that step. */
    stands({ frame, x, y }: Point & { frame: number }): void {
      let left = MOST_PICTURES;
      const move = () => {
        const at = world.at();
        if (!at || world.lastStep() !== frame || forgotten >= frame || left-- === 0) return;
        const [dx, dy] = [x - at.x, y - at.y];
        const far = Math.hypot(dx, dy);
        if (far <= NEAR_PX || far > world.furthest) return;
        // Places are whole pixels, so a smaller move would get nowhere.
        const share = Math.min(1, Math.max(SHARE, 1.5 / far));
        world.put({ x: at.x + dx * share, y: at.y + dy * share });
        world.nextPicture(move);
      };
      move();
    },
  };
}
