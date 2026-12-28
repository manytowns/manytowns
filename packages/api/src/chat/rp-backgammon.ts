/**
 * In-game table browser module: the backgammon board (rp-board-game.ts has the rest of the
 * screen). The reader's home is at the bottom right. On a narrow screen the whole board is turned
 * a quarter, so that every point is wide enough to tap.
 */
import type { BoardMoveView, BoardView } from "./rp-board-game.ts";
import { drawDie } from "./rp-dice.ts";
import type { TableButton } from "./rp-game-table.ts";
import { el } from "./rp-screen.ts";
import { paint } from "./rp-table-look.ts";

/** Cells after the 24 points: hit pieces and pieces that are off, of each side. */
export const BAR = 24;
export const OFF = 26;
/** Places to move to that aren't on the board: the turn is over, or the last move goes back. */
export const DONE = -1;
export const UNDO = -2;

const POINTS = 24;
/** More pieces than this on a point lie over each other. */
const ROOM = 5;
const COLORS = ["white", "red"] as const;

/** What the reader can do besides moving a piece, when it is their turn. */
export function backgammonChoices(view: BoardView): { say: string; buttons: TableButton[] } {
  const { moves, dice, games: game, step } = view;
  const doing = (id: string, label: string, to: number, main = false): TableButton => ({
    id,
    label,
    main,
    move: { do: "move", game, step, to },
  });
  const isDone = moves.some(({ to }) => to === DONE);
  const canUndo = moves.some(({ to }) => to === UNDO);
  const undo = canUndo ? [doing("undo", "Undo", UNDO)] : [];
  if (isDone) {
    const isStuck = dice.every(({ used }) => !used);
    const isAll = dice.every(({ used }) => used);
    return {
      say: isStuck
        ? "You can't move with that throw."
        : isAll
          ? "Done, or change your mind?"
          : "You can't move any further.",
      buttons: [doing("done", isStuck ? "Pass" : "Done", DONE, true), ...undo],
    };
  }
  const isHit = moves.some(({ from }) => from !== undefined && from >= BAR && from < OFF);
  return {
    say: isHit ? "Bring your piece back in first." : "Your move.",
    buttons: undo,
  };
}

let picked: number | null = null;

/** Tap a piece, then where it goes. A piece that can go on stays in hand. */
export function drawBackgammon(
  view: BoardView,
  send: (move: BoardMoveView) => void,
  hint: (text: string) => void,
): HTMLElement {
  const steps = view.moves.filter(({ from }) => from !== undefined);
  const side = view.players.find(({ id }) => id === view.me)?.side ?? 0;
  const them = 1 - side;
  // A piece that was hit is the only one that can move.
  if (steps.every(({ from }) => from === steps[0]!.from)) picked = steps[0]?.from ?? null;
  if (!steps.some(({ from }) => from === picked)) picked = null;
  const targets = steps.filter(({ from }) => from === picked).map(({ to }) => to);
  const moved = view.last;

  const nameOf = (cell: number): string => {
    if (cell >= OFF) return `${cell - OFF === side ? "Your" : "Their"} pieces off the board`;
    if (cell >= BAR) return `${cell - BAR === side ? "Your" : "Their"} pieces that were hit`;
    return `Point ${side === 0 ? cell + 1 : POINTS - cell}`;
  };
  const tap = (cell: number): void => {
    if (targets.includes(cell)) {
      const from = picked!;
      picked = cell;
      return send({ from, to: cell });
    }
    const canMove = steps.some(({ from }) => from === cell);
    const isOwn = view.cells[cell]?.[0] === String(side) && cell < OFF;
    picked = canMove && picked !== cell ? cell : null;
    hint(isOwn && !canMove ? "That piece can't move with this throw." : "");
  };

  const draw = (cell: number, column: number, isTop: boolean): HTMLElement => {
    const held = view.cells[cell];
    const count = held ? Number(held.slice(1)) : 0;
    const owner = held?.[0] === "1" ? 1 : 0;
    const isPoint = cell < BAR;
    const kind = isPoint ? "point" : cell < OFF ? "middle" : "off";
    const isTarget = targets.includes(cell);
    const canMove = steps.some(({ from }) => from === cell);
    const node = el(
      steps.length > 0 ? "button" : "div",
      [
        kind,
        isTop ? "top" : "bottom",
        isPoint && column % 2 === Number(isTop) && "dark",
        picked === cell && "sel",
        isTarget && "to",
        canMove && "can",
        moved.includes(cell) && "was",
      ]
        .filter(Boolean)
        .join(" "),
    );
    node.id = `cell-${cell}`;
    node.style.setProperty("--c", String(column));
    const stack = el("span", "stack");
    // Pieces that are off lie on their side, so all of them fit.
    const room = kind === "off" ? 1 : ROOM;
    stack.style.setProperty("--gap", String(Math.min(1, (room - 1) / Math.max(1, count - 1))));
    for (let i = 0; i < count && (kind !== "off" || i === 0); i += 1) {
      const piece = drawPiece(owner);
      piece.style.setProperty("--i", String(i));
      stack.append(piece);
    }
    if (count > (kind === "off" ? 0 : ROOM)) stack.append(el("b", "", String(count)));
    if (isPoint) node.append(el("i", "wedge"));
    node.append(stack);
    const what = count
      ? `${count} ${COLORS[owner]}${kind === "point" ? "" : count === 1 ? " piece" : " pieces"}`
      : "empty";
    node.setAttribute(
      "aria-label",
      `${nameOf(cell)}, ${what}${isTarget ? ", you can go here" : ""}`,
    );
    if (node instanceof HTMLButtonElement) {
      node.type = "button";
      node.addEventListener("click", () => tap(cell));
      if (!isTarget && !canMove) node.tabIndex = -1;
    } else node.setAttribute("role", "img");
    return node;
  };

  /** The point this many from the reader's home, 1 to 24. */
  const pointAt = (point: number): number => (side === 0 ? point - 1 : POINTS - point);
  const top = Array.from({ length: 12 }, (_, i) =>
    draw(pointAt(13 + i), i < 6 ? i + 1 : i + 2, true),
  );
  const bottom = Array.from({ length: 12 }, (_, i) =>
    draw(pointAt(12 - i), i < 6 ? i + 1 : i + 2, false),
  );
  const isMine = view.turn === view.me;
  const dice = el(
    "div",
    `dice${isMine ? " fresh" : ""}`,
    ...view.dice.map(({ die, used }) => {
      const node = drawDie(die, used ? `${die}, used` : String(die));
      if (used) node.classList.add("no");
      return node;
    }),
  );
  const cloth = el("div", "cloth");
  const board = el(
    "div",
    "backgammon",
    cloth,
    ...top,
    draw(OFF + them, 14, true),
    draw(BAR + them, 7, true),
    ...(view.phase === "playing" ? [dice] : []),
    ...bottom,
    draw(BAR + side, 7, false),
    draw(OFF + side, 14, false),
  );
  board.id = "board";
  // The picture turns with the board, so it lies on a layer of its own.
  if (paint(cloth, "board-backgammon")) board.classList.add("own");
  board.setAttribute("role", "group");
  board.setAttribute("aria-label", "The board. Your home is at the bottom right.");
  return board;
}

export function drawPiece(side: number): HTMLElement {
  const color = COLORS[side === 1 ? 1 : 0];
  const piece = el("i", `disc ${color}`);
  if (paint(piece, `piece-backgammon-${color}`)) piece.classList.remove(color);
  return piece;
}

/** Slide the last piece from where it stood. */
export function slidePiece(view: BoardView): void {
  const [from, to] = view.last.slice(-2);
  const place = (cell: number | undefined): DOMRect | undefined =>
    document.querySelector(`#cell-${cell} .stack`)?.getBoundingClientRect();
  const piece = [...document.querySelectorAll<HTMLElement>(`#cell-${to} .disc`)].at(-1);
  const [was, is] = [place(from), place(to)];
  if (!piece || !was || !is) return;
  const x = was.x + was.width / 2 - is.x - is.width / 2;
  const y = was.y + was.height / 2 - is.y - is.height / 2;
  piece.animate([{ translate: `${x}px ${y}px` }, { translate: "none" }], {
    duration: 260,
    easing: "ease-out",
  });
}

export const BACKGAMMON_HOW: readonly string[] = [
  "Tap a piece, then where it goes. Each die moves one piece that far. A double is played four times.",
  "Your home is the last six points, at the bottom right. Everything of yours goes there, from the top right to the left and back along the bottom.",
  "You can't land where the other side has two pieces or more. If there is only one, you hit it, and it has to start over from the far end.",
  "Bring a piece that was hit back in before you move anything else.",
  "Once all your pieces are home, you can take them off the board. The first with none left wins.",
  "You have to use both dice if you can. You can undo until you press Done.",
];
