/**
 * The games that can be played at a table, and what whoever starts one decides: how
 * many computer players there are and the house rules. Used by the start screen
 * (rp-table-start.ts), the table itself and the server.
 */

import { money } from "./rp-money.ts";
import { hasDeck, named } from "./rp-table-look.ts";
import { MAX_PLAYERS, MIN_PLAYERS } from "./rp-werewolf-words.ts";

export type GameId =
  | "draw-poker"
  | "holdem"
  | "twenty-one"
  | "farkle"
  | "liars-dice"
  | "crown-and-anchor"
  | "darts"
  | "arm-wrestling"
  | "roulette"
  | "slots"
  | "raffle"
  | "chess"
  | "checkers"
  | "four-in-a-row"
  | "mancala"
  | "backgammon"
  | "dominoes"
  | "hearts-game"
  | "werewolf"
  | "tarot";
export type Rules = Record<string, number | boolean>;

/** Fixed when the table starts, and shown to everybody before they sit down. */
export interface Setup {
  rules: Rules;
  /** Seats the computer fills until somebody takes them. */
  computers: number;
  /** The computer plays well. */
  hard: boolean;
  /** Local currency every loser pays the winner, in a game without chips; else 0. */
  each: number;
  /** Which of the game's decks is on the table; without one, its usual cards. */
  deck?: string;
  /** What the house rules of the place add: the name of whoever deals for the house. */
  dealer?: string;
  /** The most one bet can be there, in chips. */
  most?: number;
}

export interface HouseRule {
  key: string;
  label: string;
  about?: string;
  /** What there is to pick from; without it the rule is on or off. */
  of?: readonly number[];
  /** What off and on are called, when it is a choice between two things. */
  names?: readonly [off: string, on: string];
  /** Anything but the usual is against the house: for fun, or where the house has currency. */
  needsHouse?: true;
  /** Means nothing without currency. */
  onlyForCurrency?: true;
  usual: number | boolean;
  /** The rule in the line above the table; nothing when there is nothing to say. */
  said(value: number | boolean): string;
}

export interface StakesWords {
  /** Over the ways to play for something. */
  ask: string;
  /** After the box for how much currency. */
  each: string;
  /** While that box makes no sense. */
  eachMissing: string;
  /** An example in the box for something else, and what is said while it is empty. */
  example: string;
  missing: string;
  /** The line at the table. */
  fun: string;
  currency(each: number): string;
  own(text: string): string;
}

export interface GameKind {
  id: GameId;
  group: string;
  title: string;
  about: string;
  /** Played for chips; else a game has one winner. */
  chips: boolean;
  /** Whether local currency can be played for. */
  forCurrency: boolean;
  mostComputers: number;
  /** Computer players it starts with, unless somebody picks another number. */
  usualComputers?: number;
  /**
   * Computer players only make up the numbers here, and all play alike. This is the fewest that
   * can play, so it is asked how many the table is filled up to, from this many.
   */
  fillsUpFrom?: number;
  /** The most people at a tournament's table, where that isn't two or five. */
  mostPeople?: number;
  /** Always against the house: for fun, or for currency where the house has some. */
  isAgainstHouse?: true;
  /** Not for tournaments: it doesn't end with one of them ahead. */
  noTournament?: true;
  /** Played with a deck of cards, so it can be any deck the game has. */
  usesCards?: true;
  /** Nobody can play it well or badly. */
  isLuck?: true;
  /** A game has to ask for it before anybody can play it. */
  isAskedFor?: true;
  /** What is played for, where the usual words don't fit. */
  words?: StakesWords;
  /** Nobody wins, so there is nothing to play for. */
  hasNoWinner?: true;
  rules: readonly HouseRule[];
}

export const EACH_MAX = 1_000;
/** What a table goes by when nobody chose anything. */
export const PLAIN_SETUP: Setup = { rules: {}, computers: 0, hard: false, each: 0 };
/** The fewest points that count as a first score, where that rule is on. */
export const FIRST_POINTS = 500;

export const num = (value: number): string => value.toLocaleString("en-US");

const CHIPS: HouseRule = {
  key: "chips",
  label: "Chips each",
  of: [10, 20, 50],
  usual: 20,
  said: (chips) => `${chips} chips each`,
};

/** Where bets are larger, or somebody has to be able to pay everybody else. */
const MORE_CHIPS: HouseRule = { ...CHIPS, of: [20, 50, 100], usual: 50 };

const TAKE_BACK: HouseRule = {
  key: "back",
  label: "Moves can be taken back",
  about: "Only if the other player agrees.",
  usual: false,
  said: (on) => (on ? "moves can be taken back" : ""),
};

export const GAMES: readonly GameKind[] = [
  {
    id: "draw-poker",
    group: "Cards",
    title: "Five-card draw",
    usesCards: true,
    about: "2-5 players",
    chips: true,
    forCurrency: true,
    mostComputers: 3,
    rules: [CHIPS],
  },
  {
    id: "holdem",
    group: "Cards",
    title: "Texas hold'em",
    usesCards: true,
    about: "2-5 players",
    chips: true,
    forCurrency: true,
    mostComputers: 3,
    rules: [MORE_CHIPS],
  },
  {
    id: "twenty-one",
    group: "Cards",
    title: "Twenty-one",
    usesCards: true,
    about: "1-5 players",
    chips: true,
    forCurrency: true,
    mostComputers: 3,
    noTournament: true,
    rules: [
      CHIPS,
      {
        key: "turns",
        label: "Who deals",
        names: ["The computer", "Take turns"],
        needsHouse: true,
        usual: true,
        said: (on) => (on ? "" : "the computer deals"),
      },
      {
        key: "natural",
        label: "Two cards that make 21 pay double",
        usual: true,
        said: (on) => (on ? "21 in two cards pays double" : ""),
      },
      {
        key: "stop17",
        label: "The dealer draws up to 16 and stops at 17",
        about: "If not, the dealer decides.",
        usual: true,
        said: (on) => (on ? "" : "the dealer decides when to stop"),
      },
      {
        key: "double",
        label: "You can double down and split pairs",
        usual: true,
        said: (on) => (on ? "" : "no doubling or splitting"),
      },
    ],
  },
  {
    // The suit is called "hearts" already.
    id: "hearts-game",
    group: "Cards",
    title: "Hearts",
    usesCards: true,
    about: "3-5 players",
    chips: false,
    forCurrency: true,
    mostComputers: 3,
    // It takes three, and is best with four.
    usualComputers: 3,
    // A tournament's tables can come out at two people.
    noTournament: true,
    rules: [
      {
        key: "goal",
        label: "Play until somebody has",
        about: "The fewest points win.",
        of: [25, 50, 100],
        usual: 50,
        said: (goal) => `until somebody has ${goal} points`,
      },
      {
        key: "pass",
        label: "Pass three cards before most hands",
        usual: true,
        said: (on) => (on ? "" : "no cards are passed"),
      },
      {
        key: "moon",
        label: "Taking every point gives them to the others",
        usual: true,
        said: (on) => (on ? "" : "taking every point is just bad luck"),
      },
    ],
  },
  {
    id: "farkle",
    group: "Dice",
    title: "Farkle",
    about: "2-5 players",
    chips: false,
    forCurrency: true,
    mostComputers: 3,
    rules: [
      {
        key: "goal",
        label: "Play to",
        of: [2_500, 5_000, 10_000],
        usual: 5_000,
        said: (goal) => `first to ${num(Number(goal))}`,
      },
      {
        key: "dice",
        label: "Dice",
        of: [5, 6],
        usual: 6,
        said: (dice) => (dice === 5 ? "five dice" : ""),
      },
      {
        key: "start",
        label: `${FIRST_POINTS} points in one turn to get on the board`,
        usual: false,
        said: (on) => (on ? `${FIRST_POINTS} to get on the board` : ""),
      },
      {
        key: "strikes",
        label: "Three farkles in a row cost 500",
        usual: false,
        said: (on) => (on ? "three farkles in a row cost 500" : ""),
      },
    ],
  },
  {
    id: "liars-dice",
    group: "Dice",
    title: "Liar's dice",
    about: "2-5 players",
    chips: false,
    forCurrency: true,
    mostComputers: 3,
    rules: [
      {
        key: "dice",
        label: "Dice each",
        about: "With fewer, a game is over sooner.",
        of: [3, 4, 5],
        usual: 5,
        said: (dice) => (dice === 5 ? "" : `${dice} dice each`),
      },
      {
        key: "wild",
        label: "Ones count as every number",
        usual: true,
        said: (on) => (on ? "ones count as every number" : ""),
      },
    ],
  },
  {
    id: "crown-and-anchor",
    group: "Dice",
    title: "Crown and anchor",
    about: "1-5 players",
    chips: true,
    forCurrency: true,
    mostComputers: 3,
    noTournament: true,
    isLuck: true,
    rules: [
      MORE_CHIPS,
      {
        key: "turns",
        label: "Who holds the bank",
        names: ["The computer", "Take turns"],
        needsHouse: true,
        usual: true,
        said: (on) => (on ? "" : "the computer holds the bank"),
      },
    ],
  },
  {
    id: "darts",
    group: "At the bar",
    title: "Darts",
    about: "2-5 players",
    chips: false,
    forCurrency: true,
    mostComputers: 3,
    rules: [
      {
        key: "from",
        label: "Count down from",
        of: [101, 301, 501],
        usual: 301,
        said: (from) => `from ${from}`,
      },
      {
        key: "double",
        label: "The last dart has to be a double",
        usual: false,
        said: (on) => (on ? "finish on a double" : ""),
      },
    ],
  },
  {
    id: "arm-wrestling",
    group: "At the bar",
    title: "Arm wrestling",
    about: "2 players",
    chips: false,
    forCurrency: true,
    mostComputers: 1,
    rules: [
      {
        key: "pins",
        label: "Wins needed",
        of: [1, 2, 3],
        usual: 2,
        said: (pins) => (pins === 1 ? "one try" : `first to win ${pins}`),
      },
    ],
  },
  {
    id: "roulette",
    group: "Luck",
    title: "Roulette",
    about: "1-5 players",
    chips: true,
    forCurrency: true,
    mostComputers: 3,
    noTournament: true,
    isLuck: true,
    isAskedFor: true,
    rules: [
      { ...CHIPS, of: [50, 100, 200], usual: 100 },
      {
        key: "turns",
        label: "Who holds the bank",
        names: ["The computer", "Take turns"],
        needsHouse: true,
        usual: true,
        said: (on) => (on ? "" : "the computer holds the bank"),
      },
      {
        key: "zeros",
        label: "Zeros on the wheel",
        about: "The bank lives on them. Without one, nobody has an edge.",
        of: [0, 1, 2],
        usual: 1,
        said: (zeros) => ["no zero", "one zero", "two zeros"][Number(zeros)]!,
      },
    ],
  },
  {
    id: "slots",
    group: "Luck",
    title: "Slot machines",
    about: "1-5 players",
    chips: true,
    forCurrency: true,
    mostComputers: 0,
    noTournament: true,
    isAgainstHouse: true,
    isLuck: true,
    isAskedFor: true,
    rules: [
      MORE_CHIPS,
      {
        key: "back",
        label: "Pays back",
        about: "Out of every 100 chips, in the long run.",
        of: [85, 93, 98],
        usual: 93,
        said: (back) => `pays back ${back} of every 100 chips`,
      },
    ],
  },
  {
    id: "raffle",
    group: "Luck",
    title: "Raffle",
    about: "Up to 60 people",
    chips: false,
    forCurrency: true,
    mostComputers: 0,
    noTournament: true,
    isLuck: true,
    words: {
      ask: "What is the prize?",
      each: "for a ticket. The tickets make the prize.",
      eachMissing: "Say what a ticket costs, in whole currency.",
      example: "A basket of apples",
      missing: "Write what the prize is.",
      fun: "Just for fun",
      currency: (each) => `A ticket is ${money(each)}`,
      own: (text) => `The prize: ${text}`,
    },
    rules: [
      {
        key: "most",
        label: "Tickets each",
        about: "The most one person can take.",
        of: [1, 5, 20],
        usual: 5,
        said: (most) => (most === 1 ? "one ticket each" : `up to ${most} tickets each`),
      },
      {
        key: "winners",
        label: "Winners",
        of: [1, 2, 3],
        usual: 1,
        said: (winners) => (winners === 1 ? "" : `${winners} winners`),
      },
      {
        key: "host",
        label: "You can take tickets too",
        about: "Whoever starts the raffle runs it and does the draw.",
        usual: false,
        said: (on) => (on ? "whoever runs it takes part" : ""),
      },
      {
        key: "half",
        label: "Half of what the tickets cost is yours",
        about: "For whoever runs the raffle.",
        onlyForCurrency: true,
        usual: false,
        said: (on) => (on ? "half goes to whoever runs it" : ""),
      },
    ],
  },
  {
    id: "chess",
    group: "Board games",
    title: "Chess",
    about: "2 players",
    chips: false,
    forCurrency: false,
    mostComputers: 1,
    rules: [TAKE_BACK],
  },
  {
    id: "checkers",
    group: "Board games",
    title: "Checkers",
    about: "2 players",
    chips: false,
    forCurrency: false,
    mostComputers: 1,
    rules: [
      {
        key: "must",
        label: "If you can jump, you have to",
        usual: true,
        said: (on) => (on ? "" : "you don't have to jump"),
      },
      TAKE_BACK,
    ],
  },
  {
    id: "four-in-a-row",
    group: "Board games",
    title: "Four in a row",
    about: "2 players",
    chips: false,
    forCurrency: false,
    mostComputers: 1,
    rules: [TAKE_BACK],
  },
  {
    id: "mancala",
    group: "Board games",
    title: "Mancala",
    about: "2 players",
    chips: false,
    forCurrency: false,
    mostComputers: 1,
    rules: [
      {
        key: "stones",
        label: "Stones in each pit",
        of: [3, 4, 6],
        usual: 4,
        said: (stones) => (stones === 4 ? "" : `${stones} stones in each pit`),
      },
      TAKE_BACK,
    ],
  },
  {
    id: "backgammon",
    group: "Board games",
    title: "Backgammon",
    about: "2 players",
    chips: false,
    forCurrency: false,
    mostComputers: 1,
    rules: [
      {
        key: "pieces",
        label: "Pieces each",
        about: "With three, a game takes a few minutes.",
        of: [3, 15],
        usual: 15,
        said: (pieces) => (pieces === 15 ? "" : `${pieces} pieces each`),
      },
    ],
  },
  {
    id: "dominoes",
    group: "Board games",
    title: "Dominoes",
    about: "2-4 players",
    chips: false,
    forCurrency: true,
    mostComputers: 3,
    mostPeople: 4,
    rules: [
      {
        key: "goal",
        label: "Play to",
        of: [25, 50, 100],
        usual: 50,
        said: (goal) => `first to ${goal}`,
      },
      {
        key: "draw",
        label: "If nothing fits",
        names: ["Pass", "Draw tiles"],
        usual: true,
        said: (on) => (on ? "" : "no drawing"),
      },
    ],
  },
  {
    id: "werewolf",
    group: "Talking",
    title: "Werewolf",
    about: "5-12 players",
    chips: false,
    forCurrency: false,
    mostComputers: MAX_PLAYERS - 1,
    usualComputers: 0,
    fillsUpFrom: MIN_PLAYERS,
    noTournament: true,
    rules: [
      {
        key: "minutes",
        label: "Minutes to talk each day",
        about: "It ends sooner when most want to vote.",
        of: [2, 4, 6],
        usual: 4,
        said: (minutes) => `${minutes} minutes to talk each day`,
      },
      {
        key: "show",
        label: "Say what somebody was when they go out",
        about: "If not, nobody knows until the end.",
        usual: true,
        said: (on) => (on ? "" : "what people were stays secret until the end"),
      },
    ],
  },
  {
    id: "tarot",
    group: "Fortune telling",
    title: "Tarot",
    about: "Read the cards for somebody, or alone",
    chips: false,
    forCurrency: false,
    mostComputers: 0,
    noTournament: true,
    hasNoWinner: true,
    rules: [
      {
        key: "reversed",
        label: "Cards can come upside down",
        about: "Then they mean something else.",
        usual: false,
        said: (on) => (on ? "cards can come upside down" : ""),
      },
    ],
  },
];

export const gameKind = (id: string): GameKind | undefined => GAMES.find((one) => one.id === id);

/**
 * The games people can start here: those a game lists (`tables.games`), or all but the ones it has
 * to ask for. A mistake in the list stops the server, so that nobody finds out at a table.
 */
export function gamesOf({ games }: { games?: readonly GameId[] }): GameId[] {
  const unknown = games?.find((id) => !gameKind(id));
  if (unknown !== undefined) throw new Error(`tables.games has "${unknown}", which is no game.`);
  if (games?.length === 0) throw new Error("tables.games is empty. List at least one game.");
  return GAMES.filter(({ id, isAskedFor }) => (games ? games.includes(id) : !isAskedFor)).map(
    ({ id }) => id,
  );
}

/** How currency changes hands, after the line that says who owes it. */
export const whenMoved = (paid = false): string =>
  paid ? " The game moves it by itself." : " Staff can move it after the game.";

/** Whether a game can be played for this at all. */
export const isPlayedFor = (kind: GameKind, stakes: string): boolean =>
  stakes === "fun" ||
  (!kind.hasNoWinner && (stakes === "currency" ? kind.forCurrency : !kind.isAgainstHouse));

/** What a game is called here: a look can give it another name. */
export const titleOf = (id: string): string => named(id, gameKind(id)?.title ?? id);

export function ruleOf(id: GameId, { rules }: Pick<Setup, "rules">, key: string): number | boolean {
  return rules[key] ?? gameKind(id)!.rules.find((rule) => rule.key === key)!.usual;
}

/** What somebody sent as a setup, checked; null when any of it isn't on offer. */
export function readSetup(
  kind: GameKind,
  stakes: string,
  value: unknown,
  hasHouse = false,
): Setup | null {
  const canUseHouse = stakes === "fun" || (stakes === "currency" && hasHouse);
  if (kind.isAgainstHouse && !canUseHouse) return null;
  if (kind.hasNoWinner && stakes !== "fun") return null;
  const sent = (value ?? {}) as Record<string, unknown>;
  const picked = (sent.rules ?? {}) as Record<string, unknown>;
  const rules: Rules = {};
  for (const { key, of, usual, needsHouse, onlyForCurrency } of kind.rules) {
    const choice = picked[key] ?? usual;
    if (needsHouse && !canUseHouse && choice !== usual) return null;
    if (onlyForCurrency && stakes !== "currency" && choice !== usual) return null;
    const isOffered = of ? of.includes(choice as number) : typeof choice === "boolean";
    if (!isOffered) return null;
    rules[key] = choice as number | boolean;
  }
  const isWhole = (n: unknown, most: number): n is number =>
    Number.isInteger(n) && Number(n) >= 0 && Number(n) <= most;
  const computers = sent.computers ?? 0;
  // The computer owes nobody anything, so it only sits at tables for fun.
  if (!isWhole(computers, stakes === "fun" ? kind.mostComputers : 0)) return null;
  const pays = stakes === "currency" && !kind.chips;
  const each = pays ? sent.each : 0;
  if (!isWhole(each, EACH_MAX) || (pays && each === 0)) return null;
  const { deck } = sent;
  if (deck !== undefined && !(kind.usesCards && typeof deck === "string" && hasDeck(deck))) {
    return null;
  }
  return { rules, computers, hard: sent.hard === true, each, ...(deck ? { deck } : {}) };
}

/** The house rules in one line: what is always worth knowing, and what isn't usual. */
export function houseLine(id: string, { rules }: Pick<Setup, "rules">): string {
  const kind = gameKind(id);
  const said = kind?.rules.map((rule) => rule.said(rules[rule.key] ?? rule.usual)) ?? [];
  const line = said.filter(Boolean).join(", ");
  return line && `${line[0]!.toUpperCase()}${line.slice(1)}`;
}

/** How a game words the skill that swaps a card or throws a die again. */
export interface BendWords {
  /** Such as "Sleight of Hand". */
  skill: string;
  /** What one use takes, such as "1 Luck". */
  cost: string;
  /** What that is counted in, such as "Luck". */
  of: string;
}

/** The same for somebody who can use it, with how much they have left. */
export interface Bend extends BendWords {
  left: number;
}

export const TOURNAMENT_NAME_MAX = 60;
export const TOURNAMENT_PRIZE_MAX = 100;
/** Hands or rounds after which whoever has the most chips wins a match. */
export const TOURNAMENT_ROUNDS = 15;
/** The most people at one table, as the games have it. */
export const seatsAt = (id: string): number => {
  const kind = gameKind(id);
  return kind?.mostPeople ?? (kind?.mostComputers === 1 ? 2 : 5);
};

/** How a table can look, beside the way the game's own look has it. */
export const FELTS = ["plain", "red", "blue", "brown", "black"] as const;
export type Felt = (typeof FELTS)[number];
export const STAKES = ["fun", "currency", "own"] as const;

/** The house rules of one table in a room, as staff set them. */
export interface TableHouse {
  /** What the table is called, such as "The back table". */
  name: string | null;
  /** What can be played there. Null: every game the town has. */
  games: GameId[] | null;
  /** What can be played for. */
  stakes: Array<(typeof STAKES)[number]>;
  /** The highest bet, and the most a loser pays. */
  most: number | null;
  /** Who deals for the house. */
  dealer: string | null;
  felt: Felt;
  /** A line everybody reads before they sit down. */
  words: string | null;
}

export const PLAIN_HOUSE: TableHouse = {
  name: null,
  games: null,
  stakes: [...STAKES],
  most: null,
  dealer: null,
  felt: "plain",
  words: null,
};
export const HOUSE_NAME_MAX = 40;
export const HOUSE_WORDS_MAX = 160;

/** What staff sent, checked, or the line that says what is wrong with it. */
export function readHouse(value: unknown): TableHouse | string {
  const sent = (value ?? {}) as Record<string, unknown>;
  const line = (words: unknown): string | null =>
    (typeof words === "string" && words.replace(/\s+/gu, " ").trim()) || null;
  const [name, dealer, words] = [line(sent.name), line(sent.dealer), line(sent.words)];
  if ([name, dealer].some((one) => one && one.length > HOUSE_NAME_MAX)) {
    return `Names can have ${HOUSE_NAME_MAX} characters.`;
  }
  if (words && words.length > HOUSE_WORDS_MAX) {
    return `The line can have ${HOUSE_WORDS_MAX} characters.`;
  }
  const picked = <T extends string>(from: readonly T[], some: unknown): T[] =>
    from.filter((one) => Array.isArray(some) && some.includes(one));
  const ids = GAMES.map(({ id }) => id);
  const games = sent.games === null || sent.games === undefined ? null : picked(ids, sent.games);
  if (games?.length === 0) return "Leave at least one game on.";
  const stakes = picked(STAKES, sent.stakes);
  if (stakes.length === 0) return "Leave at least one thing to play for.";
  const left = GAMES.filter(({ id }) => !games || games.includes(id));
  if (!left.some((kind) => stakes.some((one) => isPlayedFor(kind, one)))) {
    return "None of these games can be played for that.";
  }
  const most = sent.most ?? null;
  if (most !== null && !(Number.isInteger(most) && Number(most) >= 1 && Number(most) <= EACH_MAX)) {
    return `The highest bet is a whole number up to ${num(EACH_MAX)}.`;
  }
  const felt = FELTS.find((one) => one === sent.felt) ?? "plain";
  return { name, games, stakes, most: most as number | null, dealer, felt, words };
}
