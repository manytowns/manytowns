/**
 * Tarot: one person lays out cards for another, turns them over and says what they mean. Nobody
 * wins and there is nothing to play for. A reader can also sit alone.
 *
 * What lies face down is known only here. Staff can say beforehand which cards come up, for a
 * scene; that is written down where they can look back at it, and the rules say that it happens.
 */
import { randomInt } from "node:crypto";
import { PLAIN_SETUP, ruleOf, type Setup } from "../chat/rp-table-games.ts";
import { tarotName, type TarotView } from "../chat/rp-tarot.ts";
import { DECK, isTarotCard, tarotCard } from "../tarot-deck.ts";
import {
  linesByRound,
  TableError,
  writeLine,
  type TableAction,
  type TableGame,
  type TableLog,
  type TablePerson,
} from "./table-game.ts";

/** Cards laid down one by one: with a spread, and without one. */
const MOST_MORE = 5;
const MOST_FREE = 10;
const MOVED_ON = "The table has moved on. Look again.";

interface Seat extends TablePerson {
  left: boolean;
}

interface Laid {
  card: string;
  isReversed: boolean;
  isUp: boolean;
  /** For a card laid down later: which one it goes with, or null. */
  to?: number | null;
}

/** What staff want to come up at one place. */
export interface SetCard {
  card: string;
  isReversed: boolean;
}

export interface TarotState extends TableLog {
  setup: Setup;
  phase: "between" | "laid";
  /** Readings so far. */
  games: number;
  step: number;
  /** Everybody who ever sat here. */
  seats: Seat[];
  reader: string | null;
  asker: string | null;
  spread: string;
  /** What is still in the deck, the next card last. */
  deck: string[];
  laid: Laid[];
  /** For the next reading, by place. Only staff know. */
  set: Array<SetCard | null>;
}

const say = (t: TarotState, who: string, text: string): void => writeLine(t, who, text);
const nameOf = (t: TarotState, id: string | null): string =>
  t.seats.find((seat) => seat.id === id)?.name ?? "";
const spreadOf = (id: string) => DECK.spreads.find((one) => one.id === id) ?? DECK.spreads[0]!;
const placesOf = (t: TarotState) => spreadOf(t.spread).places;
/** How many places staff can set: those of the spread, or the first cards without one. */
const settable = (t: TarotState): number => placesOf(t).length || MOST_FREE;
const canReverse = (t: TarotState): boolean => ruleOf("tarot", t.setup, "reversed") === true;

function shuffled(cards: readonly string[]): string[] {
  const deck = [...cards];
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}

/** The place of a card, in words: its own, or the card it goes with. */
function placeOf(t: TarotState, spot: number): string {
  const place = placesOf(t)[spot];
  if (place) return place.name;
  const to = t.laid[spot]?.to ?? null;
  return to === null ? `Card ${spot + 1}` : `With "${placeOf(t, to)}"`;
}

function moreLeft(t: TarotState): number {
  const places = placesOf(t).length;
  const most = places === 0 ? MOST_FREE : places + MOST_MORE;
  return t.phase === "laid" ? Math.max(0, Math.min(most - t.laid.length, t.deck.length)) : 0;
}

/** The next card, or what staff set for this spot. */
function take(t: TarotState, spot: number): Laid {
  const wanted = t.set[spot];
  const from = wanted ? t.deck.indexOf(wanted.card) : -1;
  const card = from < 0 ? t.deck.pop()! : t.deck.splice(from, 1)[0]!;
  const isReversed = canReverse(t) && (from < 0 ? randomInt(2) === 1 : wanted!.isReversed);
  return { card, isReversed, isUp: false };
}

function lay(t: TarotState): void {
  const names = DECK.cards.map(({ id }) => id);
  const wanted = new Set(t.set.flatMap((one) => (one ? [one.card] : [])));
  // The cards that are set go to the bottom, so that none of them turns up anywhere else.
  t.deck = [
    ...names.filter((id) => wanted.has(id)),
    ...shuffled(names.filter((id) => !wanted.has(id))),
  ];
  t.phase = "laid";
  t.games += 1;
  t.laid = placesOf(t).map((_, spot) => take(t, spot));
  if (placesOf(t).length > 0) t.set = [];
  const { name } = spreadOf(t.spread);
  say(t, nameOf(t, t.reader), `lays out the cards: ${name}.`);
}

function gather(t: TarotState): void {
  Object.assign(t, { phase: "between", deck: [], laid: [], set: [] });
}

function turnUp(t: TarotState, spot: unknown): void {
  const laid = typeof spot === "number" ? t.laid[spot] : undefined;
  if (!laid) throw new TableError(MOVED_ON);
  // Pressed twice: it lies face up already.
  if (laid.isUp) return;
  laid.isUp = true;
  const { name } = tarotCard(laid.card);
  const place = placeOf(t, spot as number);
  say(t, nameOf(t, t.reader), `turns over a card. ${place}: ${tarotName(name, laid.isReversed)}.`);
}

/** Take the reader's seat when it is empty, or trade seats before the cards are out. */
function changeSeats(t: TarotState, id: string): void {
  if (t.reader !== null && t.phase === "laid") throw new TableError("Finish this reading first.");
  [t.reader, t.asker] = [t.asker, t.reader];
  say(t, nameOf(t, id), t.reader === id ? "is the reader now." : "hands over the cards.");
}

export const tarot: TableGame<TarotState> = {
  title: "Tarot",
  turnMs: 60_000,
  chips: false,
  pays: [],

  create: (setup = PLAIN_SETUP) => ({
    setup,
    phase: "between",
    games: 0,
    step: 0,
    seats: [],
    reader: null,
    asker: null,
    spread: DECK.spreads[0]!.id,
    deck: [],
    laid: [],
    set: [],
    log: [],
    lines: 0,
  }),

  sit(t, person) {
    if (t.reader === person.id || t.asker === person.id) return;
    if (t.reader !== null && t.asker !== null) throw new TableError("Both seats are taken.");
    const seat = t.seats.find(({ id }) => id === person.id);
    if (seat) Object.assign(seat, person, { left: false });
    else t.seats.push({ ...person, left: false });
    const reads = t.reader === null;
    if (reads) t.reader = person.id;
    else t.asker = person.id;
    say(t, person.name, reads ? "sits down to read the cards." : "sits down for a reading.");
  },

  leave(t, id) {
    if (t.reader !== id && t.asker !== id) throw new TableError("You're not sitting here.");
    if (t.reader === id) t.reader = null;
    else t.asker = null;
    t.seats.find((seat) => seat.id === id)!.left = true;
    say(t, nameOf(t, id), "leaves the table.");
    if (t.reader === null && t.asker === null) gather(t);
  },

  act(t, id, action) {
    if (t.reader !== id && t.asker !== id) {
      throw new TableError("You're not sitting at this table.");
    }
    if (action.do === "seats") {
      // Two people pressed at the same time: they trade once.
      if (action.step === t.step) changeSeats(t, id);
    } else if (action.do === "shuffle") {
      if (t.phase !== "between") throw new TableError(MOVED_ON);
      say(t, nameOf(t, id), "shuffles the cards.");
    } else {
      if (t.reader !== id) throw new TableError("Only the reader can do that.");
      read(t, action);
    }
    t.step += 1;
  },

  stack(t, name, cards) {
    if (t.phase !== "between") throw new TableError("The cards are on the table already.");
    if (!Array.isArray(cards) || cards.length > settable(t)) throw new TableError(MOVED_ON);
    const set = (cards as unknown[]).map((one): SetCard | null => {
      if (one === null) return null;
      const { card, isReversed } = one as Record<string, unknown>;
      if (!isTarotCard(card)) throw new TableError("There's no such card in this deck.");
      return { card, isReversed: canReverse(t) && isReversed === true };
    });
    const wanted = set.flatMap((one) => (one ? [one.card] : []));
    if (new Set(wanted).size < wanted.length) {
      throw new TableError("Each card is in the deck only once.");
    }
    t.set = wanted.length > 0 ? set : [];
    const places = placesOf(t);
    const what = t.set.flatMap((one, i) =>
      one
        ? [
            `${places[i]?.name ?? `Card ${i + 1}`}: ${tarotName(tarotCard(one.card).name, one.isReversed)}`,
          ]
        : [],
    );
    writeLine(
      t,
      name,
      what.length > 0
        ? `(staff) sets the next cards. ${what.join(", ")}.`
        : "(staff) leaves the next cards to chance.",
      true,
    );
  },

  stacked: (t) => ({
    canSet: t.phase === "between",
    places: Array.from({ length: settable(t) }, (_, i) => placesOf(t)[i]?.name ?? `Card ${i + 1}`),
    cards: DECK.cards.map(({ id, name }) => ({ id, name })),
    hasReversed: canReverse(t),
    set: t.set,
  }),

  // Nobody is hurried, and there is nothing to run out.
  timeOut() {},
  turn: (t) => ({ waitingOn: [], number: t.step }),
  ended: () => null,

  totals: (t) => t.seats.map(({ id, left }) => ({ id, bought: 0, balance: 0, left })),

  view(t, id): TarotView {
    const isReader = id !== null && t.reader === id;
    const seats = [t.reader, t.asker].flatMap((one) => t.seats.filter((seat) => seat.id === one));
    return {
      kind: "tarot",
      phase: t.phase,
      games: t.games,
      step: t.step,
      seats: seats.map((seat) => ({ ...seat, computer: false, isReader: seat.id === t.reader })),
      me: isReader || (id !== null && t.asker === id) ? { id: id!, isReader } : null,
      hasFreeSeat: t.reader === null || t.asker === null,
      spread: t.spread,
      spreads: isReader ? DECK.spreads.map((one) => ({ id: one.id, name: one.name })) : [],
      spreadName: spreadOf(t.spread).name,
      cards: t.laid.map((laid, spot) => {
        const place = placesOf(t)[spot];
        const where = {
          place: placeOf(t, spot),
          at: place?.at ?? null,
          isAcross: place?.across === true,
        };
        if (!laid.isUp) return { ...where, up: null };
        const { name, number, picture, hint, reversed } = tarotCard(laid.card);
        const words = laid.isReversed ? reversed : hint;
        return {
          ...where,
          up: {
            name,
            number: number ?? "",
            picture: picture ?? null,
            isReversed: laid.isReversed,
            ...(isReader && words ? { hint: words } : {}),
          },
        };
      }),
      more: isReader ? moreLeft(t) : 0,
      back: DECK.back ?? null,
      isPixelArt: DECK.isPixelArt,
      log: t.log.filter(({ staffOnly }) => !staffOnly),
    };
  },

  rounds: (moves) =>
    linesByRound(moves, ({ games }) => games).map(({ round, at, lines }) => ({
      title: round ? `Reading ${round}` : "Before the first reading",
      at,
      lines,
      held: [],
    })),
};

/** What only the reader can do. */
function read(t: TarotState, action: TableAction): void {
  if (action.do === "spread") {
    const spread = DECK.spreads.find(({ id }) => id === action.spread);
    if (!spread || t.phase !== "between") throw new TableError(MOVED_ON);
    if (spread.id === t.spread) return;
    t.spread = spread.id;
    // What staff set stays, by the number of the place.
    t.set = t.set.slice(0, settable(t));
    return;
  }
  if (action.do === "lay") {
    // Pressed twice: they lie there already.
    if (action.game !== t.games) return;
    if (t.phase !== "between") throw new TableError(MOVED_ON);
    return lay(t);
  }
  if (t.phase !== "laid" || action.game !== t.games) throw new TableError(MOVED_ON);
  if (action.do === "turn") return turnUp(t, action.spot);
  if (action.do === "more") {
    // Pressed twice: one card came for it.
    if (action.has !== t.laid.length) return;
    if (moreLeft(t) === 0) throw new TableError("That's as many cards as fit on the table.");
    const asked = typeof action.to === "number" ? action.to : null;
    if (asked !== null && !t.laid[asked]?.isUp) throw new TableError(MOVED_ON);
    // One that goes with a card which goes with another goes with that one too.
    const to = asked === null ? null : (t.laid[asked]!.to ?? asked);
    t.laid.push({ ...take(t, t.laid.length), to });
    return say(t, nameOf(t, t.reader), "lays down one more card.");
  }
  if (action.do !== "gather") throw new TableError(MOVED_ON);
  gather(t);
  say(t, nameOf(t, t.reader), "gathers the cards.");
}
