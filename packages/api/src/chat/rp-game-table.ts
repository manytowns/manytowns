/**
 * In-game table browser module: a game played at a table in the room.
 *
 * Runs in the page served at /chat/game-table. It only draws what the server says and
 * sends moves; the cards and the turn are kept there (game-tables/). After a move it
 * tells the other screens in the room to look again.
 */
import { chipLine, money, nameMoney } from "./rp-money.ts";
import { armHow, armSeen, drawArms, isSameBout, type ArmView } from "./rp-arm-wrestling.ts";
import {
  askToGiveUp,
  boardChanged,
  boardHow,
  drawBoardFelt,
  drawHow,
  slideLast,
  type BoardGameId,
  type BoardView,
} from "./rp-board-game.ts";
import { anchorHow, drawAnchor, type AnchorView } from "./rp-crown-and-anchor.ts";
import { dartsClock, dartsHow, drawDarts, type DartsView } from "./rp-darts.ts";
import {
  drawFarkle,
  drawScores,
  farkleClock,
  farkleHow,
  onlyChoice,
  type FarkleView,
} from "./rp-farkle.ts";
import { dominoesHow, drawDominoes } from "./rp-dominoes.ts";
import { drawHearts, heartsHow } from "./rp-hearts.ts";
import { drawRaffle, raffleHow, type RaffleView } from "./rp-raffle.ts";
import { drawRoulette, rouletteHow, type RouletteView } from "./rp-roulette.ts";
import { drawPays, drawSlots, slotsHow, spinLeft, type SlotsView } from "./rp-slots.ts";
import { bankClock } from "./rp-bank-game.ts";
import { drawLiars, liarsClock, liarsHow, type LiarsView } from "./rp-liars-dice.ts";
import { amount, cardName, drawCard } from "./rp-playing-cards.ts";
import { pointsClock, type PointsView } from "./rp-points-game.ts";
import {
  askScreen,
  byId,
  closeOnEscape,
  el,
  fetchScreen,
  postScreen,
  redraw,
  showScreenMessage,
  wa,
} from "./rp-screen.ts";
import {
  gameKind,
  houseLine,
  ruleOf,
  type TableHouse,
  type Bend,
  type BendWords,
  type Felt,
  type GameId,
  type Rules,
  titleOf,
  whenMoved,
} from "./rp-table-games.ts";
import { PLAIN_LOOK, setTableLook, useDeck, type TableLook } from "./rp-table-look.ts";
import { drawHouse } from "./rp-table-house.ts";
import { drawStart, keepToHouse, whatToSend, type Chosen } from "./rp-table-start.ts";
import {
  drawTournaments,
  roundName,
  type TournamentMine,
  type TournamentView,
} from "./rp-tournament.ts";
import { drawStack, drawTarot, tarotHow, type StackView, type TarotView } from "./rp-tarot.ts";
import {
  drawTwentyOne,
  drawWorth,
  isInRound,
  twentyOneClock,
  twentyOneHow,
  type TwentyOneView,
} from "./rp-twenty-one.ts";
import { drawWerewolf, werewolfClock, werewolfHow, type WerewolfView } from "./rp-werewolf.ts";

export interface Stakes {
  kind: "fun" | "currency" | "own";
  /** What they play for, when it is something else. */
  text: string | null;
  /** Local currency every loser pays the winner, in a game without chips. */
  each?: number;
  /** The game moves the currency by itself, after each round. */
  paid?: true;
}

export interface Debt {
  from: string;
  to: string;
  /** Chips, local currency, or how many games were lost. */
  chips: number;
}

export interface Slip {
  /** What a balance is: chips or local currency up or down, or how many games were won. */
  counts: "chips" | "currency" | "games";
  stakes: Stakes;
  seats: Array<{ name: string; balance: number }>;
  debts: Debt[];
  closed: boolean;
}

export interface TableLine {
  who: string;
  text: string;
  /** Kept for staff to look back on, and left out at the table. */
  staffOnly?: true;
}

export interface PokerSeatView {
  id: string;
  name: string;
  face: string | null;
  computer: boolean;
  chips: number;
  in: boolean;
  away: boolean;
  left: boolean;
  said: string;
  /** The cards when the reader may see them, else how many there are. */
  cards: string[] | number;
}

export interface PokerView {
  kind: "poker";
  phase: "between" | "bet1" | "draw" | "bet2" | "flop" | "turn" | "river";
  hands: number;
  step: number;
  pot: number;
  high: number;
  /** The most one raise can be at this table; null for all of it. */
  most: number | null;
  /** The cards everybody shares, or null in a game without them. */
  board: string[] | null;
  turn: string | null;
  seats: PokerSeatView[];
  /** `fresh`: places of the cards just drawn, while one of them can still be swapped. */
  me: { id: string; owed: number; has: string | null; fresh: number[] } | null;
  canDeal: boolean;
  won: Array<{ id: string; name: string; chips: number; with: string | null }>;
  log: TableLine[];
}

export type { StackView } from "./rp-tarot.ts";
export type GameView =
  | PokerView
  | BoardView
  | FarkleView
  | TwentyOneView
  | LiarsView
  | AnchorView
  | RouletteView
  | SlotsView
  | RaffleView
  | DartsView
  | ArmView
  | PointsView
  | WerewolfView
  | TarotView;

export interface GameTableView {
  table: {
    id: string;
    game: string;
    title: string;
    /** The house rules. */
    rules: Rules;
    /** Which of the game's decks is played with, unless it is the usual one. */
    deck?: string | undefined;
    /** Pictures for the computer players. */
    faces: string[];
    move: number;
    stakes: Stakes;
    turnLeftMs: number | null;
    view: GameView;
    slip: Slip;
    /** What the reader and one other write to each other now, without the others knowing. */
    secret?: SecretTalk | null;
    /** Who looks on without sitting here, by name. */
    watching: string[];
    /** The tournament match that is, or was, played here. */
    match: {
      name: string;
      round: number;
      /** How many games it takes. */
      wins: number;
      people: string[];
      /** Who won it, once that is decided; the table goes on for fun. */
      winner: string | null;
      canSit: boolean;
    } | null;
    /** Only for staff, in a game where they can set the next cards. */
    stack?: StackView;
  } | null;
  /** The reader's last table here, when none is open. */
  last: Slip | null;
  /** What local currency is called now, or null where there is none or it isn't played for. */
  currency: string | null;
  /** The game moves currency by itself, and has a house to play against for it. */
  paysItself: boolean;
  hasHouse: boolean;
  /** What staff set for this table, and the games that leaves. */
  house: TableHouse;
  games: GameId[];
  /** What the town has, whatever staff set for this table. */
  town: GameId[];
  isStaff: boolean;
  tournaments: TournamentView[];
  /** The matches the reader has to play. */
  mine: TournamentMine[];
}

export interface SecretTalk {
  with: string;
  lines: Array<{ isMine: boolean; body: string }>;
}

export const STAKES_TEXT_MAX = 60;
const POLL_MS = 5_000;
/** In arm wrestling somebody tires while nobody presses anything. */
const ARM_POLL_MS = 1_000;
/** At night in werewolf, for everybody alike: a line from another wolf shouldn't take long. */
const NIGHT_POLL_MS = 2_000;
/** Time to read the cards before the next hand can be dealt over them. */
const READ_MS = 4_000;
const MAX_CHANGE = 3;
const CHANGED = "manytowns-game-table";
/** The same for three dice, which are read sooner. */
const READ_DICE_MS = 3_000;
const PHASES = {
  between: "",
  bet1: "First bets",
  draw: "Changing cards",
  bet2: "Last bets",
  flop: "The flop",
  turn: "The turn",
  river: "The river",
};

/** What is played for, in the words of the game. */
export function stakesLine({ kind, text, each }: Stakes, game = "draw-poker"): string {
  if (kind === "fun") return "Just for fun";
  const played = gameKind(game);
  if (played?.words) {
    return kind === "currency" ? played.words.currency(each ?? 0) : played.words.own(text ?? "");
  }
  if (kind === "currency") {
    return each ? `Everybody else pays the winner ${money(each)}` : chipLine();
  }
  if (!played || played.chips) return `Playing for: ${text ?? ""}`;
  const loser = played.mostComputers === 1 ? "The loser owes" : "Everybody else owes the winner";
  return `${loser}: ${text ?? ""}`;
}

const signed = (chips: number): string => (chips > 0 ? `+${chips}` : String(chips));

/** How somebody stands: chips or currency up or down, or games won. */
const standing = (balance: number, { counts }: Slip): string =>
  counts === "games" ? `${balance} won` : signed(balance);

export function debtLine({ from, to, chips }: Debt, slip: Slip): string {
  if (slip.counts !== "games") return `${from} owes ${to} ${amount(chips, slip.stakes)}`;
  const often = chips > 1 ? ` (${chips} times)` : "";
  return `${from} owes ${to}: ${slip.stakes.text ?? ""}${often}`;
}

/** The slip as lines, the way it is copied. */
export function slipLines(slip: Slip): string[] {
  return [
    ...slip.seats.map(({ name, balance }) => `${name} ${standing(balance, slip)}`),
    ...slip.debts.map((debt) => debtLine(debt, slip)),
  ];
}

/** After board games there is only something to show when somebody owes something. */
const isWorthShowing = ({ counts, debts }: Slip): boolean => counts === "chips" || debts.length > 0;

export function slipAdvice({ counts, stakes, closed, debts }: Slip): string {
  const open = closed ? "" : " The table is still going, so this can change.";
  if (stakes.kind === "fun") return `You played for fun, so nobody owes anything.${open}`;
  if (stakes.kind === "own")
    return counts === "chips" ? `${stakesLine(stakes)}.${open}` : open.trim();
  // What the game moved already isn't owed any more.
  if (stakes.paid) {
    return debts.length === 0
      ? `What you won or lost is out of your bag or in it already.${open}`
      : `This much couldn't be moved, because somebody didn't have it any more.${open}`;
  }
  return `No currency has moved.${whenMoved()}${open}`;
}

/** Everybody in the order they sit, starting left of the reader. */
export function seatsAround({ seats, me }: PokerView): PokerSeatView[] {
  const mine = seats.findIndex(({ id }) => id === me?.id);
  return [...seats.slice(mine + 1), ...seats.slice(0, Math.max(0, mine))];
}

/** What the reader is in the middle of, besides picking: leaving, or changing one die or card. */
export type TableMode = null | "leave" | { spot: number | null };

export interface TableButton {
  id: string;
  label: string;
  main?: boolean;
  /** Can't be pressed yet, but shows what there will be to choose. */
  off?: boolean;
  /** Where it is sent, when that isn't a plain move. */
  path?: string;
  /** What a screen reader says, when the label alone isn't enough. */
  spoken?: string;
  /** Asks something more instead of sending anything. */
  mode?: TableMode;
  /** What is sent; without it the button only puts a question away. */
  move?: Record<string, unknown>;
}

/** What the reader can do now, and the line above the buttons. */
export function choices(
  game: PokerView,
  picked: readonly number[],
  stakes: Stakes,
  { bend = null, chips = 20 }: { bend?: Bend | null; chips?: number } = {},
): { say: string; buttons: TableButton[] } {
  const { me, step } = game;
  const canSwap = (bend?.left ?? 0) > 0;
  if (!me) {
    const seat = stakes.kind === "currency" ? `Sit down with up to ${money(chips)}` : "Take a seat";
    return {
      say: `You're watching. ${stakesLine(stakes)}.`,
      buttons: [{ id: "sit", label: seat, main: true, move: { do: "sit" } }],
    };
  }
  const seat = game.seats.find(({ id }) => id === me.id)!;
  if (seat.away) {
    return {
      say: "You ran out of time, so your turns pass until you're back.",
      buttons: [{ id: "back", label: "I'm back", main: true, move: { do: "back" } }],
    };
  }
  if (seat.chips === 0 && (!seat.in || game.phase === "between")) return buyChoice(stakes, chips);
  if (game.phase === "between") {
    if (!game.canDeal) return { say: "Waiting for somebody else to sit down.", buttons: [] };
    const label = game.hands ? "Deal the next hand" : "Deal the first hand";
    return { say: "", buttons: [{ id: "deal", label, main: true, move: { do: "deal" } }] };
  }
  const has = me.has ? `You have ${me.has}.` : "";
  if (!seat.in) {
    return { say: has ? "You folded." : "You're in from the next hand.", buttons: [] };
  }
  if (game.turn !== me.id) return { say: has, buttons: [] };
  if (me.fresh.length > 0) {
    const [spot] = picked;
    const card = spot === undefined ? null : (seat.cards as string[])[spot]!;
    const keep = { id: "done", label: "Keep them", main: true, move: { do: "done", step } };
    if (!bend) return { say: has, buttons: [keep] };
    return {
      say: `${has} You can swap one new card for the next one. You have ${bend.left} ${bend.of}.`,
      buttons: [
        keep,
        {
          id: "bend",
          label: card
            ? `Swap the ${cardName(card)} (${bend.cost})`
            : `${bend.skill} (${bend.cost})`,
          off: card === null || !canSwap,
          path: "bend",
          move: { do: "bend", step, card: spot },
        },
      ],
    };
  }
  if (game.phase === "draw") {
    return {
      say: `${has} Pick up to three cards to change.`,
      buttons: [
        {
          id: "draw",
          label: picked.length ? `Change ${picked.length}` : "Keep all five",
          main: true,
          move: { do: "draw", step, cards: picked, hold: canSwap },
        },
      ],
    };
  }
  const left = seat.chips - me.owed;
  const most = Math.min(left, game.most ?? left);
  const verb = game.high === 0 ? "Bet" : "Raise";
  const bet = (id: string, label: string, raise: number): TableButton => ({
    id,
    label,
    move: { do: "bet", step, raise },
  });
  return {
    say: has,
    buttons: [
      { id: "fold", label: "Fold", move: { do: "fold", step } },
      { ...bet("call", me.owed ? `Call ${me.owed}` : "Check", 0), main: true },
      ...(game.board ? [2, 5, 10] : [2, 5])
        .filter((n) => n < left && n <= most)
        .map((n) => bet(`raise-${n}`, `${verb} ${n}`, n)),
      ...(most < left && ![2, 5, 10].includes(most)
        ? [bet(`raise-${most}`, `${verb} ${most}`, most)]
        : []),
      ...(left > 0 && most === left ? [bet("all-in", `All in (${seat.chips})`, left)] : []),
    ],
  };
}

const buyChoice = (stakes: Stakes, chips: number) => ({
  say: "You're out of chips.",
  buttons: [
    {
      id: "buy",
      label:
        stakes.kind === "currency" ? `Get up to ${chips} more from your bag` : `Get ${chips} more`,
      main: true,
      move: { do: "buy" },
    },
  ],
});

const area =
  typeof location === "undefined" ? "" : (new URLSearchParams(location.search).get("area") ?? "");
let view: GameTableView | undefined;
let picked: number[] = [];
let note = "";
let stopping: ReturnType<typeof setTimeout> | undefined;
let slip: Slip | null = null;
/** Another page over the table: the tournaments, or what staff set for the table. */
let page: null | "tournaments" | "house" = null;
/** Opened away from a table, there are only the tournaments. */
let cups: Pick<GameTableView, "tournaments" | "mine" | "isStaff" | "town"> | undefined;
let isMaking = false;
let felt: Felt = "plain";
let sending = false;
let turnEndsAt: number | null = null;
let readableAt = 0;
const chosen: Chosen = { game: "draw-poker", worth: "fun", setups: {} };
let hasPicked = false;
let mode: TableMode = null;
/** To swap a card or throw a die again with; null when that can't be done. */
let bend: Bend | null = null;
let bendFor = "";
const bendOf = (left: number | null): Bend | null => {
  const words = (window as { BEND?: BendWords | null }).BEND;
  return words && left !== null ? { ...words, left } : null;
};
/** The keyboard was on a button of the game, so it comes back to one with the next turn. */
let held = false;
/** What #game shows: the start of a game, a table with or without a seat at it, or how it went. */
let onShow = "";
/** Local currency in the bag, once asked for, or the line that says why not. */
let purse: number | string | undefined;

function button(label: string, id: string, act: () => void, main = false): HTMLButtonElement {
  const node = el("button", main ? "main" : "", label);
  node.type = "button";
  node.id = id;
  node.addEventListener("click", act);
  return node;
}

/** The table's own view, with a picture for each computer player. */
function withFaces<T extends GameView>(game: T, faces: readonly string[]): T {
  const people =
    game.kind === "board"
      ? game.players
      : game.kind === "werewolf"
        ? [...game.players, ...game.waiting]
        : game.seats;
  people
    .filter(({ computer }) => computer)
    .forEach(
      (one) => (one.face = faces[(Number(one.id.split("-").at(-1)) - 1) % faces.length] ?? null),
    );
  return game;
}

function drawSeat(seat: PokerSeatView, game: PokerView): HTMLElement {
  const turn = game.turn === seat.id;
  const face = el("div", "face");
  if (seat.face) face.style.backgroundImage = `url("${encodeURI(seat.face)}")`;
  const cards = el("div", "hand");
  if (typeof seat.cards === "number") {
    for (let i = 0; i < seat.cards; i += 1) cards.append(drawCard(null));
    cards.setAttribute("aria-hidden", "true");
  } else if (seat.in) {
    cards.append(...seat.cards.map((card) => drawCard(card)));
  }
  const doing = turn
    ? "thinking..."
    : seat.away
      ? "not at the screen"
      : seat.said.replace(/\.$/u, "") || (seat.computer ? "computer" : "");
  return el(
    "div",
    `seat${turn ? " turn" : ""}${game.phase !== "between" && !seat.in ? " out" : ""}`,
    face,
    el("b", "", seat.name),
    el("span", "chips", seat.left ? "left" : amount(seat.chips, { kind: "fun", text: null })),
    cards,
    el("small", "", doing),
  );
}

let drawnBoard = "";

/** The cards everybody shares, with a place kept for each that is still to come. */
function drawShared(game: PokerView): HTMLElement[] {
  if (!game.board || (game.phase === "between" && game.board.length === 0)) return [];
  const cards = game.board;
  const before = drawnBoard.startsWith(`${game.hands} `) ? drawnBoard.split(" ").length - 1 : 0;
  drawnBoard = [game.hands, ...cards].join(" ");
  const row = el(
    "div",
    "",
    ...Array.from({ length: 5 }, (_, i) => {
      if (!cards[i]) return el("div", "gap");
      const node = drawCard(cards[i], true);
      if (i >= before) node.classList.add("new");
      return node;
    }),
  );
  row.id = "shared";
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", "On the table");
  return [row];
}

function drawPot(game: PokerView): Node[] {
  if (game.phase !== "between") {
    const clock = el("span", "", PHASES[game.phase]);
    clock.id = "clock";
    return [...drawShared(game), el("strong", "", `${game.pot} in the pot`), clock];
  }
  if (game.won.length === 0) return [el("strong", "", "No cards dealt yet")];
  const takes = game.won.map(({ id, name, chips }) =>
    id === game.me?.id ? `You take ${chips}` : `${name} takes ${chips}`,
  );
  return [
    ...drawShared(game),
    el("strong", "", takes.join(", ")),
    el("span", "", game.won[0]!.with ? `with ${game.won[0]!.with}` : "Everybody else folded"),
  ];
}

/** The reader's own cards; they can be picked while it is their turn to change some. */
function drawMine(game: PokerView): HTMLElement {
  const seat = game.seats.find(({ id }) => id === game.me?.id);
  const hand = el("div", `hand${seat && !seat.in ? " folded" : ""}`);
  hand.id = "mine";
  if (!seat || typeof seat.cards === "number") return hand;
  const picks = game.phase === "draw" && game.turn === seat.id;
  const fresh = game.me!.fresh;
  hand.append(
    ...seat.cards.map((card, i) => {
      if (!picks) return drawCard(card, true);
      if (fresh.length > 0 && !fresh.includes(i)) {
        const kept = drawCard(card, true);
        kept.classList.add("old");
        return kept;
      }
      const node = drawCard(card, true, () => {
        if (picked.includes(i)) picked = picked.filter((spot) => spot !== i);
        else if (fresh.length > 0) picked = [i];
        else if (picked.length < MAX_CHANGE) picked = [...picked, i];
        redraw(render);
      });
      node.id = `card-${i}`;
      node.setAttribute("aria-pressed", String(picked.includes(i)));
      return node;
    }),
  );
  return hand;
}

type Table = NonNullable<GameTableView["table"]>;

/** What the log said when nothing turned; undefined before the first look. */
let toldBefore: string[] | undefined;

/** How many lines at the end of a log weren't in it before. Old lines may have dropped off. */
export function newLines(before: readonly string[], now: readonly string[]): number {
  for (let fresh = 0; fresh < now.length; fresh += 1) {
    const kept = now.slice(0, now.length - fresh);
    if (kept.length <= before.length && kept.every((one, i) => one === before.at(i - kept.length)))
      return fresh;
  }
  return now.length;
}

function drawTable(table: Table): HTMLElement {
  const { view: game } = table;
  const log = el(
    "div",
    "",
    ...game.log.map(({ who, text }) => el("p", "", ...(who ? [el("b", "", who), " "] : []), text)),
  );
  log.id = "log";
  const [felt, top, more] = drawGame(table);
  // The log keeps quiet about a wheel or a reel until it has stopped.
  const told = game.log.map(({ who, text }) => `${who} ${text}`);
  if (felt.classList.contains("spins") && toldBefore) {
    for (const line of [...log.children].slice(told.length - newLines(toldBefore, told))) {
      line.classList.add("late");
    }
  } else toldBefore = told;
  const all = el(
    "div",
    "",
    felt,
    el(
      "aside",
      "",
      ...top,
      el("h2", "", "At the table"),
      drawWatching(table),
      log,
      ...more,
      ...tournamentButton(),
    ),
  );
  all.id = "table";
  all.style.setProperty("--gone", felt.style.getPropertyValue("--gone") || "0ms");
  return all;
}

/** Who looks on, for those who play. */
function drawWatching({ watching }: Pick<Table, "watching">): HTMLElement {
  const line = el("p", "quiet", watching.length > 0 ? `Watching: ${watching.join(", ")}` : "");
  line.id = "watching";
  line.hidden = watching.length === 0;
  return line;
}

function turnTo(next: typeof page): void {
  page = next;
  note = "";
  isMaking = false;
  felt = view?.house.felt ?? "plain";
  redraw(render);
  byId("game").scrollTop = 0;
  // The button that led here is gone.
  if (document.activeElement === document.body) {
    document.querySelector<HTMLElement>("#game :is(button,input)")?.focus({ preventScroll: true });
  }
}

/** Nothing to press when no tournament is on, unless the reader can set one up. */
const tournamentButton = (): HTMLButtonElement[] =>
  view && (view.tournaments.length > 0 || view.isStaff)
    ? [button("Tournaments", "to-tournaments", () => turnTo("tournaments"))]
    : [];

/** The matches the reader has to play, with a button to start each here. */
const drawDue = (): HTMLElement[] =>
  (view?.mine ?? []).map(({ id, tournament, game, others, isOn }) => {
    const title = titleOf(game);
    if (isOn) return el("p", "due", `${tournament}: ${others} is at another table for your match.`);
    const start = button(
      "Start it here",
      `match-${id}`,
      () => void post("start", { match: id }),
      true,
    );
    return el(
      "div",
      "due acts",
      el("p", "", `${tournament}: you play ${title} against ${others}.`),
      start,
    );
  });

/** The game itself, and what goes above and below the talk at the table. */
function drawGame(table: Table): [felt: HTMLElement, top: HTMLElement[], more: HTMLElement[]] {
  const { view: game, stakes, rules } = table;
  const id = table.game as BoardGameId;
  if (game.kind === "poker") {
    const how = game.board ? [drawHow(holdemHow())] : [];
    return [drawPoker(game, table), [], [...drawPokerHelp(table.slip), ...how]];
  }
  if (game.kind === "board") {
    const felt = drawBoardFelt(id, game, stakes, note, {
      rules,
      send: (move) => void send(move),
      hint: (text) => {
        note = text;
        redraw(render);
      },
    });
    return [felt, [], [drawHow(boardHow(id, rules))]];
  }
  const again = (): void => {
    note = "";
    redraw(render);
  };
  const page = {
    press: ({ move, path }: TableButton) => void send(move!, path),
    pick(places: number[]) {
      picked = places;
      again();
    },
    mode(next: TableMode) {
      mode = next;
      again();
    },
  };
  const stands = stakes.kind === "fun" ? [] : [drawStanding(table.slip)];
  if (game.kind === "twenty-one") {
    const felt = drawTwentyOne(game, { mode, bend, stakes, rules }, note, page);
    holdDeal(felt);
    return [felt, [], [...stands, drawWorth(), drawHow(twentyOneHow(rules, bend))]];
  }
  if (game.kind === "liars-dice") {
    const felt = drawLiars(game, { picked, mode, bend, stakes, rules }, note, page);
    holdDeal(felt);
    return [felt, [], [...stands, drawHow(liarsHow(rules, stakes, bend))]];
  }
  if (game.kind === "crown-and-anchor") {
    const felt = drawAnchor(game, { picked, mode, bend, stakes, rules }, note, page);
    holdDeal(felt);
    return [felt, [], [...stands, drawHow(anchorHow(rules, bend))]];
  }
  if (game.kind === "darts") {
    const felt = drawDarts(game, { mode, stakes, rules }, note, page);
    return [felt, [], [...stands, drawHow(dartsHow(rules, stakes))]];
  }
  if (game.kind === "arm-wrestling") {
    const felt = drawArms(game, { mode, stakes, rules }, note, { ...page, push: sendPush });
    return [felt, [], [...stands, drawHow(armHow(rules, stakes))]];
  }
  if (game.kind === "tarot") {
    const cards = { press: page.press, again };
    const felt = drawTarot(game, table.id, note, cards);
    const staff = table.stack ? [drawStack(table.stack, cards)] : [];
    return [felt, [], [...staff, drawHow(tarotHow(rules))]];
  }
  if (game.kind === "hearts-game") {
    const felt = drawHearts(game, { picked, mode, stakes, rules }, note, page);
    holdDeal(felt);
    return [felt, [], [...stands, drawHow(heartsHow(rules, stakes))]];
  }
  if (game.kind === "dominoes") {
    const felt = drawDominoes(game, { picked, mode, stakes, rules }, note, page);
    holdDeal(felt);
    return [felt, [], [...stands, drawHow(dominoesHow(rules, stakes))]];
  }
  if (game.kind === "werewolf") {
    const secret = table.secret && !isBlocked(table.secret.with) ? table.secret : null;
    const felt = drawWerewolf(game, { picked, mode, rules, secret }, note, {
      ...page,
      whisper: (line) => post("whisper", { table: table.id, line }),
    });
    return [felt, [], [...stands, drawHow(werewolfHow(rules))]];
  }
  if (game.kind === "roulette") {
    const felt = drawRoulette(game, { picked, stakes, rules }, note, page);
    holdDeal(felt);
    return [felt, [], [...stands, drawHow(rouletteHow(rules))]];
  }
  if (game.kind === "slots") {
    const felt = drawSlots(game, { rules, stakes }, note, page);
    // The buttons come back when the reels have stopped.
    clearTimeout(stopping);
    if (spinLeft() > 0) stopping = setTimeout(() => redraw(render), spinLeft() + 20);
    return [felt, [], [...stands, drawPays(rules), drawHow(slotsHow(rules))]];
  }
  if (game.kind === "raffle") {
    const felt = drawRaffle(game, { mode, stakes, rules }, note, page);
    return [felt, [], [...stands, drawHow(raffleHow(rules, stakes))]];
  }
  const felt = drawFarkle(game, { picked, mode, bend, stakes, rules }, note, page);
  const how = drawHow(farkleHow(rules, stakes, bend));
  return [felt, [drawScores(rules)], [...stands, how]];
}

/** Whoever blocked somebody in chat isn't written to by them here either. */
function isBlocked(name: string): boolean {
  try {
    const names: unknown = JSON.parse(localStorage.getItem("mt_rp_blocked") ?? "[]");
    return Array.isArray(names) && names.includes(name);
  } catch {
    return false;
  }
}

const holdemHow = (): string[] => [
  "Everybody gets two cards. Five more come face up on the table for all to use: three, then one, then one.",
  "Your hand is the best five cards out of those seven.",
  "The two players after the dealer put in 1 and 2 chips before they see their cards. Then there are bets, and again each time cards come on the table.",
  "Call to put in as much as the others, raise to ask for more, or fold and lose what you put in.",
  "The best hand takes the pot. If everybody else folds, you don't have to show yours.",
];

function drawPoker(game: PokerView, { stakes, rules, game: id }: Table): HTMLElement {
  const chips = Number(ruleOf(id as GameId, { rules }, "chips"));
  const { say, buttons } = choices(game, picked, stakes, { bend, chips });
  const seat = game.seats.find(({ id }) => id === game.me?.id);
  const others = el("div", "", ...seatsAround(game).map((one) => drawSeat(one, game)));
  others.id = "others";
  const pot = el("div", "", ...drawPot(game));
  pot.id = "pot";
  const acts = el(
    "div",
    "acts",
    ...buttons.map(({ id, label, main, move, path, off }) => {
      const node = button(label, id, () => void send(move!, path), main);
      node.disabled = off === true;
      return node;
    }),
  );
  const line = el("p", note ? "note" : "", note || say);
  line.setAttribute("aria-live", "polite");
  const me = el(
    "div",
    "",
    ...(seat
      ? [
          el(
            "p",
            "who",
            el("b", "", `${seat.name} (you)`),
            el("span", "chips", amount(seat.chips, { kind: "fun", text: null })),
          ),
          drawMine(game),
        ]
      : []),
    line,
    acts,
  );
  me.id = "me";
  const felt = el("div", game.board ? "holdem" : "", others, pot, me);
  felt.id = "felt";
  holdDeal(felt);
  return felt;
}

/** Nobody deals or throws again over the last cards or dice before they can be read. */
function holdDeal(felt: HTMLElement): void {
  const deal = felt.querySelector<HTMLButtonElement>("#deal,#next");
  if (deal && Date.now() < readableAt) deal.disabled = true;
}

function drawPokerHelp(slip: Slip): HTMLElement[] {
  const ranks = el("details", "", el("summary", "", "What beats what"));
  ranks.id = "ranks";
  const order = [
    "Straight flush",
    "Four of a kind",
    "Full house",
    "Flush",
    "Straight",
    "Three of a kind",
    "Two pairs",
    "One pair",
    "High card",
  ];
  ranks.append(el("ol", "", ...order.map((name) => el("li", "", name))));
  return [drawStanding(slip), ranks];
}

function drawStanding(slip: Slip): HTMLElement {
  const stands = el("details", "", el("summary", "", "Who's up and who's down"));
  stands.id = "standing";
  stands.append(drawSlip(slip));
  return stands;
}

function drawSlip(one: Slip): HTMLElement {
  const row = (left: string, right: string) => el("p", "", el("span", "", left), right);
  return el(
    "div",
    "slip",
    ...one.seats.map(({ name, balance }) => row(name, standing(balance, one))),
    ...(one.stakes.kind === "fun" ? [] : [el("hr")]),
    ...one.debts.map((debt) => row(debtLine(debt, one), "")),
    ...(one.stakes.kind !== "fun" && one.debts.length === 0
      ? [el("p", "", "Nobody owes anything.")]
      : []),
  );
}

function drawSettled(one: Slip): HTMLElement {
  const paper = drawSlip(one);
  const copy = button("Copy", "copy", () => {
    const text = slipLines(one).join("\n");
    const select = () => {
      getSelection()?.selectAllChildren(paper);
      copy.textContent = "Selected, press Ctrl+C";
    };
    // The game may not let this page use the clipboard; then the slip is selected instead.
    navigator.clipboard?.writeText(text).then(() => (copy.textContent = "Copied"), select) ??
      select();
  });
  const back = button(
    view?.table ? "Back to the table" : "Start a new table",
    "done",
    () => {
      slip = null;
      redraw(render);
    },
    true,
  );
  return el(
    "section",
    "panel",
    el("h2", "", one.stakes.paid && one.debts.length === 0 ? "How it stands" : "Settle up"),
    paper,
    el("p", "", slipAdvice(one)),
    el("div", "acts", copy, back),
  );
}

function drawNew(): HTMLElement {
  const currency = view?.currency ?? null;
  const { house, games, hasHouse, paysItself, isStaff } = view!;
  chosen.hasHouse = hasHouse;
  keepToHouse(chosen, house, games, currency !== null);
  if (chosen.worth === "currency" && purse === undefined) void askPurse();
  const last = view?.last && isWorthShowing(view.last) ? view.last : null;
  return drawStart({
    chosen,
    currency,
    purse,
    note,
    house,
    games,
    paysItself,
    first: drawDue(),
    changed() {
      hasPicked = true;
      note = "";
      if (chosen.worth === "currency" && typeof purse !== "number") void askPurse();
      redraw(render);
    },
    start: () => void startTable(),
    other: [
      ...(isStaff ? [button("Table rules", "to-house", () => turnTo("house"))] : []),
      ...tournamentButton(),
    ],
    more: last
      ? [
          button("See your last table", "last-table", () => {
            slip = last;
            redraw(render);
          }),
        ]
      : [],
  });
}

/** The page over the table that is open now. */
function drawPage(): HTMLElement {
  if (page === "house" && view) {
    return drawHouse({
      ...{ house: view.house, town: view.town, currency: view.currency, felt, note },
      pickFelt(next) {
        felt = next;
        document.body.dataset.felt = next;
      },
      save: (house) => void saveHouse(house),
      close: () => turnTo(null),
    });
  }
  return drawTournaments({
    ...(cups ?? view!),
    ...{ games: (cups ?? view!).town, note, isMaking },
    make(on) {
      isMaking = on;
      note = "";
      redraw(render);
      if (on) byId("cup-name").focus();
    },
    changed: () => redraw(render),
    act: (body) => void actOnTournament(body),
    ...(view ? { back: () => turnTo(null) } : {}),
  });
}

async function saveHouse(house: TableHouse): Promise<void> {
  if (await post("house", { house })) turnTo(null);
}

async function actOnTournament(body: Record<string, unknown>): Promise<void> {
  if (sending) return;
  sending = true;
  const answer = await postScreen<NonNullable<typeof cups>>("/chat/game-table/tournament", body);
  sending = false;
  note = answer.ok ? "" : answer.message;
  if (answer.ok) {
    if (body.do === "create") isMaking = false;
    if (view) Object.assign(view, answer.body);
    else cups = answer.body;
    tellOthers();
  }
  redraw(render);
}

/** Let the other screens in the room look again. */
const tellOthers = (): void =>
  void wa()
    ?.event?.broadcast?.(CHANGED, null)
    ?.catch?.(() => {});

/** Whoever plays in the board game that is on can't just get up. */
const isGivingUp = ({ phase, players, me }: BoardView): boolean =>
  phase === "playing" && players.some(({ id }) => id === me);

/** The button in the corner: how the reader gets out from here, if they sit at the table. */
function wayOut({ view: game }: Table): string | null {
  if (game.kind === "board") {
    if (!game.me) return null;
    return isGivingUp(game) ? "Give up" : "Leave";
  }
  if (game.kind !== "poker") return game.me ? "Leave" : null;
  const me = game.seats.find(({ id }) => id === game.me?.id);
  if (!me) return null;
  return me.in && game.phase !== "between" ? "Fold and leave" : "Leave";
}

/** What a table is about: its stakes, or the match that is played at it. */
function aboutLine({ match, stakes, game }: Table): string {
  if (!match) return gameKind(game)?.hasNoWinner ? "" : stakesLine(stakes, game);
  const rounds = view?.tournaments.find(({ name }) => name === match.name)?.rounds;
  const round = rounds?.[match.round - 1]
    ? roundName(match.round - 1, rounds).toLowerCase()
    : `round ${match.round}`;
  if (match.winner) return `${match.name}, ${round}: ${match.winner} won`;
  const wins = match.wins > 1 ? `, first to win ${match.wins}` : "";
  return `${match.name}, ${round}${wins}`;
}

function render(): void {
  useDeck(view?.table?.deck);
  document.body.dataset.felt = page === "house" ? felt : (view?.house.felt ?? "plain");
  if (page) {
    byId("title").textContent = area ? (view?.table?.title ?? "Game table") : "Game tables";
    byId("stakes").replaceChildren();
    byId("leave").hidden = true;
    byId("game").replaceChildren(drawPage());
    document.body.dataset.state = "ok";
    return;
  }
  if (!view) return;
  const { table } = view;
  byId("title").textContent = table?.title ?? view.house.name ?? "Game table";
  const house = table ? houseLine(table.game, table) : "";
  byId("stakes").replaceChildren(
    el("span", "house", house && `${house}. `),
    table ? aboutLine(table) : "",
  );
  // On a small screen the house rules make way once they have been read; the rules below have them.
  byId("stakes").classList.toggle("seated", Boolean(table?.view.me));
  const leave = byId<HTMLButtonElement>("leave");
  const out = table && wayOut(table);
  leave.hidden = !out || slip !== null;
  leave.textContent = out;
  const active = document.activeElement;
  if (active && active !== document.body)
    held =
      active.closest(
        ".acts,#thrown,#mine,#hands,#cloth,#bidding,#board.mancala,#board.backgammon,#reading",
      ) !== null;
  const log = document.getElementById("log");
  const scrolled = log ? log.scrollHeight - log.scrollTop - log.clientHeight > 30 : false;
  const top = log?.scrollTop ?? 0;
  const talk = document.getElementById("talk");
  const talkTop =
    talk && talk.scrollHeight - talk.scrollTop - talk.clientHeight > 30 ? talk.scrollTop : null;
  const feltTop = document.getElementById("felt")?.scrollTop ?? 0;
  byId("game").replaceChildren(slip ? drawSettled(slip) : table ? drawTable(table) : drawNew());
  // A phone was scrolled down to pick a game or to take a seat: the table starts at its top.
  const shows = slip ? "slip" : table ? `${table.id} ${Boolean(table.view.me)}` : "new";
  if (shows !== onShow) byId("game").scrollTop = 0;
  onShow = shows;
  // A match is only for those who are in it.
  if (table?.match && !table.match.canSit) document.getElementById("sit")?.remove();
  document.body.dataset.state = "ok";
  const lines = document.getElementById("log");
  if (lines) lines.scrollTop = scrolled ? top : lines.scrollHeight;
  const talkNow = document.getElementById("talk");
  if (talkNow) talkNow.scrollTop = talkTop ?? talkNow.scrollHeight;
  const drawnFelt = document.getElementById("felt");
  if (drawnFelt) drawnFelt.scrollTop = feltTop;
  // A button that did its job is gone; the keyboard goes to the next one.
  if (held && document.hasFocus()) {
    queueMicrotask(() => {
      if (document.activeElement !== document.body) return;
      const next = [
        ".acts .main:enabled",
        "#thrown button",
        "#hands button",
        "#mine button",
        "#cloth button:enabled",
        "#board.mancala button",
        ".acts button:enabled",
      ];
      next
        .map((which) => document.querySelector<HTMLElement>(which))
        .find(Boolean)
        ?.focus({ preventScroll: true });
    });
  }
  tick();
}

function tick(): void {
  const clock = document.getElementById("clock");
  const game = view?.table?.view;
  if (!clock || !game || turnEndsAt === null) return;
  const left = Math.max(0, Math.ceil((turnEndsAt - Date.now()) / 1000));
  if (game.kind === "poker") {
    const isQuick = game.seats.find(({ id }) => id === game.turn)?.computer;
    clock.textContent = `${PHASES[game.phase]}${isQuick ? "" : `, ${left} seconds left`}`;
  } else if (game.kind === "farkle") farkleClock(game, left);
  else if (game.kind === "twenty-one") twentyOneClock(game, left);
  else if (game.kind === "liars-dice") liarsClock(game, left);
  else if (game.kind === "crown-and-anchor" || game.kind === "roulette") bankClock(left);
  else if (game.kind === "darts") dartsClock(game, left);
  else if (game.kind === "arm-wrestling") return;
  else if (isPoints(game)) pointsClock(game, left);
  else if (game.kind === "werewolf") werewolfClock(left + game.laterMs / 1000);
  // Nobody needs a clock ticking over a chess board until it is nearly out.
  else if (left <= 60) clock.textContent = `${left} seconds left`;
}

const isOneWinner = (
  game: GameView | undefined,
): game is FarkleView | LiarsView | DartsView | ArmView =>
  game !== undefined && ["farkle", "liars-dice", "darts", "arm-wrestling"].includes(game.kind);

/** Somebody the reader would leave behind. Nobody minds leaving the computer. */
const isStillThere = ({ computer, left }: { computer: boolean; left: boolean }): boolean =>
  !computer && !left;

const isMyThrow = ({ turn, me, dice, isBust }: FarkleView): boolean =>
  me !== null && turn === me.id && dice.length > 0 && !isBust;

const isPoints = (game: GameView): game is PointsView =>
  game.kind === "hearts-game" || game.kind === "dominoes";

/** Cards or dice lie open that the next deal or throw takes away. */
const isBetweenHands = (game: GameView | undefined): boolean =>
  game?.kind === "liars-dice" || (game && isPoints(game))
    ? game.phase === "shown"
    : (game?.kind === "poker" ||
        game?.kind === "twenty-one" ||
        game?.kind === "crown-and-anchor" ||
        game?.kind === "roulette") &&
      game.phase === "between";

/** All there is to see at a table of werewolf, but for the clock. */
const werewolfShown = (game: GameView | undefined, secret: SecretTalk | null | undefined): string =>
  JSON.stringify([game?.kind === "werewolf" ? { ...game, laterMs: 0 } : game, secret]);

/** What can change without a move at the table. */
const roundIt = ({ house, games, tournaments, mine }: GameTableView): string =>
  JSON.stringify([house, games, tournaments, mine]);

/** Takes in how the table stands, and draws it unless it is what was there already. */
function show(next: GameTableView): boolean {
  const [was, is] = [view?.table, next.table];
  nameMoney(next.currency);
  if (is) withFaces(is.view, is.faces);
  // Answers can come back out of order.
  if (was && is && was.id === is.id && is.move < was.move) return false;
  const [before, after] = [was?.view, is?.view];
  if (was?.id !== is?.id || before?.step !== after?.step) {
    picked = after?.kind === "farkle" && isMyThrow(after) ? onlyChoice(after.dice) : [];
    mode = null;
    // A line about a piece says nothing about the next turn.
    if (after?.kind !== "poker") note = "";
  }
  if (after?.kind === "board") {
    boardChanged(before?.kind === "board" && was?.id === is?.id ? before : undefined, after);
  }
  if (before && after && !isBetweenHands(before) && isBetweenHands(after)) {
    const wait = after.kind === "crown-and-anchor" ? READ_DICE_MS : READ_MS;
    readableAt = Date.now() + wait;
    setTimeout(() => redraw(render), wait);
  }
  // Whoever got up while cards were out still sees their slip change.
  if (slip && !slip.closed) slip = is?.slip ?? next.last ?? slip;
  // The table closed under somebody who sat at it: show how it ended.
  if (before?.me && !is && next.last && isWorthShowing(next.last)) slip = next.last;
  const isPulling =
    before?.kind === "arm-wrestling" &&
    after?.kind === "arm-wrestling" &&
    was?.id === is?.id &&
    slip === null &&
    isSameBout(before, after);
  const same =
    view !== undefined &&
    was?.id === is?.id &&
    // What is done at night isn't counted, and a computer player's turn may bring nothing new.
    (after?.kind === "werewolf"
      ? werewolfShown(before, was?.secret) === werewolfShown(after, is?.secret)
      : was?.move === is?.move) &&
    // Somebody in the middle of a hand doesn't need the page drawn again for this.
    ((is !== null && page === null) || roundIt(view) === roundIt(next));
  view = next;
  turnEndsAt = is && is.turnLeftMs !== null ? Date.now() + is.turnLeftMs : null;
  if (isPulling) {
    // Whatever moves there is moved without drawing it anew.
    armSeen(after);
    document.getElementById("watching")?.replaceWith(drawWatching(is!));
    return true;
  }
  const draws = !same || document.body.dataset.state !== "ok";
  if (draws) redraw(render);
  else if (is) document.getElementById("watching")?.replaceWith(drawWatching(is));
  if (is) void askBend(is);
  if (is && was?.id === is.id && before?.kind === "board" && after?.kind === "board") {
    if (after.games === before.games && after.last.join() !== before.last.join()) {
      slideLast(is.game as BoardGameId, after);
    }
  }
  return draws;
}

/** As far as somebody would come to sit down as well. */
const NEAR_PX = 10 * 32;

/** Whoever starts a game with nobody around would wait for an opponent who never comes. */
async function lookAround(): Promise<void> {
  const game = wa();
  if (!game?.players?.list) return;
  try {
    await game.players.configureTracking({ players: true, movement: true });
    const me = await game.player.getPosition();
    const others = [...game.players.list()] as Array<{
      uuid?: string;
      position: { x: number; y: number };
    }>;
    chosen.isAlone = !others.some(
      ({ uuid, position: { x, y } }) =>
        !uuid?.startsWith("npc:") && Math.hypot(x - me.x, y - me.y) <= NEAR_PX,
    );
  } catch {
    // Then it starts as if there were others.
    return;
  }
  // What they already picked stays.
  if (chosen.isAlone && Object.keys(chosen.setups).length <= 1 && !hasPicked) {
    chosen.setups = {};
    if (view && !view.table) redraw(render);
  }
}

const query = `?area=${encodeURIComponent(area)}`;
let ending: ReturnType<typeof setTimeout> | undefined;

/** Away from a table: only the tournaments. */
async function loadCups(): Promise<void> {
  const read = await askScreen<NonNullable<typeof cups>>("/chat/game-table/tournaments.json");
  if (sending) return;
  if (!read.ok) {
    if (!cups) showScreenMessage(["Tournaments", read.message], () => void load());
    return;
  }
  if (JSON.stringify(cups) === JSON.stringify(read.body)) return;
  cups = read.body;
  redraw(render);
}

const NO_ANSWER = "The table isn't answering. It comes back by itself.";

async function load(): Promise<void> {
  if (sending) return;
  if (!area) return loadCups();
  const read = await fetchScreen<GameTableView>(`/chat/game-table.json${query}`);
  if (sending) return;
  if (read.state === "ok") {
    const wasLost = note === NO_ANSWER;
    if (wasLost) note = "";
    show(read.body);
    if (wasLost) redraw(render);
    // Ask again just after the turn runs out, so that the server plays it.
    clearTimeout(ending);
    if (turnEndsAt !== null) {
      ending = setTimeout(() => void load(), turnEndsAt - Date.now() + 300);
    }
  } else if (!view || read.state === "signed_out") {
    showScreenMessage(
      read.state === "signed_out"
        ? ["You're signed out", "Reload the game to sign in again."]
        : ["The table isn't answering", "Try again in a minute."],
      read.state === "signed_out" ? undefined : () => void load(),
    );
  } else if (note !== NO_ANSWER) {
    // The table stays as it was last seen, which looks as if the others had stopped.
    note = NO_ANSWER;
    redraw(render);
  }
}

const isNight = (game: GameView | undefined): boolean =>
  game?.kind === "werewolf" && game.phase === "night";
/** Sitting down and leaving can be seen by all, at night too. */
const comesOrGoes = (body: { move?: { do?: unknown } }): boolean =>
  body.move?.do === "sit" || body.move?.do === "leave";

async function post(path: string, body: object): Promise<boolean> {
  if (sending) return false;
  sending = true;
  note = "";
  const answer = await postScreen<GameTableView & { mind?: number }>(`/chat/game-table/${path}`, {
    area,
    ...body,
  });
  sending = false;
  let isDrawn = false;
  if (answer.ok) {
    if (answer.body.mind !== undefined) bend = bendOf(answer.body.mind);
    const before = view?.table?.view;
    isDrawn = show(answer.body);
    const after = view?.table?.view;
    // The others would be told whose screen it came from.
    const isSecret = isNight(before) && isNight(after) && !comesOrGoes(body);
    if (!isSecret) tellOthers();
  } else {
    note = answer.message;
  }
  // Drawing twice would cut short how the cards come in.
  if (!isDrawn) redraw(render);
  if (!answer.ok) await load();
  return answer.ok;
}

async function send(move: Record<string, unknown>, path = "move"): Promise<void> {
  const table = view?.table;
  if (!table) return;
  const leaves = move.do === "leave";
  if ((await post(path, { table: table.id, move })) && leaves) {
    const left = view?.table?.slip ?? view?.last ?? null;
    slip = left && isWorthShowing(left) ? left : null;
    redraw(render);
  }
}

/** What the reader's hand does in arm wrestling, and the last of it that was sent. */
let isPushing = false;
let isSendingPush = false;

/**
 * One at a time, in order: letting go is never lost because the push was still on its way. It is
 * always sent, because a new round and running out of breath end a push without a word from here.
 */
async function sendPush(isOn: boolean): Promise<void> {
  isPushing = isOn;
  if (isSendingPush) return;
  isSendingPush = true;
  let sent: boolean;
  do {
    sent = isPushing;
    await send({ do: "push", on: sent });
  } while (sent !== isPushing);
  isSendingPush = false;
}

async function startTable(): Promise<void> {
  const typed = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value;
  const what = whatToSend(chosen, typed("words") ?? "", typed("each") ?? "");
  if (typeof what === "string") {
    note = what;
    redraw(render);
  } else await post("start", what);
}

const canBeBent = (game: GameView) =>
  game.kind === "poker" ||
  game.kind === "farkle" ||
  game.kind === "twenty-one" ||
  game.kind === "liars-dice" ||
  game.kind === "crown-and-anchor";

/** Once a game, for somebody who plays it: what they have to swap a card or throw a die again with. */
async function askBend({ id, view: game }: Table): Promise<void> {
  // Only the games that have something to swap or throw again.
  if (!canBeBent(game)) return;
  if (!game.me || (game.kind === "poker" && game.board)) return;
  const asked = `${id} ${game.kind === "poker" ? game.hands : game.games}`;
  if (bendFor === asked) return;
  bendFor = asked;
  const read = await postScreen<{ mind: number | null }>("/chat/game-table/mind", { area });
  if (bendFor !== asked) return;
  const before = bend?.left;
  bend = read.ok ? bendOf(read.body.mind) : null;
  if (bend?.left !== before) redraw(render);
}

async function askPurse(): Promise<void> {
  const read = await postScreen<{ purse: number }>("/chat/game-table/purse", { area });
  purse = read.ok ? read.body.purse : read.message;
  redraw(render);
}

if (typeof document !== "undefined" && document.getElementById("game")) {
  setTableLook((window as { TABLE_LOOK?: TableLook }).TABLE_LOOK ?? PLAIN_LOOK);
  closeOnEscape();
  if (!area) page = "tournaments";
  showScreenMessage(["Pulling up a chair...", "One moment."]);
  byId("leave").addEventListener("click", () => {
    const game = view?.table?.view;
    const isIn =
      ((isOneWinner(game) || (game && isPoints(game))) && game.me?.isPlaying === true) ||
      (game?.kind === "twenty-one" && isInRound(game));
    const isRunning =
      game?.kind === "raffle" && game.me?.isHost && game.phase === "open" && game.tickets > 0;
    if (game?.kind === "werewolf" && game.me?.isPlaying) mode = "leave";
    else if (isRunning || (isIn && game.seats.filter(isStillThere).length > 1)) mode = "leave";
    else if (game?.kind === "board" && isGivingUp(game)) askToGiveUp();
    else return void send({ do: "leave" });
    note = "";
    redraw(render);
    byId("stay").focus({ preventScroll: true });
  });
  void load();
  setInterval(() => void load(), POLL_MS);
  setInterval(() => {
    const game = view?.table?.view;
    if (game?.kind === "arm-wrestling" && game.isOn && !document.hidden) void load();
  }, ARM_POLL_MS);
  setInterval(() => {
    if (isNight(view?.table?.view)) void load();
  }, NIGHT_POLL_MS);
  setInterval(tick, 1_000);
  void wa()
    ?.onInit?.()
    ?.then?.(() => {
      void lookAround();
      wa()
        ?.event?.on?.(CHANGED)
        ?.subscribe?.(() => void load());
    })
    ?.catch?.(() => {});
}
