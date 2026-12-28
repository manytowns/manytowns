/** Dice, for every dice game at a table (rp-game-table.ts). */
import { el } from "./rp-screen.ts";
import { drawSvg, paint } from "./rp-table-look.ts";

const PIPS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [],
  [[1, 1]],
  [
    [0, 0],
    [2, 2],
  ],
  [
    [0, 0],
    [1, 1],
    [2, 2],
  ],
  [
    [0, 0],
    [0, 2],
    [2, 0],
    [2, 2],
  ],
  [
    [0, 0],
    [0, 2],
    [1, 1],
    [2, 0],
    [2, 2],
  ],
  [
    [0, 0],
    [0, 1],
    [0, 2],
    [2, 0],
    [2, 1],
    [2, 2],
  ],
];

/** Puts the face on a die. */
export function markDie<T extends HTMLElement>(node: T, die: number): T {
  if (paint(node, `die-${die}`)) return node;
  const size = die === 1 ? 7.5 : 5.5;
  const dots = (PIPS[die] ?? []).map(
    ([x, y]) => `<circle cx="${15 + x * 15}" cy="${15 + y * 15}" r="${size}"/>`,
  );
  node.append(drawSvg(60, dots.join("")));
  return node;
}

export function drawDie(die: number, label = String(die)): HTMLElement {
  const node = markDie(el("div", "die"), die);
  node.setAttribute("role", "img");
  node.setAttribute("aria-label", label);
  return node;
}
