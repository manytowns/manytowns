/**
 * In-game table browser module: Farkle, drawn at the game table (rp-game-table.ts). The
 * server throws the dice and keeps the points; this marks what scores and sends what
 * was picked.
 */
import { group, score, scoring, toggle } from "./rp-farkle-rules.ts";
import type { Stakes, TableButton, TableLine, TableMode } from "./rp-game-table.ts";
import { byId, el } from "./rp-screen.ts";
import { num, ruleOf, type Bend, type BendWords, type Rules } from "./rp-table-games.ts";

export interface FarkleSeatView {
  id: string;
  name: string;
  face: string | null;
  computer: boolean;
  /** Points in the game that is on, or was last; null when they weren't in it. */
  points: number | null;
  /** Turns in a row that scored nothing. */
  farkles: number;
  /** Got up in the middle of the game. */
  out: boolean;
  left: boolean;
  away: boolean;
  /** Plays when the next game starts. */
  in: boolean;
}

export interface FarkleView {
  kind: "farkle";
  phase: "between" | "playing";
  games: number;
  step: number;
  seats: FarkleSeatView[];
  /** `owes`: leaving now still counts as losing. */
  me: { id: string; in: boolean; away: boolean; isPlaying: boolean; owes: boolean } | null;
  turn: string | null;
  /** Everybody in the game is away from the screen, so it waits. */
  isPaused: boolean;
  dice: number[];
  aside: number[];
  pot: number;
  /** Nothing in the throw scores. */
  isBust: boolean;
  /** A die of this throw was changed already. */
  isBent: boolean;
  /** What this turn has to reach before it can be kept. */
  need: number;
  /** Who started the last round. */
  leader: string | null;
  best: number;
  winner: string | null;
  canStart: boolean;
  hasFreeSeat: boolean;
  log: TableLine[];
}

const WORDS = ["", "one", "two", "three", "four", "five", "six"] as const;
/** How often a throw of so many dice scores nothing: 4/6, 16/36, 60/216, 204/1296, 600/7776, 1080/46656. */
const ODDS = [
  "",
  "Throwing one die loses it all 2 times in 3.",
  "Throwing two dice loses it all 4 times in 9.",
  "Throwing three dice loses it all about 1 time in 4.",
  "Throwing four dice loses it all about 1 time in 6.",
  "Throwing five dice loses it all 1 time in 13.",
  "Throwing six dice loses it all 1 time in 43.",
] as const;

export interface FarkleReader {
  picked: readonly number[];
  mode: TableMode;
  /** To throw a die again with, or null when they can't. */
  bend: Bend | null;
  stakes: Stakes;
  rules: Rules;
}

const listOf = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const nameOf = ({ seats }: FarkleView, id: string | null): string =>
  seats.find((seat) => seat.id === id)?.name ?? "";

/** The dice that are picked for the reader, when there is only one thing to set aside. */
export function onlyChoice(dice: readonly number[]): number[] {
  const all = scoring(dice);
  return all.length > 0 && group(dice, all[0]!)!.length === all.length ? all : [];
}

/** Who pays what now that the game is over; nothing after a game for fun. */
export function farkleDues(view: FarkleView, { kind, text, each = 0 }: Stakes): string {
  const { winner, me } = view;
  if (kind === "fun" || !winner) return "";
  const isMine = winner === me?.id;
  const to = isMine ? "you" : nameOf(view, winner);
  // Anybody who got up before throwing isn't asked for anything, but then nobody waits for it.
  const played = view.seats.some(({ id, points }) => id === me?.id && points !== null);
  const isTwo = view.seats.filter(({ points }) => points !== null).length === 2;
  const other = view.seats.find(({ id, points }) => id !== winner && points !== null)!;
  const all = isMine ? "Everybody else owes" : "The others owe";
  const who = !isMine && played ? "You owe" : isTwo ? `${other.name} owes` : all;
  if (kind === "own") return `${who} ${to}: ${text}`;
  const isEach = who === all ? " each" : "";
  return `${who} ${to} ${each} local currency${isEach}. Staff can move it after the game.`;
}

/** What the reader can do now, and the line above the buttons. */
export function farkleChoices(
  view: FarkleView,
  { picked, mode, bend, stakes, rules }: FarkleReader,
): { say: string; isAlarm?: boolean; buttons: TableButton[] } {
  const { me, step, games: game, dice, pot, need } = view;
  if (!me) {
    if (!view.hasFreeSeat) return { say: "You're watching. Every seat is taken.", buttons: [] };
    const label = view.phase === "playing" ? "Sit down for the next game" : "Sit down and play";
    return {
      say: "You're watching.",
      buttons: [{ id: "sit", label, main: true, move: { do: "sit" } }],
    };
  }
  if (mode === "leave") {
    const owes = stakes.kind !== "fun" && me.owes;
    return {
      say: `Leave this game? The others play on${owes ? ", and you still owe the winner" : ""}.`,
      buttons: [
        { id: "stay", label: "Stay", main: true },
        { id: "go", label: "Leave", move: { do: "leave" } },
      ],
    };
  }
  if (view.phase === "between") return betweenGames(view, stakes);
  if (me.away) {
    return {
      say: "You ran out of time, so your turns pass until you're back.",
      buttons: [{ id: "back", label: "I'm back", main: true, move: { do: "back" } }],
    };
  }
  if (!me.isPlaying) return { say: "You play in the next game.", buttons: [] };
  if (view.turn !== me.id) return { say: "", buttons: [] };

  const act = (name: string, label: string, more: Partial<TableButton> = {}): TableButton => ({
    id: name,
    label,
    move: { do: name, step, game, picked: [...picked] },
    ...more,
  });
  const isLast = view.leader !== null;
  const all = Number(ruleOf("farkle", { rules }, "dice"));
  if (mode && bend) return changingADie(view, mode, bend);
  const canBend = dice.length > 0 && !view.isBent && (bend?.left ?? 0) > 0;
  const swap = canBend
    ? [{ id: "bend", label: `${bend!.skill} (${bend!.cost})`, mode: { spot: null } }]
    : [];
  if (view.isBust) {
    const lost = isLast
      ? ` ${nameOf(view, view.leader)}'s lead stands.`
      : pot > 0
        ? ` You lose this turn's ${num(pot)}.`
        : "";
    return {
      say: `Nothing scores.${lost}`,
      isAlarm: true,
      buttons: [act("pass", "Pass the dice", { main: true }), ...swap],
    };
  }
  if (dice.length === 0) {
    const say = isLast
      ? `Your last turn. You need ${num(need)} to win.`
      : need > 0
        ? `Your turn. You need ${num(need)} in one turn to get on the board.`
        : "Your turn.";
    return { say, buttons: [act("throw", `Throw ${WORDS[all]} dice`, { main: true })] };
  }
  const total = pot + score(picked.map((place) => dice[place]!));
  if (picked.length === 0 || total === pot) {
    return {
      say: "Tap a die that scores to set it aside.",
      buttons: [
        act("throw", "Throw again", { off: true }),
        act("keep", "Keep points", { off: true }),
        ...swap,
      ],
    };
  }
  const left = dice.length - picked.length;
  const again =
    left === 0
      ? `Throw all ${WORDS[all]} again`
      : `Throw ${left === 1 ? "the last one" : `the other ${left}`}`;
  const isShort = total < need;
  const only = onlyChoice(dice);
  const isOnly = only.length === picked.length && only.every((place) => picked.includes(place));
  const hint = !isOnly
    ? ""
    : picked.length === 1
      ? `Only the ${dice[picked[0]!]} scores. `
      : "Only those score. ";
  const why = isLast
    ? `You need ${num(need)} to win. Throw until you have it, or until nothing scores.`
    : `You need ${num(need)} to get on the board, so throw on.`;
  return {
    say: isShort ? why : hint + ODDS[left || all],
    buttons: [
      act("throw", again, { main: isShort }),
      act("keep", `Keep ${num(total)}`, { off: isShort }),
      ...swap,
    ],
  };
}

function betweenGames(view: FarkleView, stakes: Stakes): { say: string; buttons: TableButton[] } {
  const { me, games: game, step } = view;
  const button = (name: string, label: string): TableButton => ({
    id: name,
    label,
    main: true,
    move: { do: name, game, step },
  });
  const dues = farkleDues(view, stakes);
  if (!me!.in) return { say: dues, buttons: [button("again", "Play again")] };
  const slow = view.seats.filter((seat) => !seat.in && !seat.left && !seat.computer);
  if (slow.length === 0) {
    return view.canStart
      ? {
          say: dues || "Start when everybody is here.",
          buttons: [button("start", "Start the game")],
        }
      : { say: "Waiting for somebody else to sit down.", buttons: [] };
  }
  const waiting = `Waiting for ${listOf(slow.map(({ name }) => name))}.`;
  return {
    say: dues ? `${dues} ${waiting}` : waiting,
    buttons: view.canStart ? [button("start", "Start without them")] : [],
  };
}

function changingADie(
  view: FarkleView,
  { spot: die }: { spot: number | null },
  { cost }: BendWords,
) {
  const back: TableButton = { id: "back-out", label: "Back" };
  if (die === null) return { say: "Tap the die to change.", buttons: [back] };
  return {
    say: `Change the ${view.dice[die]}. The new throw stays.`,
    buttons: [
      {
        id: "bend-it",
        label: `Throw it again (${cost})`,
        main: true,
        path: "bend",
        move: { do: "bend", step: view.step, die },
      },
      back,
    ],
  };
}

const PIPS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [],
  [[1, 1]],
  [
    [0, 0],
    [2, 2],
  ],
  [
    [0, 0],
    [1, 1],
    [2, 2],
  ],
  [
    [0, 0],
    [0, 2],
    [2, 0],
    [2, 2],
  ],
  [
    [0, 0],
    [0, 2],
    [1, 1],
    [2, 0],
    [2, 2],
  ],
  [
    [0, 0],
    [0, 1],
    [0, 2],
    [2, 0],
    [2, 1],
    [2, 2],
  ],
];

/** The face of a die. Drawn from numbers only, so nothing from the server is in the markup. */
function drawPips(die: number): Node {
  const holder = document.createElement("template");
  const size = die === 1 ? 7.5 : 5.5;
  const dots = (PIPS[die] ?? []).map(
    ([x, y]) => `<circle cx="${15 + x * 15}" cy="${15 + y * 15}" r="${size}"/>`,
  );
  holder.innerHTML = `<svg viewBox="0 0 60 60" aria-hidden="true">${dots.join("")}</svg>`;
  return holder.content.firstElementChild!;
}

function drawDie(die: number, label = String(die)): HTMLElement {
  const node = el("div", "die", drawPips(die));
  node.setAttribute("role", "img");
  node.setAttribute("aria-label", label);
  return node;
}

/** What drawing the table needs from the page round it. */
export interface FarklePage {
  press(button: TableButton): void;
  pick(places: number[]): void;
  mode(mode: TableMode): void;
}

let drawnThrow = "";

export function drawFarkle(
  view: FarkleView,
  reader: FarkleReader,
  note: string,
  page: FarklePage,
): HTMLElement {
  const { me } = view;
  const goal = Number(ruleOf("farkle", { rules: reader.rules }, "goal"));
  const others = el(
    "div",
    "",
    ...view.seats.filter(({ id }) => id !== me?.id).map((seat) => drawSeat(view, seat, goal)),
  );
  others.id = "others";
  const last = el("p", "", view.leader ? lastRound(view) : "");
  last.id = "last";
  if (!view.leader) last.className = "none";
  const table = el("div", "", last, drawPot(view, reader), drawDice(view, reader, page));
  table.id = "dice";

  const { say, isAlarm, buttons } = farkleChoices(view, reader);
  const line = el("p", note || isAlarm ? "note" : "", note || say);
  line.setAttribute("aria-live", "polite");
  const mine = view.seats.find(({ id }) => id === me?.id);
  const foot = el(
    "div",
    "",
    ...(mine ? [drawMe(mine, goal, reader.bend, view.phase === "playing")] : []),
    line,
    el(
      "div",
      "acts",
      ...buttons.map((button) => {
        const node = el("button", button.main ? "main" : "", button.label);
        node.type = "button";
        node.id = button.id;
        node.disabled = button.off === true;
        node.addEventListener("click", () =>
          button.mode ? page.mode(button.mode) : button.move ? page.press(button) : page.mode(null),
        );
        return node;
      }),
    ),
  );
  foot.id = "me";
  const felt = el("div", "farkle", others, table, foot);
  felt.id = "felt";
  return felt;
}

function lastRound(view: FarkleView): string {
  const ahead = view.seats.find(({ points, out }) => !out && points === view.best);
  const who = ahead?.id === view.me?.id ? "You have" : `${ahead?.name ?? ""} has`;
  return `Last round. ${who} ${num(view.best)}.`;
}

function drawBar(points: number, goal: number): HTMLElement {
  const fill = el("i");
  fill.style.width = `${Math.min(100, (points / goal) * 100)}%`;
  return el("div", "bar", fill);
}

const strikes = (farkles: number): string =>
  farkles > 0 ? `${farkles} farkle${farkles > 1 ? "s" : ""}` : "";

function drawSeat(view: FarkleView, seat: FarkleSeatView, goal: number): HTMLElement {
  const isTurn = view.turn === seat.id;
  const isOn = view.phase === "playing";
  const face = el("div", "face");
  if (seat.face) face.style.backgroundImage = `url("${encodeURI(seat.face)}")`;
  const doing =
    seat.left || seat.out
      ? "Left"
      : seat.away
        ? "Not at the screen"
        : isTurn
          ? "Throwing"
          : view.winner === seat.id
            ? "Wins"
            : view.leader === seat.id
              ? "In the lead"
              : isOn && seat.points === null
                ? "Next game"
                : !isOn && !seat.computer
                  ? seat.in
                    ? "Ready"
                    : ""
                  : (isOn && strikes(seat.farkles)) || (seat.computer ? "Computer" : "");
  const state = el("small", "", doing);
  if (isTurn) state.id = "clock";
  return el(
    "div",
    `seat${isTurn ? " turn" : ""}${seat.left || seat.out ? " out" : ""}`,
    face,
    el("b", "", seat.name),
    el("span", "points", seat.points === null ? "" : num(seat.points)),
    drawBar(seat.points ?? 0, goal),
    state,
  );
}

function drawMe(seat: FarkleSeatView, goal: number, bend: Bend | null, isOn: boolean): HTMLElement {
  return el(
    "p",
    "who",
    el("b", "", `${seat.name} (you)`),
    ...(seat.points === null
      ? []
      : [el("span", "points", num(seat.points)), drawBar(seat.points, goal)]),
    ...(bend ? [el("span", "", `${bend.left} ${bend.of}`)] : []),
    ...(isOn && seat.farkles > 0 ? [el("span", "", strikes(seat.farkles))] : []),
  );
}

function drawPot(view: FarkleView, { picked }: FarkleReader): HTMLElement {
  const { me, dice, winner } = view;
  const isMine = view.turn !== null && view.turn === me?.id;
  const name = nameOf(view, view.turn);
  const say = (headline: string, line: string, cls = ""): HTMLElement => {
    const pot = el("div", cls, el("strong", "", headline), line);
    pot.id = "pot";
    return pot;
  };
  if (view.phase === "between") {
    if (!winner) return say(view.games ? "No winner" : "", view.games ? "That game stopped." : "");
    const points = view.seats.find(({ id }) => id === winner)?.points ?? 0;
    const headline = winner === me?.id ? "You win" : `${nameOf(view, winner)} wins`;
    return say(headline, `with ${num(points)}`);
  }
  if (view.isPaused) return say("Waiting", "Nobody in this game is at the screen.");
  if (view.isBust) {
    const lost = view.pot ? `${name} loses ${num(view.pot)}` : `Nothing for ${name}`;
    return say("Farkle!", isMine ? "" : lost, "low");
  }
  const total = view.pot + score(picked.map((place) => dice[place]!));
  return say(num(total), isMine ? "this turn" : `for ${name} this turn`);
}

function drawDice(view: FarkleView, reader: FarkleReader, page: FarklePage): HTMLElement {
  const { dice, isBust } = view;
  const isMine = view.turn !== null && view.turn === view.me?.id;
  const mode = typeof reader.mode === "object" ? reader.mode : null;
  const isAsking = reader.mode === "leave";
  const thrown = `${view.games} ${view.step}`;
  const row = el(
    "div",
    dice.length > 0 && drawnThrow !== thrown ? "fresh" : "",
    ...dice.map((die, place) => {
      const together = mode ? [place] : isMine && !isBust && !isAsking ? group(dice, place) : null;
      const isOn = mode ? mode.spot === place : reader.picked.includes(place);
      const more = !isMine
        ? ""
        : mode
          ? ", change this one"
          : !together
            ? ", doesn't score"
            : together.length > 1
              ? `, scores with ${together.length - 1} others`
              : ", scores";
      const label = `${die}${more}`;
      const node = together ? el("button", "die", drawPips(die)) : drawDie(die, label);
      if (node instanceof HTMLButtonElement) {
        node.type = "button";
        node.id = `die-${place}`;
        node.setAttribute("aria-label", label);
        node.setAttribute("aria-pressed", String(isOn));
        node.addEventListener("click", () => {
          if (mode) page.mode({ spot: place });
          else page.pick(toggle(dice, reader.picked, place));
        });
      } else if (isMine || isBust) node.classList.add("no");
      // They lie a little askew, the same way for everybody.
      node.style.rotate = `${((view.step * 7 + place * 13) % 17) - 8}deg`;
      return node;
    }),
  );
  drawnThrow = thrown;
  row.id = "thrown";
  const aside = el(
    "div",
    "",
    ...(view.aside.length > 0
      ? [el("span", "", "Set aside"), ...view.aside.map((die) => drawDie(die))]
      : []),
  );
  aside.id = "aside";
  const all = el("div", "rows", row, aside);
  return all;
}

export function drawScores(rules: Rules): HTMLElement {
  const isSix = ruleOf("farkle", { rules }, "dice") === 6;
  const row = (dice: readonly number[], points: number) =>
    el("div", "", el("dt", "", ...dice.map((die) => drawDie(die))), el("dd", "", num(points)));
  const list = (cls: string, ...rows: HTMLElement[]) => el("dl", cls, ...rows);
  const three = [1, 2, 3, 4, 5, 6].map((die) => row([die, die, die], score([die, die, die])));
  const box = el("details", "", el("summary", "", "What scores"));
  box.id = "scores";
  box.open = true;
  box.append(
    el(
      "div",
      "",
      el("h3", "", "One die"),
      list("", row([1], 100), row([5], 50)),
      el("h3", "", "Three at once"),
      list("two", ...three),
      el("h3", "", "Each extra one doubles it"),
      list("wide", row([4, 4, 4, 4], 800), row([4, 4, 4, 4, 4], 1_600)),
      ...(isSix
        ? [
            el("h3", "", "1 to 6 at once, or three pairs"),
            list("wide", row([1, 2, 3, 4, 5, 6], 1_500), row([2, 2, 3, 3, 6, 6], 1_500)),
          ]
        : []),
    ),
  );
  return box;
}

/** The rules in short, with the house rules of this table. */
export function farkleHow(rules: Rules, stakes: Stakes, bend: BendWords | null): string[] {
  const rule = (key: string) => ruleOf("farkle", { rules }, key);
  const all = WORDS[Number(rule("dice"))]!;
  return [
    `Throw ${all} dice and set aside at least one that scores. Then keep your points, or throw the rest for more.`,
    "If nothing scores, that's a farkle: the turn's points are gone.",
    `When all ${all} are set aside, you may throw them all again.`,
    `First to ${num(Number(rule("goal")))} sets off the last round: everybody else gets one more turn to beat them. A tie isn't enough.`,
    ...(rule("start") ? ["Your first points have to be 500 or more in one turn."] : []),
    ...(rule("strikes") ? ["Three farkles in a row cost you 500."] : []),
    ...(bend
      ? [
          `${bend.skill} throws one die again right after your throw, once a throw. It can save a farkle.`,
        ]
      : []),
    "You have a minute for each throw. After that your points are kept for you, and your turns pass until you're back.",
    "Up to five can play. If you come late, you play from the next game.",
    ...(stakes.kind === "fun"
      ? []
      : ["If you leave after your first throw, you still owe the winner."]),
    "The game throws the dice, and staff can look back at every throw.",
  ];
}

export const farkleClock = (view: FarkleView, seconds: number): void => {
  const clock = byId("clock");
  const isComputer = view.seats.find(({ id }) => id === view.turn)?.computer;
  if (!clock || view.isPaused || isComputer) return;
  if (seconds <= 20) clock.textContent = `${seconds} seconds left`;
};
