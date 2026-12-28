/** Playing cards, for every card game at a table (rp-game-table.ts). */
import type { Stakes } from "./rp-game-table.ts";
import { el } from "./rp-screen.ts";

const SUITS: Record<string, [sign: string, name: string]> = {
  s: ["\u2660\uFE0E", "spades"],
  h: ["\u2665\uFE0E", "hearts"],
  d: ["\u2666\uFE0E", "diamonds"],
  c: ["\u2663\uFE0E", "clubs"],
};
const FACES: Record<string, string> = { T: "10", J: "jack", Q: "queen", K: "king", A: "ace" };

export const cardName = (card: string): string =>
  `${FACES[card[0]!] ?? card[0]} of ${SUITS[card[1]!]![1]}`;

/** Chips, or the currency they stand for. */
export const amount = (chips: number, { kind }: Stakes): string =>
  `${chips} ${kind === "currency" ? "local currency" : chips === 1 ? "chip" : "chips"}`;

function cardFace(card: string, big: boolean): Node[] {
  const [sign] = SUITS[card[1]!]!;
  const corner = el("span", "", card[0] === "T" ? "10" : card[0]!, el("i", "", sign));
  return big ? [corner, el("em", "", sign)] : [corner];
}

/** A card, face down without one. With `press` it is a button. */
export function drawCard(card: string | null, big = false, press?: () => void): HTMLElement {
  if (!card) return el("div", "card back");
  const red = "hd".includes(card[1]!) ? " red" : "";
  const node = el(press ? "button" : "div", `card${red}`, ...cardFace(card, big));
  if (node instanceof HTMLButtonElement) node.type = "button";
  else node.setAttribute("role", "img");
  if (press) node.addEventListener("click", press);
  node.setAttribute("aria-label", cardName(card));
  return node;
}
