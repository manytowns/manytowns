import type { Point } from "./room";

/** People are drawn facing one of four ways, whichever way they walk. */
export type Facing = "up" | "down" | "left" | "right";

/** The other two ways have to be this much stronger, or people would turn to and fro at a slant. */
const TURNS_AT = 1.4;

export function facingOf({ x, y }: Point, before?: Facing): Facing {
  const isAcrossNow = before === "left" || before === "right";
  const lean = !before ? 1 : isAcrossNow ? 1 / TURNS_AT : TURNS_AT;
  const isAcross = Math.abs(x) > Math.abs(y) * lean;
  if (isAcross) return x < 0 ? "left" : "right";
  return y < 0 ? "up" : "down";
}
