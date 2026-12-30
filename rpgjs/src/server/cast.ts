/** The NPCs standing in the rooms. Another program of ours moves them (npc-line.ts). */
import { Animation, Direction } from "@rpgjs/common";
import { FEET, fromMiddle, type Point } from "../world/room.ts";

export type Facing = "UP" | "RIGHT" | "DOWN" | "LEFT";
const TURNED = {
  UP: Direction.Up,
  RIGHT: Direction.Right,
  DOWN: Direction.Down,
  LEFT: Direction.Left,
};
/** The program tells where they are five times a second. They walk there in this time. */
const STEP_MS = 220;
/** They walk on this much longer when the next word is late, or their legs would stop at every step. */
const LATE_MS = 100;

export interface Npc {
  id: string;
  uuid: string;
  name: string;
  /** Their figure, as an address on this site. */
  picture: string;
  /** Where the middle of the figure is. */
  at: Point;
  facing: Facing;
}

interface Standing extends Npc {
  from: Point;
  since: number;
}

export function castOf(map: any) {
  const standing = new Map<string, Standing>();

  /** Where they are drawn now, on the way to where they are. */
  function step({ from, since, at }: Standing): Point {
    const way = Math.min(1, (Date.now() - since) / STEP_MS);
    return { x: from.x + (at.x - from.x) * way, y: from.y + (at.y - from.y) * way };
  }
  const isWalking = ({ from, since, at }: Standing): boolean =>
    (from.x !== at.x || from.y !== at.y) && Date.now() - since < STEP_MS + LATE_MS;
  const draw = ({ id, name, picture, facing, at }: Standing) =>
    map.createDynamicEvent({
      id,
      ...fromMiddle(at),
      event: {
        name,
        onInit(this: any) {
          this.setGraphic(`person:${picture}`);
          this.setHitbox(FEET.w, FEET.h);
          this.through = true;
          if (at.z) this.z.set(at.z);
          this.changeDirection(TURNED[facing]);
        },
      },
    });

  return {
    list: (): Npc[] => [...standing.values()],
    async add(npc: Npc): Promise<void> {
      const one = { ...npc, from: npc.at, since: 0 };
      standing.set(npc.id, one);
      await draw(one);
    },
    move(id: string, at: Point, facing: Facing): void {
      const one = standing.get(id);
      if (!one) return;
      Object.assign(one, { from: step(one), since: Date.now(), at: { ...at, z: one.at.z } });
      if (one.facing !== facing) map.getEvent(id)?.changeDirection(TURNED[facing]);
      one.facing = facing;
    },
    remove(id: string): void {
      if (standing.delete(id)) map.removeEvent(id);
    },
    /** A changed map starts with nobody on it. */
    async drawAgain(): Promise<void> {
      for (const one of standing.values()) if (!map.getEvent(one.id)) await draw(one);
    },
    tick(): void {
      for (const one of standing.values()) {
        const { x, y } = fromMiddle(step(one));
        const now = map.getBodyPosition(one.id, "top-left");
        if (now && Math.hypot(now.x - x, now.y - y) > 0.1)
          map.setBodyPosition(one.id, x, y, "top-left");
        // RPG-JS moves the legs of those it walks itself. We put them where they are, so it wouldn't.
        const figure = map.getEvent(one.id);
        const does = isWalking(one) ? Animation.Walk : Animation.Stand;
        if (figure && figure.animationName() !== does) figure.setGraphicAnimation(does);
      }
    },
  };
}
export type Cast = ReturnType<typeof castOf>;
