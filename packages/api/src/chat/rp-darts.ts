/**
 * In-game table browser module: darts, drawn at the game table (rp-game-table.ts). It moves the
 * aim and the power, and sends when the button was pressed and let go. Where the dart lands comes
 * from the server.
 */
import {
  BULL,
  DARTS,
  goodAim,
  middleOf,
  NUMBERS,
  powerAfter,
  RINGS,
  spotAt,
  spotName,
  swayAt,
  worth,
  type Point,
  type Spot,
} from "./rp-darts-rules.ts";
import {
  choicesAround,
  drawChoice,
  drawFace,
  makeHold,
  nameIn,
  seatIn,
  standingOf,
  type Choice,
  type OneWinnerPage,
  type OneWinnerReader,
  type OneWinnerSeat,
  type OneWinnerView,
} from "./rp-one-winner.ts";
import type { Stakes } from "./rp-game-table.ts";
import { el } from "./rp-screen.ts";
import { ruleOf, type Rules } from "./rp-table-games.ts";
import { drawSvg, paint } from "./rp-table-look.ts";

export interface DartsPlayerView {
  left: number;
}
export type DartView = Spot & Point;

export interface DartsView extends OneWinnerView<DartsPlayerView> {
  kind: "darts";
  turn: string | null;
  darts: DartView[];
  /** The turn before this one. `isOver`: it went over, so it counted for nothing. */
  last: { id: string; darts: DartView[]; isOver: boolean } | null;
  /** How much power the next dart needs, from 0 to 1. */
  mark: number;
}

export interface DartsReader extends OneWinnerReader {
  /** What the reader aims at: the number, and how many times it counts. */
  picked: readonly number[];
  rules: Rules;
}

export interface DartsPage extends OneWinnerPage {
  pick(aim: number[]): void;
}

const endsOnDouble = (rules: Rules): boolean => ruleOf("darts", { rules }, "double") === true;

export const isMyThrow = ({ turn, me, isPaused }: DartsView): boolean =>
  me !== null && turn === me.id && !me.away && !isPaused;

/** What the reader aims at: what they picked, or what makes sense with so much left. */
export function aimOf(view: DartsView, { picked, rules }: DartsReader): Spot {
  const [number, times] = picked;
  if (number !== undefined && times !== undefined) return { number, times };
  return goodAim(seatIn(view, view.me?.id)?.has?.left ?? 501, endsOnDouble(rules));
}

const sumOf = (darts: readonly Spot[]): number => darts.reduce((sum, dart) => sum + worth(dart), 0);

/** The headline over the board, and the line under it. */
export function dartsHeadline(view: DartsView): { title: string; line: string } {
  const { me, winner, last } = view;
  if (!view.isOn) {
    if (!view.games) return { title: "", line: "" };
    if (!winner) return { title: "No winner", line: "That game stopped." };
    const end = last?.id === winner ? last.darts.at(-1) : undefined;
    return {
      title: winner === me?.id ? "You win" : `${nameIn(view, winner)} wins`,
      line: end ? `finishing on ${spotName(end)}` : "",
    };
  }
  if (view.isPaused) return { title: "Waiting", line: "Nobody in this game is at the screen." };
  const isMine = view.turn === me?.id;
  const title = isMine ? "Your throw" : `${nameIn(view, view.turn)} throws`;
  if (view.darts.length > 0) {
    return {
      title,
      line: `${view.darts.map((dart) => spotName(dart)).join(", ")}: ${sumOf(view.darts)}`,
    };
  }
  if (!last) return { title, line: "" };
  const who = last.id === me?.id ? "You" : nameIn(view, last.id);
  const did = last.isOver
    ? `${who} went over, so that turn didn't count.`
    : `${who} scored ${sumOf(last.darts)}.`;
  return { title, line: did };
}

export function dartsChoices(view: DartsView, reader: DartsReader): Choice | null {
  const around = choicesAround(view, reader);
  if (around) return around;
  return isMyThrow(view) && !view.isPaused ? null : { say: "", buttons: [] };
}

/** The throw that is being made. The page is drawn anew under it, so it is kept here. */
let throwing = "";
let shownAt = 0;
let send: ((at: number, held: number) => void) | null = null;
let mark = 0;
let isGone = false;
const hold = makeHold(
  () => {
    if (!send || isGone) return false;
    pressedAt = performance.now() - shownAt;
    return true;
  },
  (held) => {
    if (!send) return;
    isGone = true;
    send(Math.round(pressedAt), Math.round(held));
  },
);
let pressedAt = 0;
let isMoving = false;

/** Moves the aim and the power, for as long as there is a throw to make. */
function move(): void {
  const aim = document.getElementById("aim");
  const fill = document.getElementById("fill");
  if (!aim || !fill || !send) {
    isMoving = false;
    return;
  }
  const now = performance.now();
  const at = hold.since === null && !isGone ? now - shownAt : pressedAt;
  aim.setAttribute("transform", `translate(${swayAt(at).toFixed(2)} 0)`);
  if (!isGone) {
    const power = hold.since === null ? 0 : powerAfter(now - hold.since);
    fill.style.transform = `scaleY(${power.toFixed(3)})`;
    fill.classList.toggle("near", Math.abs(power - mark) < 0.06);
  }
  const button = document.getElementById("throw");
  const label = isGone ? "..." : hold.since === null ? "Hold to throw" : "Let go at the mark";
  if (button && button.textContent !== label) button.textContent = label;
  requestAnimationFrame(move);
}

export function drawDarts(
  view: DartsView,
  reader: DartsReader,
  note: string,
  page: DartsPage,
): HTMLElement {
  const mine = seatIn(view, view.me?.id);
  const others = el(
    "div",
    "",
    ...view.seats.filter(({ id }) => id !== mine?.id).map((seat) => drawSeat(view, reader, seat)),
  );
  others.id = "others";
  const { title, line: under } = dartsHeadline(view);
  const pot = el("div", "", el("strong", "", title), el("span", "", under));
  pot.id = "pot";
  const choice = dartsChoices(view, reader);
  const isThrowing = choice === null;
  const aim = isThrowing ? aimOf(view, reader) : null;
  const target = drawBoard(view, aim, (spot) => page.pick([spot.number, spot.times]));
  const range = el("div", "range", target, ...(isThrowing ? [drawPower(view.mark)] : []));

  if (aim) {
    const now = `${view.games} ${view.step}`;
    if (throwing !== now) {
      throwing = now;
      shownAt = performance.now();
      isGone = false;
      hold.drop();
    }
    // A throw that didn't get through can be made again.
    if (note) isGone = false;
    mark = view.mark;
    const act = (at: number | null, held: number | null) =>
      page.press({
        id: "throw",
        label: "",
        move: { do: "throw", step: view.step, ...aim, at, held },
      });
    send = act;
    if (!isMoving) {
      isMoving = true;
      requestAnimationFrame(move);
    }
    const button = el("button", "main", "Hold to throw");
    button.type = "button";
    button.id = "throw";
    hold.onto(button);
    const plain = el("button", "", "Just throw");
    plain.type = "button";
    plain.id = "plain";
    plain.title = "Without timing it. It lands about as well as most people's.";
    plain.addEventListener("click", () => {
      if (!isGone && hold.since === null) act(null, null);
    });
    const line = el("p", note ? "note" : "", note || "Hold when the aim is in line.");
    line.setAttribute("aria-live", "polite");
    const foot = el(
      "div",
      "",
      ...(mine ? [drawMe(mine, reader)] : []),
      drawAim(aim, page),
      line,
      el("div", "acts", button, plain),
    );
    foot.id = "me";
    return felt(others, pot, range, foot);
  }
  send = null;
  const foot = el(
    "div",
    "",
    ...(mine ? [drawMe(mine, reader)] : []),
    ...drawChoice(choice!, note, page),
  );
  foot.id = "me";
  return felt(others, pot, range, foot);
}

function felt(...parts: HTMLElement[]): HTMLElement {
  const node = el("div", "farkle darts", ...parts);
  node.id = "felt";
  return node;
}

function drawSeat(
  view: DartsView,
  { rules }: DartsReader,
  seat: OneWinnerSeat<DartsPlayerView>,
): HTMLElement {
  const isTurn = view.turn === seat.id;
  const state = el("small", "", standingOf(view, seat) || (isTurn ? "Throwing" : ""));
  if (isTurn) state.id = "clock";
  return el(
    "div",
    `seat${isTurn ? " turn" : ""}${seat.left || seat.out ? " out" : ""}`,
    drawFace(seat),
    el("b", "", seat.name),
    el("span", "points", seat.has ? String(seat.has.left) : ""),
    drawBar(seat, rules),
    state,
  );
}

function drawBar({ has }: OneWinnerSeat<DartsPlayerView>, rules: Rules): HTMLElement {
  const from = Number(ruleOf("darts", { rules }, "from"));
  const fill = el("i");
  fill.style.width = `${has ? (1 - has.left / from) * 100 : 0}%`;
  return el("div", "bar", fill);
}

function drawMe(seat: OneWinnerSeat<DartsPlayerView>, { rules }: DartsReader): HTMLElement {
  const clock = el("span");
  clock.id = "mine-left";
  return el(
    "p",
    "who",
    el("b", "", `${seat.name} (you)`),
    ...(seat.has ? [el("span", "points", `${seat.has.left} left`), drawBar(seat, rules)] : []),
    clock,
  );
}

/** The other way to aim, for whoever can't touch a ring that thin. */
function drawAim(aim: Spot, page: DartsPage): HTMLElement {
  const isBull = aim.number === BULL;
  const button = (id: string, text: string, label: string, spot: Spot, isOn?: boolean) => {
    const node = el("button", "", text);
    node.type = "button";
    node.id = id;
    node.setAttribute("aria-label", label);
    if (isOn !== undefined) node.setAttribute("aria-pressed", String(isOn));
    node.addEventListener("click", () => page.pick([spot.number, spot.times]));
    return node;
  };
  const place = isBull ? 0 : NUMBERS.indexOf(aim.number as 20);
  const next = (by: number): Spot => ({
    number: NUMBERS[(place + by + NUMBERS.length) % NUMBERS.length]!,
    times: isBull ? 1 : aim.times,
  });
  const number = isBull ? 20 : aim.number;
  const now = el("b", "", spotName(aim));
  now.setAttribute("aria-live", "polite");
  const row = el(
    "div",
    "",
    button("aim-left", "\u2039", `Aim at ${next(-1).number}`, next(-1)),
    now,
    button("aim-right", "\u203a", `Aim at ${next(1).number}`, next(1)),
    ...[1, 2, 3].map((times) =>
      button(
        `aim-${times}`,
        `\u00d7${times}`,
        spotName({ number, times }),
        { number, times },
        !isBull && aim.times === times,
      ),
    ),
    button("aim-bull", "Bull", "the bull", { number: BULL, times: 2 }, isBull),
  );
  row.id = "aiming";
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", "What you aim at");
  return row;
}

function drawPower(right: number): HTMLElement {
  const fill = el("i");
  fill.id = "fill";
  const line = el("u");
  line.style.bottom = `${right * 100}%`;
  const bar = el("div", "", fill, line);
  bar.id = "power";
  bar.setAttribute("aria-hidden", "true");
  return el("div", "gauge", bar, el("small", "", "Power"));
}

const SLICE = 360 / NUMBERS.length;
const point = (far: number, degrees: number): string => {
  const turn = (degrees * Math.PI) / 180;
  return `${(Math.sin(turn) * far).toFixed(2)} ${(-Math.cos(turn) * far).toFixed(2)}`;
};
/** A piece of a ring, `place` slices from the top. */
function slice(place: number, from: number, to: number): string {
  const [left, right] = [(place - 0.5) * SLICE, (place + 0.5) * SLICE];
  return `M${point(from, left)}L${point(to, left)}A${to} ${to} 0 0 1 ${point(to, right)}L${point(from, right)}A${from} ${from} 0 0 0 ${point(from, left)}Z`;
}

/** The board as it hangs there. It never changes, so it is put together once. */
function boardLines(): string {
  const { bull, outer, treble, double } = RINGS;
  const parts = NUMBERS.flatMap((_, place) => {
    const [plain, ring] = place % 2 === 0 ? ["dark", "red"] : ["light", "green"];
    return [
      `<path class="${plain}" d="${slice(place, outer, double[0])}"/>`,
      `<path class="${ring}" d="${slice(place, ...treble)}"/>`,
      `<path class="${ring}" d="${slice(place, ...double)}"/>`,
    ];
  });
  const middle = `<circle class="green" r="${outer}"/><circle class="red" r="${bull}"/>`;
  return parts.join("") + middle;
}
const numbers = (): string =>
  NUMBERS.map((number, place) => {
    const [x, y] = point(111, place * SLICE).split(" ");
    return `<text x="${x}" y="${y}">${number}</text>`;
  }).join("");

let drawnDarts = "";

function drawBoard(view: DartsView, aim: Spot | null, pick: (spot: Spot) => void): HTMLElement {
  const board = el("div");
  board.id = "target";
  const isPainted = paint(board, "board-darts");
  // Until somebody throws, the darts of the turn before stay in the board.
  const isOld = view.darts.length === 0;
  const darts = isOld ? (view.last?.darts ?? []) : view.darts;
  const key = `${view.games} ${darts.map(({ x, y }) => `${x},${y}`).join(" ")}`;
  const isNew = key !== drawnDarts;
  drawnDarts = key;
  const stuck = darts.map(({ x, y }, i) => {
    const cls = isNew && i === darts.length - 1 ? "dart lands" : "dart";
    // The point is where it counts; the rest leans away from the board.
    return `<g transform="translate(${Number(x)} ${Number(y)})"><g class="${cls}"><path class="edge" d="M0 0L10 17"/><path class="shaft" d="M0 0L10 17"/><path class="flight" d="M8 13L20 20L16 23L14 29L7 17Z"/><circle r="2.200"/></g></g>`;
  });
  const cross = aim ? middleOf(aim) : null;
  const sight = cross
    ? `<g transform="translate(${cross.x.toFixed(2)} ${cross.y.toFixed(2)})"><path class="goal" d="M-26 0H26"/><g id="aim"><circle class="under" r="7"/><circle class="over" r="7"/><path class="under" d="M0-12V12M-12 0H12"/><path class="over" d="M0-12V12M-12 0H12"/></g></g>`
    : "";
  const drawn = isPainted ? "" : `<circle class="rim" r="121"/>${boardLines()}${numbers()}`;
  const svg = drawSvg(
    242,
    `<g transform="translate(121 121)">${drawn}<g class="${isOld ? "old" : ""}">${stuck.join("")}</g>${sight}</g>`,
  );
  board.append(svg);
  board.setAttribute("role", "img");
  const said = darts.map((dart) => spotName(dart)).join(", ");
  board.setAttribute("aria-label", said ? `Dartboard with darts in ${said}` : "Dartboard");
  if (aim) {
    board.classList.add("can");
    board.addEventListener("click", (event) => {
      const box = board.getBoundingClientRect();
      const at = (px: number, from: number, size: number) => ((px - from) / size) * 242 - 121;
      const spot = spotAt({
        x: at(event.clientX, box.left, box.width),
        y: at(event.clientY, box.top, box.height),
      });
      // Around the edge is the number, so that is what is meant.
      pick(spot.times === 0 ? { ...spot, times: 2 } : spot);
    });
  }
  return board;
}

export const dartsClock = (view: DartsView, seconds: number): void => {
  const isMine = isMyThrow(view);
  const clock = document.getElementById(isMine ? "mine-left" : "clock");
  if (!clock || view.isPaused || seatIn(view, view.turn)?.computer) return;
  if (seconds <= 30) clock.textContent = `${seconds} seconds left`;
};

/** The rules in short, with the house rules of this table. */
export function dartsHow(rules: Rules, stakes: Stakes): string[] {
  const from = Number(ruleOf("darts", { rules }, "from"));
  return [
    `Everybody starts with ${from}. Throw ${DARTS} darts a turn, and take off what they score.`,
    "Tap the board to pick what you aim at. The outer ring counts double and the inner ring three times. The bull is 50, and the ring round it 25.",
    "Your aim sways from side to side. Press and hold when it's in line, and let go when the power reaches the mark. Too little lands low, too much lands high.",
    "You can tap once to start and once more to throw. Just throw does it without timing, and lands about as well as most people do.",
    endsOnDouble(rules)
      ? "The first to reach exactly 0 wins, and the last dart has to be a double or the bull."
      : "The first to reach exactly 0 wins.",
    "If you go over, that turn doesn't count.",
    "You have a minute for each dart. After that your turns pass until you're back.",
    "Up to five can play. If you come late, you play from the next game.",
    ...(stakes.kind === "fun"
      ? []
      : ["If you leave after your first throw, you still owe the winner."]),
    "Your timing is measured on your own screen, so a slow connection doesn't matter.",
  ];
}
