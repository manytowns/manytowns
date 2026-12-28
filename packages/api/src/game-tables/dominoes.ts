/**
 * Dominoes for two to four, with the 28 tiles up to double six: put a tile at either end of the
 * line until somebody has none left, or nobody can go on.
 */
import { randomInt } from "node:crypto";
import {
  endsFor,
  everyTile,
  isDouble,
  openAt,
  pipsOf,
  pipsOfAll,
  tileName,
  turned,
  type End,
} from "../chat/rp-dominoes-rules.ts";
import { chooseTile } from "./dominoes-computer.ts";
import { pointsGame, type Round, type RoundRules, type Say } from "./points-game.ts";
import { TableError } from "./table-game.ts";

export interface DominoesRound extends Round {
  order: string[];
  hands: Record<string, string[]>;
  /** Face down on the table. */
  stock: string[];
  /** From left to right. */
  line: string[];
  /** Where in the line the first tile lies, so that the screen can build outward from it. */
  first: number;
  /** The end the last tile went to. */
  end: End | null;
  turn: number;
  /** The tile the first round has to start with. */
  opening: string | null;
  /** How many passed in a row. */
  passes: number;
  /** What everybody did in their last turn. */
  said: Record<string, string>;
  /** Numbers they had nothing for. */
  lacks: Record<string, string[]>;
  /** Tiles are drawn until one fits. */
  draws: boolean;
  isOver: boolean;
  /** Who has won the round; nobody when two are equally low. */
  winner: string | null;
}

const currentId = ({ order, turn }: DominoesRound): string => order[turn]!;
const isBlocked = ({ isOver, hands }: DominoesRound): boolean =>
  isOver && Object.values(hands).every((hand) => hand.length > 0);

/** The tiles somebody can put down, with the ends they fit at. */
export function playable(round: DominoesRound, id: string): Array<{ tile: string; ends: End[] }> {
  return round.hands[id]!.filter((tile) => round.opening === null || tile === round.opening)
    .map((tile) => ({ tile, ends: endsFor(round.line, tile) }))
    .filter(({ ends }) => ends.length > 0);
}

function next(round: DominoesRound): void {
  round.turn = (round.turn + 1) % round.order.length;
  round.turns += 1;
}

function put(round: DominoesRound, id: string, tile: string, end: End, say: Say): void {
  const { line } = round;
  const isFirst = line.length === 0;
  if (isFirst) line.push(tile);
  else if (end === "left") {
    line.unshift(tile[1] === openAt(line, "left") ? tile : turned(tile));
    round.first += 1;
  } else line.push(tile[0] === openAt(line, "right") ? tile : turned(tile));
  round.hands[id] = round.hands[id]!.filter((one) => one !== tile);
  Object.assign(round, { end, opening: null, passes: 0 });
  round.said[id] = `Played ${tileName(tile)}`;
  say(id, `plays ${tileName(tile)}${isFirst ? "" : ` on the ${end}`}.`);
  if (round.hands[id]!.length === 0) {
    say(id, "is out of tiles.");
    return finish(round, id, say);
  }
  next(round);
}

/** Draws until something fits. The turn goes on either way: they may have to pass after it. */
function draw(round: DominoesRound, id: string, say: Say): void {
  let count = 0;
  remember(round, id);
  while (round.stock.length > 0 && playable(round, id).length === 0) {
    round.hands[id]!.push(round.stock.pop()!);
    count += 1;
  }
  round.turns += 1;
  const drew = `${count} ${count === 1 ? "tile" : "tiles"}`;
  round.said[id] = `Drew ${drew}`;
  say(id, `draws ${drew}.`);
}

function pass(round: DominoesRound, id: string, say: Say): void {
  remember(round, id);
  round.passes += 1;
  round.said[id] = "Passed";
  say(id, "passes.");
  if (round.passes < round.order.length) return next(round);
  say(null, "Nobody can go on.");
  const lowest = round.order.toSorted((a, b) => left(round, a) - left(round, b));
  finish(round, left(round, lowest[0]!) === left(round, lowest[1]!) ? null : lowest[0]!, say);
}

function remember(round: DominoesRound, id: string): void {
  const open = [openAt(round.line, "left"), openAt(round.line, "right")];
  round.lacks[id] = [...new Set([...round.lacks[id]!, ...open])];
}

const left = ({ hands }: DominoesRound, id: string): number => pipsOfAll(hands[id]!);

function finish(round: DominoesRound, winner: string | null, say: Say): void {
  Object.assign(round, { isOver: true, winner });
  round.turns += 1;
  for (const id of round.order) {
    const hand = round.hands[id]!;
    if (hand.length > 0) say(id, `had ${hand.map(tileName).join(", ")}: ${left(round, id)}.`);
  }
  if (!winner) return say(null, "Two are equally low, so nobody gets points.");
  say(winner, `gets ${rules.points(round)[winner]} points.`);
}

const rules: RoundRules<DominoesRound> = {
  id: "dominoes",
  title: "Dominoes",
  least: 2,
  most: 4,

  deal(ids, rule, number, last, say) {
    const tiles = everyTile();
    for (let i = tiles.length - 1; i > 0; i -= 1) {
      const j = randomInt(i + 1);
      [tiles[i], tiles[j]] = [tiles[j]!, tiles[i]!];
    }
    const draws = rule("draw") === true;
    // Without drawing there has to be enough in every hand to get anywhere.
    const each = draws && ids.length > 2 ? 5 : 7;
    const hands = Object.fromEntries(
      ids.map((id, i) => [id, tiles.slice(i * each, (i + 1) * each)]),
    );
    const isWon = last !== null && last.winner !== null && ids.includes(last.winner);
    // The highest double starts, or else the heaviest tile.
    const opening = isWon
      ? null
      : Object.values(hands)
          .flat()
          .reduce((a, b) => (startsBefore(b, a) ? b : a));
    const starter = isWon ? last.winner! : ids.find((id) => hands[id]!.includes(opening!))!;
    say(null, `Round ${number} begins.`);
    say(starter, opening ? `has the ${tileName(opening)} and starts.` : "starts.");
    return {
      turns: 0,
      order: ids,
      hands,
      stock: tiles.slice(ids.length * each),
      line: [],
      first: 0,
      end: null,
      turn: ids.indexOf(starter),
      opening,
      passes: 0,
      said: {},
      lacks: Object.fromEntries(ids.map((id) => [id, []])),
      draws,
      isOver: false,
      winner: null,
    };
  },

  waitingFor: (round) => (round.isOver ? [] : [currentId(round)]),

  act(round, id, { do: what, tile, end }, say) {
    const fits = playable(round, id);
    const canDraw = round.draws && round.stock.length > 0;
    if (what === "put") {
      const one = fits.find((fit) => fit.tile === tile);
      if (!one || !one.ends.includes(end as End)) throw new TableError("That doesn't fit there.");
      return put(round, id, one.tile, end as End, say);
    }
    if (fits.length > 0) throw new TableError("You have a tile that fits.");
    if (what === "draw" && canDraw) return draw(round, id, say);
    if (what === "pass" && !canDraw) return pass(round, id, say);
    throw new TableError("The table has moved on. Look again.");
  },

  play(round, id, hard, say) {
    const fits = playable(round, id);
    if (fits.length === 0) {
      if (round.draws && round.stock.length > 0) draw(round, id, say);
      else pass(round, id, say);
      return;
    }
    const after = round.order[(round.turn + 1) % round.order.length]!;
    const best = chooseTile({
      fits,
      hand: round.hands[id]!,
      line: round.line,
      nextLacks: round.lacks[after]!,
      hard,
    });
    put(round, id, best.tile, best.end, say);
  },

  points(round) {
    const { winner, order } = round;
    const all = order.reduce((sum, id) => sum + left(round, id), 0);
    return Object.fromEntries(
      order.map((id) => [id, id === winner ? all - 2 * left(round, id) : 0]),
    );
  },

  winner: (points, goal) => points.find((one) => !one.out && one.points >= goal)?.id ?? null,

  view(round, me) {
    const { hands, order, isOver } = round;
    const isMine = me !== null && !isOver && currentId(round) === me;
    const fits = isMine ? playable(round, me) : [];
    const canDraw = round.draws && round.stock.length > 0;
    return {
      line: round.line,
      first: round.first,
      end: round.end,
      hand: me === null ? [] : hands[me]!,
      counts: Object.fromEntries(order.map((id) => [id, hands[id]!.length])),
      shown: isOver ? hands : null,
      stock: round.stock.length,
      fits,
      canDraw: isMine && fits.length === 0 && canDraw,
      canPass: isMine && fits.length === 0 && !canDraw,
      opening: isMine ? round.opening : null,
      said: round.said,
      isBlocked: isBlocked(round),
      winner: round.winner,
    };
  },
};

/** Which of two tiles starts: doubles before the rest, high before low. */
const startsBefore = (a: string, b: string): boolean =>
  Number(isDouble(a)) - Number(isDouble(b)) > 0 ||
  (isDouble(a) === isDouble(b) && pipsOf(a) * 10 + Number(a[1]) > pipsOf(b) * 10 + Number(b[1]));

export const dominoesRules = rules;
export const dominoes = pointsGame(rules);
