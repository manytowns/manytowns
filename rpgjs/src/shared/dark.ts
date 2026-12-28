/**
 * A room somebody made pitch dark: what the lamps, the lanterns and the people in it let the
 * group see. The arithmetic only; client/dark.ts draws it.
 */
/** What the room remembers while it is dark. No map declares it: every room has it. */
export const PITCH_DARK_VARIABLE = "pitchDark";
/** What somebody shows of themselves while they carry a light. */
export const LANTERN = "lantern";

/** How far each is seen by, in squares. */
export const REACH = {
  lantern: 5.5,
  person: 1.6,
  /** Whoever hides goes by feel, with eyes used to the dark. */
  hiding: 3.5,
} as const;

export interface Walls {
  readonly width: number;
  readonly height: number;
  readonly walls: ArrayLike<number>;
  /** The number of the shut door on a square, or -1. */
  readonly doors: ArrayLike<number>;
}

/** Whether nothing between the two squares stops light. The squares themselves don't count. */
function isClear({ width, walls, doors }: Walls, from: number[], to: number[]): boolean {
  const [right, down] = [to[0]! - from[0]!, to[1]! - from[1]!];
  const steps = Math.max(Math.abs(right), Math.abs(down));
  for (let step = 1; step < steps; step++) {
    const x = Math.round(from[0]! + (right * step) / steps);
    const y = Math.round(from[1]! + (down * step) / steps);
    const at = y * width + x;
    if (walls[at] || doors[at]! >= 0) return false;
  }
  return true;
}

/** The squares light reaches from there, by their number. A wall is lit, and what is behind it isn't. */
export function litFrom(room: Walls, x: number, y: number, reach: number): number[] {
  const lit: number[] = [];
  const far = Math.ceil(reach);
  for (let row = Math.max(0, y - far); row <= Math.min(room.height - 1, y + far); row++) {
    for (let column = Math.max(0, x - far); column <= Math.min(room.width - 1, x + far); column++) {
      if (Math.hypot(column - x, row - y) > reach) continue;
      if (isClear(room, [x, y], [column, row])) lit.push(row * room.width + column);
    }
  }
  return lit;
}

/**
 * Light comes to a square and leaves it little by little: `shown` moves `step` of the way (0 to 1)
 * to exactly the squares of `lit`. Whether it is still on its way.
 */
export function ease(shown: Map<number, number>, lit: ReadonlySet<number>, step: number): boolean {
  let isOnItsWay = false;
  const put = (at: number, strength: number) => {
    if (strength <= 0) shown.delete(at);
    else shown.set(at, Math.min(1, strength));
    if (strength > 0 && strength < 1) isOnItsWay = true;
  };
  for (const [at, strength] of shown) if (!lit.has(at)) put(at, strength - step);
  for (const at of lit) {
    const strength = shown.get(at) ?? 0;
    if (strength < 1) put(at, strength + step);
  }
  return isOnItsWay;
}
