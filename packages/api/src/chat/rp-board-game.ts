/**
 * In-game table browser module: chess, checkers, Four in a row, mancala and backgammon, drawn at the game
 * table (rp-game-table.ts). The server sends every move the reader may make, so there
 * are no rules here: tap a piece, then where it goes.
 */
import {
  BACKGAMMON_HOW,
  backgammonChoices,
  drawBackgammon,
  drawPiece as drawDisc,
  slidePiece,
} from "./rp-backgammon.ts";
import type { Stakes, TableButton, TableLine } from "./rp-game-table.ts";
import { drawMancala, goesAgain } from "./rp-mancala.ts";
import { byId, el } from "./rp-screen.ts";
import { gameKind, ruleOf, type Rules } from "./rp-table-games.ts";
import { drawPicture, drawSvg, paint } from "./rp-table-look.ts";

/** Played with pieces on squares. */
type GridGameId = "chess" | "checkers" | "four-in-a-row";
export type BoardGameId = GridGameId | "mancala" | "backgammon";

/** A die of this turn. */
export interface BoardDie {
  die: number;
  used: boolean;
}

export interface BoardPlayer {
  id: string;
  name: string;
  face: string | null;
  wins: number;
  left: boolean;
  computer: boolean;
  /** 0 starts, and sits at the bottom. */
  side: 0 | 1;
}

export interface BoardMoveView {
  from?: number;
  to: number;
  up?: string;
}

export interface BoardView {
  kind: "board";
  phase: "waiting" | "playing" | "over";
  games: number;
  step: number;
  /** The side and the kind of each piece, row by row from the top left (mancala.ts has pits, backgammon.ts points). */
  cells: Array<string | null>;
  players: BoardPlayer[];
  me: string | null;
  turn: string | null;
  /** What the reader may do now. */
  moves: BoardMoveView[];
  /** The reader's pieces that only stay put to guard the king. */
  held: number[];
  last: number[];
  /** What was thrown for this turn, in a game with dice. */
  dice: BoardDie[];
  check: number | null;
  late: boolean;
  /** Both have moved, so giving up now loses the game. */
  counts: boolean;
  offer: string | null;
  canOffer: boolean;
  /** Who asks to take their last move back. */
  back: string | null;
  canTakeBack: boolean;
  again: string[];
  result: { winner: string | null; why: string; who: string | null; line: number[] } | null;
  hasFreeSeat: boolean;
  /** Somebody else who sits here, also when they only play in the next game. */
  other: string | null;
  /** There is somebody to play another game with. */
  canAgain: boolean;
  log: TableLine[];
}

const COLORS: Record<GridGameId, readonly [string, string]> = {
  chess: ["white", "black"],
  checkers: ["white", "red"],
  "four-in-a-row": ["white", "red"],
};
const PIECES: Record<string, string> = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king",
  m: "piece",
  d: "piece",
};
const HOW: Record<BoardGameId, readonly string[]> = {
  chess: [
    "Tap a piece, then where it goes.",
    "White moves first. Whoever played black plays white in the next game.",
    "To castle, move the king two squares.",
    "Nobody wins if there is no move left without check, the same position comes up three times, or fifty moves each go by with no pawn moved and nothing taken.",
  ],
  checkers: [
    "Tap a piece, then where it goes. White moves first.",
    "Reach the far side to be crowned. A king moves both ways. Being crowned ends your turn.",
    "You lose when you have no piece or no move left.",
    "Nobody wins after forty moves each with nothing taken and only kings moved.",
  ],
  "four-in-a-row": [
    "Tap a column to drop a piece in it. White goes first.",
    "Four in a line wins: across, up or slanting.",
    "Nobody wins if the board fills up.",
  ],
  backgammon: BACKGAMMON_HOW,
  mancala: [
    "Tap one of your pits, along the bottom. Its stones drop one by one into the pits after it, to the right and on round the board.",
    "Your store is on the right, and takes a stone as you pass. The other player's store is skipped.",
    "If your last stone lands in your store, you go again.",
    "If it lands in an empty pit of yours, you take it and all the stones across from it.",
    "When either side is empty, the other player keeps the stones left on theirs. Whoever has the most wins.",
  ],
};
const HOW_ALL = [
  "After five minutes without a move, the other player can take the win.",
  "A game that stops before both have moved doesn't count.",
];

/** How a jump goes on, by whether jumping is up to the player. */
const howJumps = (isFree: boolean): string =>
  isFree
    ? "You don't have to jump. After a jump, the same piece may go on, or stop there."
    : "If you can jump, you have to. Keep jumping while the same piece can.";

type Ask = "give-up" | BoardMoveView[] | null;

/** The others have pits or points in place of squares. */
const isGrid = (id: BoardGameId): id is GridGameId => id !== "mancala" && id !== "backgammon";
const width = (game: GridGameId): number => (game === "four-in-a-row" ? 7 : 8);
const capital = (text: string): string => text[0]!.toUpperCase() + text.slice(1);
const playerOf = ({ players }: BoardView, id: string | null): BoardPlayer | undefined =>
  players.find((player) => player.id === id);

/** How a finished game ended, seen by the reader: a headline and a line under it. */
export function endingLines(game: BoardView, stakes: Stakes): [headline: string, line: string] {
  const { winner, why, who } = game.result!;
  const nameOf = (id: string | null) => playerOf(game, id)?.name ?? "";
  const isMine = winner !== null && winner === game.me;
  const headline = !winner ? "Nobody wins" : isMine ? "You win" : `${nameOf(winner)} wins`;
  const reason = who ? `${who === game.me ? "You" : nameOf(who)} ${why}.` : `${capital(why)}.`;
  if (!winner || stakes.kind !== "own") return [headline, reason];
  const loser = game.players.find(({ id }) => id !== winner)!;
  const owes = loser.id === game.me ? "You owe" : `${loser.name} owes`;
  return [headline, `${reason} ${owes} ${isMine ? "you" : nameOf(winner)}: ${stakes.text}`];
}

/** What the reader can do besides moving, and the line above the buttons. */
export function boardChoices(
  id: BoardGameId,
  view: BoardView,
  ask: Ask,
  isJumping: boolean,
  rules: Rules = {},
): { say: string; isAlarm?: boolean; buttons: TableButton[] } {
  const { me, games: game, step } = view;
  const isIn = view.players.some((player) => player.id === me);
  const them = view.players.find((player) => player.id !== me)?.name ?? "";
  const doing = (name: string, label: string, main = false): TableButton => ({
    id: name,
    label,
    main,
    move: { do: name, game, step },
  });
  if (!me) {
    if (view.hasFreeSeat) {
      return {
        say:
          view.phase === "playing"
            ? "One seat is free. You play when this game is over."
            : "One seat is free. The game starts when you sit down.",
        buttons: [
          {
            id: "sit",
            label: view.phase === "playing" ? "Sit down" : "Sit down and play",
            main: true,
            move: { do: "sit" },
          },
        ],
      };
    }
    const turn = playerOf(view, view.turn)?.name;
    return { say: `You're watching.${turn ? ` It's ${turn}'s move.` : ""}`, buttons: [] };
  }
  if (view.phase === "waiting") {
    return { say: "Waiting for somebody to sit down across from you.", buttons: [] };
  }
  if (view.phase === "over") {
    if (!view.canAgain) {
      return { say: `${them} left. Waiting for somebody to sit down.`, buttons: [] };
    }
    const other = view.other ?? them;
    if (view.again.includes(me)) return { say: `Waiting for ${other} to agree.`, buttons: [] };
    const asked = view.again.length > 0;
    return {
      say: asked ? `${other} wants to play again.` : "",
      buttons: [doing("again", "Play again", true)],
    };
  }
  if (!isIn) return { say: "You play when this game is over.", buttons: [] };
  if (ask === "give-up") {
    return {
      say: view.counts
        ? `Give up? ${them} wins this game.`
        : "Stop this game? It doesn't count yet.",
      buttons: [{ id: "stay", label: "Keep playing", main: true }, doing("give-up", "Give up")],
    };
  }
  if (Array.isArray(ask)) {
    return {
      say: "Your pawn made it across. What does it become?",
      buttons: ask.map((move, i) => ({
        id: `up-${move.up}`,
        label: capital(PIECES[move.up!]!),
        main: i === 0,
        move: { do: "move", game, step, ...move },
      })),
    };
  }
  const isMine = view.turn === me;
  if (view.offer && view.offer !== me) {
    return {
      say: `${them} offers a draw: nobody wins.${isMine ? " It's your move." : ""}`,
      buttons: [doing("accept", "Accept the draw"), doing("decline", "Play on")],
    };
  }
  if (view.back && view.back !== me) {
    return {
      say: `${them} wants to take back ${isMine ? "their last move" : "their last move, and yours after it"}.`,
      buttons: [doing("allow", "Let them"), doing("refuse", "No")],
    };
  }
  const takeBack = view.canTakeBack ? [doing("take-back", "Take my move back")] : [];
  if (!isMine) {
    if (!view.late) {
      const asking = view.back === me ? "You asked to take your move back. " : "";
      return { say: `${asking}${them} is thinking.`, buttons: takeBack };
    }
    return {
      say: `${them} hasn't moved for five minutes. You can wait, or stop here.`,
      buttons: [doing("claim", view.counts ? "Take the win" : "Stop the game")],
    };
  }
  if (id === "backgammon") {
    const { say, buttons: turn } = backgammonChoices(view);
    if (!view.late) return { say, buttons: turn };
    return { say: `${say} ${them} can end the game now.`, isAlarm: true, buttons: turn };
  }
  const buttons = [...(view.canOffer ? [doing("offer", "Offer a draw")] : []), ...takeBack];
  if (view.late)
    return { say: `It's your move. ${them} can end the game now.`, isAlarm: true, buttons };
  if (view.check !== null) {
    return { say: "Check. Get your king out of danger.", isAlarm: true, buttons };
  }
  if (isJumping) {
    const stay = view.moves.find(({ from, to }) => from === to);
    if (!stay) return { say: "Keep jumping with the same piece.", buttons };
    return {
      say: "Jump again with the same piece, or stop here.",
      buttons: [
        { id: "stop", label: "Stop here", move: { do: "move", game, step, ...stay } },
        ...buttons,
      ],
    };
  }
  if (id === "checkers" && mustTake(view, rules)) {
    return { say: "Your move. You can jump, so you have to.", buttons };
  }
  if (id === "mancala" && goesAgain(view)) {
    return { say: "Your last stone went in your store. Go again.", buttons };
  }
  if (view.back) return { say: `You asked ${them} to let you take a move back.`, buttons };
  return { say: view.offer ? `You offered a draw. It's your move.` : "Your move.", buttons };
}

/** In checkers a move of two squares takes something. */
const mustTake = ({ moves }: BoardView, rules: Rules): boolean =>
  ruleOf("checkers", { rules }, "must") === true &&
  moves.some(({ from, to }) => from !== undefined && Math.abs(to - from) > 9);

/** The line for a tap on the reader's own piece that can't move. */
export function whyStuck(
  id: BoardGameId,
  view: BoardView,
  square: number,
  rules: Rules = {},
): string {
  if (id === "checkers" && mustTake(view, rules)) return "You have to jump. Use a marked piece.";
  if (!view.held.includes(square)) return "That piece has nowhere to go.";
  return view.check === null
    ? "Moving that would put your king in danger."
    : "That doesn't get your king out of danger.";
}

const BASE = '<path d="M10 40h25v-4c0-2-3-3-5-3H15c-2 0-5 1-5 3z"/>';
const SHAPES: Record<string, string> = {
  p: `<path d="M17 34c1-5 3-7 3-12h5c0 5 2 7 3 12z"/><circle cx="22.5" cy="16" r="6"/>${BASE}`,
  r: `<path d="M14 34l2-17h13l2 17z"/><path d="M12 8h5v3h3V8h5v3h3V8h5v7l-3 3H15l-3-3z"/>${BASE}`,
  n: `<path d="M14 34c0-7 8-9 8-14-4 0-6 4-9 4-3 0-5-3-3-6 3-4 5-9 11-11l1-4 4 4c8 2 10 13 6 27z"/><circle class="cut" cx="19" cy="13" r="1.3"/>${BASE}`,
  b: `<path d="M16 34c1-3 3-4 3-7h7c0 3 2 4 3 7z"/><path d="M22.5 8c5 4 8 8 8 12 0 4-3 7-8 7s-8-3-8-7c0-4 3-8 8-12z"/><circle cx="22.5" cy="6.5" r="2.5"/><path class="cut" d="M22.5 14v8M18.5 18h8"/>${BASE}`,
  q: `<path d="M14 34L8 14l7 7 1-11 6.5 10L29 10l1 11 7-7-6 20z"/><circle cx="8" cy="12.5" r="2.5"/><circle cx="16" cy="8.5" r="2.5"/><circle cx="29" cy="8.5" r="2.5"/><circle cx="37" cy="12.5" r="2.5"/>${BASE}`,
  k: `<path d="M15 34c-4-4-7-8-5-13 2-4 9-4 12.5 1C26 17 33 17 35 21c2 5-1 9-5 13z"/><path d="M21 17v-5h-4V8h4V4h3v4h4v4h-4v5z"/>${BASE}`,
};
const CROWN = '<path class="mark" d="M12 28V15l5.500 5 5-8 5 8 5.500-5v13z"/>';
/** The two sides differ in mark as well as in color. */
const MARKS = [
  '<circle class="cut" cx="22.5" cy="21.5" r="9"/>',
  '<path class="cut" stroke-width="3" d="M16 15l13 13M29 15L16 28"/>',
] as const;

/** A piece: the game's own picture, or a drawing with nothing from the server in the markup. */
function drawPiece(id: GridGameId, piece: string): Element {
  const side = piece[0] === "0" ? 0 : 1;
  const kind = id === "chess" ? `-${PIECES[piece[1]!]}` : piece[1] === "k" ? "-king" : "";
  const picture = drawPicture("piece", `piece-${id}-${COLORS[id][side]}${kind}`);
  if (picture) return picture;
  const mark = piece[1] === "k" ? CROWN : MARKS[side];
  const inner =
    id === "chess"
      ? SHAPES[piece[1]!]
      : `<circle class="rim" cx="22.5" cy="24" r="19"/><circle cx="22.5" cy="21.5" r="19"/>${mark}`;
  return drawSvg(45, inner ?? "", `piece ${COLORS[id][side]}`);
}

/** What drawing the board needs from the page round it. */
export interface BoardPage {
  send(move: Record<string, unknown>): void;
  rules: Rules;
  /** Show a line in place of the usual one; empty takes it away. */
  hint(text: string): void;
}

let game = "";
let picked: number | null = null;
let ask: Ask = null;
let hovered: number | null = null;

export function askToGiveUp(): void {
  ask = "give-up";
}

/** Forget what was picked once the board has changed. */
export function boardChanged(was: BoardView | undefined, is: BoardView): void {
  if (was?.step === is.step && was.games === is.games) return;
  ask = null;
  // The piece that is in the middle of a run of jumps stays in hand.
  picked = isJumping(is) ? is.last.at(-1)! : null;
}

/** The reader has the turn again right after their own move, with that same piece. */
function isJumping({ turn, me, moves, last }: BoardView): boolean {
  const at = last.at(-1);
  return (
    turn === me && at !== undefined && moves.length > 0 && moves.every(({ from }) => from === at)
  );
}

function tap(id: GridGameId, view: BoardView, square: number, page: BoardPage): void {
  if (view.moves.length === 0) return;
  // A tap on the board also takes back a question, such as what a pawn becomes.
  ask = null;
  const send = (move: BoardMoveView) =>
    page.send({ do: "move", game: view.games, step: view.step, ...move });
  if (id === "four-in-a-row") {
    const drop = view.moves.find(({ to }) => to % 7 === square % 7);
    if (drop) send(drop);
    else page.hint("That column is full.");
    return;
  }
  const chosen = view.moves.filter(
    ({ from, to }) => from === picked && to === square && from !== to,
  );
  if (chosen.length > 1) {
    ask = chosen;
    return page.hint("");
  }
  if (chosen[0]) return send(chosen[0]);
  if (isJumping(view)) return page.hint("");
  const mine = playerOf(view, view.me)!.side;
  const isOwn = view.cells[square]?.[0] === String(mine);
  const canMove = view.moves.some(({ from }) => from === square);
  picked = isOwn && canMove && picked !== square ? square : null;
  page.hint(isOwn && !canMove ? whyStuck(id, view, square, page.rules) : "");
}

function squareLabel(id: GridGameId, view: BoardView, square: number, isTarget: boolean): string {
  const piece = view.cells[square];
  const what = piece ? `${COLORS[id][piece[0] === "0" ? 0 : 1]} ${PIECES[piece[1]!]}` : "empty";
  if (id === "four-in-a-row") {
    return `Column ${(square % 7) + 1}, row ${6 - Math.floor(square / 7)}, ${what}`;
  }
  return `${fileOf(square)}${rankOf(square)}, ${what}${isTarget ? ", you can go here" : ""}`;
}
const fileOf = (square: number): string => "abcdefgh"[square % 8]!;
const rankOf = (square: number): number => 8 - Math.floor(square / 8);

/** The board is turned for whoever plays the side at the top. */
const isTurned = (id: GridGameId, view: BoardView): boolean =>
  id !== "four-in-a-row" && playerOf(view, view.me)?.side === 1;

function drawBoard(id: BoardGameId, view: BoardView, page: BoardPage): HTMLElement {
  if (id === "mancala") {
    return drawMancala(view, (move) =>
      page.send({ do: "move", game: view.games, step: view.step, ...move }),
    );
  }
  if (id === "backgammon") {
    return drawBackgammon(
      view,
      (move) => page.send({ do: "move", game: view.games, step: view.step, ...move }),
      page.hint,
    );
  }
  const wide = width(id);
  const { cells, moves } = view;
  const targets = moves.filter(
    ({ from, to }) => from !== undefined && from === picked && from !== to,
  );
  const takers = new Set(
    id === "checkers" && mustTake(view, page.rules) ? moves.map(({ from }) => from) : [],
  );
  const board = el("div", id);
  board.id = "board";
  paint(board, `board-${id}`);
  board.setAttribute("role", "group");
  board.setAttribute("aria-label", "The board. Arrow keys move between squares.");
  const order = cells.map((_, i) => (isTurned(id, view) ? cells.length - 1 - i : i));
  const squares = order.map((square, i) => {
    const piece = cells[square];
    const column = square % wide;
    const isDark = id !== "four-in-a-row" && (column + Math.floor(square / wide)) % 2 === 1;
    const isTarget = targets.some(({ to }) => to === square);
    // A pawn that changes file onto an empty square takes one in passing.
    const isPassing =
      isTarget && id === "chess" && cells[picked!]![1] === "p" && (square - picked!) % 8 !== 0;
    const drops = id === "four-in-a-row" && moves.some(({ to }) => to % 7 === column);
    const node = el(
      "button",
      [
        "sq",
        isDark && "dark",
        view.last.includes(square) && "was",
        picked === square && "sel",
        takers.has(square) && picked !== square && "must",
        view.check === square && "bad",
        isTarget && "to",
        isTarget && (piece || isPassing) && "take",
        (drops || isTarget || moves.some(({ from }) => from === square)) && "can",
        view.result?.line.includes(square) && "win",
      ]
        .filter(Boolean)
        .join(" "),
    );
    node.type = "button";
    node.id = `sq-${square}`;
    node.tabIndex = -1;
    node.setAttribute("aria-label", squareLabel(id, view, square, isTarget));
    if (id === "four-in-a-row") node.append(el("u"));
    else {
      if (i % 8 === 0) node.append(el("small", "rank", String(rankOf(square))));
      if (i >= 56) node.append(el("small", "file", fileOf(square)));
    }
    if (piece) node.append(drawPiece(id, piece));
    node.addEventListener("click", () => tap(id, view, square, page));
    return node;
  });
  board.append(...squares);
  const focused = document.activeElement?.id ?? "";
  const start = squares.find((node) => node.id === focused || node.id === `sq-${picked}`);
  (start ?? squares.at(-Math.ceil(wide / 2))!).tabIndex = 0;
  board.addEventListener("keydown", (event) => {
    const way = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -wide, ArrowDown: wide }[event.key];
    const at = squares.indexOf(document.activeElement as HTMLButtonElement);
    if (!way || at < 0) return;
    event.preventDefault();
    const next = squares[at + way];
    const wraps = Math.abs(way) === 1 && Math.floor((at + way) / wide) !== Math.floor(at / wide);
    if (!next || wraps) return;
    squares[at]!.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  });
  if (id === "four-in-a-row") showColumn(board, squares, moves);
  return board;
}

/** Light up the column under the mouse, and the hole a piece would land in. */
function showColumn(
  board: HTMLElement,
  squares: readonly HTMLElement[],
  moves: readonly BoardMoveView[],
): void {
  const mark = (): void => {
    const drop = moves.find(({ to }) => to % 7 === hovered);
    squares.forEach((node, square) => {
      node.classList.toggle("on", drop !== undefined && square % 7 === hovered);
      node.classList.toggle("to", square === drop?.to);
    });
  };
  board.addEventListener("pointerover", (event) => {
    const square = squares.indexOf((event.target as Element).closest(".sq") as HTMLElement);
    if (event.pointerType !== "mouse" || square < 0) return;
    hovered = square % 7;
    mark();
  });
  board.addEventListener("pointerleave", () => {
    hovered = null;
    mark();
  });
  mark();
}

function drawPlayer(
  id: BoardGameId,
  view: BoardView,
  player: BoardPlayer | undefined,
): HTMLElement {
  if (!player) return el("div", "player empty", el("span", "", "An empty chair"));
  const isTurn = view.turn === player.id;
  const face = el("div", "mug");
  if (player.face) face.style.backgroundImage = `url("${encodeURI(player.face)}")`;
  const rest = player.left ? "Left" : player.computer ? "Computer" : "";
  const state = el("span", "", isTurn ? "To move" : rest);
  if (isTurn && !player.computer) state.id = "clock";
  return el(
    "div",
    `player${isTurn ? " turn" : ""}`,
    face,
    ...(view.phase === "waiting" || id === "mancala"
      ? []
      : id === "backgammon"
        ? [drawDisc(player.side)]
        : [drawPiece(id, `${player.side}${{ chess: "p", checkers: "m" }[id as string] ?? "d"}`)]),
    el("b", "", `${player.name}${player.id === view.me ? " (you)" : ""}`),
    ...(player.wins > 0 ? [el("em", "", `${player.wins} won`)] : []),
    state,
  );
}

/** The board with both players and everything the reader can do. */
export function drawBoardFelt(
  id: BoardGameId,
  view: BoardView,
  stakes: Stakes,
  note: string,
  page: BoardPage,
): HTMLElement {
  if (game !== id) [game, picked, ask] = [id, null, null];
  const mine = playerOf(view, view.me);
  const bottom = mine ?? view.players[0];
  const top = view.players.find((player) => player !== bottom);
  const choices = boardChoices(id, view, ask, isGrid(id) && isJumping(view), page.rules);
  const line = el("p", note || choices.isAlarm ? "note" : "");
  line.setAttribute("aria-live", "polite");
  if (note) line.textContent = note;
  else if (view.result && view.phase === "over") {
    const [headline, reason] = endingLines(view, stakes);
    line.append(el("strong", "", headline), reason, choices.say && ` ${choices.say}`);
  } else line.textContent = choices.say;
  const acts = el(
    "div",
    "acts",
    ...choices.buttons.map(({ id: name, label, main, move }) => {
      const node = el("button", main ? "main" : "", label);
      node.type = "button";
      node.id = name;
      node.addEventListener("click", () => {
        ask = null;
        if (move) page.send(move);
        else page.hint("");
      });
      return node;
    }),
  );
  const hold = el("div", "", drawBoard(id, view, page));
  hold.id = "hold";
  const foot = el("div", "", line, acts);
  foot.id = "me";
  const felt = el("div", "", drawPlayer(id, view, top), hold, drawPlayer(id, view, bottom), foot);
  felt.id = "play";
  return felt;
}

export function boardHow(id: BoardGameId, rules: Rules): string[] {
  const rule = (key: string) =>
    gameKind(id)!.rules.some((one) => one.key === key) && ruleOf(id, { rules }, key);
  return [
    ...HOW[id].slice(0, 1),
    ...(id === "checkers" ? [howJumps(!rule("must"))] : []),
    ...HOW[id].slice(1),
    ...(rule("back") ? ["You can take a move back if the other player lets you."] : []),
    ...HOW_ALL,
  ];
}

/** The rules in short, folded up. */
export function drawHow(lines: readonly string[]): HTMLElement {
  const how = el("details", "", el("summary", "", "How it works"));
  how.id = "how";
  how.append(el("ul", "", ...lines.map((text) => el("li", "", text))));
  return how;
}

/** Slide the piece that just moved to where it now stands. */
export function slideLast(id: BoardGameId, view: BoardView): void {
  if (matchMedia("(prefers-reduced-motion:reduce)").matches) return;
  if (id === "backgammon") return slidePiece(view);
  if (id === "mancala") return;
  const to = view.last.at(-1);
  const piece =
    to === undefined ? null : byId(`sq-${to}`)?.querySelector<HTMLElement | SVGElement>(".piece");
  if (to === undefined || !piece) return;
  const wide = width(id);
  const from = view.last.length > 1 ? view.last[0]! : (to % wide) - wide;
  const way = isTurned(id, view) ? -1 : 1;
  const size = piece.parentElement!.offsetWidth * way;
  const x = ((from + wide) % wide) - (to % wide);
  const y = Math.floor(from / wide) - Math.floor(to / wide);
  piece.style.zIndex = "4";
  piece.animate([{ transform: `translate(${x * size}px,${y * size}px)` }, { transform: "none" }], {
    duration: view.last.length > 1 ? 180 : 280,
    easing: "ease-out",
  }).onfinish = () => (piece.style.zIndex = "");
}
