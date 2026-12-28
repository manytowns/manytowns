/**
 * In-game table browser module: arm wrestling, drawn at the game table (rp-game-table.ts). The
 * server decides where the arms are. In between, this moves them on in the same way, so that they
 * don't jump. While it goes on nothing is drawn anew: a button that is held has to stay there.
 */
import {
  DECIDED_AFTER_S,
  push,
  tick,
  TICK_MS,
  type Arm,
  type Arms,
  strainOf,
} from "./rp-arm-wrestling-rules.ts";
import type { Stakes } from "./rp-game-table.ts";
import {
  choicesAround,
  drawChoice,
  drawFace,
  makeHold,
  nameIn,
  seatIn,
  standingOf,
  type OneWinnerPage,
  type OneWinnerReader,
  type OneWinnerSeat,
  type OneWinnerView,
} from "./rp-one-winner.ts";
import { el } from "./rp-screen.ts";
import { ruleOf, type Rules } from "./rp-table-games.ts";
import { drawSvg } from "./rp-table-look.ts";

export interface ArmPlayerView {
  /** How often they won in this game. */
  pins: number;
  isPushing: boolean;
  isSpent: boolean;
  /** How tired they look, from 0 to 3. */
  strain: number;
  /** From 1, fresh, to 0. */
  breath: number;
  strength: number;
  stamina: number;
}

export interface ArmView extends OneWinnerView<ArmPlayerView> {
  kind: "arm-wrestling";
  stage: "ready" | "on" | "down";
  /** The two of them, the reader first. */
  sides: string[];
  /** 1 when the first one has won, -1 when the second one has. */
  at: number;
  /** Until the next stage begins by itself; null while they are at it. */
  untilNextMs: number | null;
  /** Who won the last time. */
  pinned: string | null;
}

export interface ArmReader extends OneWinnerReader {
  rules: Rules;
}

export interface ArmPage extends OneWinnerPage {
  /** Sends that the reader pushes now, or has let go. */
  push(isOn: boolean): void;
}

type Side = OneWinnerSeat<ArmPlayerView> & { has: ArmPlayerView };

const LOOKS = ["Fresh", "Breathing hard", "Straining", "Shaking"] as const;
/** How somebody looks, in a word. */
export const lookOf = ({ strain, isSpent }: Pick<ArmPlayerView, "strain" | "isSpent">): string =>
  isSpent ? "Out of breath" : LOOKS[strain]!;

const mightOf = ({ strength, stamina }: ArmPlayerView): string =>
  [
    ...(strength ? [`strength +${strength}`] : []),
    ...(stamina ? [`stamina +${stamina}`] : []),
  ].join(", ");

const sidesOf = (view: ArmView): Side[] =>
  view.sides.map((id) => seatIn(view, id)).filter((seat): seat is Side => Boolean(seat?.has));

/** Whether the page can go on as it is, with only the arms and the breath moving on. */
export const isSameBout = (before: ArmView, after: ArmView): boolean =>
  before.isOn &&
  after.isOn &&
  before.games === after.games &&
  (before.stage === "down") === (after.stage === "down") &&
  before.me?.id === after.me?.id &&
  before.seats.map(({ id, left, has }) => `${id}${left}${has?.pins}`).join() ===
    after.seats.map(({ id, left, has }) => `${id}${left}${has?.pins}`).join();

/** The headline over the arms, and the line under it. */
export function armHeadline(view: ArmView, pins: number): { title: string; line: string } {
  const { me, winner, pinned } = view;
  const who = (id: string): string => (id === me?.id ? "You" : nameIn(view, id));
  if (!view.isOn) {
    if (!view.games) return { title: "", line: "" };
    if (!winner) return { title: "No winner", line: "That game stopped." };
    return { title: `${who(winner)} ${winner === me?.id ? "win" : "wins"}`, line: "" };
  }
  if (view.stage === "down" && pinned) {
    const verb = pinned === me?.id ? "win" : "wins";
    return { title: `${who(pinned)} ${verb} that one`, line: `First to ${pins} wins the game.` };
  }
  return { title: "", line: pins > 1 ? `First to ${pins} wins the game.` : "" };
}

/** What to do now, in a few words. It is what somebody who plays well would do. */
export function cueFor(mine: Arm, theirs: Arm): string {
  const areTired = strainOf(theirs) >= 2;
  if (mine.isSpent) return "You're out of breath. Wait for your bar to fill.";
  if (mine.isPushing) {
    if (mine.breath < 0.3) return "You're nearly out of breath. Let go!";
    return areTired ? "They're tired. Keep pushing!" : "You're pushing.";
  }
  if (areTired && mine.breath > 0.35) return "They're tired. Push now!";
  return mine.breath > 0.85 ? "You're fresh. Push!" : "Get your breath back.";
}

/** What moves while they are at it. The rest of the page stays as it was drawn. */
let view: ArmView | null = null;
let arms: Arms | null = null;
let seenAt = 0;
let ticked = 0;
let shownAt = 0;
const shownBreath = [1, 1];
let pushes: ((isOn: boolean) => void) | null = null;
let isMoving = false;
const isMe = (one: ArmView): boolean => one.me !== null && one.sides[0] === one.me.id;
const hasBegun = (one: ArmView): boolean =>
  one.stage === "on" ||
  (one.stage === "ready" && performance.now() - seenAt >= (one.untilNextMs ?? 0));

/** What the finger does shows at once; the server hears of it as well. */
function pushNow(isOn: boolean): void {
  if (arms) push(arms.both[0], isOn);
  pushes?.(isOn);
}

const hold = makeHold(
  () => {
    if (!pushes) return false;
    // Whoever holds before it starts pushes from the start.
    pushNow(true);
    return true;
  },
  () => pushNow(false),
);

const armOf = (has: ArmPlayerView): Arm => ({
  isPushing: has.isPushing,
  isSpent: has.isSpent,
  breath: has.breath,
  strength: has.strength,
  stamina: has.stamina,
});

/** Takes in how the arms are now. */
export function armSeen(next: ArmView): void {
  const [one, other] = sidesOf(next);
  if (!one || !other) return;
  view = next;
  seenAt = performance.now();
  ticked = 0;
  arms = { at: next.at, both: [armOf(one.has), armOf(other.has)] };
  if (!next.isOn || next.stage === "down") hold.drop();
  // The server may not have heard of the finger yet, or have missed it: then it is told again.
  else if (isMe(next) && pushes) {
    const isHeld = hold.since !== null;
    if (isHeld !== one.has.isPushing && !(isHeld && one.has.isSpent)) pushNow(isHeld);
  }
  if (!isMoving) {
    isMoving = true;
    requestAnimationFrame(move);
  }
}

/** Where the elbows stand, how long a forearm is, and how far it turns until it is down. */
const ELBOWS = [134, 186] as const;
const ELBOW = 214;
const HAND = 124;
const TURNS = 1.28;
/** Puts the hands where they are and lets everybody's breath show. */
function move(): void {
  const hands = document.getElementById("arms");
  if (!hands || !view || !arms) {
    isMoving = false;
    return;
  }
  const now = performance.now();
  const isPulling = view.isOn && hasBegun(view);
  if (isPulling) {
    const from = view.stage === "ready" ? (view.untilNextMs ?? 0) : 0;
    for (; ticked * TICK_MS < now - seenAt - from; ticked += 1) {
      // Only the server says when an arm is down.
      if (Math.abs(arms.at) < 0.96) tick(arms);
    }
  }
  shownAt += (arms.at - shownAt) * 0.16;
  if (Math.abs(arms.at - shownAt) < 0.002) shownAt = arms.at;
  const turn = shownAt * TURNS;
  const [x, y] = [160 + Math.sin(turn) * HAND, ELBOW - Math.cos(turn) * HAND];
  ELBOWS.forEach((from, i) => {
    const [across, up] = [x - from, ELBOW - y];
    const lean = (Math.atan2(across, up) * 180) / Math.PI;
    document
      .getElementById(`arm-${i}`)
      ?.setAttribute(
        "transform",
        `translate(${from} ${ELBOW}) rotate(${lean.toFixed(2)}) scale(1 ${(Math.hypot(across, up) / HAND).toFixed(3)})`,
      );
  });
  document
    .getElementById("fists")
    ?.setAttribute(
      "transform",
      `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${((turn * 180) / Math.PI).toFixed(1)})`,
    );

  view.sides.forEach((id, i) => {
    const has = seatIn(view!, id)?.has;
    const box = document.getElementById(`side-${i}`);
    if (!has || !box) return;
    const isOwn = i === 0 && isMe(view!);
    const arm = arms!.both[i]!;
    const strain = isOwn ? strainOf(arm) : has.strain;
    box.dataset.strain = view!.isOn && view!.stage !== "down" ? String(strain) : "0";
    const isPushing = isOwn ? arm.isPushing : has.isPushing;
    box.classList.toggle("pushes", isPulling && isPushing);
    const look = !view!.isOn
      ? standingOf(view!, seatIn(view!, id)!)
      : lookOf({ strain, isSpent: isOwn ? arm.isSpent : has.isSpent });
    const words = document.getElementById(`look-${i}`);
    if (words && words.textContent !== look) words.textContent = look;
  });
  arms.both.forEach(({ breath, isSpent }, i) => {
    const fill = document.getElementById(`breath-${i}`);
    if (!fill) return;
    // Word from the server is a little late, so what it corrects glides instead of jumping.
    const shown = shownBreath[i]! + (breath - shownBreath[i]!) * 0.12;
    shownBreath[i] = shown;
    fill.style.transform = `scaleX(${shown.toFixed(3)})`;
    fill.className = isSpent ? "spent" : breath < 0.45 ? "low" : "";
    fill.parentElement!.setAttribute("aria-valuenow", String(Math.round(breath * 10) * 10));
  });
  const [own, other] = arms.both;
  const cue = document.getElementById("cue");
  if (cue) {
    const now = isPulling ? cueFor(own, other) : "Push while they're tired. Breathe while you are.";
    if (cue.textContent !== now) cue.textContent = now;
    cue.classList.toggle("go", isPulling && now.endsWith("!"));
  }
  const button = document.getElementById("push");
  if (button) {
    const left = Math.ceil(((view.untilNextMs ?? 0) - (now - seenAt)) / 1_000);
    const label = !isPulling
      ? `Get ready: ${Math.max(1, left)}`
      : own.isSpent
        ? "Catch your breath"
        : hold.since !== null
          ? "Pushing. Let go to breathe"
          : "Hold to push";
    if (button.textContent !== label) button.textContent = label;
    button.classList.toggle("held", hold.since !== null && !own.isSpent);
  }
  // Out of breath: pushing again is a new press.
  if (own.isSpent && isMe(view) && hold.since !== null) hold.drop();
  requestAnimationFrame(move);
}

export function drawArms(
  now: ArmView,
  reader: ArmReader,
  note: string,
  page: ArmPage,
): HTMLElement {
  const pins = Number(ruleOf("arm-wrestling", { rules: reader.rules }, "pins"));
  const sides = sidesOf(now);
  const isIn = now.me?.isPlaying === true;
  const { title, line: under } = armHeadline(now, pins);
  const pot = el("div", "", el("strong", "", title), el("span", "", under));
  pot.id = "pot";
  const waiting = now.seats.filter(({ has }) => !has);
  const stage = el(
    "div",
    "bout",
    ...(sides.length === 2
      ? [drawSide(now, sides[0]!, 0, pins), drawPicture(), drawSide(now, sides[1]!, 1, pins)]
      : waiting.map((seat) =>
          el("div", "side", drawFace(seat), el("b", "", seat.name), standingOf(now, seat)),
        )),
  );
  const around = choicesAround(now, reader);
  const isAtIt = isIn && around === null && now.stage !== "down";
  pushes = isAtIt ? page.push : null;
  if (!isAtIt) hold.drop();
  const foot = el("div", "", ...(isAtIt ? drawPush(note) : []));
  if (around) foot.append(...drawChoice(around, note, page));
  else if (!isAtIt) foot.append(...drawChoice({ say: "", buttons: [] }, note, page));
  foot.id = "me";
  const felt = el("div", "farkle arms", pot, stage, foot);
  felt.id = "felt";
  // The page has these from the next moment on.
  queueMicrotask(() => armSeen(now));
  return felt;
}

function drawPush(note: string): HTMLElement[] {
  const button = el("button", "main", "Get ready");
  button.type = "button";
  button.id = "push";
  hold.onto(button);
  const line = el("p", note ? "note" : "", note);
  if (!note) line.id = "cue";
  return [line, el("div", "acts", button)];
}

function drawBreath(name: string, i: number): HTMLElement {
  const fill = el("i");
  fill.id = `breath-${i}`;
  const bar = el("div", "breath", fill);
  bar.setAttribute("role", "meter");
  bar.setAttribute("aria-label", `${name}'s breath`);
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  return bar;
}

function drawSide(now: ArmView, seat: Side, i: number, pins: number): HTMLElement {
  const look = el("small", "", "");
  look.id = `look-${i}`;
  const dots = el(
    "span",
    "pins",
    ...Array.from({ length: pins }, (_, n) => el("i", n < seat.has.pins ? "won" : "")),
  );
  dots.setAttribute("role", "img");
  dots.setAttribute("aria-label", `Won ${seat.has.pins} of ${pins}`);
  const might = mightOf(seat.has);
  const box = el(
    "div",
    `side${seat.left || seat.out ? " out" : ""}`,
    drawFace(seat),
    el("b", "", seat.id === now.me?.id ? `${seat.name} (you)` : seat.name),
    ...(pins > 1 ? [dots] : []),
    drawBreath(seat.name, i),
    look,
    ...(might ? [el("small", "might", might)] : []),
  );
  box.id = `side-${i}`;
  return box;
}

/** A forearm standing on its elbow, with the sleeve rolled up over it. */
const forearm = (
  cls: string,
  side: 1 | -1,
): string => `<g id="arm-${cls === "one" ? 0 : 1}" class="arm ${cls}">
  <path class="skin" d="M-20 4C-28-16-24-46-13-74L-10-112H10L13-74C24-46 28-16 20 4C14 20-14 20-20 4Z"/>
  <path class="shade" transform="scale(${side} 1)" d="M4-110H10L13-74C24-46 28-16 20 4C17 13 6 17-4 16C14-6 13-48 5-76Z"/>
  <path class="vein" transform="scale(${side} 1)" d="M-13-40C-8-52-7-60-7-72M-15-18C-13-26-12-30-10-35"/>
</g>`;
/** The upper arm comes from the shoulder at the edge and ends at the elbow. */
const upperArm = (
  cls: string,
  side: 1 | -1,
): string => `<g class="arm ${cls}" transform="translate(${side === 1 ? 134 : 186} 214) scale(${side} 1)">
  <path class="cloth" d="M-150-66C-104-62-60-44-14-24C8-14 18 4 8 14C-4 24-26 16-44 12C-84 6-120-2-150-4Z"/>
  <path class="shade" d="M-150-22C-104-18-60-6-30-2C-12 0 4 2 12 6C6 24-26 16-44 12C-84 6-120-2-150-4Z"/>
  <path class="fold" d="M-52-40C-44-28-44-14-50-2M-92-54C-86-40-88-24-94-12"/>
  <path class="cuff" d="M-24-30C-4-26 24-20 25-12C27-4 24 2 19 4C4-4-14-8-28-8C-34-14-32-28-24-30Z"/>
</g>`;
/** Two hands in each other's grip: the back of one, and the fingers of the other around it. */
const HANDS = `<g id="fists">
  <path class="skin two" d="M-6-24C8-32 26-22 25-4C25 10 18 20 6 22L-8 18Z"/>
  <path class="skin one" d="M-10 26C-22 18-28 4-25-10C-22-24-8-30 4-27C12-24 15-16 13-6L9 24Z"/>
  <path class="shade" d="M2 25L9 24L13-6C15-16 12-24 4-27C9-16 6 4 2 25Z"/>
  ${[-19, -8, 3, 13].map((y, i) => `<rect class="skin two" x="${[-9, -12, -11, -7][i]}" y="${y}" width="${[27, 31, 30, 25][i]}" height="11.500" rx="5.700"/>`).join("")}
  <path class="skin one" d="M-20-14C-20-26-8-34 6-33C15-32 17-24 9-22C0-21-6-18-9-10Z"/>
</g>`;

/** Two arms on a table, seen from the front. */
function drawPicture(): HTMLElement {
  const svg = drawSvg(
    320,
    `<path class="top" d="M22 196H298L320 242H0Z"/><path class="grain" d="M60 206H190M210 212H282M30 228H140M170 232H300"/><path class="edge" d="M0 242H320V258H0Z"/><g class="pull">${upperArm("two", -1)}${upperArm("one", 1)}${forearm("two", -1)}${forearm("one", 1)}${HANDS}</g>`,
  );
  svg.setAttribute("viewBox", "0 46 320 212");
  const box = el("div");
  box.id = "arms";
  box.append(svg);
  return box;
}

/** The rules in short, with the house rules of this table. */
export function armHow(rules: Rules, stakes: Stakes): string[] {
  const pins = Number(ruleOf("arm-wrestling", { rules }, "pins"));
  return [
    "Hold the button to push. Let go to breathe while you hold your ground.",
    "Pushing uses up your breath. A tired arm is a weak one, whether it pushes or not.",
    "Watch their breath as well as yours. When theirs runs low, it's time to push.",
    "If you run out of breath you can't push at all until some of it is back.",
    `Get their arm all the way down to win${pins > 1 ? `. The first to win ${pins} wins the game` : ""}.`,
    `After ${DECIDED_AFTER_S} seconds, whoever is ahead has it.`,
    "You don't have to be quick, and you can tap once to push and once more to let go.",
    "A strong character may have a small advantage. Everybody can see it under the name.",
    ...(stakes.kind === "fun"
      ? []
      : ["If you leave after you've pushed, you still owe the winner."]),
  ];
}
