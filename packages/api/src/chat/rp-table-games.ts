/**
 * The games that can be played at a table, and what whoever starts one decides: how
 * many computer players there are and the house rules. Used by the start screen
 * (rp-table-start.ts), the table itself and the server.
 */

import { named } from "./rp-table-look.ts";

export type GameId =
  | "draw-poker"
  | "holdem"
  | "twenty-one"
  | "farkle"
  | "liars-dice"
  | "crown-and-anchor"
  | "chess"
  | "checkers"
  | "four-in-a-row"
  | "mancala"
  | "backgammon"
  | "dominoes"
  | "hearts-game";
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
  usual: number | boolean;
  /** The rule in the line above the table; nothing when there is nothing to say. */
  said(value: number | boolean): string;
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
  /** The most people at a tournament's table, where that isn't two or five. */
  mostPeople?: number;
  /** Always against the house: for fun, or for currency where the house has some. */
  isAgainstHouse?: true;
  /** Not for tournaments: it doesn't end with one of them ahead. */
  noTournament?: true;
  /** Nobody can play it well or badly. */
  isLuck?: true;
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
];

export const gameKind = (id: string): GameKind | undefined => GAMES.find((one) => one.id === id);

/** How currency changes hands, after the line that says who owes it. */
export const whenMoved = (paid = false): string =>
  paid ? " The game moves it by itself." : " Staff can move it after the game.";

/** Whether a game can be played for this at all. */
export const isPlayedFor = (kind: GameKind, stakes: string): boolean =>
  stakes === "fun" || (stakes === "currency" ? kind.forCurrency : !kind.isAgainstHouse);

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
  const sent = (value ?? {}) as Record<string, unknown>;
  const picked = (sent.rules ?? {}) as Record<string, unknown>;
  const rules: Rules = {};
  for (const { key, of, usual, needsHouse } of kind.rules) {
    const choice = picked[key] ?? usual;
    if (needsHouse && !canUseHouse && choice !== usual) return null;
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
  return { rules, computers, hard: sent.hard === true, each };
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
