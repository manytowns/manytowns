/**
 * In-game table browser module: roulette, drawn at the game table (rp-game-table.ts).
 * Everybody bets on where a ball comes to rest, and one bank pays (rp-bank-game.ts). The
 * server throws the ball; what each bet covers and pays is here, for both of them.
 */
import {
  chipsDown,
  chipsLine,
  drawBank,
  oneMore,
  othersOn,
  seatOf,
  type BankPage,
  type BankReader,
  type BankView,
  type BankWords,
} from "./rp-bank-game.ts";
import { el } from "./rp-screen.ts";
import { ruleOf, type Rules } from "./rp-table-games.ts";
import { drawSvg } from "./rp-table-look.ts";

/** `dice` has one number: the pocket, 0 to 36, or 37 for the double zero. */
export interface RouletteView extends BankView {
  kind: "roulette";
}

export const DOUBLE_ZERO = 37;
const POCKETS = 38;

const RED: ReadonlySet<number> = new Set([
  1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
]);
const isNumber = (pocket: number): boolean => pocket >= 1 && pocket <= 36;
export const colorOf = (pocket: number): "red" | "black" | "green" =>
  !isNumber(pocket) ? "green" : RED.has(pocket) ? "red" : "black";
export const pocketName = (pocket: number): string =>
  pocket === DOUBLE_ZERO ? "00" : String(pocket);

interface Group {
  label: string;
  /** After a number of chips, and in the list of what happened. */
  on: string;
  /** Chips won for each chip that lies on it. */
  pays: number;
  covers(pocket: number): boolean;
}

/** Bets on more than one number. None of them covers a zero. */
const GROUPS: readonly Group[] = [
  { label: "1-18", on: "1 to 18", pays: 1, covers: (n) => n <= 18 },
  { label: "Even", on: "even", pays: 1, covers: (n) => n % 2 === 0 },
  { label: "Red", on: "red", pays: 1, covers: (n) => RED.has(n) },
  { label: "Black", on: "black", pays: 1, covers: (n) => !RED.has(n) },
  { label: "Odd", on: "odd", pays: 1, covers: (n) => n % 2 === 1 },
  { label: "19-36", on: "19 to 36", pays: 1, covers: (n) => n >= 19 },
  ...["1-12", "13-24", "25-36"].map((label, i) => ({
    label,
    on: label.replace("-", " to "),
    pays: 2,
    covers: (n: number) => Math.ceil(n / 12) === i + 1,
  })),
  ...["first", "second", "third"].map((which, i) => ({
    label: "2 to 1",
    on: `the ${which} column`,
    pays: 2,
    covers: (n: number) => (n - 1) % 3 === i,
  })),
];
const SINGLE_PAYS = 35;

/** A bet lies on a pocket (0 to 37) or on one of the groups after them. */
export const SPOTS = POCKETS + GROUPS.length;
const groupOf = (spot: number): Group | undefined => GROUPS[spot - POCKETS];
export const spotName = (spot: number): string => groupOf(spot)?.on ?? pocketName(spot);
export const paysFor = (spot: number): number => groupOf(spot)?.pays ?? SINGLE_PAYS;
export const covers = (spot: number, pocket: number): boolean => {
  const group = groupOf(spot);
  return group ? isNumber(pocket) && group.covers(pocket) : spot === pocket;
};

/** Zeros on the wheel: none, one or two. */
export const zerosOf = (rules: Rules): number => Number(ruleOf("roulette", { rules }, "zeros"));
export const isOff = (rules: Rules, spot: number): boolean =>
  (spot === 0 && zerosOf(rules) < 1) || (spot === DOUBLE_ZERO && zerosOf(rules) < 2);

export const settle = (bets: readonly number[], pocket: number): number =>
  bets.reduce((all, chips, spot) => {
    if (!chips) return all;
    return all + (covers(spot, pocket) ? chips * paysFor(spot) : -chips);
  }, 0);

/** What the bank would have to pay when the ball falls worst for it. */
export const rouletteRisk = (bets: readonly number[]): number =>
  Math.max(0, ...Array.from({ length: POCKETS }, (_, pocket) => settle(bets, pocket)));

const WORDS: BankWords = {
  id: "roulette",
  ask: (most) => `Tap a number or a group to put a chip on it. You can bet up to ${most}.`,
  isDown: "The ball is down",
  risk: rouletteRisk,
};

const ONE_ZERO = [
  0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14,
  31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26,
];
const TWO_ZEROS = [
  0, 28, 9, 26, 30, 11, 7, 20, 32, 17, 5, 22, 34, 15, 3, 24, 36, 13, 1, 37, 27, 10, 25, 29, 12, 8,
  19, 31, 18, 6, 21, 33, 16, 4, 23, 35, 14, 2,
];
/** The pockets in the order they have on the wheel. */
export const wheelOf = (zeros: number): readonly number[] =>
  zeros === 2 ? TWO_ZEROS : zeros === 1 ? ONE_ZERO : ONE_ZERO.slice(1);

/** As long as the wheel turns in the style sheet. */
const SPIN_MS = 2_600;
let drawnSpin: string | undefined;
let spunAt = 0;

/** The wheel seen from above, turned so that the ball's pocket is at the top. */
function drawWheel(zeros: number, pocket: number | undefined): HTMLElement {
  const order = wheelOf(zeros);
  const step = 360 / order.length;
  const point = (angle: number, r: number): string => {
    const turn = ((angle - 90) * Math.PI) / 180;
    return `${(100 + r * Math.cos(turn)).toFixed(2)} ${(100 + r * Math.sin(turn)).toFixed(2)}`;
  };
  const pockets = order.map((one, i) => {
    const [from, to] = [(i - 0.5) * step, (i + 0.5) * step];
    return `<path class="${colorOf(one)}" d="M${point(from, 94)}A94 94 0 0 1 ${point(to, 94)}L${point(to, 58)}A58 58 0 0 0 ${point(from, 58)}z"/><text x="100" y="19" transform="rotate(${(i * step).toFixed(3)} 100 100)">${pocketName(one)}</text>`;
  });
  const at = pocket === undefined ? 0 : Math.max(0, order.indexOf(pocket));
  const ball = pocket === undefined ? "" : '<circle class="ball" cx="100" cy="35" r="6"/>';
  const drawing = drawSvg(
    200,
    `<circle class="rim" cx="100" cy="100" r="99"/><g class="turns">${pockets.join("")}<circle class="hub" cx="100" cy="100" r="57"/><path class="arms" d="M100 60v80M60 100h80"/></g>${ball}`,
  );
  const wheel = el("div", "", drawing);
  wheel.id = "wheel";
  wheel.style.setProperty("--turn", `${(-at * step).toFixed(3)}deg`);
  wheel.setAttribute("role", "img");
  wheel.setAttribute(
    "aria-label",
    pocket === undefined
      ? "The wheel"
      : `The ball lies in ${pocketName(pocket)}, ${colorOf(pocket)}`,
  );
  return wheel;
}

export function drawRoulette(
  view: RouletteView,
  reader: BankReader,
  note: string,
  page: BankPage,
): HTMLElement {
  const [pocket] = view.dice;
  const spin = `${view.games} ${view.dice.join()}`;
  // Whoever opens the table later finds the wheel at rest.
  if (drawnSpin !== undefined && drawnSpin !== spin && pocket !== undefined) spunAt = Date.now();
  drawnSpin = spin;
  const gone = Date.now() - spunAt;
  const isSpinning = pocket !== undefined && gone < SPIN_MS;

  const zeros = zerosOf(reader.rules);
  const down = chipsDown(view, reader, SPOTS);
  const felt = drawBank(
    view,
    { ...reader, picked: down ?? Array<number>(SPOTS).fill(0) },
    WORDS,
    note,
    page,
    {
      cls: `roulette${isSpinning ? " spins" : ""}`,
      fell: [drawWheel(zeros, pocket)],
      cloth: Array.from({ length: SPOTS }, (_, spot) => spot)
        .filter((spot) => !isOff(reader.rules, spot))
        .map((spot) => drawSpot(view, spot, zeros, down, page)),
    },
  );
  felt.style.setProperty("--gone", `${isSpinning ? -gone : 0}ms`);
  if (isSpinning && gone < 100) {
    queueMicrotask(() => document.getElementById("wheel")?.scrollIntoView({ block: "nearest" }));
  }
  return felt;
}

/** Where a spot lies on a wide cloth and on a tall one, as grid areas. */
export function placeOf(spot: number, zeros: number): [wide: string, tall: string] {
  if (spot === 0) {
    return zeros === 2 ? ["4/1/7/2", "1/3/2/6"] : ["1/1/7/2", "1/3/2/9"];
  }
  if (spot === DOUBLE_ZERO) return ["1/1/4/2", "1/6/2/9"];
  if (spot < POCKETS) {
    const [row, side] = [Math.ceil(spot / 3), (spot - 1) % 3];
    return [`${5 - side * 2}/${row + 1}/span 2/span 1`, `${row + 1}/${3 + side * 2}/span 1/span 2`];
  }
  const i = spot - POCKETS;
  if (i < 6) return [`8/${2 + i * 2}/span 1/span 2`, `${2 + i * 2}/1/span 2/span 1`];
  if (i < 9) return [`7/${2 + (i - 6) * 4}/span 1/span 4`, `${2 + (i - 6) * 4}/2/span 4/span 1`];
  return [`${5 - (i - 9) * 2}/14/span 2/span 1`, `14/${3 + (i - 9) * 2}/span 1/span 2`];
}

function drawSpot(
  view: RouletteView,
  spot: number,
  zeros: number,
  down: readonly number[] | null,
  page: BankPage,
): HTMLElement {
  const group = groupOf(spot);
  const [pocket] = view.dice;
  const own = (down ?? seatOf(view, view.me?.id)?.bets)?.[spot] ?? 0;
  const others = othersOn(view, spot);
  const isHit = view.phase === "between" && pocket !== undefined && covers(spot, pocket);
  const color = group ? (["red", "black"].includes(group.on) ? group.on : "") : colorOf(spot);
  const node = el(
    down ? "button" : "div",
    `spot ${color}${group ? " group" : ""}${isHit ? (own || spot === pocket ? " hit" : "") : ""}`,
    el("b", "", group?.label ?? pocketName(spot)),
    ...(own ? [el("span", "own", String(own))] : []),
    ...(others ? [el("span", "theirs", String(others))] : []),
  );
  const [wide, tall] = placeOf(spot, zeros);
  node.style.setProperty("--wide", wide);
  node.style.setProperty("--tall", tall);
  const label = [
    group ? group.on : `${pocketName(spot)}, ${color}`,
    `pays ${paysFor(spot)} to 1`,
    own ? `${chipsLine(own)} of yours` : "",
    others ? `${chipsLine(others)} from others` : "",
    isHit ? "wins" : "",
  ]
    .filter(Boolean)
    .join(", ");
  node.setAttribute("aria-label", down ? `${label}. Add a chip` : label);
  if (!(node instanceof HTMLButtonElement)) {
    node.setAttribute("role", "img");
    return node;
  }
  node.type = "button";
  node.id = `spot-${spot}`;
  const next = oneMore(view, down!, spot, WORDS);
  node.disabled = next === null;
  node.addEventListener("click", () => next && page.pick(next));
  return node;
}

/** The rules in short, with the house rules of this table. */
export function rouletteHow(rules: Rules): string[] {
  const zeros = zerosOf(rules);
  const isTurns = ruleOf("roulette", { rules }, "turns") === true;
  const edge = [
    "There is no zero on this wheel, so in the long run nobody does better than anybody else.",
    "The zero belongs to no group. That is what the bank lives on: about 3 of every 100 chips you bet, in the long run.",
    "The two zeros belong to no group. That is what the bank lives on: about 5 of every 100 chips you bet, in the long run.",
  ][zeros]!;
  return [
    "Put chips on the numbers or groups you like. Then the ball is thrown, and it lands on one number.",
    `A number pays ${SINGLE_PAYS} chips for each chip on it. A dozen or a column pays 2. Red, black, odd, even and the two halves pay 1. You keep your chips too.`,
    "Chips on anything else are lost.",
    edge,
    isTurns
      ? "The bank goes round the table. It pays the winners and takes from the losers, so you can only bet what it can pay."
      : "The computer holds the bank.",
    "The wheel doesn't remember. What came before says nothing about what comes next.",
    "You have a minute to bet. After that you sit out until you're back.",
    "If you leave before the ball is thrown, you keep your chips.",
    "The game throws the ball, and staff can look back at every throw.",
  ];
}
