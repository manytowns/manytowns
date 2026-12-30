/** Who lies here, and dragging one of them. The server does the moving (src/server/fallen.ts). */
import type { Down, DragNote } from "../server/fallen";
import type { Point } from "../world/room";
import type { GameScreen } from "./ui";

const KEY = "drag";
const TOLD_MS = 6_000;
/** The server says ten or twenty times a second where they are. They glide there in about this. */
const GLIDE_MS = 70;

interface World {
  me(): string;
  nameOf(id: string): string;
  screen: Pick<GameScreen, "offer" | "withdraw" | "openBanner">;
  send(message: string, data?: unknown): void;
  /** Whoever drags somebody walks, and doesn't run. */
  drags(on: boolean): void;
  /** Whoever is dragged doesn't move by themselves. */
  held(on: boolean): void;
  put(at: Point): void;
  /** Along through a door. False when it isn't open to them. */
  come(url: string): Promise<boolean>;
}

export function fallenHere(world: World) {
  let down: Record<string, Down> = {};
  let now: DragNote | undefined;
  let place: Point | undefined;
  let goal: Point | undefined;
  let glidedAt = 0;

  function glide(time: number): void {
    if (!goal) return;
    const part = Math.min(1, (time - glidedAt) / GLIDE_MS);
    glidedAt = time;
    const from = place ?? goal;
    const { z } = goal;
    place = { x: from.x + (goal.x - from.x) * part, y: from.y + (goal.y - from.y) * part, z };
    world.put(place);
    requestAnimationFrame(glide);
  }

  function show(next?: DragNote): void {
    now = next;
    const [isFront, isBack] = [next?.by === world.me(), next?.whom === world.me()];
    world.drags(isFront);
    world.held(isBack);
    if (!isBack && goal) {
      world.put(goal);
      place = goal = undefined;
    }
    if (!next) return world.screen.withdraw(KEY);
    const words = isFront
      ? `let go of ${world.nameOf(next.whom)}`
      : `make ${world.nameOf(next.by)} let go of you`;
    // Who drags may want the door they stand at. Who is dragged can't use one.
    const turn = isFront ? "last" : "first";
    world.screen.offer(KEY, `Press SPACE or touch to ${words}`, () => world.send("let go"), turn, {
      label: isFront ? "Let go" : "Break free",
    });
  }

  return {
    isDown: (id: string): boolean => id in down,
    /** What the menu of this person offers, if anything. */
    offerFor(id: string): { label: string; act: () => void } | undefined {
      if (now?.whom === id) return { label: "Let go of them", act: () => world.send("let go") };
      if (!(id in down) || world.me() in down) return undefined;
      return { label: "Drag them", act: () => world.send("drag", id) };
    },
    lie(next: Record<string, Down>): void {
      down = next;
    },
    /** Where the server has them, while they are dragged. */
    pulled(at: Point): void {
      const isUnderWay = goal !== undefined;
      goal = at;
      if (isUnderWay || now?.whom !== world.me()) return;
      glidedAt = performance.now();
      requestAnimationFrame(glide);
    },
    async told(note: DragNote): Promise<void> {
      if (note.goTo) {
        if (!(await world.come(note.goTo))) world.send("let go", true);
        return;
      }
      // A no to dragging somebody else doesn't end this one.
      if (!note.isOver) show(note);
      else if (note.by === now?.by && note.whom === now.whom) show();
      if (note.why && note.by === world.me())
        world.screen.openBanner({ text: note.why, timeToClose: TOLD_MS });
    },
    /** The next room tells them anew. */
    leave(): void {
      down = {};
      place = goal = undefined;
      show();
    },
  };
}
