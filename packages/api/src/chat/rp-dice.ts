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

/** The dots of a number, for a drawing 60 by 60. */
export function pipMarks(number: number): string {
  const size = number === 1 ? 7.5 : 5.5;
  const dots = (PIPS[number] ?? []).map(
    ([x, y]) => `<circle cx="${15 + x * 15}" cy="${15 + y * 15}" r="${size}"/>`,
  );
  return dots.join("");
}

/** Puts the face on a die. */
export function markDie<T extends HTMLElement>(node: T, die: number): T {
  if (paint(node, `die-${die}`)) return node;
  node.append(drawSvg(60, pipMarks(die)));
  return node;
}

export function drawDie(die: number, label = String(die)): HTMLElement {
  const node = markDie(el("div", "die"), die);
  node.setAttribute("role", "img");
  node.setAttribute("aria-label", label);
  return node;
}
