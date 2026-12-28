/**
 * The keys that walk, for somebody a script holds still: they move the view over the map instead, for
 * as long as they are down.
 */
import type { Point } from "../world/room";

/** On the map, in a second: about from the top of the screen to its bottom. */
const SPEED = 480;
/** A browser that was busy for longer than this doesn't make up for it in one jump. */
const LONGEST_MS = 50;
const WAYS = {
  up: { x: 0, y: -1 },
  left: { x: -1, y: 0 },
  down: { x: 0, y: 1 },
  right: { x: 1, y: 0 },
};
export type Way = keyof typeof WAYS;

/** How far the view goes in this long. Slantwise it is no faster. */
export function stepOf(ways: Iterable<Way>, ms: number): Point {
  let [x, y] = [0, 0];
  for (const way of new Set(ways)) {
    x += WAYS[way].x;
    y += WAYS[way].y;
  }
  const far = (SPEED * Math.min(ms, LONGEST_MS)) / 1000 / (Math.hypot(x, y) || 1);
  return { x: x * far, y: y * far };
}

/** `keys` are named as RPG-JS does: "up" is the arrow, "w" the letter. */
export function lookingKeys(
  keys: Record<Way, readonly string[]>,
  game: { mayLook(): boolean; move(by: Point): void },
) {
  const wayOf = (key: string) => {
    const name = key.toLowerCase().replace(/^arrow/u, "");
    return (Object.keys(WAYS) as Way[]).find((way) => keys[way].includes(name));
  };
  const held = new Map<string, Way>();
  let last = 0;

  function tick(now: number): void {
    if (!game.mayLook()) held.clear();
    if (!held.size) return;
    const by = stepOf(held.values(), now - last);
    last = now;
    if (by.x || by.y) game.move(by);
    requestAnimationFrame(tick);
  }

  addEventListener("keydown", (event) => {
    const { key, repeat, ctrlKey, altKey, metaKey } = event;
    const way = wayOf(key);
    if (!way || ctrlKey || altKey || metaKey || !game.mayLook()) return;
    if ((event.target as Element).closest?.("input, textarea, select, [contenteditable]")) return;
    // Or an arrow would scroll whatever page it can.
    event.preventDefault();
    // Whoever was walking when they were held still has the key down yet, and isn't looking around.
    if (repeat) return;
    if (!held.size) {
      last = performance.now();
      requestAnimationFrame(tick);
    }
    held.set(key.toLowerCase(), way);
  });
  // Before anybody else hears of it: a field they went on to may keep its keys to itself.
  addEventListener("keyup", ({ key }) => held.delete(key.toLowerCase()), true);
  addEventListener("blur", () => held.clear());
}
