/**
 * What a game's look brings to the tables: its own cards, boards, pieces and dice, and names
 * for the suits, the symbols, the roles and the games. Whatever it leaves out is drawn by the engine.
 *
 * The server and the page each set it once as they start (packages/theme/src/table.ts).
 */
import { el } from "./rp-screen.ts";

/** A deck to pick for a table. What it leaves out is drawn by the engine, not taken from the look. */
export interface CardDeck {
  title: string;
  pictures: Readonly<Record<string, string>>;
  /** What it calls the suits. */
  names: Readonly<Record<string, string>>;
  isPixelArt: boolean;
}

export interface TableLook {
  /** The address of each picture, by its name. */
  pictures: Readonly<Record<string, string>>;
  names: Readonly<Record<string, string>>;
  /** What is said in a game, in the look's own words. */
  lines: Readonly<Record<string, string>>;
  isPixelArt: boolean;
  /** Other decks to pick from. Without any, nobody is asked. */
  decks: Readonly<Record<string, CardDeck>>;
}

export const PLAIN_LOOK: TableLook = {
  pictures: {},
  names: {},
  lines: {},
  isPixelArt: false,
  decks: {},
};
let look = PLAIN_LOOK;
/** The deck on the table; without one, the cards are as the look has them for every table. */
let deck: CardDeck | undefined;

export function setTableLook(next: TableLook): void {
  look = next;
  deck = undefined;
}

/** A deck that was taken away since the table started gives the usual cards. */
const deckOf = (id: string | undefined): CardDeck | undefined =>
  id !== undefined && Object.hasOwn(look.decks, id) ? look.decks[id] : undefined;

export const hasDeck = (id: string): boolean => deckOf(id) !== undefined;

/** From here on, cards are drawn and named as in this deck. */
export function useDeck(id: string | undefined): void {
  deck = deckOf(id);
}

/** The same for as long as `work` takes. It can't wait for anything: other tables come between. */
export function inDeck<T>(id: string | undefined, work: () => T): T {
  const before = deck;
  deck = deckOf(id);
  try {
    return work();
  } finally {
    deck = before;
  }
}

const SUITS = ["spades", "hearts", "diamonds", "clubs"];
const isOfCards = (name: string): boolean => /^(card|suit)-/u.test(name);

/** What there is to pick from: the usual cards first. Empty when there is only one deck. */
export function decksToPick(): Array<{ id: string | undefined; title: string }> {
  const others = Object.entries(look.decks).map(([id, { title }]) => ({ id, title }));
  if (others.length === 0) return [];
  const isOwn =
    Object.keys(look.pictures).some(isOfCards) || SUITS.some((suit) => look.names[suit]);
  const usual = isOwn ? named("usual-deck", "The usual") : named("plain-deck", "Plain");
  return [{ id: undefined, title: usual }, ...others];
}

/** What the game calls something at its tables, or what it is usually called. */
export const named = (id: string, usual = id): string =>
  (deck && SUITS.includes(id) ? deck : look).names[id] ?? usual;

/** What the game says at this point in its own words, or what is usually said. */
export const lineOf = (id: string, usual: string): string => look.lines[id] ?? usual;

/** Where a picture comes from: those of cards from the deck on the table, if one was picked. */
const sourceOf = (name: string): CardDeck | TableLook => (deck && isOfCards(name) ? deck : look);

/** The address of the first of these pictures that the game has. */
export const pictureOf = (...names: string[]): string | undefined =>
  names.map((name) => sourceOf(name).pictures[name]).find((url) => url !== undefined);

/** Lay a picture over the whole of an element. False when the game has none. */
export function paint(node: HTMLElement, ...names: string[]): boolean {
  const url = pictureOf(...names);
  if (url === undefined) return false;
  node.style.backgroundImage = `url("${encodeURI(url)}")`;
  node.classList.add("painted");
  if (sourceOf(names[0]!).isPixelArt) node.classList.add("pixels");
  return true;
}

/** A picture by itself, or nothing when the game has none. */
export function drawPicture(cls: string, ...names: string[]): HTMLElement | undefined {
  const node = el("span", cls);
  return paint(node, ...names) ? node : undefined;
}

/** A drawing of the engine's own. Never give it anything that came from the server. */
export function drawSvg(size: number, inside: string, cls = ""): SVGSVGElement {
  const holder = document.createElement("template");
  holder.innerHTML = `<svg viewBox="0 0 ${size} ${size}" aria-hidden="true" class="${cls}">${inside}</svg>`;
  return holder.content.firstElementChild as SVGSVGElement;
}
