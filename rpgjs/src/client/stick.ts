/**
 * The stick on a phone. RPG-JS draws it, but by itself it knows only four ways. Here people walk the
 * way it is pushed, whichever that is.
 */
import type { Point } from "../world/room";

/** Pushed less far than this, in parts of all the way, it rests. */
const RESTS = 0.1;
/** A thumb this near to straight on, in degrees, means straight on: along a wall, or through a door. */
const STRAIGHT = 10;

export interface Push {
  /** In degrees, from the right and against the clock. */
  angle: number;
  power: number;
}

export function wayOf({ angle, power }: Push): Point | undefined {
  if (power < RESTS) return undefined;
  const straight = Math.round(angle / 90) * 90;
  const turn = ((Math.abs(angle - straight) < STRAIGHT ? straight : angle) * Math.PI) / 180;
  return { x: Math.cos(turn), y: -Math.sin(turn) };
}

export function touchStick() {
  let way: Point | undefined;
  let isWalking = false;
  let step: (way: Point) => void = () => {};

  function tick(): void {
    isWalking = !!way;
    if (!way) return;
    step(way);
    requestAnimationFrame(tick);
  }
  const letGo = () => void (way = undefined);
  // The phone may keep the end of a touch to itself when something else comes to the front.
  addEventListener("blur", letGo);

  return {
    /** What RPG-JS's own stick tells of. */
    hears: {
      onStart: () => {},
      onChange(push: Push): void {
        way = wayOf(push);
        if (!isWalking) tick();
      },
      onEnd: letGo,
    },
    /** What to do with every frame it is pushed. */
    walks(how: typeof step): void {
      step = how;
    },
    /** It was taken off the screen, perhaps from under a thumb. */
    letGo,
  };
}
