/** How papers look on the screens: envelopes, sheets, seals and the shelf they lie on. */
import { HANDS, type PaperCard, type PaperLook, type PaperRead } from "./rp-paper-types.ts";
import { el } from "./rp-screen.ts";

export function button(label: string, act: () => void, cls = ""): HTMLButtonElement {
  const node = el("button", cls, label);
  node.type = "button";
  node.addEventListener("click", act);
  return node;
}

/** Buttons side by side. */
export const row = (...buttons: Node[]) => el("div", "acts", ...buttons);
export const dim = (text: string) => el("p", "dim", text);

export function ago(at: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(at)) / 60_000));
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "an hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export function inHand(node: HTMLElement, hand: PaperLook["hand"]): void {
  const [, font, size] = HANDS[hand];
  node.style.setProperty("--hand", `"${font}"`);
  node.style.setProperty("--size", String(size));
}

export function waxSeal({ wax, mark }: { wax: number; mark: number }): HTMLElement {
  const seal = el("i", "wax");
  seal.style.setProperty("--wax-row", String(wax));
  seal.style.setProperty("--mark", String(mark));
  return seal;
}

function postmark(): Element {
  const holder = el("span");
  // No text from anybody in it.
  holder.innerHTML = `<svg class="postmark" viewBox="0 0 100 60" aria-hidden="true" fill="none"
    stroke="currentColor" stroke-width="3"><circle cx="32" cy="30" r="26"/><circle cx="32" cy="30" r="17"
    stroke-width="1.5"/><path d="M62 16q9-6 18 0t18 0M62 28q9-6 18 0t18 0M62 40q9-6 18 0t18 0"/><text x="32"
    y="34" font-size="11" font-family="monospace" font-weight="700" text-anchor="middle" fill="currentColor"
    stroke="none">POST</text></svg>`;
  return holder.firstElementChild!;
}

const envelope = ({ paper }: PaperLook) => (paper === "kraft" ? "kraft" : "plain");
const picture = (name: string) => `url("/chat/papers/${name}.png")`;

/** The text with the part they looked for marked. */
export function marked(text: string, looked: string): (Node | string)[] {
  const at = looked ? text.toLowerCase().indexOf(looked.toLowerCase()) : -1;
  if (at < 0) return [text];
  const end = at + looked.length;
  return [text.slice(0, at), el("mark", "", text.slice(at, end)), text.slice(end)];
}

/** What it looks like from the outside: an envelope while it is shut, a page once it is open. */
export function thumb(card: PaperCard, looked = "", withWords = true): HTMLElement {
  const words = withWords ? [el("b", "", ...marked(card.outside, looked))] : [];
  const node = el("span", card.isShut ? "envelope" : "page", ...words);
  node.style.backgroundImage = picture(card.isShut ? `e-${envelope(card)}` : `s-${card.paper}`);
  inHand(node, card.hand);
  if (card.isShut) {
    if (card.wasMailed) node.append(postmark());
    if (card.seal) node.append(waxSeal(card.seal));
  }
  return node;
}

/** The back of a sealed letter, with its seal. */
export function sealedBack(card: PaperCard): HTMLElement {
  const back = el("span", "envelope back", ...(card.seal ? [waxSeal(card.seal)] : []));
  back.style.backgroundImage = picture(`e-${envelope(card)}-b`);
  const outside = el("p", "outside", card.outside);
  inHand(outside, card.hand);
  return el("div", "sealed", back, outside);
}

export function paperCard(card: PaperCard, open: () => void, looked = ""): HTMLButtonElement {
  const from = card.isMine ? "You wrote it" : card.signed ? `From ${card.signed}` : "";
  const about = [from, card.isShut ? "Sealed" : "", ago(card.at)].filter(Boolean).join(", ");
  const node = button("", open, "paper");
  if (card.isNew) node.append(el("span", "new", "New"));
  const lines = el("span", "about", ...marked(about, looked));
  if (card.note) lines.append(el("br"), "Note: ", ...marked(card.note, looked));
  if (card.found) lines.append(el("br"), ...marked(card.found, looked));
  node.append(thumb(card, looked), lines);
  return node;
}

export const shelf = (cards: Node[]) => el("div", "shelf", ...cards);

/** The paper a sheet is written on, around what stands on it. */
export function sheetOf(look: Pick<PaperLook, "paper" | "hand">, ...inside: Node[]): HTMLElement {
  const sheet = el("div", `sheet ${look.paper}`, ...inside);
  sheet.style.borderImageSource = picture(`s-${look.paper}`);
  inHand(sheet, look.hand);
  return sheet;
}

/**
 * An open paper. `look` is what a press on the part for some does, for whoever may. `pages`: its
 * pictures (rp-paper-pictures.ts).
 */
export function openSheet(
  paper: Pick<
    PaperRead,
    "paper" | "hand" | "seal" | "outside" | "wasMailed" | "signed" | "text"
  > & {
    extra?: PaperRead["extra"];
  },
  look?: () => void,
  pages?: HTMLElement,
): HTMLElement {
  const text = el("p", "words", paper.text ?? "");
  text.hidden = !paper.text;
  if (paper.signed) text.append(el("span", "signed", paper.signed));
  const sheet = sheetOf(paper, el("p", "outside-line", `On the outside: ${paper.outside}`), text);
  if (paper.wasMailed) sheet.prepend(postmark());
  if (pages) sheet.append(pages);
  const { extra } = paper;
  if (extra) {
    const found = extra.text !== null;
    const more = el(
      "div",
      "more",
      el(
        "b",
        "",
        found ? extra.lore : `Somebody with ${extra.keyName}: ${extra.lore} would see more here`,
      ),
    );
    if (found) more.append(el("p", "words", extra.text!));
    else if (extra.isMine && look)
      more.append(button(extra.cost ? `Look closer (${extra.cost})` : "Look closer", look));
    sheet.append(more);
  }
  if (paper.seal) {
    const crack = el("span", "crack", waxSeal(paper.seal), waxSeal(paper.seal));
    crack.title = "The seal is broken";
    sheet.append(crack);
  }
  return sheet;
}

export function tabs(
  label: string,
  names: Record<string, string>,
  current: string,
  pick: (name: string) => void,
): HTMLElement {
  const list = el("div", "tabs");
  list.role = "tablist";
  list.ariaLabel = label;
  for (const [name, text] of Object.entries(names)) {
    const tab = button(text, () => pick(name));
    tab.role = "tab";
    tab.ariaSelected = String(name === current);
    list.append(tab);
  }
  return list;
}
