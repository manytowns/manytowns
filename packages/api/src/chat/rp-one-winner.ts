/**
 * In-game table browser module: what the games with one winner share on the page, such as darts
 * and arm wrestling. Who sits where, who owes whom, and what can be done between two games.
 */
import { money } from "./rp-money.ts";
import type { Stakes, TableButton, TableLine, TableMode } from "./rp-game-table.ts";
import { el } from "./rp-screen.ts";
import { whenMoved } from "./rp-table-games.ts";

/** `has` is what a game shows of somebody who is in it, or was in the last one. */
export interface OneWinnerSeat<More> {
  id: string;
  name: string;
  face: string | null;
  computer: boolean;
  /** Got up in the middle of the game. */
  out: boolean;
  left: boolean;
  away: boolean;
  /** Plays when the next game starts. */
  in: boolean;
  /** Lost the game that is over, and pays if it was played for something. */
  lost: boolean;
  has: More | null;
}

export interface OneWinnerView<More = object> {
  isOn: boolean;
  games: number;
  step: number;
  seats: Array<OneWinnerSeat<More>>;
  /** `owes`: leaving now still counts as losing. */
  me: { id: string; in: boolean; away: boolean; isPlaying: boolean; owes: boolean } | null;
  /** Everybody in the game is away from the screen, so it waits. */
  isPaused: boolean;
  winner: string | null;
  canStart: boolean;
  hasFreeSeat: boolean;
  log: TableLine[];
}

export interface OneWinnerReader {
  mode: TableMode;
  stakes: Stakes;
}

export interface OneWinnerPage {
  press(button: TableButton): void;
  mode(mode: TableMode): void;
}

export interface Choice {
  say: string;
  buttons: TableButton[];
}

export const seatIn = <More>(
  { seats }: Pick<OneWinnerView<More>, "seats">,
  id: string | null | undefined,
): OneWinnerSeat<More> | undefined => seats.find((seat) => seat.id === id);

export const nameIn = (view: OneWinnerView, id: string | null): string =>
  seatIn(view, id)?.name ?? "";

const listOf = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Who pays what now that the game is over; nothing after a game for fun. */
export function duesOf(view: OneWinnerView, { kind, text, each = 0, paid }: Stakes): string {
  const { winner, me } = view;
  if (kind === "fun" || !winner) return "";
  const isMine = winner === me?.id;
  const losers = view.seats.filter(({ lost }) => lost);
  const isMe = losers.some(({ id }) => id === me?.id);
  const who = isMe
    ? "You owe"
    : `${listOf(losers.map(({ name }) => name))} ${losers.length > 1 ? "owe" : "owes"}`;
  const to = isMine ? "you" : nameIn(view, winner);
  if (kind === "own") return `${who} ${to}: ${text}`;
  return `${who} ${to} ${money(each)}${!isMe && losers.length > 1 ? " each" : ""}.${whenMoved(paid)}`;
}

/** What the reader can do besides playing; null while they are in the game and it is on. */
export function choicesAround(
  view: OneWinnerView,
  { mode, stakes }: OneWinnerReader,
  awayLine = "You ran out of time, so your turns pass until you're back.",
): Choice | null {
  const { me } = view;
  if (!me) {
    if (!view.hasFreeSeat) return { say: "You're watching. Every seat is taken.", buttons: [] };
    const label = view.isOn ? "Sit down for the next game" : "Sit down and play";
    return {
      say: "You're watching.",
      buttons: [{ id: "sit", label, main: true, move: { do: "sit" } }],
    };
  }
  if (mode === "leave") {
    const isTwo = view.seats.filter(({ has, out }) => has !== null && !out).length === 2;
    const owes = stakes.kind !== "fun" && me.owes;
    const then = isTwo ? "The other one wins" : "The others play on";
    return {
      say: `Leave this game? ${then}${owes ? ", and you still owe the winner" : ""}.`,
      buttons: [
        { id: "stay", label: "Stay", main: true },
        { id: "go", label: "Leave", move: { do: "leave" } },
      ],
    };
  }
  if (!view.isOn) return betweenGames(view, stakes);
  if (me.away) {
    return {
      say: awayLine,
      buttons: [{ id: "back", label: "I'm back", main: true, move: { do: "back" } }],
    };
  }
  return me.isPlaying ? null : { say: "You play in the next game.", buttons: [] };
}

function betweenGames(view: OneWinnerView, stakes: Stakes): Choice {
  const { me, games: game } = view;
  const button = (name: string, label: string): TableButton => ({
    id: name,
    label,
    main: true,
    move: { do: name, game },
  });
  const dues = duesOf(view, stakes);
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

/** The line and the buttons under the game. */
export function drawChoice(
  { say, buttons }: Choice,
  note: string,
  page: OneWinnerPage,
): [line: HTMLElement, acts: HTMLElement] {
  const line = el("p", note ? "note" : "", note || say);
  line.setAttribute("aria-live", "polite");
  const acts = el(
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
  );
  return [line, acts];
}

export function drawFace({ face }: { face: string | null }): HTMLElement {
  const node = el("div", "face");
  if (face) node.style.backgroundImage = `url("${encodeURI(face)}")`;
  return node;
}

/** What somebody is up to when it isn't about the game itself. */
export function standingOf(view: OneWinnerView, seat: OneWinnerSeat<object>): string {
  if (seat.left || seat.out) return "Left";
  if (seat.away) return "Not at the screen";
  if (view.isOn) return seat.has === null ? "Next game" : "";
  if (view.winner === seat.id) return "Wins";
  return seat.computer ? "Computer" : seat.in ? "Ready" : "";
}

/**
 * A button that is held down. A short tap does the same without holding: it goes on until the next
 * tap. Space and Enter work like a finger, and so does what a screen reader presses.
 */
const TAP_MS = 220;
export interface Hold {
  /** Since when, or null while it isn't held. */
  since: number | null;
  /** Lets go without having done anything. */
  drop(): void;
  /**
   * Something was pressed that isn't its button. Letting go anywhere ends it. With `noTap` a tap
   * does nothing, instead of holding on until the next one.
   */
  press(noTap?: boolean): void;
  onto(button: HTMLElement): void;
}

export function makeHold(began: () => boolean, ended: (heldMs: number) => void): Hold {
  let isTapped = false;
  let isDown = false;
  let isTapless = false;
  let handledAt = -Infinity;
  const hold: Hold = {
    since: null,
    drop() {
      hold.since = null;
      isTapped = false;
    },
    press(noTap = false) {
      isDown = true;
      isTapless = noTap;
      start();
    },
    onto(button) {
      button.addEventListener("pointerdown", (event) => {
        if (event.button === 0) hold.press();
      });
      button.addEventListener("contextmenu", (event) => event.preventDefault());
      button.addEventListener("keydown", (event) => {
        if (event.key !== " " && event.key !== "Enter") return;
        event.preventDefault();
        if (!event.repeat) hold.press();
      });
      button.addEventListener("click", () => {
        // A finger and a key have been dealt with; this is something else that presses.
        if (performance.now() - handledAt < 600) return;
        hold.press();
        stop(true);
      });
    },
  };
  function start(): void {
    handledAt = performance.now();
    if (hold.since !== null) return finish();
    if (began()) hold.since = handledAt;
  }
  function finish(): void {
    const held = performance.now() - hold.since!;
    hold.drop();
    isDown = false;
    ended(held);
  }
  function stop(isTap = false): void {
    if (!isDown) return;
    isDown = false;
    handledAt = performance.now();
    if (hold.since === null) return;
    if (isTapless && handledAt - hold.since < TAP_MS) return hold.drop();
    if (!isTapped && (isTap || handledAt - hold.since < TAP_MS)) isTapped = true;
    else finish();
  }
  if (typeof window !== "undefined") {
    window.addEventListener("pointerup", () => stop());
    window.addEventListener("pointercancel", () => stop());
    window.addEventListener("keyup", (event) => {
      if (event.key === " " || event.key === "Enter") stop();
    });
  }
  return hold;
}
