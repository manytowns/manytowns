/**
 * In-game table browser module: slot machines, drawn at the game table (rp-game-table.ts).
 * Everybody at the table has a machine of their own. The server stops the reels; what lies on
 * them and what it pays is here, for both of them, and so is what a machine pays back.
 */
import { money } from "./rp-money.ts";
import type { Stakes, TableButton, TableLine } from "./rp-game-table.ts";
import { amount } from "./rp-playing-cards.ts";
import { el } from "./rp-screen.ts";
import { ruleOf, type Rules } from "./rp-table-games.ts";
import { drawPicture, drawSvg, named } from "./rp-table-look.ts";

/** What is on the reels. A game can give them other names and pictures. */
export const REEL = ["cherry", "lemon", "clover", "bell", "star", "seven"] as const;
/** How many of the 20 stops of each reel show it. */
export const STOPS = [6, 4, 4, 3, 2, 1] as const;
const CHERRY = 0;
export const REELS = 3;
export const MOST_BET = 3;
/** What two cherries pay for each chip. */
const TWO_CHERRIES = 2;
/** What three of a kind pay for each chip, by how much the machine pays back of every 100. */
const THREES: Record<number, readonly number[]> = {
  85: [5, 8, 12, 20, 80, 250],
  93: [5, 10, 15, 30, 80, 250],
  98: [5, 10, 18, 30, 80, 500],
};

export const reelName = (place: number): string => named(REEL[place]!);
const backOf = (rules: Rules): number => Number(ruleOf("slots", { rules }, "back"));

/** Chips that come out for each chip that went in. */
export function paysOut(reels: readonly number[], back: number): number {
  const [first] = reels;
  if (reels.every((one) => one === first)) return THREES[back]![first!]!;
  return reels.filter((one) => one === CHERRY).length === 2 ? TWO_CHERRIES : 0;
}

/** The most that can come out for one chip. */
export const mostOut = (back: number): number => Math.max(...THREES[back]!);
/** What lies on the reels when they pay. */
export const winWords = (reels: readonly number[]): string =>
  reels.every((one) => one === reels[0])
    ? `three times ${reelName(reels[0]!)}`
    : `two times ${reelName(CHERRY)}`;

export interface SlotsSeatView {
  id: string;
  name: string;
  face: string | null;
  computer: boolean;
  chips: number;
  /** Times they pulled the lever. */
  spins: number;
  /** Where the reels stopped, as places in REEL; null before the first time. */
  reels: number[] | null;
  bet: number;
  /** Chips that came out the last time. */
  out: number;
  left: boolean;
}

export interface SlotsView {
  kind: "slots";
  /** Everybody's pulls together. */
  games: number;
  step: number;
  seats: SlotsSeatView[];
  me: { id: string } | null;
  /** The most chips one pull can take. */
  most: number;
  hasFreeSeat: boolean;
  log: TableLine[];
}

const chipsLine = (chips: number): string => amount(chips, { kind: "fun", text: null });
const mineOf = ({ seats, me }: SlotsView): SlotsSeatView | undefined =>
  seats.find(({ id }) => id === me?.id);

/** What the table was set up with. */
export interface SlotsTable {
  rules: Rules;
  stakes: Stakes;
}

/** What the reader can do now, and the line above the buttons. */
export function slotsChoices(
  view: SlotsView,
  { rules, stakes }: SlotsTable,
): { say: string; buttons: TableButton[] } {
  const mine = mineOf(view);
  const chips = Number(ruleOf("slots", { rules }, "chips"));
  const isCurrency = stakes.kind === "currency";
  if (!mine) {
    if (!view.hasFreeSeat) return { say: "You're watching. Every machine is taken.", buttons: [] };
    return {
      say: "You're watching.",
      buttons: [
        {
          id: "sit",
          label: isCurrency ? `Take a machine with up to ${money(chips)}` : "Take a machine",
          main: true,
          move: { do: "sit" },
        },
      ],
    };
  }
  const { spins } = mine;
  if (mine.chips === 0) {
    return {
      say: "You're out of chips.",
      buttons: [
        {
          id: "buy",
          label: isCurrency ? `Get up to ${chips} more from your bag` : `Get ${chips} more`,
          main: true,
          move: { do: "buy" },
        },
      ],
    };
  }
  return {
    say: spins ? "" : view.most > 1 ? "The more chips you put in, the more a win pays." : "",
    buttons: Array.from({ length: Math.min(view.most, mine.chips) }, (_, i) => ({
      id: `spin-${i + 1}`,
      label: i ? String(i + 1) : "Spin for 1",
      spoken: `Spin for ${chipsLine(i + 1)}`,
      main: i + 1 === Math.min(mine.bet || 1, mine.chips, view.most),
      move: { do: "spin", bet: i + 1, spins },
    })),
  };
}

/** The line over the reels once they have stopped. */
export function slotsResult({ reels, bet, out }: SlotsSeatView): { title: string; about: string } {
  if (!reels) return { title: "", about: "" };
  // Getting back less than went in is never called a win; here that can't happen.
  if (!out) return { title: "Nothing", about: `You put in ${bet}` };
  return { title: `${chipsLine(out)} come out`, about: `${winWords(reels)}, for ${bet}` };
}

const STAR = "M30 8l6 16h17L39 34l5 17-14-10-14 10 5-17L7 24h17z";
/** Drawn in a square of 60. */
const DRAWINGS: Record<(typeof REEL)[number], string> = {
  cherry:
    '<path class="line" d="M20 38C22 24 30 14 42 9c-2 12-1 20 1 28"/><path class="green" d="M42 9c-8-3-15 0-19 6 8 3 15 1 19-6z"/><circle class="red" cx="19" cy="43" r="9"/><circle class="red" cx="42" cy="43" r="9"/>',
  lemon:
    '<path class="gold" d="M8 32c2-3 4-4 6-7 6-9 24-13 33-2 2 3 3 4 6 5-2 3-3 4-5 7-6 10-24 14-34 3-2-3-3-4-6-6z"/>',
  clover:
    '<path class="green" d="M30 31c-4-4-9-7-9-12 0-6 7-7 9-2 2-5 9-4 9 2 0 5-5 8-9 12zM30 31c-4 4-7 9-12 9-6 0-7-7-2-9-5-2-4-9 2-9 5 0 8 5 12 9zM30 31c4-4 7-9 12-9 6 0 7 7 2 9 5 2 4 9-2 9-5 0-8-5-12-9z"/><path class="line" d="M30 31c0 9 2 15 7 20"/>',
  bell: '<path class="gold" d="M27 12a3 3 0 0 1 6 0c9 2 11 9 11 18 0 6 2 9 5 12H11c3-3 5-6 5-12 0-9 2-16 11-18z"/><circle class="dark" cx="30" cy="47" r="5"/>',
  star: `<path class="blue" d="${STAR}"/>`,
  seven: '<path class="red" d="M12 11h37v9C38 29 33 39 32 51H19c1-12 7-21 17-29H20v5h-8z"/>',
};

const drawReelSymbol = (place: number): Element =>
  drawPicture("symbol", `reel-${REEL[place]}`) ?? drawSvg(60, DRAWINGS[REEL[place]!], "symbol");

/** As long as the last reel turns in the style sheet. */
const SPIN_MS = 1_300;
let drawnSpins: number | undefined;
let spunAt = 0;

/** How long the reader's own reels still turn. */
export const spinLeft = (): number => Math.max(0, spunAt + SPIN_MS - Date.now());

function drawReels(reels: readonly number[] | null, isMine: boolean): HTMLElement {
  const shown = reels ?? [REEL.length - 1, REEL.length - 1, REEL.length - 1];
  const row = el(
    "div",
    "reels",
    ...shown.map((place) => {
      // The strip runs past before it stops. Only the last one says what it is.
      const strip = isMine ? [...REEL.keys(), place] : [place];
      return el("div", "reel", el("div", "strip", ...strip.map(drawReelSymbol)));
    }),
  );
  if (isMine) row.id = "reels";
  row.setAttribute("role", "img");
  row.setAttribute("aria-label", reels ? reels.map(reelName).join(", ") : "The reels");
  return row;
}

export interface SlotsPage {
  press(button: TableButton): void;
}

export function drawSlots(
  view: SlotsView,
  table: SlotsTable,
  note: string,
  page: SlotsPage,
): HTMLElement {
  const mine = mineOf(view);
  if (mine && drawnSpins !== undefined && mine.spins > drawnSpins) spunAt = Date.now();
  drawnSpins = mine?.spins;
  const left = spinLeft();
  const others = el(
    "div",
    "",
    ...view.seats.filter(({ id }) => id !== mine?.id).map((seat) => drawSeat(seat)),
  );
  others.id = "others";
  const { title, about } = mine ? slotsResult(mine) : { title: "", about: "" };
  const result = el("div", mine?.reels && !mine.out ? "low" : "", el("strong", "", title), about);
  result.id = "result";
  const machine = el("div", "deal", ...(mine ? [result, drawReels(mine.reels, true)] : []));

  const { say, buttons } = slotsChoices(view, table);
  const line = el("p", note ? "note" : "", note || say);
  line.setAttribute("aria-live", "polite");
  const me = el(
    "div",
    "",
    ...(mine
      ? [
          el(
            "p",
            "who",
            el("b", "", `${mine.name} (you)`),
            el("span", "chips", chipsLine(mine.chips)),
          ),
        ]
      : []),
    line,
    el(
      "div",
      "acts",
      ...buttons.map((one) => {
        const node = el("button", one.main ? "main" : "", one.label);
        node.type = "button";
        node.id = one.id;
        if (one.spoken) node.setAttribute("aria-label", one.spoken);
        node.disabled = left > 0;
        node.addEventListener("click", () => page.press(one));
        return node;
      }),
    ),
  );
  me.id = "me";
  const felt = el("div", `twenty-one slots${left > 0 ? " spins" : ""}`, others, machine, me);
  felt.id = "felt";
  felt.style.setProperty("--gone", `${left > 0 ? left - SPIN_MS : 0}ms`);
  return felt;
}

function drawSeat(seat: SlotsSeatView): HTMLElement {
  const face = el("div", "face");
  if (seat.face) face.style.backgroundImage = `url("${encodeURI(seat.face)}")`;
  return el(
    "div",
    "seat",
    face,
    el("b", "", seat.name),
    el("span", "chips", chipsLine(seat.chips)),
    drawReels(seat.reels, false),
    el("small", seat.out ? "up" : "", seat.reels ? (seat.out ? `${seat.out} out` : "Nothing") : ""),
  );
}

/** What each line pays, best first. */
export function drawPays(rules: Rules): HTMLElement {
  const threes = THREES[backOf(rules)]!;
  const row = (places: number[], pays: number): HTMLElement[] => {
    const icons = el("dt", "", ...places.map(drawReelSymbol));
    icons.setAttribute("role", "img");
    icons.setAttribute("aria-label", `${places.length} times ${reelName(places[0]!)}`);
    return [icons, el("dd", "", String(pays))];
  };
  const list = el(
    "dl",
    "",
    ...[...REEL.keys()].reverse().flatMap((place) => row([place, place, place], threes[place]!)),
    ...row([CHERRY, CHERRY], TWO_CHERRIES),
  );
  const all = el("details", "", el("summary", "", "What one chip pays"), list);
  all.id = "pays";
  return all;
}

export function slotsHow(rules: Rules): string[] {
  const back = backOf(rules);
  return [
    "Put in your chips, and three reels turn. Three of a kind pay, and so do two of the first kind anywhere.",
    `This machine pays back about ${back} of every 100 chips in the long run, so it keeps ${100 - back}. Most of that comes from a few large wins.`,
    "About one pull in four pays something.",
    "The machine doesn't remember. It is never due to pay, however long it hasn't.",
    "Everybody has a machine of their own, and nobody has to wait for anybody.",
    "The game stops the reels, and staff can look back at every pull.",
  ];
}
