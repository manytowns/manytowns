/**
 * In-game table browser module: darts, drawn at the game table (rp-game-table.ts). It moves the
 * aim and the power, and sends where was aimed, and when the button was pressed and let go. Where the dart lands comes
 * from the server.
 */
import {
  DARTS,
  EDGE,
  goodAim,
  middleOf,
  NUMBERS,
  powerAfter,
  RINGS,
  spotAt,
  spotName,
  SWAY_MS,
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
  rules: Rules;
}

const endsOnDouble = (rules: Rules): boolean => ruleOf("darts", { rules }, "double") === true;

export const isMyThrow = ({ turn, me, isPaused }: DartsView): boolean =>
  me !== null && turn === me.id && !me.away && !isPaused;

/** What makes sense to aim at with so much left, until the reader aims somewhere else. */
export const suggested = (view: DartsView, { rules }: DartsReader): Spot =>
  goodAim(seatIn(view, view.me?.id)?.has?.left ?? 501, endsOnDouble(rules));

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
/** Where the reader aims, and what is suggested. */
let aim: Point = { x: 0, y: 0 };
let advice: Spot = { number: 20, times: 3 };
/** Where the mouse is on the screen, until a finger or a key is used instead. */
let mouse: Point | null = null;
let isOnBoard = false;
/** A finger is no steady thing, and hides what it points at: the aim doesn't loop as well. */
let isTouch = typeof matchMedia !== "undefined" && matchMedia("(hover:none)").matches;
if (typeof window !== "undefined") {
  const follow = (event: PointerEvent): void => {
    if (event.pointerType !== "mouse") mouse = null;
    else {
      mouse = { x: event.clientX, y: event.clientY };
      isTouch = false;
    }
  };
  window.addEventListener("pointermove", follow);
  window.addEventListener("pointerdown", follow, true);
}
const hold = makeHold(
  () => {
    if (!send || isGone) return false;
    // The middle of the loop is where a finger is.
    pressedAt = isTouch ? 0 : performance.now() - shownAt;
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
  const sight = document.getElementById("aim");
  const fill = document.getElementById("fill");
  const ring = document.getElementById("ring");
  if (!sight || !ring || !fill || !send) {
    isMoving = false;
    return;
  }
  followMouse();
  const now = performance.now();
  const at = hold.since === null && !isGone ? now - shownAt : pressedAt;
  const sway = isTouch ? { x: 0, y: 0 } : swayAt(at);
  sight.setAttribute(
    "transform",
    `translate(${(aim.x + sway.x).toFixed(2)} ${(aim.y + sway.y).toFixed(2)})`,
  );
  document
    .getElementById("goal")
    ?.setAttribute("transform", `translate(${aim.x.toFixed(2)} ${aim.y.toFixed(2)})`);
  if (!isGone) {
    const power = hold.since === null ? 0 : powerAfter(now - hold.since);
    fill.style.transform = `scaleY(${power.toFixed(3)})`;
    const isNear = Math.abs(power - mark) < 0.06;
    fill.classList.toggle("near", isNear);
    // The same power around the aim, where the reader looks.
    ring.classList.toggle("on", hold.since !== null);
    ring.classList.toggle("near", isNear);
    // Wide enough to be seen around a finger.
    ring.classList.toggle("wide", isTouch);
    ring.setAttribute("transform", `scale(${isTouch ? 2.4 : 1})`);
    ring.style.setProperty("--power", power.toFixed(3));
  }
  const line = document.getElementById("how-to-aim");
  const says = isGone ? "" : hold.since === null ? howToAim() : "Let go at the mark.";
  if (line && line.textContent !== says) line.textContent = says;
  requestAnimationFrame(move);
}

export function drawDarts(
  view: DartsView,
  reader: DartsReader,
  note: string,
  page: OneWinnerPage,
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
  if (isThrowing) takeAdvice(suggested(view, reader));
  const target = drawBoard(view, isThrowing);
  const range = el("div", "range", target, ...(isThrowing ? [drawPower(view.mark)] : []));

  if (isThrowing) {
    const now = `${view.games} ${view.step}`;
    if (throwing !== now) {
      throwing = now;
      // Not in the middle to begin with, or pressing at once would always be right.
      shownAt = performance.now() - (0.15 + Math.random() * 7) * SWAY_MS;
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
        move: { do: "throw", step: view.step, x: aim.x, y: aim.y, at, held },
      });
    send = act;
    if (!isMoving) {
      isMoving = true;
      requestAnimationFrame(move);
    }
    const plain = el("button", "", "Just throw");
    plain.type = "button";
    plain.id = "plain";
    plain.title = "Without timing it. It lands about as well as most people's.";
    plain.addEventListener("click", () => {
      if (!isGone && hold.since === null) act(null, null);
    });
    const line = el("p", note ? "note" : "", note || howToAim());
    if (!note) line.id = "how-to-aim";
    else line.setAttribute("aria-live", "polite");
    const foot = el(
      "div",
      "",
      ...(mine ? [drawMe(mine, reader)] : []),
      drawAim(),
      line,
      el("div", "acts", plain),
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

const howToAim = (): string =>
  isTouch
    ? "Press where you aim and hold. Let go at the mark."
    : "Point, press and hold. Let go at the mark.";

/** Aims at what makes sense now, unless the reader has aimed since. */
function takeAdvice(spot: Spot): void {
  if (hold.since !== null || spotName(advice) === spotName(spot)) return;
  advice = spot;
  if (!isOnBoard) aim = middleOf(spot);
}

function aimAt({ x, y }: Point): void {
  if (hold.since !== null || isGone) return;
  const within = (far: number): number => Math.min(EDGE, Math.max(-EDGE, far));
  aim = { x: within(x), y: within(y) };
  const name = document.getElementById("aiming");
  const says = spotName(spotAt(aim));
  if (name && name.textContent !== says) name.textContent = says;
}

const onBoard = (board: HTMLElement, { x, y }: Point): Point => {
  const box = board.getBoundingClientRect();
  const at = (px: number, from: number, size: number) => ((px - from) / size - 0.5) * 2 * EDGE;
  return { x: at(x, box.left, box.width), y: at(y, box.top, box.height) };
};

/** The aim is wherever the mouse is on the board. Off the board, it goes back to what makes sense. */
function followMouse(): void {
  const board = document.getElementById("target");
  if (!board || !mouse || hold.since !== null || isGone) return;
  const point = onBoard(board, mouse);
  const was = isOnBoard;
  isOnBoard = Math.max(Math.abs(point.x), Math.abs(point.y)) <= EDGE;
  if (isOnBoard) aimAt(point);
  else if (was) aimAt(middleOf(advice));
}

/** What the aim is on, in words. */
function drawAim(): HTMLElement {
  const now = el("b", "", spotName(spotAt(aim)));
  now.id = "aiming";
  now.setAttribute("aria-live", "polite");
  return el("p", "aiming", el("span", "", "Aiming at ", now));
}

const KEYS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

/**
 * Throwing on the board: where it is pressed is the aim, and letting go throws. A tap with a
 * finger only aims, for Just throw. Arrow keys move the aim, and space is pressed like a mouse.
 */
function takesAim(board: HTMLElement): void {
  board.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    isTouch = event.pointerType !== "mouse";
    if (isTouch) isOnBoard = false;
    aimAt(onBoard(board, { x: event.clientX, y: event.clientY }));
    hold.press(isTouch);
  });
  // The phone wanted the finger for something else, so it wasn't a throw.
  board.addEventListener("pointercancel", () => hold.drop());
  board.addEventListener("contextmenu", (event) => event.preventDefault());
  board.addEventListener("keydown", (event) => {
    const way = KEYS[event.key];
    if (!way && event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    isTouch = false;
    if (way) {
      mouse = null;
      const step = event.shiftKey ? 12 : 3;
      aimAt({ x: aim.x + way.x * step, y: aim.y + way.y * step });
    } else if (!event.repeat) hold.press();
  });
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

function drawBoard(view: DartsView, isThrowing: boolean): HTMLElement {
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
  const cross = "M0-12V12M-12 0H12";
  const tick = `rotate(${view.mark * 360})`;
  const sight = isThrowing
    ? `<circle id="goal" r="2.500"/><g id="aim"><g id="ring"><circle class="track" r="19"/><circle class="fills" r="19" pathLength="1" transform="rotate(-90)"/><path transform="${tick}" d="M0-14V-24"/></g><circle class="under" r="7"/><circle class="over" r="7"/><path class="under" d="${cross}"/><path class="over" d="${cross}"/></g>`
    : "";
  const drawn = isPainted ? "" : `<circle class="rim" r="${EDGE}"/>${boardLines()}${numbers()}`;
  const svg = drawSvg(
    2 * EDGE,
    `<g transform="translate(${EDGE} ${EDGE})">${drawn}<g class="${isOld ? "old" : ""}">${stuck.join("")}</g>${sight}</g>`,
  );
  board.append(svg);
  board.setAttribute("role", "img");
  const said = darts.map((dart) => spotName(dart)).join(", ");
  board.setAttribute("aria-label", said ? `Dartboard with darts in ${said}` : "Dartboard");
  if (isThrowing) {
    board.classList.add("can");
    board.tabIndex = 0;
    board.setAttribute("role", "application");
    board.setAttribute("aria-label", "Dartboard. Arrow keys move your aim, and space throws.");
    takesAim(board);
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
    "Point at the board with a mouse, press and hold, and let go to throw. On a phone, press where you aim. The outer ring counts double and the inner ring three times. The bull is 50, and the ring round it 25.",
    "With a mouse, your aim loops around that point. Press when it comes back through the middle. Let go when the power reaches the mark. Too little lands low, too much lands high.",
    "With a keyboard, the arrow keys move your aim and space throws. A short press holds on until the next one.",
    "Just throw needs no timing, and lands about as well as most people do. On a phone, a tap picks where it goes.",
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
