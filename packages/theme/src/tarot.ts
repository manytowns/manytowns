import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";

/** The deck for readings at the tables: a look's `tarot/` folder, with `deck.json` and pictures. */

export interface TarotCard {
  /** Small letters, digits and dashes. Its picture has the same name. */
  id: string;
  name: string;
  /** Printed at the top of a card that has no picture, such as "XVI". */
  number?: string;
  /** A few words for the reader. */
  hint?: string;
  /** The same for when the card lies upside down. */
  reversed?: string;
  /** Where its picture is in the look's folder. */
  picture?: string;
}

/** One place for a card, in cards from the left and from the top. */
export interface TarotPlace {
  name: string;
  at: readonly [x: number, y: number];
  /** Lies on its side, over the card that is there already. */
  across?: boolean;
}

export interface TarotSpread {
  id: string;
  name: string;
  /** None: the reader lays down as many as they like. */
  places: readonly TarotPlace[];
}

export interface TarotDeck {
  cards: readonly TarotCard[];
  spreads: readonly TarotSpread[];
  /** The picture on the back of every card. */
  back?: string;
  isPixelArt: boolean;
}

/** `deck.json`. A game writes `cards` for a deck of its own, or `changes` for some cards of ours. */
export interface TarotPack {
  cards?: TarotCard[];
  changes?: Record<string, Partial<Omit<TarotCard, "id" | "picture">>>;
  spreads?: TarotSpread[];
  isPixelArt?: boolean;
  /** From the folder, by the name without the ending. */
  pictures: Record<string, string>;
}

export const TAROT_CARDS = [10, 100] as const;
/** The most places a spread can have, and how far across and down they can be. */
export const TAROT_PLACES = 10;
const FAR = [6, 4] as const;
const BACK = "card-back";
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const NAME_MOST = 40;
const HINT_MOST = 200;

const isText = (value: unknown, most: number): boolean =>
  typeof value === "string" && value.trim() !== "" && value.length <= most;
const isList = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** The first key that nothing here reads: a slip of the pen. */
const strange = (value: object, known: readonly string[]): string | undefined =>
  Object.keys(value).find((key) => !known.includes(key));

const WORDS = { name: NAME_MOST, number: 8, hint: HINT_MOST, reversed: HINT_MOST } as const;

function wrongWords(about: string, card: Record<string, unknown>): string | null {
  for (const [key, most] of Object.entries(WORDS)) {
    if (card[key] !== undefined && !isText(card[key], most)) {
      return `the ${key} of "${about}" has to be 1 to ${most} letters`;
    }
  }
  return null;
}

function wrongCards(cards: unknown): string | null {
  const [least, most] = TAROT_CARDS;
  if (!Array.isArray(cards) || cards.length < least || cards.length > most) {
    return `"cards" has to be a list of ${least} to ${most} cards`;
  }
  const seen = new Set<string>();
  for (const card of cards as unknown[]) {
    if (!isList(card) || typeof card.id !== "string" || !ID.test(card.id) || card.id === BACK) {
      return `a card needs an "id" in small letters, such as "old-mill"`;
    }
    const odd = strange(card, ["id", ...Object.keys(WORDS)]);
    if (odd) return `"${odd}" can't be set for "${card.id}"`;
    if (seen.has(card.id)) return `there are two cards called "${card.id}"`;
    seen.add(card.id);
    if (card.name === undefined) return `"${card.id}" needs a name`;
    const wrong = wrongWords(card.id, card);
    if (wrong) return wrong;
  }
  return null;
}

function wrongSpreads(spreads: unknown): string | null {
  if (!Array.isArray(spreads) || spreads.length === 0) return `"spreads" has to be a list`;
  const seen = new Set<string>();
  for (const spread of spreads as unknown[]) {
    if (!isList(spread) || typeof spread.id !== "string" || !ID.test(spread.id)) {
      return `a spread needs an "id" in small letters`;
    }
    const { id, name, places } = spread;
    if (seen.has(id as string)) return `there are two spreads called "${id}"`;
    seen.add(id as string);
    const odd = strange(spread, ["id", "name", "places"]);
    if (odd) return `"${odd}" can't be set for the spread "${id}"`;
    if (!isText(name, NAME_MOST)) return `the spread "${id}" needs a name`;
    if (!Array.isArray(places) || places.length > TAROT_PLACES) {
      return `the spread "${id}" can have up to ${TAROT_PLACES} places`;
    }
    for (const place of places as unknown[]) {
      const at = isList(place) ? place.at : null;
      const isThere =
        Array.isArray(at) &&
        at.length === 2 &&
        at.every((n, i) => typeof n === "number" && n >= 0 && n <= FAR[i]!);
      if (!isList(place) || !isText(place.name, NAME_MOST) || !isThere) {
        return `each place in "${id}" needs a name, and "at": 0 to ${FAR[0]} across, 0 to ${FAR[1]} down`;
      }
      const wrong = strange(place, ["name", "at", "across"]);
      if (wrong) return `"${wrong}" can't be set for a place in "${id}"`;
      if (place.across !== undefined && typeof place.across !== "boolean") {
        return `"across" is true or false`;
      }
    }
  }
  return null;
}

/** What is wrong with a deck.json, or null. */
export function wrongDeck(value: unknown): string | null {
  if (!isList(value)) return "it is not a deck";
  const odd = strange(value, ["cards", "changes", "spreads", "isPixelArt"]);
  if (odd) return `there is no "${odd}"`;
  const { cards, changes, spreads, isPixelArt } = value;
  if (cards !== undefined && changes !== undefined) {
    return `write "cards" for a deck of your own or "changes" for some cards of ours, not both`;
  }
  if (isPixelArt !== undefined && typeof isPixelArt !== "boolean") {
    return `"isPixelArt" is true or false`;
  }
  if (changes !== undefined) {
    if (!isList(changes)) return `"changes" is not a list of cards`;
    for (const [id, card] of Object.entries(changes)) {
      if (!isList(card)) return `"${id}" is not a card`;
      const wrong = strange(card, Object.keys(WORDS));
      if (wrong) return `"${wrong}" can't be set for "${id}"`;
      const words = wrongWords(id, card);
      if (words) return words;
    }
  }
  return (
    (cards === undefined ? null : wrongCards(cards)) ??
    (spreads === undefined ? null : wrongSpreads(spreads))
  );
}

/** The deck in a look's folder; undefined when it has none. */
export function readTarot(folder: string, isPicture: (file: string) => boolean) {
  const inside = join(folder, "tarot");
  if (!existsSync(inside)) return undefined;
  const path = join(inside, "deck.json");
  const pack = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as unknown) : {};
  const wrong = wrongDeck(pack);
  if (wrong) throw new Error(`${path}: ${wrong}`);
  const pictures: Record<string, string> = {};
  for (const file of readdirSync(inside).filter(isPicture)) {
    const name = basename(file, extname(file));
    if (pictures[name]) throw new Error(`${inside}: there are two pictures called ${name}`);
    pictures[name] = `tarot/${file}`;
  }
  return { ...(pack as Omit<TarotPack, "pictures">), pictures };
}

/** Our deck with what the game brings. `where`: the game's folder, for what is wrong with it. */
export function tarotDeck(base: TarotPack, game?: TarotPack, where = "tarot"): TarotDeck {
  const isOwn = game?.cards !== undefined;
  const cards = (game?.cards ?? base.cards ?? []).map((card): TarotCard => {
    const change = game?.changes?.[card.id];
    // Our pictures have the name of the card on them, so one with another name can't keep its picture.
    const isOurs = !isOwn && change?.name === undefined && change?.number === undefined;
    const picture = game?.pictures[card.id] ?? (isOurs ? base.pictures[card.id] : undefined);
    return { ...card, ...change, ...(picture ? { picture } : {}) };
  });
  const ids = new Set(cards.map(({ id }) => id));
  const unknown = [...Object.keys(game?.changes ?? {}), ...Object.keys(game?.pictures ?? {})].find(
    (id) => id !== BACK && !ids.has(id),
  );
  if (unknown) throw new Error(`${where}: the deck has no card called "${unknown}"`);
  const spreads = game?.spreads ?? base.spreads ?? [];
  const large = spreads.find(({ places }) => places.length > cards.length);
  if (large) throw new Error(`${where}: the deck is too small for the spread "${large.id}"`);
  const back = game?.pictures[BACK] ?? (isOwn ? undefined : base.pictures[BACK]);
  return {
    cards,
    spreads,
    ...(back ? { back } : {}),
    isPixelArt: game?.isPixelArt ?? (isOwn ? false : (base.isPixelArt ?? false)),
  };
}
