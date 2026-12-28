/**
 * In-game table browser module: arm wrestling, drawn at the game table (rp-game-table.ts). The
 * server decides where the arms are. In between, this moves them on in the same way, so that they
 * don't jump. While it goes on nothing is drawn anew: a button that is held has to stay there.
 */
import {
  BREATH_AT,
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
  /** Only the reader's own. */
  breath: number | null;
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

/** What moves while they are at it. The rest of the page stays as it was drawn. */
let view: ArmView | null = null;
let arms: Arms | null = null;
let seenAt = 0;
let ticked = 0;
let shownAt = 0;
let pushes: ((isOn: boolean) => void) | null = null;
let isMoving = false;
const isMe = (one: ArmView): boolean => one.me !== null && one.sides[0] === one.me.id;
const hasBegun = (one: ArmView): boolean =>
  one.stage === "on" ||
  (one.stage === "ready" && performance.now() - seenAt >= (one.untilNextMs ?? 0));

const hold = makeHold(
  () => {
    if (!pushes) return false;
    // Whoever holds before it starts pushes from the start.
    if (view && hasBegun(view)) pushes(true);
    return true;
  },
  () => pushes?.(false),
);

const armOf = (has: ArmPlayerView): Arm => ({
  isPushing: has.isPushing,
  isSpent: has.isSpent,
  breath: has.breath ?? BREATH_AT[has.strain]!,
  strength: has.strength,
  stamina: has.stamina,
});

/** Takes in how the arms are now. */
export function armSeen(next: ArmView): void {
  const [one, other] = sidesOf(next);
  if (!one || !other) return;
  const was = view;
  view = next;
  seenAt = performance.now();
  ticked = 0;
  arms = { at: next.at, both: [armOf(one.has), armOf(other.has)] };
  if (next.isOn && isMe(next) && hold.since !== null && next.stage === "on") {
    // What the finger does counts sooner than what the server has heard of it.
    if (!one.has.isPushing && was?.stage !== "on") pushes?.(true);
    push(arms.both[0], true);
  }
  if (!next.isOn || next.stage === "down") hold.drop();
  if (!isMoving) {
    isMoving = true;
    requestAnimationFrame(move);
  }
}

const HAND = 104;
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
    if (view.stage === "ready" && ticked === 0 && hold.since !== null) {
      pushes?.(true);
      push(arms.both[0], true);
    }
    for (; ticked * TICK_MS < now - seenAt - from; ticked += 1) {
      // Only the server says when an arm is down.
      if (Math.abs(arms.at) < 0.96) tick(arms);
    }
  }
  shownAt += (arms.at - shownAt) * 0.16;
  if (Math.abs(arms.at - shownAt) < 0.002) shownAt = arms.at;
  const turn = shownAt * 1.3;
  const x = 160 + Math.sin(turn) * HAND;
  const y = 168 - Math.cos(turn) * HAND;
  const place = (id: string, d: string) => document.getElementById(id)?.setAttribute("d", d);
  place("arm-0", `M42 160L132 172L${x.toFixed(1)} ${y.toFixed(1)}`);
  place("arm-1", `M278 160L188 172L${x.toFixed(1)} ${y.toFixed(1)}`);
  document
    .getElementById("fists")
    ?.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${turn * 50})`);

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
  const own = arms.both[0];
  const breath = document.getElementById("breath");
  if (breath) {
    breath.style.transform = `scaleX(${own.breath.toFixed(3)})`;
    breath.classList.toggle("spent", own.isSpent);
    breath.parentElement!.setAttribute("aria-valuenow", String(Math.round(own.breath * 10) * 10));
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
  const fill = el("i");
  fill.id = "breath";
  const bar = el("div", "breath", fill);
  bar.setAttribute("role", "meter");
  bar.setAttribute("aria-label", "Your breath");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  const button = el("button", "main", "Get ready");
  button.type = "button";
  button.id = "push";
  hold.onto(button);
  const line = el("p", note ? "note" : "", note || "Let them tire, then push.");
  return [el("div", "own", el("span", "", "Your breath"), bar), line, el("div", "acts", button)];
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
    look,
    ...(might ? [el("small", "might", might)] : []),
  );
  box.id = `side-${i}`;
  return box;
}

/** Two arms on a table, seen from the front, with a pad for each hand to go down on. */
function drawPicture(): HTMLElement {
  const fist =
    '<g id="fists"><rect class="fist one" x="-17" y="-15" width="24" height="30" rx="9"/><rect class="fist two" x="-7" y="-13" width="24" height="28" rx="9"/><path class="knuckle" d="M1-7h12M1 0h13M1 7h12"/></g>';
  const svg = drawSvg(
    320,
    `<g transform="translate(0 30)"><path class="top" d="M14 186h292v16H14z"/><rect class="pad" x="22" y="172" width="58" height="14" rx="6"/><rect class="pad" x="240" y="172" width="58" height="14" rx="6"/><path id="arm-1" class="sleeve two"/><path id="arm-0" class="sleeve one"/>${fist}</g>`,
  );
  svg.setAttribute("viewBox", "0 40 320 200");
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
    "Watch the other one: when they strain or shake, it's time to push.",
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
