/**
 * In-game table browser module: twenty-one, drawn at the game table (rp-game-table.ts).
 * The server deals the cards and settles the bets; this says what can be done and shows it.
 */
import { money } from "./rp-money.ts";
import { amount, cardName, drawCard } from "./rp-playing-cards.ts";
import type { Stakes, TableButton, TableLine, TableMode } from "./rp-game-table.ts";
import { el } from "./rp-screen.ts";
import { ruleOf, type Bend, type BendWords, type Rules } from "./rp-table-games.ts";
import { isNatural, total } from "./rp-twenty-one-rules.ts";

export interface HandView {
  cards: string[];
  bet: number;
  /** How it ended; null while it can still get cards. */
  done: "stand" | "over" | "natural" | null;
  /** Doubled, so it gets no more cards. */
  isLast: boolean;
  /** Chips won or lost, once the round is over. */
  won: number | null;
}

export interface TwentyOneSeatView {
  id: string;
  name: string;
  face: string | null;
  computer: boolean;
  chips: number;
  in: boolean;
  /** Null until they bet; 0 sits the round out. */
  bet: number | null;
  hands: HandView[];
  won: number | null;
  away: boolean;
  left: boolean;
}

export interface TwentyOneView {
  kind: "twenty-one";
  phase: "between" | "bet" | "play" | "dealer";
  /** Rounds so far. */
  games: number;
  step: number;
  seats: TwentyOneSeatView[];
  /** Somebody at the table, or the computer, which has no seat. */
  dealer: { id: string; name: string } | null;
  /** The second one is null until the dealer turns it over. */
  dealerCards: Array<string | null>;
  turn: string | null;
  /** Which hand of whoever's turn it is. */
  at: number;
  me: {
    id: string;
    /** The most the reader can bet this round. */
    most: number;
    canDouble: boolean;
    canSplit: boolean;
    /** A card has come that wasn't swapped yet. */
    canSwap: boolean;
  } | null;
  canDeal: boolean;
  /** Nobody has the chips to deal. */
  isShort: boolean;
  hasFreeSeat: boolean;
  log: TableLine[];
}

export interface TwentyOneReader {
  mode: TableMode;
  /** To swap a card with, or null when they can't. */
  bend: Bend | null;
  stakes: Stakes;
  rules: Rules;
}

const FULL_BET = 5;
const FIRST_BET = 2;
/** What the reader bet last, so that the same bet is one press away. */
let lastBet = FIRST_BET;

const seatOf = ({ seats }: TwentyOneView, id: string | undefined): TwentyOneSeatView | undefined =>
  seats.find((seat) => seat.id === id);
const isDealing = ({ me, dealer, phase, seats }: TwentyOneView): boolean =>
  me !== null &&
  me.id === dealer?.id &&
  (phase !== "between" || seats.some((seat) => seat.id === me.id && seat.in));
/** The reader still has to bet. */
export const isBetting = (view: TwentyOneView): boolean => {
  const mine = seatOf(view, view.me?.id);
  return view.phase === "bet" && mine?.in === true && mine.bet === null && !isDealing(view);
};
/** The reader has cards or deals, so leaving doesn't undo anything. */
export const isInRound = (view: TwentyOneView): boolean =>
  (view.phase === "play" || view.phase === "dealer") &&
  (isDealing(view) || (seatOf(view, view.me?.id)?.hands.length ?? 0) > 0);

/** A hand's total, both ways while an ace can still be either. */
const points = (cards: readonly string[], isOver = false): string => {
  const { points: best, isSoft } = total(cards);
  return isSoft && best < 21 && !isOver ? `${best - 10} or ${best}` : String(best);
};
const known = (cards: ReadonlyArray<string | null>): string[] =>
  cards.filter((card) => card !== null);

const button = (
  id: string,
  label: string,
  move: Record<string, unknown>,
  more: Partial<TableButton> = {},
): TableButton => ({ id, label, move, ...more });

/** What the reader can do now, and the line above the buttons. */
export function twentyOneChoices(
  view: TwentyOneView,
  reader: TwentyOneReader,
): { say: string; buttons: TableButton[] } {
  const { me } = view;
  const { mode, stakes, rules } = reader;
  const each = Number(ruleOf("twenty-one", { rules }, "chips"));
  const mine = seatOf(view, me?.id);
  if (!me || !mine) {
    if (!view.hasFreeSeat) return { say: "You're watching. Every seat is taken.", buttons: [] };
    const label = stakes.kind === "currency" ? `Sit down with up to ${money(each)}` : "Take a seat";
    return {
      say: "You're watching.",
      buttons: [button("sit", label, { do: "sit" }, { main: true })],
    };
  }
  if (mode === "leave") {
    return {
      say: isDealing(view)
        ? "Leave? The game plays your hand and pays the others."
        : "Leave? You stop with the cards you have, and your bet still counts.",
      buttons: [{ id: "stay", label: "Stay", main: true }, button("go", "Leave", { do: "leave" })],
    };
  }
  if (mine.away) {
    return {
      say: "You ran out of time, so you sit out until you're back.",
      buttons: [button("back", "I'm back", { do: "back" }, { main: true })],
    };
  }
  const more = stakes.kind === "currency" ? `Get up to ${each} more from your bag` : null;
  const buy = button("buy", more ?? `Get ${each} more`, { do: "buy" }, { main: true });
  if (mine.chips === 0) return { say: "You're out of chips.", buttons: [buy] };
  if (view.phase === "between") {
    if (view.isShort) return { say: "Nobody has enough chips to deal.", buttons: [buy] };
    if (!view.canDeal) return { say: "Waiting for somebody else to sit down.", buttons: [] };
    const label = view.games ? "Next round" : "Deal the first round";
    const deal = button("deal", label, { do: "deal", game: view.games }, { main: true });
    return { say: "", buttons: [deal] };
  }
  if (!mine.in) return { say: "You're in from the next round.", buttons: [] };
  const hold = (reader.bend?.left ?? 0) > 0;
  if (view.phase === "bet") return betting(view, mine, hold);
  if (view.turn !== me.id) return { say: waiting(view, mine), buttons: [] };
  return typeof mode === "object" && mode && reader.bend
    ? swapping(view, mode, reader.bend)
    : playing(view, mine, reader);
}

function betting(view: TwentyOneView, { bet, chips }: TwentyOneSeatView, hold: boolean) {
  if (isDealing(view)) {
    return { say: "You deal this round. The others are betting.", buttons: [] };
  }
  if (bet !== null) {
    const say = bet ? "Waiting for the other bets." : "You're sitting this one out.";
    return { say, buttons: [] };
  }
  const most = view.me!.most;
  const limit = most < Math.min(FULL_BET, chips) ? ` The dealer can pay bets up to ${most}.` : "";
  const place = (id: string, label: string, n: number, more?: Partial<TableButton>) =>
    button(id, label, { do: "bet", chips: n, game: view.games, hold }, more);
  return {
    say: `How much do you bet?${limit}`,
    buttons: [
      ...Array.from({ length: most }, (_, i) => i + 1).map((n) =>
        place(`bet-${n}`, String(n), n, {
          main: n === Math.min(lastBet, most),
          spoken: `Bet ${n}`,
        }),
      ),
      place("sit-out", "Sit this one out", 0),
    ],
  };
}

/** What the reader has while somebody else plays. */
function waiting(view: TwentyOneView, { hands, bet }: TwentyOneSeatView): string {
  if (isDealing(view)) return "The others play first.";
  if (!bet) return "You're sitting this one out.";
  if (hands.some(({ done }) => done === null)) return "Your turn is coming.";
  if (hands.length > 1) return "Both your hands are done.";
  const [{ done, bet: lost, cards }] = hands as [HandView];
  if (done === "natural") return "21 in two cards! Only the same from the dealer can tie it.";
  if (done === "over") return `You went over and lose your ${lost}.`;
  return `You stopped at ${total(cards).points}.`;
}

function playing(view: TwentyOneView, mine: TwentyOneSeatView, reader: TwentyOneReader) {
  const { me, step, phase, at } = view;
  const { bend } = reader;
  const canSwap = (bend?.left ?? 0) > 0;
  const isDealer = phase === "dealer";
  const hand = mine.hands[at];
  const cards = isDealer ? known(view.dealerCards) : hand!.cards;
  const { points: best } = total(cards);
  const press = (id: string, label: string, more?: Partial<TableButton>) =>
    button(id, label, { do: id, step, hold: canSwap }, more);
  const swap: TableButton[] =
    bend && me!.canSwap && canSwap && best !== 21
      ? [{ id: "bend", label: `${bend.skill} (${bend.cost})`, mode: { spot: null } }]
      : [];
  const stop = press("stand", `Stop at ${best}`, { main: true });
  if (best > 21) {
    const cost = isDealer ? "" : ` You lose ${hand!.bet}.`;
    const label = isDealer ? "Pay the others" : "Turn them in";
    return {
      say: `${best} is over 21.${cost}`,
      buttons: [{ ...stop, label }, ...swap],
    };
  }
  if (isDealer && ruleOf("twenty-one", reader, "stop17")) {
    return best < 17
      ? {
          say: `The dealer has ${points(cards)} and has to take a card.`,
          buttons: [press("hit", "Take a card", { main: true }), ...swap],
        }
      : { say: `The dealer has ${best} and has to stop.`, buttons: [stop, ...swap] };
  }
  if (hand?.isLast && !isDealer) {
    return { say: "You doubled, so that was your last card.", buttons: [stop, ...swap] };
  }
  if (best === 21) return { say: "That's 21.", buttons: [stop] };
  const which = mine.hands.length > 1 && !isDealer ? `${at ? "Second" : "First"} hand: a` : "A";
  return {
    say: `${which}nother card?`,
    buttons: [
      press("hit", "Take a card", { main: true }),
      stop,
      ...(me!.canDouble ? [press("double", `Double down (bet ${2 * hand!.bet}, one card)`)] : []),
      ...(me!.canSplit ? [press("split", `Split the pair (${hand!.bet} on each)`)] : []),
      ...swap,
    ],
  };
}

const cardsOnTurn = (view: TwentyOneView): string[] =>
  view.phase === "dealer"
    ? known(view.dealerCards)
    : (seatOf(view, view.turn ?? "")?.hands[view.at]?.cards ?? []);

function swapping(view: TwentyOneView, { spot }: { spot: number | null }, bend: BendWords) {
  const back: TableButton = { id: "back-out", label: "Back" };
  const card = spot === null ? undefined : cardsOnTurn(view)[spot];
  if (!card) return { say: "Tap the card to swap.", buttons: [back] };
  return {
    say: `Swap the ${cardName(card)} for the next card. The new one stays.`,
    buttons: [
      {
        id: "bend-it",
        label: `Swap it (${bend.cost})`,
        main: true,
        path: "bend",
        move: { do: "bend", step: view.step, card: spot },
      },
      back,
    ],
  };
}

/** How the round went, for the reader: a headline and the reason. */
export function twentyOneResult(view: TwentyOneView): {
  title: string;
  why: string;
  isLoss: boolean;
} {
  const mine = seatOf(view, view.me?.id);
  const cards = known(view.dealerCards);
  const { points: best } = total(cards);
  const say = (title: string, why = "", isLoss = false) => ({ title, why, isLoss });
  if (view.games === 0) return say("");
  if (cards.length === 0) {
    const isStopped = view.seats.every(({ bet }) => bet === null);
    return isStopped ? say("Round stopped", "The dealer left.") : say("Nobody bet");
  }
  const dealer = isNatural(cards)
    ? "The dealer has 21 in two cards"
    : best > 21
      ? `The dealer went over with ${best}`
      : `The dealer has ${best}`;
  const won = mine?.won ?? null;
  if (won === null) return say(dealer);
  const title = won > 0 ? `You win ${won}` : won < 0 ? `You lose ${-won}` : "";
  if (isDealing(view)) return say(title || "You come out even", "as the dealer", won < 0);
  const { hands } = mine!;
  const why =
    hands.length > 1
      ? hands
          .map(({ cards: held, won: got }) => {
            const how = got! > 0 ? "wins" : got! < 0 ? "loses" : "ties";
            return `${total(held).points} ${how}`;
          })
          .join(", ")
      : hands[0]!.done === "over"
        ? "You went over"
        : hands[0]!.done === "natural" && won > 0
          ? "21 in two cards"
          : dealer;
  return say(title || (hands.length > 1 ? "You come out even" : "A tie"), why, won < 0);
}

/** What drawing the table needs from the page round it. */
export interface TwentyOnePage {
  press(button: TableButton): void;
  mode(mode: TableMode): void;
}

/** The cards already on the table, so that only a card that wasn't there slides in. */
let seen: { round: number; cards: Set<string> } | undefined;

export function drawTwentyOne(
  view: TwentyOneView,
  reader: TwentyOneReader,
  note: string,
  page: TwentyOnePage,
): HTMLElement {
  const { me } = view;
  const mine = seatOf(view, me?.id);
  const deals = isDealing(view);
  const isOver = view.phase === "between";
  if (seen?.round !== view.games) {
    // Somebody who only just looked finds the cards lying there.
    seen = { round: view.games, cards: new Set(seen ? [] : cardsShown(view)) };
  }
  const others = el(
    "div",
    "",
    ...view.seats.filter(({ id }) => id !== me?.id).map((seat) => drawSeat(view, seat)),
  );
  others.id = "others";

  const spot = reader.mode && typeof reader.mode === "object" ? reader.mode.spot : undefined;
  const pick = (chosen: number) => page.mode({ spot: chosen });
  const table = el("div", "deal");
  if (view.dealer && !deals && view.dealerCards.length + Number(!isOver) > 0) {
    table.append(drawHand(view.dealerCards, dealerLine(view)));
  }
  if (isOver) {
    const { title, why, isLoss } = twentyOneResult(view);
    const result = el("div", isLoss ? "low" : "", el("strong", "", title), why);
    result.id = "result";
    if (title) table.append(result);
  }
  const hands = el("div", "hands");
  hands.id = "hands";
  if (deals && view.dealerCards.length > 0) {
    hands.append(drawHand(view.dealerCards, dealerLine(view), { spot, pick }));
  }
  mine?.hands.forEach(({ cards, bet, done }, i, all) => {
    const isOn = view.turn === me!.id && view.at === i;
    const sum = el("b", "", points(cards, isOver || done !== null));
    const line = all.length > 1 ? [sum, `, bet ${bet}`] : ["You have ", sum];
    const node = drawHand(cards, line, isOn ? { spot, pick } : {});
    if (isOn && all.length > 1) node.classList.add("on");
    hands.append(node);
  });
  if (hands.childElementCount > 0) table.append(hands);
  for (const card of cardsShown(view)) seen.cards.add(card);

  const { say, buttons } = twentyOneChoices(view, reader);
  const line = el("p", note ? "note" : "", note || say);
  line.setAttribute("aria-live", "polite");
  const foot = el(
    "div",
    "",
    ...(mine ? [drawMe(view, mine, reader.bend)] : []),
    line,
    el(
      "div",
      "acts",
      ...buttons.map((one) => {
        const node = el("button", one.main ? "main" : "", one.label);
        node.type = "button";
        node.id = one.id;
        if (one.spoken) node.setAttribute("aria-label", one.spoken);
        node.addEventListener("click", () => {
          if (one.move?.do === "bet" && one.move.chips) lastBet = Number(one.move.chips);
          if (one.mode) page.mode(one.mode);
          else if (one.move) page.press(one);
          else page.mode(null);
        });
        return node;
      }),
    ),
  );
  foot.id = "me";
  const felt = el("div", "twenty-one", others, table, foot);
  felt.id = "felt";
  return felt;
}

const cardsShown = (view: TwentyOneView): string[] => [
  ...known(view.dealerCards),
  ...view.seats.flatMap(({ hands }) => hands.flatMap(({ cards }) => cards)),
];

/** Who deals, and what everybody can see of it. */
function dealerLine(view: TwentyOneView): Array<Node | string> {
  const who = isDealing(view) ? "You deal" : `${view.dealer!.name} deals`;
  const cards = known(view.dealerCards);
  if (cards.length === 0) return [who];
  const isHidden = cards.length < view.dealerCards.length;
  const sum = el("b", "", points(cards, view.phase === "between"));
  return [`${who}, ${isHidden ? "showing" : "with"} `, sum];
}

/** Big cards with a line under them; with `pick` one of them can be swapped. */
function drawHand(
  cards: ReadonlyArray<string | null>,
  line: Array<Node | string>,
  { spot, pick }: { spot?: number | null; pick?: (spot: number) => void } = {},
): HTMLElement {
  const row = el(
    "div",
    "big",
    ...cards.map((card, i) => {
      const isNew = card !== null && !seen!.cards.has(card);
      const node = drawCard(card, true, spot === undefined || !pick ? undefined : () => pick(i));
      if (spot !== undefined && pick) {
        node.id = `card-${i}`;
        node.setAttribute("aria-pressed", String(spot === i));
      }
      if (isNew) node.classList.add("new");
      return node;
    }),
  );
  row.style.setProperty("--n", String(cards.length));
  return el("div", "", ...(cards.length > 0 ? [row] : []), el("p", "sum", ...line));
}

const chipsLine = (chips: number): string => amount(chips, { kind: "fun", text: null });

function drawMe(view: TwentyOneView, seat: TwentyOneSeatView, bend: Bend | null): HTMLElement {
  const staked = seat.hands.reduce((sum, { bet }) => sum + bet, 0) || seat.bet;
  const clock = el("span");
  clock.id = "clock";
  return el(
    "p",
    "who",
    el("b", "", `${seat.name} (you)`),
    el("span", "chips", chipsLine(seat.chips)),
    ...(staked && view.phase !== "between" ? [el("span", "", `Bet ${staked}`)] : []),
    ...(bend ? [el("span", "", `${bend.left} ${bend.of}`)] : []),
    ...(view.turn === seat.id || isBetting(view) ? [clock] : []),
  );
}

/** What is said under somebody else's cards, besides their total. */
function doing(view: TwentyOneView, seat: TwentyOneSeatView): string {
  const { hands, bet, won } = seat;
  const isOver = view.phase === "between";
  const staked = hands.reduce((sum, hand) => sum + hand.bet, 0);
  if (seat.left) return "Left";
  if (isOver && won !== null) {
    return won ? `${won > 0 ? "Wins" : "Loses"} ${Math.abs(won)}` : hands.length ? "Tie" : "Even";
  }
  if (seat.away) return "Not at the screen";
  if (isOver) return seat.chips === 0 ? "Out of chips" : seat.computer ? "Computer" : "";
  if (!seat.in) return seat.chips === 0 ? "Out of chips" : "Next round";
  if (seat.id === view.dealer?.id) return "Dealer";
  if (bet === null) return "Betting";
  if (bet === 0) return "Sits out";
  if (hands.length > 0 && hands.every(({ done }) => done === "over"))
    return `Over, loses ${staked}`;
  if (hands[0]?.done === "natural") return "21 in two cards";
  return `Bet ${staked || bet}`;
}

function drawSeat(view: TwentyOneView, seat: TwentyOneSeatView): HTMLElement {
  const isTurn = view.turn === seat.id;
  const isOver = view.phase === "between";
  const { hands } = seat;
  const face = el("div", "face");
  if (seat.face) face.style.backgroundImage = `url("${encodeURI(seat.face)}")`;
  const cards = el(
    "div",
    "hand",
    ...hands.map(({ cards: held }, i) => {
      const one = el("div", "", ...held.map((card) => drawCard(card)));
      if (isTurn && hands.length > 1 && view.at === i) one.className = "on";
      return one;
    }),
  );
  // Cards lie closer together the more there are, so that a seat never gets wider.
  const count = hands.reduce((sum, { cards: held }) => sum + held.length, 0);
  const step =
    hands.length > 1 ? Math.min(17, 36 / Math.max(1, count - 2)) : Math.min(19, 72 / count);
  cards.style.setProperty("--step", `${step}px`);
  const text = doing(view, seat);
  const sums = text.startsWith("21")
    ? []
    : hands.map(({ cards: held, done }) => points(held, isOver || done !== null));
  const state = el(
    "span",
    "",
    sums.length > 0 && text ? text[0]!.toLowerCase() + text.slice(1) : text,
  );
  if (isTurn && view.turn !== view.me?.id) state.id = "clock";
  const isUp = isOver && seat.won ? (seat.won > 0 ? "up" : "low") : "";
  return el(
    "div",
    `seat${isTurn ? " turn" : ""}${seat.left ? " out" : ""}`,
    face,
    el("b", "", seat.name),
    el("span", "chips", chipsLine(seat.chips)),
    cards,
    el(
      "small",
      isUp,
      ...(sums.length > 0 ? [el("b", "", sums.join(" & ")), text && ", "] : []),
      state,
    ),
  );
}

export function drawWorth(): HTMLElement {
  const row = (card: string, worth: string) => [el("dt", "", card), el("dd", "", worth)];
  const box = el("details", "", el("summary", "", "What cards are worth"));
  box.id = "worth";
  box.append(
    el(
      "dl",
      "",
      ...row("2 to 10", "their number"),
      ...row("J, Q, K", "10"),
      ...row("Ace", "1 or 11, whichever suits you"),
    ),
  );
  return box;
}

/** The rules in short, with the house rules of this table. */
export function twentyOneHow(rules: Rules, bend: BendWords | null): string[] {
  const rule = (key: string) => ruleOf("twenty-one", { rules }, key);
  return [
    "Get closer to 21 than the dealer without going over. You play against the dealer, not each other.",
    "If you go over, you lose your bet, even if the dealer goes over later.",
    `21 with your first two cards beats any other 21${rule("natural") ? " and pays double" : ""}. On a tie you keep your bet.`,
    rule("stop17")
      ? "The dealer takes cards up to 16 and stops at 17 or more."
      : "The dealer decides when to stop.",
    ...(rule("double")
      ? [
          "Double down: with two cards, double your bet for exactly one more card.",
          "Split: with two cards of the same rank, make two hands of them, each with your bet and a new second card. Once a round, and 21 in two cards then pays the usual.",
        ]
      : []),
    rule("turns")
      ? `The deal goes round the table. The dealer pays the winners and takes from the losers, so bets go up to ${FULL_BET} or to what the dealer can pay.`
      : `Bets go up to ${FULL_BET}.`,
    ...(bend
      ? [
          `${bend.skill}: on your turn, right after a card, swap one of yours for the next. Once a card, and it can save you from going over.`,
        ]
      : []),
    "You have a minute for your turn. After that you stop with what you have, or sit out if you hadn't bet.",
    "If you leave with cards on the table, your bet still counts.",
    "Up to five can play. If you come late, you play from the next round.",
    "All 52 cards are shuffled for every round, and staff can look back at every card.",
  ];
}

/** The clock, once it is nearly out for whoever's turn it is. */
export function twentyOneClock(view: TwentyOneView, seconds: number): void {
  const clock = document.getElementById("clock");
  const isComputer = seatOf(view, view.turn ?? undefined)?.computer;
  if (clock && !isComputer && seconds <= 20) clock.textContent = `${seconds} seconds left`;
}
