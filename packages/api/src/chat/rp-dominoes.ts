/**
 * In-game table browser module: dominoes, drawn at the game table (rp-game-table.ts). The line
 * starts in the middle and turns at the edges, so that all of it can be seen on a phone.
 */
import { isDouble, openAt, tileName, turned, type End } from "./rp-dominoes-rules.ts";
import { pipMarks } from "./rp-dice.ts";
import type { Stakes, TableButton } from "./rp-game-table.ts";
import {
  countOf,
  drawPointsFelt,
  howPoints,
  isMyTurn,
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
import { drawSvg, paint } from "./rp-table-look.ts";

export interface DominoesRoundView {
  /** From left to right, each the way it is read. */
  line: string[];
  /** Where in the line the first tile lies. */
  first: number;
  /** The end the last tile went to. */
  end: End | null;
  hand: string[];
  counts: Record<string, number>;
  /** What everybody had left, once the round is over. */
  shown: Record<string, string[]> | null;
  /** How many tiles can still be drawn. */
  stock: number;
  fits: Array<{ tile: string; ends: End[] }>;
  canDraw: boolean;
  canPass: boolean;
  /** The tile the reader has to start with. */
  opening: string | null;
  said: Record<string, string>;
  /** Nobody could go on. */
  isBlocked: boolean;
  winner: string | null;
}

export interface DominoesView extends PointsBase {
  kind: "dominoes";
  round: DominoesRoundView | null;
}

/** A tile on the table, in halves of a tile, from the middle of the first one. */
export interface Laid {
  /** The way it is drawn: from the left, or from the top. */
  tile: string;
  x: number;
  y: number;
  isUpright: boolean;
}

const GAP = 0.1;
/** How wide the line can be, in halves of a tile. */
const WIDE = { phone: 13, other: 27 };

/**
 * Lay out the line: to the right of the first tile and then down, to the left of it and then up.
 * Tiles that lie there never move when another one is put down.
 */
export function layLine(line: readonly string[], first: number, wide: number): Laid[] {
  if (line.length === 0) return [];
  const edge = wide / 2;
  const start = line[first]!;
  const half = isDouble(start) ? 0.5 : 1;
  const place = (tiles: readonly string[], side: 1 | -1): Laid[] => {
    let way: 1 | -1 = side;
    let at = side * half;
    let row = 0;
    let isTurning = false;
    return tiles.map((tile) => {
      // Every tile here reads from the middle of the line outward. A double lies across the line,
      // which is flat below one that stands on end.
      const isAcross = isDouble(tile) && !isTurning;
      const long = isAcross ? 1 : 2;
      isTurning = false;
      const hasRoom = way * at + GAP + long + GAP + 1 <= edge;
      if (hasRoom) {
        const x = at + way * (GAP + long / 2);
        at += way * (GAP + long);
        return {
          tile: way === 1 ? tile : turned(tile),
          ...{ x, y: row, isUpright: isAcross },
        };
      }
      // At the edge a tile stands on end and leads to the next row.
      const x = at + way * (GAP + 0.5);
      const y = row + side * 0.5;
      at += way * (GAP + 1);
      way = way === 1 ? -1 : 1;
      row += side * (2 + GAP);
      isTurning = true;
      return { tile: side === 1 ? tile : turned(tile), x, y, isUpright: true };
    });
  };
  const after = place(line.slice(first + 1), 1);
  const before = place(line.slice(0, first).toReversed().map(turned), -1);
  return [
    ...before.toReversed(),
    { tile: start, x: 0, y: 0, isUpright: isDouble(start) },
    ...after,
  ];
}

/** Where the picked tile can go. Two ends with the same number are as good as one. */
export function placesFor(
  { round }: DominoesView,
  picked: readonly number[],
): Array<{ tile: string; end: End; on: string | null }> {
  if (!round) return [];
  const tile = round.fits.length === 1 ? round.fits[0]!.tile : round.hand[picked[0] ?? -1];
  const fit = round.fits.find((one) => one.tile === tile);
  if (!fit) return [];
  return fit.ends
    .map((end) => ({
      tile: fit.tile,
      end,
      on: round.line.length ? openAt(round.line, end) : null,
    }))
    .filter((one, i, all) => all.findIndex(({ on }) => on === one.on) === i);
}

/** What the reader can do now, and the line above the buttons. */
export function dominoesChoices(view: DominoesView, reader: PointsReader): Choice {
  const around = pointsChoices(view, reader, { hand: "tiles", next: "Play the next round" });
  const { round, step } = view;
  if (around || !round) return around ?? { say: "", buttons: [] };
  if (!isMyTurn(view)) return { say: "", buttons: [] };
  if (round.canDraw) {
    return {
      say: `Nothing fits. There ${round.stock === 1 ? "is" : "are"} ${countOf(round.stock, "tile")} left to draw.`,
      buttons: [
        { id: "draw", label: "Draw until one fits", main: true, move: { do: "draw", step } },
      ],
    };
  }
  if (round.canPass) {
    return {
      say: "Nothing fits, so you have to pass.",
      buttons: [{ id: "pass", label: "Pass", main: true, move: { do: "pass", step } }],
    };
  }
  const places = placesFor(view, reader.picked);
  if (places.length === 0) {
    return {
      say: round.line.length ? "Your turn. Pick a tile that fits." : "You start. Pick any tile.",
      buttons: [{ id: "put", label: "Pick a tile", main: true, off: true }],
    };
  }
  const name = tileName(places[0]!.tile);
  const say = round.opening
    ? `You have the highest tile, so you start with the ${name}.`
    : round.fits.length === 1
      ? `Only the ${name} fits.`
      : places.length > 1
        ? "It fits at both ends."
        : "";
  return {
    say,
    buttons: places.map(({ tile, end, on }): TableButton => ({
      id: `put-${end}`,
      label: on === null || places.length === 1 ? `Play the ${name}` : `Play it on the ${on}`,
      main: true,
      move: { do: "put", step, tile, end },
    })),
  };
}

/** The headline in the middle of the table, and the line under it. */
export function dominoesHeadline(
  view: DominoesView,
  goal: number,
): { title: string; line: string } {
  const { round, me } = view;
  const best = seatOf(view, view.winner)?.points ?? 0;
  const around = pointsHeadline(view, `with ${best} points`);
  if (around || !round) return around ?? { title: "", line: "" };
  if (view.phase !== "shown") return { title: "", line: "" };
  if (!round.winner) return { title: "Nobody gets points", line: "Two are equally low." };
  const gained = seatOf(view, round.winner)?.gained ?? 0;
  const who = round.winner === me?.id ? "You get" : `${nameOf(view, round.winner)} gets`;
  return {
    title: `${who} ${countOf(gained, "point")}`,
    line: `${round.isBlocked ? "Nobody could go on. " : ""}First to ${goal} wins.`,
  };
}

/** A tile. The engine's dots turn with it; a game's own pictures stay the right way up. */
export function drawTile(tile: string, isUpright: boolean, press?: () => void): HTMLElement {
  const halves = [...tile].map((number) => {
    const half = el("span", "half");
    if (!paint(half, `domino-${number}`)) {
      const marks = drawSvg(60, pipMarks(Number(number)));
      if (!isUpright) marks.style.rotate = "90deg";
      half.append(marks);
    }
    return half;
  });
  const node = el(press ? "button" : "div", `tile${isUpright ? " upright" : ""}`, ...halves);
  if (node instanceof HTMLButtonElement) {
    node.type = "button";
    node.addEventListener("click", press!);
  } else node.setAttribute("role", "img");
  node.setAttribute("aria-label", tileName(tile));
  return node;
}

function drawBack(): HTMLElement {
  const back = el("i", "tile upright back");
  paint(back, "domino-back");
  return back;
}

let drawnTiles = "";

function drawLine(view: DominoesView, reader: PointsReader, page: PointsPage): HTMLElement {
  const { round } = view;
  const wide = typeof innerWidth === "number" && innerWidth <= 760 ? WIDE.phone : WIDE.other;
  const table = el("div", "line");
  const hold = el("div", "table", table);
  if (!round) return hold;
  const canPlay = isMyTurn(view) && reader.mode !== "leave";
  const places = canPlay && round.line.length > 0 ? placesFor(view, reader.picked) : [];
  const laid = layLine(round.line, round.first, wide);
  // Where a tile would go is where it lies once it has gone there.
  const ghosts = places.map(({ tile, end, on }) => {
    const isLeft = end === "left";
    const lies = isLeft === (tile[1] === on) ? tile : turned(tile);
    const next = isLeft ? [lies, ...round.line] : [...round.line, lies];
    const all = layLine(next, round.first + Number(isLeft), wide);
    return { ...all.at(isLeft ? 0 : -1)!, end };
  });
  const all = [...laid, ...ghosts];
  const [top, bottom] = [Math.min(-1, ...all.map(topOf)), Math.max(1, ...all.map(bottomOf))];
  const high = bottom - top + 0.4;
  table.style.setProperty("--w", String(wide));
  table.style.setProperty("--h", String(high));
  const put = (node: HTMLElement, { x, y, isUpright }: Laid): HTMLElement => {
    node.style.left = `${((x + wide / 2) / wide) * 100}%`;
    node.style.top = `${((y - top + 0.2) / high) * 100}%`;
    node.style.width = `${((isUpright ? 1 : 2) / wide) * 100}%`;
    return node;
  };
  const key = `${view.games} ${view.rounds} ${round.line.length}`;
  const isNew = drawnTiles !== key;
  drawnTiles = key;
  const last = round.end === "left" ? 0 : laid.length - 1;
  table.append(
    ...laid.map((one, i) => {
      const node = put(drawTile(one.tile, one.isUpright), one);
      if (i === last) node.classList.add("last");
      if (i === last && isNew) node.classList.add("new");
      return node;
    }),
    ...ghosts.map((one) => {
      const button = dominoesChoices(view, reader).buttons.find(
        ({ id }) => id === `put-${one.end}`,
      )!;
      const node = put(
        drawTile(one.tile, one.isUpright, () => page.press(button)),
        one,
      );
      node.classList.add("ghost");
      // The buttons below say the same, so the keyboard doesn't stop here too.
      node.tabIndex = -1;
      node.setAttribute("aria-hidden", "true");
      return node;
    }),
  );
  table.setAttribute("role", "group");
  table.setAttribute(
    "aria-label",
    round.line.length
      ? `The line, with ${openAt(round.line, "left")} and ${openAt(round.line, "right")} open`
      : "The table is empty",
  );
  return hold;
}

const topOf = ({ y, isUpright }: Laid): number => y - (isUpright ? 1 : 0.5);
const bottomOf = ({ y, isUpright }: Laid): number => y + (isUpright ? 1 : 0.5);

function drawHand(view: DominoesView, reader: PointsReader, page: PointsPage): HTMLElement | null {
  const { round } = view;
  if (!round || round.hand.length === 0 || view.phase === "between") return null;
  const isMine = isMyTurn(view) && reader.mode !== "leave";
  const ready = placesFor(view, reader.picked);
  const row = el(
    "div",
    "hand",
    ...round.hand.map((tile, place) => {
      if (!isMine || !round.fits.some((fit) => fit.tile === tile)) {
        const node = drawTile(tile, true);
        if (isMine) node.classList.add("old");
        return node;
      }
      const isPicked = ready[0]?.tile === tile;
      const node = drawTile(tile, true, () => {
        if (!isPicked) return page.pick([place]);
        // A second press plays it, unless there is still something to choose.
        const { buttons } = dominoesChoices(view, reader);
        if (buttons.length === 1) page.press(buttons[0]!);
      });
      node.id = `tile-${tile}`;
      node.setAttribute("aria-pressed", String(isPicked));
      return node;
    }),
  );
  row.id = "mine";
  return row;
}

export function drawDominoes(
  view: DominoesView,
  reader: PointsReader,
  note: string,
  page: PointsPage,
): HTMLElement {
  const goal = Number(ruleOf("dominoes", { rules: reader.rules }, "goal"));
  const { round } = view;
  return drawPointsFelt(
    view,
    {
      cls: "dominoes",
      goal,
      headline: dominoesHeadline(view, goal),
      middle: drawLine(view, reader, page),
      hand: drawHand(view, reader, page),
      choice: dominoesChoices(view, reader),
      front({ id, isPlaying }) {
        if (!round || !isPlaying) return [];
        const open = round.shown?.[id];
        const count = round.counts[id] ?? 0;
        const row = el(
          "div",
          "tiles",
          ...(open?.map((tile) => drawTile(tile, true)) ?? Array.from({ length: count }, drawBack)),
        );
        if (!open) {
          row.setAttribute("role", "img");
          row.setAttribute("aria-label", countOf(count, "tile"));
        }
        return [row];
      },
      doing: ({ id }) => (view.phase === "playing" ? (round?.said[id] ?? "") : ""),
    },
    note,
    page,
  );
}

/** The rules in short, with the house rules of this table. */
export function dominoesHow(rules: Rules, stakes: Stakes): string[] {
  const rule = (key: string) => ruleOf("dominoes", { rules }, key);
  const isDrawn = rule("draw") === true;
  return [
    "In turn, put a tile at either end of the line, so that the numbers that touch are the same.",
    "Whoever has the highest double starts the first round with it. After that, whoever won the last round starts with any tile.",
    isDrawn
      ? "If nothing fits, you draw until something does. When there is nothing left to draw, you pass."
      : "If nothing fits, you pass.",
    "Whoever is out of tiles first gets a point for every dot the others have left. If nobody can go on, the one with the fewest dots gets the difference.",
    `The first with ${rule("goal")} points wins.`,
    isDrawn
      ? "Two people start with seven tiles each, three or four with five."
      : "Everybody starts with seven tiles.",
    ...howPoints("four", "tiles", stakes),
  ];
}
