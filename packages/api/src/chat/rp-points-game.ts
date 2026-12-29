/**
 * In-game table browser module: what games played in rounds for points have in common on the
 * screen, such as hearts and dominoes: who sits here, how they stand, and starting, leaving and
 * playing again. The server's side is game-tables/points-game.ts.
 */
import { money } from "./rp-money.ts";
import type { DominoesView } from "./rp-dominoes.ts";
import type { Stakes, TableButton, TableLine, TableMode } from "./rp-game-table.ts";
import type { HeartsView } from "./rp-hearts.ts";
import { el } from "./rp-screen.ts";
import { whenMoved, type Rules } from "./rp-table-games.ts";

export interface PointsSeatView {
  id: string;
  name: string;
  face: string | null;
  computer: boolean;
  /** In the game that is on, or in the last one. */
  isPlaying: boolean;
  points: number;
  /** What the last round added. */
  gained: number | null;
  /** Got up in the middle of the game. */
  out: boolean;
  left: boolean;
  away: boolean;
  /** Plays when the next game starts. */
  in: boolean;
}

export interface PointsBase {
  phase: "between" | "playing" | "shown";
  games: number;
  rounds: number;
  step: number;
  seats: PointsSeatView[];
  /** `owes`: leaving now still counts as losing. */
  me: { id: string; in: boolean; away: boolean; isPlaying: boolean; owes: boolean } | null;
  /** Everybody who has to do something now. */
  turn: string[];
  /** Everybody in the game is away from the screen, so it waits. */
  isPaused: boolean;
  winner: string | null;
  canStart: boolean;
  /** How many more people it takes to start. */
  missing: number;
  hasFreeSeat: boolean;
  log: TableLine[];
}

export type PointsView = HeartsView | DominoesView;

export interface PointsReader {
  /** Places in the reader's hand. */
  picked: readonly number[];
  mode: TableMode;
  stakes: Stakes;
  rules: Rules;
}

export interface PointsPage {
  press(button: TableButton): void;
  pick(places: number[]): void;
  mode(mode: TableMode): void;
}

export interface Choice {
  say: string;
  buttons: TableButton[];
}

export const seatOf = <V extends PointsBase>(
  { seats }: V,
  id: string | null | undefined,
): PointsSeatView | undefined => seats.find((seat) => seat.id === id);
export const nameOf = (view: PointsBase, id: string | null): string => seatOf(view, id)?.name ?? "";
export const listOf = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
export const isMyTurn = ({ phase, turn, me }: PointsBase): boolean =>
  phase === "playing" && me !== null && me.isPlaying && !me.away && turn.includes(me.id);
export const countOf = (count: number, one: string): string =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

/** Who pays what now that the game is over; nothing after a game for fun. */
export function pointsDues(view: PointsBase, { kind, text, each = 0, paid }: Stakes): string {
  const { winner, me } = view;
  if (kind === "fun" || !winner) return "";
  const isMine = winner === me?.id;
  const others = view.seats.filter(({ id, isPlaying }) => isPlaying && id !== winner);
  const isMe = !isMine && others.some(({ id }) => id === me?.id);
  const isAll = !isMe && others.length > 1;
  const who = isMe ? "You owe" : isAll ? "Everybody else owes" : `${others[0]?.name ?? ""} owes`;
  const to = isMine ? "you" : nameOf(view, winner);
  if (kind === "own") return `${who} ${to}: ${text}`;
  return `${who} ${to} ${money(each)}${isAll ? " each" : ""}.${whenMoved(paid)}`;
}

/**
 * What the reader can do around the game, and the line above the buttons. Null when it is the
 * game itself that has something to say.
 */
export function pointsChoices(
  view: PointsBase,
  { mode, stakes }: Pick<PointsReader, "mode" | "stakes">,
  words: { hand: string; next: string },
): Choice | null {
  const { me, step } = view;
  if (!me) {
    if (!view.hasFreeSeat) return { say: "You're watching. Every seat is taken.", buttons: [] };
    const label = view.phase === "between" ? "Sit down and play" : "Sit down for the next game";
    return {
      say: "You're watching.",
      buttons: [{ id: "sit", label, main: true, move: { do: "sit" } }],
    };
  }
  if (mode === "leave") {
    const owes = stakes.kind !== "fun" && me.owes;
    return {
      say: `Leave this game? The computer plays on with your ${words.hand}${owes ? ", and you still owe the winner" : ""}.`,
      buttons: [
        { id: "stay", label: "Stay", main: true },
        { id: "go", label: "Leave", move: { do: "leave" } },
      ],
    };
  }
  if (view.phase === "between") return betweenGames(view, stakes);
  if (me.away) {
    return {
      say: "You ran out of time. The computer plays for you until you're back.",
      buttons: [{ id: "back", label: "I'm back", main: true, move: { do: "back" } }],
    };
  }
  if (!me.isPlaying) return { say: "You play in the next game.", buttons: [] };
  if (view.phase === "shown") {
    return {
      say: "",
      buttons: [{ id: "next", label: words.next, main: true, move: { do: "next", step } }],
    };
  }
  return null;
}

function betweenGames(view: PointsBase, stakes: Stakes): Choice {
  const { me, games: game, missing } = view;
  const button = (name: string, label: string): TableButton => ({
    id: name,
    label,
    main: true,
    move: { do: name, game },
  });
  const dues = pointsDues(view, stakes);
  const after = (line: string): string => (dues ? `${dues} ${line}` : line);
  if (!me!.in) return { say: dues, buttons: [button("again", "Play again")] };
  const slow = view.seats.filter((seat) => !seat.in && !seat.left && !seat.computer);
  if (slow.length > 0) {
    return {
      say: after(`Waiting for ${listOf(slow.map(({ name }) => name))}.`),
      buttons: view.canStart ? [button("start", "Start without them")] : [],
    };
  }
  if (view.canStart) {
    return {
      say: dues || "Start when everybody is here.",
      buttons: [button("start", "Start the game")],
    };
  }
  const more = missing === 1 ? "somebody else" : `${missing} more people`;
  return { say: after(`Waiting for ${more} to sit down.`), buttons: [] };
}

/** What is different in each game. */
export interface PointsParts {
  /** What a class of its own in the stylesheet goes by. */
  cls: string;
  goal: number;
  /** The large line in the middle and the one under it. */
  headline: { title: string; line: string };
  middle: HTMLElement;
  /** The reader's cards or tiles. */
  hand: HTMLElement | null;
  choice: Choice;
  /** What lies in front of somebody else. */
  front(seat: PointsSeatView): Node[];
  /** What somebody just did, or is about to. */
  doing(seat: PointsSeatView): string;
}

export function drawPointsFelt(
  view: PointsBase,
  parts: PointsParts,
  note: string,
  page: PointsPage,
): HTMLElement {
  const mine = seatOf(view, view.me?.id);
  // Everybody in the order they sit, starting on the reader's left.
  const at = view.seats.findIndex((seat) => seat === mine);
  const around = [...view.seats.slice(at + 1), ...view.seats.slice(0, Math.max(0, at))];
  const others = el("div", "", ...around.map((seat) => drawSeat(view, seat, parts)));
  others.id = "others";
  const { title, line: under } = parts.headline;
  const pot = el("div", "", el("strong", "", title), under);
  pot.id = "pot";
  const { say, buttons } = parts.choice;
  const line = el("p", note ? "note" : "", note || say);
  line.setAttribute("aria-live", "polite");
  const foot = el(
    "div",
    "",
    ...(mine ? [drawMe(view, mine, parts)] : []),
    ...(parts.hand ? [parts.hand] : []),
    line,
    el(
      "div",
      "acts",
      ...buttons.map((one) => {
        const node = el("button", one.main ? "main" : "", one.label);
        node.type = "button";
        node.id = one.id;
        node.disabled = one.off === true;
        if (one.spoken) node.setAttribute("aria-label", one.spoken);
        node.addEventListener("click", () => (one.move ? page.press(one) : page.mode(null)));
        return node;
      }),
    ),
  );
  foot.id = "me";
  const felt = el("div", `rounds ${parts.cls}`, others, pot, parts.middle, foot);
  felt.id = "felt";
  return felt;
}

/** How somebody stands, with what the last round added while that is news. */
function drawStanding(view: PointsBase, seat: PointsSeatView, goal: number): Node[] {
  if (!seat.isPlaying) return [];
  const isNews = view.phase !== "playing" && seat.gained !== null;
  const bar = el("div", "bar", el("i"));
  (bar.firstElementChild as HTMLElement).style.width =
    `${Math.min(100, (seat.points / goal) * 100)}%`;
  return [
    el(
      "span",
      "points",
      String(seat.points),
      ...(isNews ? [" ", el("small", "", `+${seat.gained}`)] : []),
    ),
    bar,
  ];
}

function drawSeat(view: PointsBase, seat: PointsSeatView, parts: PointsParts): HTMLElement {
  const isTurn = view.phase === "playing" && view.turn.includes(seat.id);
  const isOn = view.phase !== "between";
  const face = el("div", "face");
  if (seat.face) face.style.backgroundImage = `url("${encodeURI(seat.face)}")`;
  const isGone = seat.left || seat.out;
  const doing = isGone
    ? isOn && seat.isPlaying
      ? "Left, computer plays"
      : "Left"
    : isOn && !seat.isPlaying
      ? "Next game"
      : seat.away
        ? "Not at the screen"
        : isTurn
          ? "Thinking"
          : isOn
            ? parts.doing(seat)
            : view.winner === seat.id
              ? "Wins"
              : seat.computer
                ? "Computer"
                : seat.in
                  ? "Ready"
                  : "";
  const state = el("small", "", doing);
  if (isTurn && view.turn[0] === seat.id && !isMyTurn(view)) state.id = "clock";
  return el(
    "div",
    `seat${isTurn ? " turn" : ""}${isGone ? " out" : ""}`,
    face,
    el("b", "", seat.name),
    ...drawStanding(view, seat, parts.goal),
    ...parts.front(seat),
    state,
  );
}

function drawMe(view: PointsBase, seat: PointsSeatView, { goal }: PointsParts): HTMLElement {
  const clock = el("span");
  clock.id = "clock";
  return el(
    "p",
    "who",
    el("b", "", `${seat.name} (you)`),
    ...drawStanding(view, seat, goal),
    ...(isMyTurn(view) ? [clock] : []),
  );
}

export function pointsClock(view: PointsBase, seconds: number): void {
  const clock = document.getElementById("clock");
  if (!clock || view.phase !== "playing" || view.isPaused || seconds > 30) return;
  const isMine = isMyTurn(view);
  const seat = seatOf(view, view.turn[0]);
  if (!isMine && (!seat || seat.computer || seat.away || seat.out)) return;
  clock.textContent = `${seconds} seconds left`;
}

/** The headline once a game is over, or while it waits; null while a round goes on. */
export function pointsHeadline(
  view: PointsBase,
  won: string,
): { title: string; line: string } | null {
  if (view.phase === "between") {
    if (!view.games) return { title: "", line: "" };
    if (!view.winner) return { title: "No winner", line: "That game stopped." };
    const isMine = view.winner === view.me?.id;
    return { title: isMine ? "You win" : `${nameOf(view, view.winner)} wins`, line: won };
  }
  if (view.isPaused) return { title: "Waiting", line: "Nobody in this game is at the screen." };
  return null;
}

/** The rules every game like this has in common. */
export const howPoints = (most: string, hand: string, stakes: Stakes): string[] => [
  `You have a minute for each turn. After that the computer plays for you, until you're back. It also plays on with the ${hand} of whoever leaves.`,
  `Up to ${most} can play. If you come late, you play from the next game.`,
  ...(stakes.kind === "fun"
    ? []
    : ["If you leave after your first turn, you still owe the winner."]),
];
