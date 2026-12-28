/** What a look may bring for the game tables: pictures in its `table/` folder, and names. */

const SUITS = ["spades", "hearts", "diamonds", "clubs"];
const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "jack", "queen", "king", "ace"];
const SYMBOLS = ["crown", "anchor", "heart", "diamond", "spade", "club"];
const CHESS = ["pawn", "knight", "bishop", "rook", "queen", "king"];
const BOARDS = ["chess", "checkers", "four-in-a-row", "mancala", "backgammon"];
const OTHERS = [
  "draw-poker",
  "holdem",
  "twenty-one",
  "farkle",
  "liars-dice",
  "crown-and-anchor",
  "darts",
  "arm-wrestling",
  "werewolf",
  "roulette",
  "slots",
  "raffle",
  "hearts-game",
  "dominoes",
  "tarot",
];
const REEL = ["cherry", "lemon", "clover", "bell", "star", "seven"];
const ROLES = ["wolf", "seer", "healer", "villager"];
/** What a line can call by its name, whatever that is here. */
const ROLE_NAMES: ReadonlySet<string> = new Set([...ROLES, "wolves", "village"]);

/** Every picture there can be, without its ending. */
export const TABLE_PICTURES: ReadonlySet<string> = new Set([
  "card-back",
  ...SUITS.map((suit) => `suit-${suit}`),
  ...RANKS.flatMap((rank) => [`card-${rank}`, ...SUITS.map((suit) => `card-${rank}-${suit}`)]),
  ...[1, 2, 3, 4, 5, 6].map((die) => `die-${die}`),
  ...SYMBOLS.map((symbol) => `symbol-${symbol}`),
  ...REEL.map((symbol) => `reel-${symbol}`),
  ...BOARDS.map((board) => `board-${board}`),
  ...["white", "black"].flatMap((side) => CHESS.map((piece) => `piece-chess-${side}-${piece}`)),
  ...["white", "red"].flatMap((side) => [
    `piece-checkers-${side}`,
    `piece-checkers-${side}-king`,
    `piece-four-in-a-row-${side}`,
    `piece-backgammon-${side}`,
  ]),
  "stone",
  "board-darts",
  ...[0, 1, 2, 3, 4, 5, 6].map((number) => `domino-${number}`),
  "domino-back",
  ...ROLES.map((role) => `role-${role}`),
]);

/** What can have another name at the tables: the suits, the symbols on dice and reels, the roles, and the games. */
export const TABLE_NAMES: ReadonlySet<string> = new Set([
  ...SUITS,
  ...SYMBOLS,
  ...REEL,
  ...BOARDS,
  ...OTHERS,
  ...ROLES,
  "wolves",
  "village",
]);

/** What can be said in other words, with what may stand in it. */
export const TABLE_LINES: ReadonlyMap<string, readonly string[]> = new Map<
  string,
  readonly string[]
>([
  ...ROLES.map((role) => [`about-${role}`, []] as const),
  ...["night-first", "night", "dawn-first", "dawn-quiet", "vote", "vote-none"].map(
    (line) => [line, []] as const,
  ),
  ["village-wins", []],
  ["wolves-win", []],
  ["dawn-out", ["name"]],
  ["vote-out", ["name"]],
  ["was-role", ["name", "role"]],
]);

export interface TableLook {
  /** Where each picture is in the look's folder, by its name without the ending. */
  pictures: Record<string, string>;
  names: Record<string, string>;
  /** What is said in a game, by the name of the line. */
  lines: Record<string, string>;
  /** The pictures are pixel art: made larger, they keep their hard edges. */
  isPixelArt: boolean;
}

const NAME_MOST = 24;
const LINE_MOST = 160;

function wrongLine(name: string, now: unknown): string | null {
  const holes = TABLE_LINES.get(name);
  if (!holes) return `there is no line "${name}" at the tables`;
  if (typeof now !== "string" || !now.trim() || now.length > LINE_MOST) {
    return `the line "${name}" has to be 1 to ${LINE_MOST} letters`;
  }
  const unknown = [...now.matchAll(/\{(\w*)\}/gu)].find(
    ([, hole]) => !holes.includes(hole!) && !ROLE_NAMES.has(hole!),
  );
  if (unknown) return `the line "${name}" can't have ${unknown[0]} in it`;
  const missing = holes.find((hole) => !now.includes(`{${hole}}`));
  return missing ? `the line "${name}" has to have {${missing}} in it` : null;
}

/** What is wrong with `table` in a theme.json, or null. */
export function wrongTable(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return `"table" is not a list of names`;
  }
  for (const [key, set] of Object.entries(value)) {
    if (key === "isPixelArt" && typeof set === "boolean") continue;
    if (key === "lines" && typeof set === "object" && set !== null) {
      const wrong = Object.entries(set)
        .map(([name, now]) => wrongLine(name, now))
        .find((one) => one !== null);
      if (wrong) return wrong;
      continue;
    }
    if (key !== "names" || typeof set !== "object" || set === null) {
      return `"${key}" can't be set for the tables`;
    }
    for (const [name, now] of Object.entries(set as object)) {
      if (!TABLE_NAMES.has(name)) return `there is no "${name}" at the tables to name`;
      if (typeof now !== "string" || !now.trim() || now.length > NAME_MOST) {
        return `the name for "${name}" has to be 1 to ${NAME_MOST} letters`;
      }
    }
  }
  return null;
}
