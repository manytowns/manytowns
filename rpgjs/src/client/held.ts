/** A game keeps them where they stand for a while, and they can always get loose (src/server/holds.ts). */
import type { HoldNote } from "../server/holds";
import type { Point } from "../world/room";
import type { GameScreen } from "./ui";

const KEY = "held";
/** Nearer than this they are where the server has them. */
const THERE_PX = 1;

export function heldHere(world: {
  feet(): Point | undefined;
  /** Puts them there without telling the server, which said so. */
  put(at: Point): void;
  /** Their own keys and scripts don't walk them. */
  held(on: boolean): void;
  screen: Pick<GameScreen, "offer" | "withdraw">;
  send(message: string): void;
}) {
  function leave(): void {
    world.held(false);
    world.screen.withdraw(KEY);
  }
  return {
    told({ at, says }: HoldNote): void {
      if (says === undefined) return leave();
      world.held(true);
      const now = world.feet();
      if (!now || Math.hypot(now.x - at.x, now.y - at.y) > THERE_PX) world.put(at);
      const words = `${says} Press SPACE or touch here to break free`.trim();
      world.screen.offer(KEY, words, () => world.send("break free"), "first", {
        label: "Break free",
      });
    },
    /** Nobody is held any more once they are out of the room. */
    leave,
  };
}
