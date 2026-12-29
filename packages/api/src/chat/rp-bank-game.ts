/**
 * In-game table browser module: games where everybody bets against one bank (crown and anchor,
 * roulette), drawn at the game table (rp-game-table.ts). The server settles the bets; this has
 * what those games share: who sits there, the buttons, and how the round went.
 */
import { money } from "./rp-money.ts";
import type { Stakes, TableButton, TableLine, TableMode } from "./rp-game-table.ts";
import { amount } from "./rp-playing-cards.ts";
import { el } from "./rp-screen.ts";
import { ruleOf, type Bend, type GameId, type Rules } from "./rp-table-games.ts";

export interface BankSeatView {
  id: string;
  name: string;
  face: string | null;
  computer: boolean;
  chips: number;
  in: boolean;
  /** Chips on each place; null until they bet. */
  bets: number[] | null;
  won: number | null;
  /** The dice are down, and they can still throw one again. */
  looks: boolean;
  away: boolean;
  left: boolean;
}

export interface BankView {
  /** `thrown`: the dice are down, but somebody can still throw one again. */
  phase: "between" | "bet" | "thrown";
  /** Rounds so far. */
  games: number;
  step: number;
  seats: BankSeatView[];
  /** Somebody at the table, or the computer, which has no seat. */
  bank: { id: string; name: string } | null;
  /** How the last round fell, in the game's own numbers. */
  dice: number[];
  /**
   * `most`: what the reader can bet now, or 0 when they don't have to. `cover`: what the bank
   * can lose to them. `stands`: what they win or lose as the dice lie, while that can still change.
   */
  me: { id: string; most: number; cover: number; stands: number | null } | null;
  canDeal: boolean;
  /** Nobody has the chips to hold the bank. */
  isShort: boolean;
  hasFreeSeat: boolean;
  log: TableLine[];
}

export interface BankReader {
  /** The chips the reader is putting down, by place. */
  picked: readonly number[];
  mode?: TableMode;
  /** To throw a die again with, or null when they can't. */
  bend?: Bend | null;
  stakes: Stakes;
  rules: Rules;
}

export interface BankPage {
  press(button: TableButton): void;
  pick(chips: number[]): void;
  mode(mode: TableMode): void;
}

/** What sets one of these games apart on the screen. */
export interface BankWords {
  id: GameId;
  /** What to do, before any chip is down. */
  ask(most: number): string;
  /** Over the table when the round is over and the reader had no part in it. */
  isDown: string;
  /** The most the bank could have to pay for these bets. */
  risk(bets: readonly number[]): number;
  /** What a die shows, where one can be thrown again. */
  die?(side: number): string;
}

/** What the reader bet last in each game, so that the same bet is one press away. */
const lastBets = new Map<GameId, readonly number[]>();

export const sum = (chips: readonly number[]): number => chips.reduce((all, one) => all + one, 0);
export const chipsLine = (chips: number): string => amount(chips, { kind: "fun", text: null });
export const seatOf = ({ seats }: BankView, id: string | undefined): BankSeatView | undefined =>
  seats.find((seat) => seat.id === id);
const holdsBank = ({ me, bank }: BankView): boolean => me !== null && me.id === bank?.id;
/** The reader still has to bet. */
export const isPlacing = ({ me }: BankView): boolean => (me?.most ?? 0) > 0;

/** The reader can throw a die again now. */
export const isLooking = (view: BankView, bend: Bend | null | undefined): boolean =>
  Boolean(seatOf(view, view.me?.id)?.looks) && (bend?.left ?? 0) > 0;

/** The dice are down, and the reader or somebody else can still throw one of them again. */
function whileThrown(
  view: BankView,
  { mode, bend }: Pick<BankReader, "mode" | "bend">,
  words: BankWords,
): { say: string; buttons: TableButton[] } {
  const { step } = view;
  const { stands } = view.me!;
  const lies = stands ? `You ${stands > 0 ? "win" : "lose"} ${Math.abs(stands)} like this.` : "";
  if (!seatOf(view, view.me?.id)?.looks) {
    const who = view.seats.filter(({ looks }) => looks).map(({ name }) => name);
    const say = `${who.join(" and ")} can still throw a die again.`;
    return { say: lies ? `${lies} ${say}` : say, buttons: [] };
  }
  const isDone = !isLooking(view, bend);
  const stand: TableButton = {
    id: "stand",
    label: "Leave them",
    main: isDone,
    move: { do: "stand", step },
  };
  if (isDone) return { say: lies, buttons: [stand] };
  const die = typeof mode === "object" ? (mode?.spot ?? null) : null;
  if (die === null) {
    return {
      say: `${lies || "You come out even like this."} Tap a die to throw it again.`,
      buttons: [stand],
    };
  }
  return {
    say: `${bend!.skill}: the new throw stays.`,
    buttons: [
      {
        id: "bend-it",
        label: `Throw the ${words.die!(view.dice[die]!)} again (${bend!.cost})`,
        main: true,
        path: "bend",
        move: { do: "bend", step, die },
      },
      stand,
    ],
  };
}

/** What the reader can do now, and the line above the buttons. */
export function bankChoices(
  view: BankView,
  { picked, stakes, rules, mode, bend }: BankReader,
  words: BankWords,
  last: readonly number[] = [],
): { say: string; buttons: Array<TableButton & { chips?: readonly number[] }> } {
  const { me, games: game } = view;
  const each = Number(ruleOf(words.id, { rules }, "chips"));
  const mine = seatOf(view, me?.id);
  const isCurrency = stakes.kind === "currency";
  if (!me || !mine) {
    if (!view.hasFreeSeat) return { say: "You're watching. Every seat is taken.", buttons: [] };
    const label = isCurrency ? `Sit down with up to ${money(each)}` : "Take a seat";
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
  if (view.phase === "thrown" && mine.in) return whileThrown(view, { mode, bend }, words);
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
    move: { do: "bet", bets: picked.map(() => 0), game },
  };
  if (total === 0) {
    const same =
      sum(last) > 0 && sum(last) <= most && words.risk(last) <= me.cover
        ? [{ id: "same", label: `Same as last time (${sum(last)})`, chips: last }]
        : [];
    return {
      say: words.ask(most),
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
      { id: "clear", label: "Take them back", chips: picked.map(() => 0) },
    ],
  };
}

/** The headline once the dice lie there. */
export function bankResult(view: BankView, words: BankWords): { title: string; isLoss?: boolean } {
  const mine = seatOf(view, view.me?.id);
  if (view.dice.length === 0) return { title: view.games ? "Nobody bet" : "" };
  if (mine?.won === null || mine?.won === undefined) return { title: words.isDown };
  if (mine.won === 0) return { title: "You come out even" };
  return mine.won > 0
    ? { title: `You win ${mine.won}` }
    : { title: `You lose ${-mine.won}`, isLoss: true };
}

/** The whole table: the others, what fell and the cloth to bet on, and what the reader can do. */
export function drawBank(
  view: BankView,
  reader: BankReader,
  words: BankWords,
  note: string,
  page: BankPage,
  { cls, fell, cloth }: { cls: string; fell: Node[]; cloth: Node[] },
): HTMLElement {
  const mine = seatOf(view, view.me?.id);
  const others = el(
    "div",
    "",
    ...view.seats.filter(({ id }) => id !== mine?.id).map((seat) => drawSeat(view, seat)),
  );
  others.id = "others";
  const { title, isLoss } =
    view.phase === "between"
      ? bankResult(view, words)
      : { title: view.phase === "thrown" ? words.isDown : "", isLoss: false };
  const who =
    view.bank && (holdsBank(view) ? "You hold the bank" : `${view.bank.name} holds the bank`);
  const result = el("div", isLoss ? "low" : "", el("strong", "", title), who ?? "");
  result.id = "result";
  const board = el("div", "", ...cloth);
  board.id = "cloth";
  const table = el("div", "deal", result, ...fell, board);

  const { say, buttons } = bankChoices(view, reader, words, lastBets.get(words.id));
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
        node.addEventListener("click", () => {
          if (one.chips) return page.pick([...one.chips]);
          if (one.id === "bet") lastBets.set(words.id, [...reader.picked]);
          page.press(one);
        });
        return node;
      }),
    ),
  );
  foot.id = "me";
  const felt = el("div", `twenty-one bank ${cls}`, others, table, foot);
  felt.id = "felt";
  return felt;
}

/** The chips the reader is putting down, one for each place, while they can add one. */
export const chipsDown = (view: BankView, { picked }: BankReader, spots: number) =>
  isPlacing(view) && !seatOf(view, view.me?.id)!.away
    ? Array.from({ length: spots }, (_, i) => picked[i] ?? 0)
    : null;

/** One more chip on a place; null when the reader or the bank can't. */
export function oneMore(
  { me }: BankView,
  down: readonly number[],
  spot: number,
  { risk }: BankWords,
): number[] | null {
  const next = down.map((chips, i) => chips + Number(i === spot));
  return me && sum(next) <= me.most && risk(next) <= me.cover ? next : null;
}

/** Chips of everybody but the reader on one place. */
export const othersOn = ({ seats, me }: BankView, spot: number): number =>
  sum(seats.filter(({ id }) => id !== me?.id).map(({ bets }) => bets?.[spot] ?? 0));

function drawMe(view: BankView, seat: BankSeatView, bend?: Bend | null): HTMLElement {
  const clock = el("span");
  clock.id = "clock";
  return el(
    "p",
    "who",
    el("b", "", `${seat.name} (you)`),
    el("span", "chips", chipsLine(seat.chips)),
    ...(seat.looks && bend ? [el("span", "", `${bend.left} ${bend.of}`)] : []),
    ...(isPlacing(view) || seat.looks ? [clock] : []),
  );
}

function doing(view: BankView, seat: BankSeatView): string {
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
  if (seat.looks) return "Looks at the dice";
  if (!seat.bets) return "Betting";
  return sum(seat.bets) ? `Bet ${sum(seat.bets)}` : "Sits out";
}

function drawSeat(view: BankView, seat: BankSeatView): HTMLElement {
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

export const bankClock = (seconds: number): void => {
  const clock = document.getElementById("clock");
  if (clock) clock.textContent = `${seconds} seconds left`;
};
