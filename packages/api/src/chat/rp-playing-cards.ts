/** Playing cards, for every card game at a table (rp-game-table.ts). */
import { money } from "./rp-money.ts";
import type { Stakes } from "./rp-game-table.ts";
import { el } from "./rp-screen.ts";
import { drawPicture, named, paint } from "./rp-table-look.ts";

const SUITS: Record<string, [sign: string, name: string]> = {
  s: ["\u2660\uFE0E", "spades"],
  h: ["\u2665\uFE0E", "hearts"],
  d: ["\u2666\uFE0E", "diamonds"],
  c: ["\u2663\uFE0E", "clubs"],
};
const FACES: Record<string, string> = { T: "10", J: "jack", Q: "queen", K: "king", A: "ace" };

const rankOf = (card: string): string => FACES[card[0]!] ?? card[0]!;
const suitOf = (card: string): string => SUITS[card[1]!]![1];

export const cardName = (card: string): string => `${rankOf(card)} of ${named(suitOf(card))}`;

/** Chips, or the currency they stand for. */
export const amount = (chips: number, { kind }: Stakes): string =>
  kind === "currency" ? money(chips) : `${chips} ${chips === 1 ? "chip" : "chips"}`;

/** The rank and the suit stay in the corner of a picture too, so that every deck can be read. */
function cardFace(card: string, big: boolean): Node[] {
  const sign = (): Node | string =>
    drawPicture("suit", `suit-${suitOf(card)}`) ?? SUITS[card[1]!]![0];
  const corner = el("span", "", card[0] === "T" ? "10" : card[0]!, el("i", "", sign()));
  return big ? [corner, el("em", "", sign())] : [corner];
}

/** A card, face down without one. With `press` it is a button. */
export function drawCard(card: string | null, big = false, press?: () => void): HTMLElement {
  if (!card) {
    const back = el("div", "card back");
    paint(back, "card-back");
    return back;
  }
  const cls = `card${big ? " large" : ""}${"hd".includes(card[1]!) ? " red" : ""}`;
  const node = el(press ? "button" : "div", cls, ...cardFace(card, big));
  // Too little of a small card is seen for a picture on it.
  if (big) paint(node, `card-${rankOf(card)}-${suitOf(card)}`, `card-${rankOf(card)}`);
  if (node instanceof HTMLButtonElement) node.type = "button";
  else node.setAttribute("role", "img");
  if (press) node.addEventListener("click", press);
  node.setAttribute("aria-label", cardName(card));
  return node;
}
