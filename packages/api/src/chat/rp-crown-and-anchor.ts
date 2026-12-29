/**
 * In-game table browser module: crown and anchor, drawn at the game table (rp-game-table.ts).
 * What it shares with other games against a bank is in rp-bank-game.ts.
 */
import {
  chipsDown,
  chipsLine,
  drawBank,
  isLooking,
  oneMore,
  othersOn,
  seatOf,
  sum,
  type BankPage,
  type BankReader,
  type BankView,
  type BankWords,
} from "./rp-bank-game.ts";
import { el } from "./rp-screen.ts";
import { ruleOf, type BendWords, type Rules } from "./rp-table-games.ts";
import { drawPicture, drawSvg, named } from "./rp-table-look.ts";

/** The six sides of each die. A game can give them other names and pictures. */
export const SYMBOLS = ["crown", "anchor", "heart", "diamond", "spade", "club"] as const;
export const symbolName = (place: number): string => named(SYMBOLS[place]!);
export const DICE = 3;

/** `dice` are places in SYMBOLS. */
export interface AnchorView extends BankView {
  kind: "crown-and-anchor";
}

/** All three dice can show the same symbol. */
export const anchorRisk = (bets: readonly number[]): number => sum(bets) * DICE;

export const WORDS: BankWords = {
  id: "crown-and-anchor",
  ask: (most) => `Tap a symbol to put a chip on it. You can bet up to ${most}.`,
  isDown: "The dice are down",
  risk: anchorRisk,
  die: symbolName,
};

const HEART = "M30 50C8 34 8 14 20 14c6 0 9 4 10 8 1-4 4-8 10-8 12 0 12 20-10 36z";
/** Drawn in a square of 60. */
const DRAWINGS: Record<(typeof SYMBOLS)[number], string> = {
  crown: '<path d="M10 46V20l11 11 9-18 9 18 11-11v26z"/>',
  anchor:
    '<path d="M27 21h-8v-6h8a7 7 0 1 1 6 0h8v6h-8v24c5-1 9-4 11-8l-5 1 9-11 4 13-4-2c-3 8-10 13-18 14-8-1-15-6-18-14l-4 2 4-13 9 11-5-1c2 4 6 7 11 8z"/>',
  heart: `<path class="red" d="${HEART}"/>`,
  diamond: '<path class="red" d="M30 9l17 21-17 21-17-21z"/>',
  spade:
    '<path d="M30 9c5 9 19 15 19 26 0 9-11 12-16 5l3 12H24l3-12c-5 7-16 4-16-5C11 24 25 18 30 9z"/>',
  club: '<path d="M30 9a10 10 0 0 1 8 16 10 10 0 1 1-5 16l3 11H24l3-11a10 10 0 1 1-5-16 10 10 0 0 1 8-16z"/>',
};

const drawSymbol = (place: number): Element =>
  drawPicture("symbol", `symbol-${SYMBOLS[place]}`) ??
  drawSvg(60, DRAWINGS[SYMBOLS[place]!], "symbol");

let drawnThrow = "";

export function drawAnchor(
  view: AnchorView,
  reader: BankReader,
  note: string,
  page: BankPage,
): HTMLElement {
  const thrown = `${view.games} ${view.dice.join("")}`;
  const canChange = isLooking(view, reader.bend);
  const spot = typeof reader.mode === "object" ? reader.mode?.spot : null;
  const dice = el(
    "div",
    view.dice.length > 0 && drawnThrow !== thrown ? "fresh" : "",
    ...view.dice.map((die, place) => {
      const node = el(canChange ? "button" : "div", "die", drawSymbol(die));
      if (node instanceof HTMLButtonElement) {
        node.type = "button";
        node.id = `die-${place}`;
        node.setAttribute("aria-label", `${symbolName(die)}, throw this one again`);
        node.setAttribute("aria-pressed", String(spot === place));
        node.addEventListener("click", () => page.mode({ spot: place }));
      } else {
        node.setAttribute("role", "img");
        node.setAttribute("aria-label", symbolName(die));
      }
      return node;
    }),
  );
  drawnThrow = thrown;
  dice.id = "thrown";
  const down = chipsDown(view, reader, SYMBOLS.length);
  return drawBank(view, { ...reader, picked: down ?? SYMBOLS.map(() => 0) }, WORDS, note, page, {
    cls: "anchor",
    fell: view.dice.length > 0 ? [dice] : [],
    cloth: SYMBOLS.map((_, place) => drawSquare(view, place, down, page)),
  });
}

/** One symbol on the cloth, with the chips on it. `picked` while the reader can add one. */
function drawSquare(
  view: AnchorView,
  place: number,
  picked: readonly number[] | null,
  page: BankPage,
): HTMLElement {
  const mine = seatOf(view, view.me?.id);
  const own = picked ? (picked[place] ?? 0) : (mine?.bets?.[place] ?? 0);
  const others = othersOn(view, place);
  const hits = view.phase !== "bet" ? view.dice.filter((die) => die === place).length : 0;
  const name = symbolName(place);
  const node = el(
    picked ? "button" : "div",
    `square${hits ? " hit" : ""}`,
    drawSymbol(place),
    el("b", "", name),
    ...(own ? [el("span", "own", String(own))] : []),
    el("small", "", others ? `Others: ${others}` : ""),
  );
  const words = [
    name,
    own ? `${chipsLine(own)} of yours` : "",
    others ? `${chipsLine(others)} from others` : "",
    hits ? `on ${hits} ${hits > 1 ? "dice" : "die"}` : "",
  ];
  const label = words.filter(Boolean).join(", ");
  node.setAttribute("aria-label", picked ? `${label}. Add a chip` : label);
  if (!(node instanceof HTMLButtonElement)) {
    node.setAttribute("role", "img");
    return node;
  }
  node.type = "button";
  node.id = `square-${place}`;
  const next = oneMore(view, picked!, place, WORDS);
  node.disabled = next === null;
  node.addEventListener("click", () => next && page.pick(next));
  return node;
}

/** The rules in short, with the house rules of this table. */
export function anchorHow(rules: Rules, bend: BendWords | null = null): string[] {
  const isTurns = ruleOf("crown-and-anchor", { rules }, "turns") === true;
  return [
    "Put chips on the symbols you like. Then three dice are thrown, with one symbol on each side.",
    "A symbol that shows once pays you as much as you put on it. Twice pays double, and three times pays triple. You keep your chips too.",
    "Chips on a symbol that doesn't show are lost.",
    isTurns
      ? "The bank goes round the table. It pays the winners and takes from the losers, so bets only go up to what it can pay. In the long run the bank does a little better."
      : "The computer holds the bank. In the long run it does a little better than you.",
    "You have a minute to bet. After that you sit out until you're back.",
    ...(bend
      ? [
          `${bend.skill} throws one die again after the throw, for somebody with chips on the cloth. Only one die, whoever is first. Then the bets are paid.`,
        ]
      : []),
    "If you leave before the dice are thrown, you keep your chips.",
    "The game throws the dice, and staff can look back at every throw.",
  ];
}
