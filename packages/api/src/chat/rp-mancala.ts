/**
 * In-game table browser module: the mancala board (rp-board-game.ts has the rest of the
 * screen). Pits are numbered the way stones go, as in game-tables/mancala.ts.
 */
import type { BoardView } from "./rp-board-game.ts";
import { el } from "./rp-screen.ts";
import { drawPicture, paint } from "./rp-table-look.ts";

const PITS = 6;
const ALL = 14;
/** More than this only blurs together; the number says how many there are. */
const MOST_DRAWN = { pit: 14, store: 30 };
/** The angle that spreads seeds evenly in a sunflower. */
const TURN = 2.4;

const firstOf = (side: number): number => (side === 0 ? 0 : PITS + 1);
const storeOf = (side: number): number => firstOf(side) + PITS;
const sideOf = ({ players, me }: BoardView): number | undefined =>
  players.find(({ id }) => id === me)?.side;

/** The reader has just dropped their last stone in their own store. */
export const goesAgain = (view: BoardView): boolean => {
  const side = sideOf(view);
  return side !== undefined && view.turn === view.me && view.last.at(-1) === storeOf(side);
};

function drawStones(count: number, isStore: boolean): HTMLElement {
  const shown = Math.min(count, isStore ? MOST_DRAWN.store : MOST_DRAWN.pit);
  const spread = Math.min(1, 0.6 + shown / (isStore ? 40 : 26));
  const stones = Array.from({ length: shown }, (_, i) => {
    const stone = drawPicture("stone", "stone") ?? el("i", `stone tint-${i % 3}`);
    const far = shown === 1 ? 0 : Math.sqrt((i + 0.5) / shown) * 34 * spread;
    stone.style.left = `${50 + Math.cos(i * TURN) * far}%`;
    stone.style.top = `${50 + Math.sin(i * TURN) * far}%`;
    return stone;
  });
  return el("span", "hollow", ...stones);
}

/** The board with the reader's pits along the bottom and their store on the right. */
export function drawMancala(
  view: BoardView,
  sow: (move: { from: number; to: number }) => void,
): HTMLElement {
  const side = sideOf(view);
  const near = side ?? 0;
  const far = 1 - near;
  const nameOf = (at: number): string =>
    at === side ? "Your" : `${view.players.find((one) => one.side === at)?.name ?? "Nobody"}'s`;

  const pits = new Map<number, HTMLElement>();
  const draw = (pit: number): HTMLElement => {
    const cell = view.cells[pit]!;
    const owner = Number(cell[0]);
    const count = Number(cell.slice(1));
    const place = pit - firstOf(owner);
    const isStore = place === PITS;
    const move = view.moves.find(({ from }) => from === pit);
    const node = el(
      move ? "button" : "div",
      [isStore ? "store" : "pit", owner === near ? "near" : "far", view.last.includes(pit) && "was"]
        .filter(Boolean)
        .join(" "),
      drawStones(count, isStore),
      el("b", "count", String(count)),
    );
    node.id = `pit-${pit}`;
    const stones = `${count} ${count === 1 ? "stone" : "stones"}`;
    const what = isStore ? "store" : `pit ${place + 1}`;
    node.setAttribute("aria-label", `${nameOf(owner)} ${what}, ${stones}`);
    if (move && node instanceof HTMLButtonElement) {
      node.type = "button";
      const show = (isOn: boolean) => () => pits.get(move.to)?.classList.toggle("to", isOn);
      node.addEventListener("pointerenter", show(true));
      node.addEventListener("pointerleave", show(false));
      node.addEventListener("focus", show(true));
      node.addEventListener("blur", show(false));
      node.addEventListener("click", () => sow({ from: pit, to: move.to }));
    } else node.setAttribute("role", "img");
    pits.set(pit, node);
    return node;
  };

  const row = (at: number): number[] => Array.from({ length: PITS }, (_, i) => firstOf(at) + i);
  const order = [storeOf(far), ...row(far).toReversed(), storeOf(near), ...row(near)];
  const board = el("div", "mancala", ...order.slice(0, ALL).map(draw));
  board.id = "board";
  paint(board, "board-mancala");
  board.setAttribute("role", "group");
  board.setAttribute(
    "aria-label",
    "The board. Your pits are along the bottom, your store is on the right.",
  );
  return board;
}
