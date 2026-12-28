/**
 * What a game's look brings to the tables: its own cards, boards, pieces and dice, and names
 * for the suits, the symbols, the roles and the games. Whatever it leaves out is drawn by the engine.
 *
 * The server and the page each set it once as they start (packages/theme/src/table.ts).
 */
import { el } from "./rp-screen.ts";

export interface TableLook {
  /** The address of each picture, by its name. */
  pictures: Readonly<Record<string, string>>;
  names: Readonly<Record<string, string>>;
  /** What is said in a game, in the look's own words. */
  lines: Readonly<Record<string, string>>;
  isPixelArt: boolean;
}

export const PLAIN_LOOK: TableLook = { pictures: {}, names: {}, lines: {}, isPixelArt: false };
let look = PLAIN_LOOK;

export function setTableLook(next: TableLook): void {
  look = next;
}

/** What the game calls something at its tables, or what it is usually called. */
export const named = (id: string, usual = id): string => look.names[id] ?? usual;

/** What the game says at this point in its own words, or what is usually said. */
export const lineOf = (id: string, usual: string): string => look.lines[id] ?? usual;

/** The address of the first of these pictures that the game has. */
export const pictureOf = (...names: string[]): string | undefined =>
  names.map((name) => look.pictures[name]).find((url) => url !== undefined);

/** Lay a picture over the whole of an element. False when the game has none. */
export function paint(node: HTMLElement, ...names: string[]): boolean {
  const url = pictureOf(...names);
  if (url === undefined) return false;
  node.style.backgroundImage = `url("${encodeURI(url)}")`;
  node.classList.add("painted");
  if (look.isPixelArt) node.classList.add("pixels");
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
