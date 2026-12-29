/**
 * In-game table browser module: liar's dice, drawn at the game table (rp-game-table.ts). The
 * server throws the dice and only sends the reader their own, until the cups come up.
 */
import { money } from "./rp-money.ts";
import { drawDie, markDie } from "./rp-dice.ts";
import type { Stakes, TableButton, TableLine, TableMode } from "./rp-game-table.ts";
import { bidName, countsFor, leastOf, type Bid } from "./rp-liars-dice-rules.ts";
import { el } from "./rp-screen.ts";
import { ruleOf, type Bend, type BendWords, type Rules, whenMoved } from "./rp-table-games.ts";

export interface LiarsSeatView {
  id: string;
  name: string;
  face: string | null;
  computer: boolean;
  /** Their dice when the reader may see them, else how many; null when they aren't in the game. */
  dice: number[] | number | null;
  /** Their last bid this round. */
  bid: Bid | null;
  /** Got up in the middle of the game. */
  out: boolean;
  left: boolean;
  away: boolean;
  /** Plays when the next game starts. */
  in: boolean;
}

export interface LiarsView {
  kind: "liars-dice";
  phase: "between" | "bidding" | "shown";
  games: number;
  step: number;
  seats: LiarsSeatView[];
  /** `owes`: leaving now still counts as losing. */
  /** `bent`: they threw a die again this round already. */
  me: {
    id: string;
    in: boolean;
    away: boolean;
    isPlaying: boolean;
    owes: boolean;
    bent: boolean;
  } | null;
  turn: string | null;
  /** Everybody in the game is away from the screen, so it waits. */
  isPaused: boolean;
  bid: Bid | null;
  bidder: string | null;
  /** How the last call went, while the cups are up. */
  shown: { caller: string; bidder: string; bid: Bid; count: number; loser: string } | null;
  /** How many dice are in the game. */
  dice: number;
  winner: string | null;
  canStart: boolean;
  hasFreeSeat: boolean;
  log: TableLine[];
}

export interface LiarsReader {
  /** The bid the reader is making: how many, and of what. */
  picked: readonly number[];
  mode: TableMode;
  /** To throw a die again with, or null when they can't. */
  bend?: Bend | null;
  stakes: Stakes;
  rules: Rules;
}

export interface LiarsPage {
  press(button: TableButton): void;
  pick(bid: number[]): void;
  mode(mode: TableMode): void;
}

const seatOf = ({ seats }: LiarsView, id: string | null | undefined): LiarsSeatView | undefined =>
  seats.find((seat) => seat.id === id);
const nameOf = (view: LiarsView, id: string | null): string => seatOf(view, id)?.name ?? "";
const countOf = ({ dice }: LiarsSeatView): number =>
  typeof dice === "number" ? dice : (dice?.length ?? 0);
const listOf = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
export const isMyBid = ({ phase, turn, me }: LiarsView): boolean =>
  phase === "bidding" && me !== null && turn === me.id && !me.away;

/** The bid that lies ready: what was picked, or the lowest one that can be made. */
export function bidReady({ bid, dice }: LiarsView, [count, face]: readonly number[]): Bid | null {
  if (count !== undefined && face !== undefined) return { count, face };
  return [2, 3, 4, 5, 6, 1]
    .map((one) => ({ count: leastOf(one, bid), face: one }))
    .filter((one) => one.count <= dice)
    .reduce<Bid | null>((low, one) => (!low || one.count < low.count ? one : low), null);
}

/** Who pays what now that the game is over; nothing after a game for fun. */
export function liarsDues(view: LiarsView, { kind, text, each = 0, paid }: Stakes): string {
  const { winner, me } = view;
  if (kind === "fun" || !winner) return "";
  const isMine = winner === me?.id;
  const played = view.seats.filter(({ dice }) => dice !== null);
  const others = played.filter(({ id }) => id !== winner);
  const isMe = !isMine && others.some(({ id }) => id === me?.id);
  const isAll = !isMe && others.length > 1;
  const who = isMe ? "You owe" : isAll ? "Everybody else owes" : `${others[0]?.name ?? ""} owes`;
  const to = isMine ? "you" : nameOf(view, winner);
  if (kind === "own") return `${who} ${to}: ${text}`;
  return `${who} ${to} ${money(each)}${isAll ? " each" : ""}.${whenMoved(paid)}`;
}

/** What the reader can do now, and the line above the buttons. */
export function liarsChoices(
  view: LiarsView,
  { picked, mode, bend, stakes }: LiarsReader,
): { say: string; buttons: TableButton[] } {
  const { me, step, bid } = view;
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
      say: "You ran out of time. The game bids for you until you're back.",
      buttons: [{ id: "back", label: "I'm back", main: true, move: { do: "back" } }],
    };
  }
  if (!me.isPlaying) return { say: "You play in the next game.", buttons: [] };
  if (view.phase === "shown") {
    return {
      say: "",
      buttons: [{ id: "next", label: "Throw again", main: true, move: { do: "next", step } }],
    };
  }
  if (countOf(seatOf(view, me.id)!) === 0) {
    return { say: "You're out of dice. You can watch who wins.", buttons: [] };
  }
  if (view.turn !== me.id) return { say: "", buttons: [] };
  if (mode && bend) return changingADie(view, mode, bend);
  const swap: TableButton[] =
    !me.bent && (bend?.left ?? 0) > 0
      ? [{ id: "bend", label: `${bend!.skill} (${bend!.cost})`, mode: { spot: null } }]
      : [];
  const ready = bidReady(view, picked);
  const lie: TableButton[] = bid
    ? [
        {
          id: "call",
          label: `"Liar!"`,
          spoken: "Call the last bid a lie",
          move: { do: "call", step },
        },
      ]
    : [];
  if (!ready) {
    return {
      say: "Nobody can bid higher than that. Call it.",
      buttons: [{ ...lie[0]!, main: true }, ...swap],
    };
  }
  return {
    say: bid
      ? `Bid higher than ${nameOf(view, view.bidder)}, or say it's a lie.`
      : `How many of one number are there, in all ${view.dice} dice?`,
    buttons: [
      {
        id: "bid",
        label: `Bid ${bidName(ready)}`,
        main: true,
        move: { do: "bid", step, ...ready },
      },
      ...lie,
      ...swap,
    ],
  };
}

/** One of the reader's own dice, thrown again before they bid or call. */
function changingADie(
  view: LiarsView,
  { spot: die }: { spot: number | null },
  { cost }: BendWords,
): { say: string; buttons: TableButton[] } {
  const back: TableButton = { id: "back-out", label: "Back", mode: null };
  if (die === null) return { say: "Tap one of your dice.", buttons: [back] };
  const { dice } = seatOf(view, view.me!.id)!;
  return {
    say: `Change the ${Array.isArray(dice) ? dice[die] : "die"}. The new throw stays.`,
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

function betweenGames(view: LiarsView, stakes: Stakes): { say: string; buttons: TableButton[] } {
  const { me, games: game } = view;
  const button = (name: string, label: string): TableButton => ({
    id: name,
    label,
    main: true,
    move: { do: name, game },
  });
  const dues = liarsDues(view, stakes);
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

/** The headline in the middle of the table, and the line under it. */
export function liarsHeadline(view: LiarsView): { title: string; line: string } {
  const { shown, bid, me } = view;
  if (view.phase === "between") {
    if (!view.games) return { title: "", line: "" };
    if (!view.winner) return { title: "No winner", line: "That game stopped." };
    const isMine = view.winner === me?.id;
    const isDecided = view.seats.filter((seat) => !seat.out && countOf(seat) > 0).length < 2;
    return {
      title: isMine ? "You win" : `${nameOf(view, view.winner)} wins`,
      // Nobody plays out what is left between computers.
      line: isDecided ? "with the last dice on the table" : "with the most dice left",
    };
  }
  if (view.isPaused) return { title: "Waiting", line: "Nobody in this game is at the screen." };
  if (shown) {
    const there = shown.count === 1 ? "There is" : "There are";
    const found =
      shown.count === 0 ? "none" : bidName({ count: shown.count, face: shown.bid.face });
    const loses = shown.loser === me?.id ? "you lose" : `${nameOf(view, shown.loser)} loses`;
    const truth = shown.loser === shown.bidder ? "a lie" : "true";
    return {
      title: `${there} ${found}`,
      line: `The bid was ${bidName(shown.bid)}. That was ${truth}, so ${loses} a die.`,
    };
  }
  if (!bid) {
    const who = view.turn === me?.id ? "You start" : `${nameOf(view, view.turn)} starts`;
    return { title: who, line: `${view.dice} dice in all` };
  }
  const by = view.bidder === me?.id ? "your bid" : `bid by ${nameOf(view, view.bidder)}`;
  return { title: bidName(bid), line: `${by}, of ${view.dice} dice in all` };
}

let drawnThrow = "";

export function drawLiars(
  view: LiarsView,
  reader: LiarsReader,
  note: string,
  page: LiarsPage,
): HTMLElement {
  const isWild = ruleOf("liars-dice", { rules: reader.rules }, "wild") === true;
  const mine = seatOf(view, view.me?.id);
  const others = el(
    "div",
    "",
    ...view.seats.filter(({ id }) => id !== mine?.id).map((seat) => drawSeat(view, seat, isWild)),
  );
  others.id = "others";
  const { title, line: under } = liarsHeadline(view);
  const pot = el("div", "", el("strong", "", title), under);
  pot.id = "pot";
  const table = el("div", "", pot);
  table.id = "dice";
  if (isMyBid(view) && !reader.mode) table.append(drawBidding(view, reader, page));

  const { say, buttons } = liarsChoices(view, reader);
  const line = el("p", note ? "note" : "", note || say);
  line.setAttribute("aria-live", "polite");
  const foot = el(
    "div",
    "",
    ...(mine ? [drawMe(view, mine, isWild, reader, page)] : []),
    line,
    el(
      "div",
      "acts",
      ...buttons.map((one) => {
        const node = el("button", one.main ? "main" : "", one.label);
        node.type = "button";
        node.id = one.id;
        if (one.spoken) node.setAttribute("aria-label", one.spoken);
        node.addEventListener("click", () =>
          one.move ? page.press(one) : page.mode(one.mode ?? null),
        );
        return node;
      }),
    ),
  );
  foot.id = "me";
  const felt = el("div", "farkle liars", others, table, foot);
  felt.id = "felt";
  return felt;
}

/** How many, and of what: the two halves of a bid. */
function drawBidding(view: LiarsView, { picked }: LiarsReader, page: LiarsPage): HTMLElement {
  const ready = bidReady(view, picked);
  if (!ready) return el("div");
  const step = (id: string, sign: string, label: string, by: number): HTMLElement => {
    const next = ready.count + by;
    const node = el("button", "", sign);
    node.type = "button";
    node.id = id;
    node.disabled = next < leastOf(ready.face, view.bid) || next > view.dice;
    node.setAttribute("aria-label", label);
    node.addEventListener("click", () => page.pick([next, ready.face]));
    return node;
  };
  const count = el("b", "", String(ready.count));
  count.setAttribute("aria-live", "polite");
  const many = el(
    "div",
    "many",
    step("fewer", "\u2212", "Fewer", -1),
    count,
    step("more", "+", "More", 1),
  );
  const faces = el(
    "div",
    "faces",
    ...[1, 2, 3, 4, 5, 6].map((face) => {
      const least = leastOf(face, view.bid);
      const node = el("button", "pick", drawDie(face));
      node.type = "button";
      node.id = `face-${face}`;
      node.disabled = least > view.dice;
      node.setAttribute("aria-label", bidName({ count: 2, face }).slice(2));
      node.setAttribute("aria-pressed", String(face === ready.face));
      // Another number may need one more die to be the higher bid.
      node.addEventListener("click", () => page.pick([Math.max(ready.count, least), face]));
      return node;
    }),
  );
  const all = el("div", "", many, faces);
  all.id = "bidding";
  return all;
}

/** Dice in a row. Once the cups are up, the ones that count for the bid stand out. */
function drawRow(view: LiarsView, dice: readonly number[], isWild: boolean): HTMLElement[] {
  const face = view.phase === "shown" ? view.shown?.bid.face : undefined;
  return dice.map((die) => {
    const counts = face !== undefined && countsFor(die, face, isWild);
    const node = drawDie(die, counts ? `${die}, counts` : String(die));
    if (face !== undefined) node.classList.add(counts ? "yes" : "no");
    return node;
  });
}

function drawSeat(view: LiarsView, seat: LiarsSeatView, isWild: boolean): HTMLElement {
  const isTurn = view.phase === "bidding" && view.turn === seat.id;
  const isOn = view.phase !== "between";
  const face = el("div", "face");
  if (seat.face) face.style.backgroundImage = `url("${encodeURI(seat.face)}")`;
  const count = countOf(seat);
  const cup = el("div", "cup");
  if (Array.isArray(seat.dice)) cup.append(...drawRow(view, seat.dice, isWild));
  else {
    cup.append(...Array.from({ length: count }, () => el("i", "under")));
    if (seat.dice !== null) {
      cup.setAttribute("role", "img");
      cup.setAttribute("aria-label", `${count} ${count === 1 ? "die" : "dice"} under the cup`);
    }
  }
  const doing =
    seat.left || seat.out
      ? "Left"
      : isOn && seat.dice !== null && count === 0
        ? "Out of dice"
        : seat.away
          ? "Not at the screen"
          : isTurn
            ? "Thinking"
            : isOn && seat.dice === null
              ? "Next game"
              : isOn
                ? ""
                : view.winner === seat.id
                  ? "Wins"
                  : seat.computer
                    ? "Computer"
                    : seat.in
                      ? "Ready"
                      : "";
  const state = el("small", "", doing);
  if (isTurn) state.id = "clock";
  const isLast = isOn && view.bidder === seat.id;
  return el(
    "div",
    `seat${isTurn ? " turn" : ""}${seat.left || seat.out ? " out" : ""}`,
    face,
    el("b", "", seat.name),
    el("span", `said${isLast ? " last" : ""}`, isOn && seat.bid ? bidName(seat.bid) : ""),
    cup,
    state,
  );
}

function drawMe(
  view: LiarsView,
  seat: LiarsSeatView,
  isWild: boolean,
  { mode, bend }: LiarsReader,
  page: LiarsPage,
): HTMLElement {
  const lying = Array.isArray(seat.dice) ? seat.dice.map((die, place) => ({ die, place })) : [];
  const sorted = lying.toSorted((a, b) => a.die - b.die);
  const dice = sorted.map(({ die }) => die);
  const thrown = `${view.games} ${dice.join("")} ${view.bid ? "" : view.step}`;
  const isNew = view.phase === "bidding" && !view.bid && drawnThrow !== thrown;
  if (isNew) drawnThrow = thrown;
  const spot = isMyBid(view) && bend && typeof mode === "object" && mode;
  const row = el(
    "div",
    isNew ? "fresh" : "",
    ...(spot
      ? sorted.map(({ die, place }) => {
          const node = markDie(el("button", "die"), die);
          node.type = "button";
          node.id = `die-${place}`;
          node.setAttribute("aria-label", `${die}, change this one`);
          node.setAttribute("aria-pressed", String(spot.spot === place));
          node.addEventListener("click", () => page.mode({ spot: place }));
          return node;
        })
      : drawRow(view, dice, isWild)),
  );
  row.id = "thrown";
  const clock = el("span");
  clock.id = "clock";
  return el(
    "div",
    "",
    el(
      "p",
      "who",
      el("b", "", `${seat.name} (you)`),
      ...(view.phase === "bidding" && seat.bid
        ? [el("span", "", `You bid ${bidName(seat.bid)}`)]
        : []),
      ...(isMyBid(view) && bend ? [el("span", "", `${bend.left} ${bend.of}`)] : []),
      ...(isMyBid(view) ? [clock] : []),
    ),
    ...(dice.length > 0 ? [row] : []),
  );
}

export const liarsClock = (view: LiarsView, seconds: number): void => {
  const clock = document.getElementById("clock");
  const isComputer = seatOf(view, view.turn)?.computer;
  if (!clock || view.phase !== "bidding" || view.isPaused || isComputer) return;
  if (seconds <= 30) clock.textContent = `${seconds} seconds left`;
};

/** The rules in short, with the house rules of this table. */
export function liarsHow(rules: Rules, stakes: Stakes, bend: BendWords | null = null): string[] {
  const isWild = ruleOf("liars-dice", { rules }, "wild") === true;
  return [
    "Everybody throws their dice under a cup, and only sees their own.",
    'In turn, say how many dice of one number there are under all the cups together, such as "4 fives". It doesn\'t have to be true.',
    "Each bid has to be higher: more dice, or as many of a higher number.",
    ...(isWild ? ["Ones count as every number. A bid on ones only counts ones."] : []),
    'If you don\'t believe a bid, say "Liar!". The cups come up. If there are at least that many, you lose a die. If not, whoever bid loses one.',
    ...(bend
      ? [
          `${bend.skill} throws one of your own dice again on your turn, before you bid or call, once a round. The others see that you did it, but not what came up.`,
        ]
      : []),
    "Whoever lost a die starts the next round. The last one with dice wins.",
    "You have a minute for each turn. After that the game calls the last bid for you, until you're back.",
    "Up to five can play. If you come late, you play from the next game.",
    ...(stakes.kind === "fun"
      ? []
      : ["If you leave after your first turn, you still owe the winner."]),
    "The game throws the dice. Staff can look back at them once the cups are up.",
  ];
}
