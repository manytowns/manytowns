/**
 * In-game table browser module: hearts, drawn at the game table (rp-game-table.ts). The server
 * deals and says which cards can be played; nobody else's cards reach this page.
 */
import type { Stakes, TableButton } from "./rp-game-table.ts";
import { suitOf } from "./rp-hearts-rules.ts";
import { cardName, drawCard } from "./rp-playing-cards.ts";
import {
  countOf,
  drawPointsFelt,
  howPoints,
  isMyTurn,
  listOf,
  nameOf,
  pointsChoices,
  pointsHeadline,
  seatOf,
  type Choice,
  type PointsBase,
  type PointsPage,
  type PointsReader,
} from "./rp-points-game.ts";
import { el } from "./rp-screen.ts";
import { ruleOf, type Rules } from "./rp-table-games.ts";
import { named } from "./rp-table-look.ts";

const PASSED = 3;
const SUITS: Record<string, string> = { c: "clubs", d: "diamonds", h: "hearts", s: "spades" };

export interface HeartsRoundView {
  /** The reader's own cards, in order. */
  hand: string[];
  counts: Record<string, number>;
  isPassing: boolean;
  /** Who gets the reader's three cards. */
  passTo: string | null;
  /** What the reader gives away, once they have. */
  given: string[] | null;
  /** What they got for it, until the first trick is over. */
  got: string[];
  /** What the reader can play now. */
  legal: string[];
  /** The one who led comes first. */
  trick: Array<{ id: string; card: string }>;
  /** Who takes the trick that lies there, once it is full. */
  takenBy: string | null;
  tricks: number;
  isBroken: boolean;
  /** What everybody has taken in this hand. */
  points: Record<string, number>;
  /** Whoever took every point. */
  moon: string | null;
}

export interface HeartsView extends PointsBase {
  kind: "hearts-game";
  round: HeartsRoundView | null;
}

const suitName = (card: string): string => {
  const name = SUITS[suitOf(card)]!;
  return named(name);
};

/** The cards that are picked. When only one can be played, that is the one. */
export function cardsReady({ round }: HeartsView, picked: readonly number[]): string[] {
  if (!round) return [];
  if (!round.isPassing && round.legal.length === 1) return round.legal;
  return picked.map((place) => round.hand[place]!).filter(Boolean);
}

/** What the reader can do now, and the line above the buttons. */
export function heartsChoices(view: HeartsView, reader: PointsReader): Choice {
  const around = pointsChoices(view, reader, { hand: "cards", next: "Deal the next hand" });
  const { round, step, me } = view;
  if (around || !round) return around ?? { say: "", buttons: [] };
  const ready = cardsReady(view, reader.picked);
  if (round.isPassing) {
    if (round.given) {
      const slow = view.turn.map((id) => nameOf(view, id));
      return {
        say: `You pass the ${listOf(round.given.map(cardName))}. Waiting for ${listOf(slow)}.`,
        buttons: [],
      };
    }
    const label = ready.length === PASSED ? "Pass these three" : `Picked ${ready.length} of three`;
    const give: TableButton = {
      id: "give",
      label,
      main: true,
      off: ready.length !== PASSED,
      move: { do: "give", step, cards: ready },
    };
    return {
      say: `Pick three cards to pass to ${nameOf(view, round.passTo)}.`,
      buttons: [give],
    };
  }
  if (!isMyTurn(view)) return { say: "", buttons: [] };
  const [card] = ready;
  const play: TableButton = {
    id: "play-card",
    label: card ? `Play the ${cardName(card)}` : "Pick a card",
    main: true,
    off: !card,
    move: { do: "play", step, card },
  };
  return { say: whatToPlay(round, me!.id), buttons: [play] };
}

function whatToPlay(round: HeartsRoundView, me: string): string {
  const { legal, hand, isBroken, tricks } = round;
  const lead = round.takenBy === null ? round.trick[0] : undefined;
  if (!lead) {
    if (tricks === 0) return "You have the lowest club, so you start with it.";
    const isHeld = !isBroken && legal.length < hand.length;
    const start = round.takenBy === me ? "You took that, so you lead." : "You lead.";
    return isHeld ? `${start} You can't start with ${named("hearts")} yet.` : `${start}`;
  }
  const suit = suitName(lead.card);
  if (suitOf(legal[0]!) === suitOf(lead.card)) return `Play one of your ${suit}.`;
  if (tricks === 0 && legal.length < hand.length) {
    return `You have no ${suit}. Nothing that counts can go on the first trick.`;
  }
  return `You have no ${suit}, so you can play anything.`;
}

/** The headline in the middle of the table, and the line under it. */
export function heartsHeadline(view: HeartsView, goal: number): { title: string; line: string } {
  const { round, me, phase } = view;
  const mine = seatOf(view, view.winner)?.points ?? 0;
  const around = pointsHeadline(view, `with the fewest points: ${mine}`);
  if (around || !round) return around ?? { title: "", line: "" };
  if (phase === "shown") {
    if (round.moon) {
      const who = round.moon === me?.id ? "You take" : `${nameOf(view, round.moon)} takes`;
      return { title: `${who} everything!`, line: "Everybody else gets 26 points." };
    }
    const isIn = me !== null && seatOf(view, me.id)!.isPlaying;
    const got = isIn ? round.points[me.id]! : null;
    return {
      title:
        got === null
          ? `Hand ${view.rounds} is over`
          : got
            ? `You took ${countOf(got, "point")}`
            : "You took nothing",
      line: `The game ends when somebody has ${goal}. Fewest points win.`,
    };
  }
  if (round.isPassing)
    return { title: `Hand ${view.rounds}`, line: "Everybody passes three cards." };
  if (round.takenBy) {
    const isMine = round.takenBy === me?.id;
    return { title: isMine ? "You take it" : `${nameOf(view, round.takenBy)} takes it`, line: "" };
  }
  return { title: "", line: "" };
}

/** The trick from the left in the order it is played, with a place kept for each to come. */
function drawTrick(view: HeartsView): HTMLElement {
  const { round } = view;
  const all = el("div", "trick");
  if (!round || round.isPassing || view.phase === "between") return all;
  const order = view.seats.filter(({ isPlaying }) => isPlaying).map(({ id }) => id);
  const first = order.indexOf(round.trick[0]?.id ?? view.turn[0]!);
  const from = [...order.slice(first), ...order.slice(0, first)];
  from.forEach((id, i) => {
    const played = round.trick[i];
    const card = played ? drawCard(played.card, true) : el("div", "gap");
    if (played && i === round.trick.length - 1) card.classList.add("new");
    if (id === round.takenBy) card.classList.add("takes");
    const name = id === view.me?.id ? "You" : nameOf(view, id);
    all.append(el("div", "", card, el("small", "", name)));
  });
  all.setAttribute("role", "group");
  all.setAttribute("aria-label", "On the table");
  return all;
}

function drawHand(view: HeartsView, reader: PointsReader, page: PointsPage): HTMLElement | null {
  const { round } = view;
  if (!round || round.hand.length === 0 || view.phase !== "playing") return null;
  const ready = cardsReady(view, reader.picked);
  const isMine = isMyTurn(view);
  const canPick = (card: string): boolean =>
    isMine &&
    reader.mode !== "leave" &&
    (round.isPassing ? !round.given : round.legal.includes(card));
  const row = el(
    "div",
    "hand",
    ...round.hand.map((card, place) => {
      const isGiven = round.given?.includes(card) ?? false;
      if (!canPick(card)) {
        const node = drawCard(card, true);
        if (isGiven || (isMine && !round.isPassing)) node.classList.add("old");
        if (round.got.includes(card)) node.classList.add("got");
        return node;
      }
      const isPicked = ready.includes(card);
      const node = drawCard(card, true, () => {
        if (!round.isPassing) {
          // A second press on the same card plays it.
          if (!isPicked) return page.pick([place]);
          const [play] = heartsChoices(view, reader).buttons;
          return page.press(play!);
        }
        const { picked } = reader;
        if (isPicked) page.pick(picked.filter((one) => one !== place));
        else if (picked.length < PASSED) page.pick([...picked, place]);
      });
      node.id = `card-${card}`;
      node.setAttribute("aria-pressed", String(isPicked));
      if (round.got.includes(card)) node.classList.add("got");
      return node;
    }),
  );
  row.id = "mine";
  row.style.setProperty("--n", String(round.hand.length));
  return row;
}

export function drawHearts(
  view: HeartsView,
  reader: PointsReader,
  note: string,
  page: PointsPage,
): HTMLElement {
  const goal = Number(ruleOf("hearts-game", { rules: reader.rules }, "goal"));
  const { round } = view;
  return drawPointsFelt(
    view,
    {
      cls: "hearts",
      goal,
      headline: heartsHeadline(view, goal),
      middle: drawTrick(view),
      hand: drawHand(view, reader, page),
      choice: heartsChoices(view, reader),
      front: () => [],
      doing({ id }) {
        if (view.phase !== "playing" || !round) return "";
        if (round.isPassing)
          return round.passTo === id && !round.given ? "Gets your cards" : "Ready";
        const points = round.points[id] ?? 0;
        return points > 0 ? `${points} in this hand` : "";
      },
    },
    note,
    page,
  );
}

/** The rules in short, with the house rules of this table. */
export function heartsHow(rules: Rules, stakes: Stakes): string[] {
  const rule = (key: string) => ruleOf("hearts-game", { rules }, key);
  const [hearts, queen] = [named("hearts"), cardName("Qs")];
  return [
    `Every card of ${hearts} you take is 1 point, and the ${queen} is 13. You don't want them: the fewest points win.`,
    ...(rule("pass") ? ["Before most hands you pass three cards to somebody else."] : []),
    "The lowest club starts. Play the suit that was led if you have it. If not, play anything. The highest card of the suit that was led takes the trick, and leads the next.",
    `A trick can't start with ${hearts} until one has been thrown on another suit. Nothing that counts can go on the first trick.`,
    ...(rule("moon")
      ? ["If you take every point in a hand, you get none and everybody else gets 26."]
      : []),
    `The game is over when somebody has ${rule("goal")} points.`,
    "Three to five can play. With three or five, one or two low cards stay out.",
    ...howPoints("five", "cards", stakes),
  ];
}
