/** Names of people who stand close together, moved up so that each can be read. */
export interface Name {
  /** Its middle, and its foot. */
  x: number;
  y: number;
  width: number;
}
/** A name and a little air. */
export const LINE_PX = 23;
const BETWEEN_PX = 4;
/** Further up nobody could tell whose it is. */
const MOST_LINES = 3;

/** How far up each goes. Whoever stands in front keeps their name where it is. */
export function lifts<Id>(names: ReadonlyMap<Id, Name>): Map<Id, number> {
  const put: Name[] = [];
  const up = new Map<Id, number>();
  for (const [id, { x, y, width }] of [...names].sort(([, a], [, b]) => b.y - a.y || a.x - b.x)) {
    const meets = (at: number) =>
      put.find(
        (other) =>
          Math.abs(other.y - at) < LINE_PX &&
          Math.abs(other.x - x) < (other.width + width) / 2 + BETWEEN_PX,
      );
    let at = y;
    for (let under = meets(at); under; under = meets(at)) at = under.y - LINE_PX;
    if (y - at > MOST_LINES * LINE_PX) at = y;
    put.push({ x, y: at, width });
    up.set(id, y - at);
  }
  return up;
}
