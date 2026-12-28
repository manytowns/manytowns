/**
 * In-game table browser module: crown and anchor, drawn at the game table (rp-game-table.ts).
 * The server throws the dice and settles the bets; this collects the chips and shows it.
 */
import type { Stakes, TableButton, TableLine } from "./rp-game-table.ts";
import { amount } from "./rp-playing-cards.ts";
import { el } from "./rp-screen.ts";
import { ruleOf, type Rules } from "./rp-table-games.ts";
import { drawPicture, drawSvg, named } from "./rp-table-look.ts";

/** The six sides of each die. A game can give them other names and pictures. */
export const SYMBOLS = ["crown", "anchor", "heart", "diamond", "spade", "club"] as const;
export const symbolName = (place: number): string => named(SYMBOLS[place]!);

export interface AnchorSeatView {
  id: string;
  name: string;
  face: string | null;
  computer: boolean;
  chips: number;
  in: boolean;
  /** Chips on each symbol; null until they bet. */
  bets: number[] | null;
  won: number | null;
  away: boolean;
  left: boolean;
}

export interface AnchorView {
  kind: "crown-and-anchor";
  phase: "between" | "bet";
  /** Rounds so far. */
  games: number;
  step: number;
  seats: AnchorSeatView[];
  /** Somebody at the table, or the computer, which has no seat. */
  bank: { id: string; name: string } | null;
  /** The last throw, as places in SYMBOLS. */
  dice: number[];
  /** `most`: what the reader can bet now, or 0 when they don't have to. */
  me: { id: string; most: number } | null;
  canDeal: boolean;
  /** Nobody has the chips to hold the bank. */
  isShort: boolean;
  hasFreeSeat: boolean;
  log: TableLine[];
}

export interface AnchorReader {
  /** The chips the reader is putting down, by symbol. */
  picked: readonly number[];
  stakes: Stakes;
  rules: Rules;
}

export interface AnchorPage {
  press(button: TableButton): void;
  pick(chips: number[]): void;
}

const NONE = SYMBOLS.map(() => 0);
/** What the reader bet last, so that the same bet is one press away. */
let lastBets: readonly number[] = NONE;

const sum = (chips: readonly number[]): number => chips.reduce((all, one) => all + one, 0);
const chipsLine = (chips: number): string => amount(chips, { kind: "fun", text: null });
const seatOf = ({ seats }: AnchorView, id: string | undefined): AnchorSeatView | undefined =>
  seats.find((seat) => seat.id === id);
const holdsBank = ({ me, bank }: AnchorView): boolean => me !== null && me.id === bank?.id;
/** The reader still has to bet. */
export const isPlacing = ({ me }: AnchorView): boolean => (me?.most ?? 0) > 0;

/** What the reader can do now, and the line above the buttons. */
export function anchorChoices(
  view: AnchorView,
  { picked, stakes, rules }: AnchorReader,
  last: readonly number[] = NONE,
): { say: string; buttons: Array<TableButton & { chips?: readonly number[] }> } {
  const { me, games: game } = view;
  const each = Number(ruleOf("crown-and-anchor", { rules }, "chips"));
  const mine = seatOf(view, me?.id);
  const isCurrency = stakes.kind === "currency";
  if (!me || !mine) {
    if (!view.hasFreeSeat) return { say: "You're watching. Every seat is taken.", buttons: [] };
    const label = isCurrency ? `Sit down with up to ${each} local currency` : "Take a seat";
    return {
      say: "You're watching.",
      buttons: [{ id: "sit", label, main: true, move: { do: "sit" } }],
    };
  }
  if (mine.away) {
    return {
      say: "You ran out of time, so you sit out until you're back.",
      buttons: [{ id: "back", label: "I'm back", main: true, move: { do: "back" } }],
    };
  }
  const buy = {
    id: "buy",
    label: isCurrency ? `Get up to ${each} more from your bag` : `Get ${each} more`,
    main: true,
    move: { do: "buy" },
  };
  if (mine.chips === 0) return { say: "You're out of chips.", buttons: [buy] };
  if (view.phase === "between") {
    if (view.isShort) return { say: "Nobody has enough chips to hold the bank.", buttons: [buy] };
    if (!view.canDeal) return { say: "Waiting for somebody else to sit down.", buttons: [] };
    const label = game ? "Bet again" : "Start betting";
    return { say: "", buttons: [{ id: "deal", label, main: true, move: { do: "deal", game } }] };
  }
  if (!mine.in) return { say: "You're in from the next round.", buttons: [] };
  if (holdsBank(view)) {
    return { say: "You hold the bank this round. The others are betting.", buttons: [] };
  }
  if (mine.bets) {
    const say = sum(mine.bets) ? "Waiting for the other bets." : "You're sitting this one out.";
    return { say, buttons: [] };
  }
  const { most } = me;
  const total = sum(picked);
  const none: TableButton = {
    id: "sit-out",
    label: "Sit this one out",
    move: { do: "bet", bets: NONE, game },
  };
  if (total === 0) {
    const same =
      sum(last) > 0 && sum(last) <= most
        ? [{ id: "same", label: `Same as last time (${sum(last)})`, chips: last }]
        : [];
    return {
      say: `Tap a symbol to put a chip on it. You can bet up to ${most}.`,
      buttons: [...same, none],
    };
  }
  return {
    say: total < most ? `${most - total} more if you like.` : "That's the most you can bet.",
    buttons: [
      {
        id: "bet",
        label: `Bet ${total}`,
        main: true,
        move: { do: "bet", bets: [...picked], game },
      },
      { id: "clear", label: "Take them back", chips: NONE },
    ],
  };
}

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

/** The headline once the dice lie there. */
export function anchorResult(view: AnchorView): { title: string; isLoss?: boolean } {
  const mine = seatOf(view, view.me?.id);
  if (view.dice.length === 0) return { title: view.games ? "Nobody bet" : "" };
  if (mine?.won === null || mine?.won === undefined) return { title: "The dice are down" };
  if (mine.won === 0) return { title: "You come out even" };
  return mine.won > 0
    ? { title: `You win ${mine.won}` }
    : { title: `You lose ${-mine.won}`, isLoss: true };
}

let drawnThrow = "";

export function drawAnchor(
  view: AnchorView,
  reader: AnchorReader,
  note: string,
  page: AnchorPage,
): HTMLElement {
  const mine = seatOf(view, view.me?.id);
  const isOver = view.phase === "between";
  const others = el(
    "div",
    "",
    ...view.seats.filter(({ id }) => id !== mine?.id).map((seat) => drawSeat(view, seat)),
  );
  others.id = "others";

  const thrown = `${view.games} ${view.step}`;
  const dice = el(
    "div",
    view.dice.length > 0 && drawnThrow !== thrown ? "fresh" : "",
    ...view.dice.map((die) => {
      const node = el("div", "die", drawSymbol(die));
      node.setAttribute("role", "img");
      node.setAttribute("aria-label", symbolName(die));
      return node;
    }),
  );
  drawnThrow = thrown;
  dice.id = "thrown";
  const { title, isLoss } = isOver ? anchorResult(view) : { title: "", isLoss: false };
  const who =
    view.bank && (holdsBank(view) ? "You hold the bank" : `${view.bank.name} holds the bank`);
  const result = el("div", isLoss ? "low" : "", el("strong", "", title), who ?? "");
  result.id = "result";

  const isMine = isPlacing(view) && !mine!.away;
  const cloth = el(
    "div",
    "",
    ...SYMBOLS.map((_, place) => drawSquare(view, place, isMine ? reader.picked : null, page)),
  );
  cloth.id = "cloth";
  const table = el("div", "deal", result, ...(view.dice.length > 0 ? [dice] : []), cloth);

  const { say, buttons } = anchorChoices(view, reader, lastBets);
  const line = el("p", note ? "note" : "", note || say);
  line.setAttribute("aria-live", "polite");
  const foot = el(
    "div",
    "",
    ...(mine ? [drawMe(view, mine)] : []),
    line,
    el(
      "div",
      "acts",
      ...buttons.map((one) => {
        const node = el("button", one.main ? "main" : "", one.label);
        node.type = "button";
        node.id = one.id;
        node.addEventListener("click", () => {
          if (one.chips) return page.pick([...one.chips]);
          if (one.id === "bet") lastBets = [...reader.picked];
          page.press(one);
        });
        return node;
      }),
    ),
  );
  foot.id = "me";
  const felt = el("div", "twenty-one anchor", others, table, foot);
  felt.id = "felt";
  return felt;
}

/** One symbol on the cloth, with the chips on it. `picked` while the reader can add one. */
function drawSquare(
  view: AnchorView,
  place: number,
  picked: readonly number[] | null,
  page: AnchorPage,
): HTMLElement {
  const mine = seatOf(view, view.me?.id);
  const own = picked ? (picked[place] ?? 0) : (mine?.bets?.[place] ?? 0);
  const others = sum(
    view.seats.filter(({ id }) => id !== mine?.id).map(({ bets }) => bets?.[place] ?? 0),
  );
  const hits = view.phase === "between" ? view.dice.filter((die) => die === place).length : 0;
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
  node.disabled = sum(picked!) >= view.me!.most;
  node.addEventListener("click", () =>
    page.pick(SYMBOLS.map((_, i) => (picked![i] ?? 0) + Number(i === place))),
  );
  return node;
}

function drawMe(view: AnchorView, seat: AnchorSeatView): HTMLElement {
  const clock = el("span");
  clock.id = "clock";
  return el(
    "p",
    "who",
    el("b", "", `${seat.name} (you)`),
    el("span", "chips", chipsLine(seat.chips)),
    ...(isPlacing(view) ? [clock] : []),
  );
}

function doing(view: AnchorView, seat: AnchorSeatView): string {
  const isOver = view.phase === "between";
  if (seat.left) return "Left";
  if (isOver && seat.won !== null) {
    return seat.won ? `${seat.won > 0 ? "Wins" : "Loses"} ${Math.abs(seat.won)}` : "Even";
  }
  if (seat.away) return "Not at the screen";
  if (seat.chips === 0) return "Out of chips";
  if (isOver) return seat.computer ? "Computer" : "";
  if (!seat.in) return "Next round";
  if (seat.id === view.bank?.id) return "Holds the bank";
  if (!seat.bets) return "Betting";
  return sum(seat.bets) ? `Bet ${sum(seat.bets)}` : "Sits out";
}

function drawSeat(view: AnchorView, seat: AnchorSeatView): HTMLElement {
  const face = el("div", "face");
  if (seat.face) face.style.backgroundImage = `url("${encodeURI(seat.face)}")`;
  const isUp = view.phase === "between" && seat.won ? (seat.won > 0 ? "up" : "low") : "";
  return el(
    "div",
    `seat${seat.left ? " out" : ""}`,
    face,
    el("b", "", seat.name),
    el("span", "chips", chipsLine(seat.chips)),
    el("small", isUp, doing(view, seat)),
  );
}

export const anchorClock = (view: AnchorView, seconds: number): void => {
  const clock = document.getElementById("clock");
  if (clock && isPlacing(view)) clock.textContent = `${seconds} seconds left`;
};

/** The rules in short, with the house rules of this table. */
export function anchorHow(rules: Rules): string[] {
  const isTurns = ruleOf("crown-and-anchor", { rules }, "turns") === true;
  return [
    "Put chips on the symbols you like. Then three dice are thrown, with one symbol on each side.",
    "A symbol that shows once pays you as much as you put on it. Twice pays double, and three times pays triple. You keep your chips too.",
    "Chips on a symbol that doesn't show are lost.",
    isTurns
      ? "The bank goes round the table. It pays the winners and takes from the losers, so bets only go up to what it can pay. In the long run the bank does a little better."
      : "The computer holds the bank. In the long run it does a little better than you.",
    "You have a minute to bet. After that you sit out until you're back.",
    "If you leave before the dice are thrown, you keep your chips.",
    "The game throws the dice, and staff can look back at every throw.",
  ];
}
