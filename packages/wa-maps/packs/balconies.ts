/**
 * Iron on the front of a brick building or a flat block: balconies, galleries on posts, and a fire escape. Worked
 * out from the record alone, so that the map build draws exactly what the Maps page shows
 * (building-footprint.ts).
 *
 * A balcony stands out over the ground before the wall, one tile deep, or two on posts. It is
 * drawn over whoever walks under it; only the foot of a post is in the way.
 */
import { blockGroup, covers } from "./building-assembly.ts";
import {
  blockStoreys,
  blockWallRows,
  FIRE_ESCAPE_WIDTH,
  STOREFRONT_ROWS,
  upperFloors,
  WALL_VICTORIAN,
  type BuildingRecord,
} from "./building-bands.ts";
import { cityPiece, type CityPiece } from "./city-fronts.ts";
import type { Prefab } from "../src/builder.ts";
import { gamePieces } from "../src/game-pieces.ts";
import { facadePrefab } from "./prop-prefabs.ts";

/** The widest run of railing between two posts, in tiles. */
const POST_EVERY = 4;

export interface IronCell {
  /** Drawn in this order, over the building and over people. A foot is under people. */
  layer: "balcony" | "railing" | "posts" | "foot";
  x: number;
  y: number;
  /** A piece of the iron sheet, or the picture the game brings for a railing. */
  piece: { city: CityPiece } | { prefab: string };
  /** Which tile of that piece. */
  col: number;
  row: number;
}

/** What hangs on one front and is sorted by one row: that of its outer edge on the ground. */
export interface Ironwork {
  row: number;
  cells: IronCell[];
}

type Balcony = NonNullable<BuildingRecord["balconies"]>[number];

/** Rows from the ground up to the floor of an upper storey, the first over the street being 1. */
const riseOf = (record: BuildingRecord, floor: number): number =>
  record.kind === "block"
    ? blockStoreys(record)[floor]!
    : record.storefront
      ? STOREFRONT_ROWS + (floor - 1) * (WALL_VICTORIAN.rowsPerFloor + 1)
      : floor * (WALL_VICTORIAN.rowsPerFloor + 1);

const depthOf = ({ posts }: Balcony): number => (posts ? 2 : 1);

/** A balcony's left, middle and right tile. */
const third = (i: number, w: number): number => (i === 0 ? 0 : i === w - 1 ? 2 : 1);

/** Columns of a gallery's posts, from the building's left end: at both ends and evenly between.
 * One that would stand before the door goes beside it. */
function postColumns(record: BuildingRecord, { col, w }: Balcony): number[] {
  const { door } = record;
  const doorEnd = door ? door.col + (facadePrefab(door.prefab)?.w ?? 1) : 0;
  const atDoor = (at: number) => door !== undefined && at >= door.col && at < doorEnd;
  const gaps = Math.ceil((w - 1) / POST_EVERY);
  const ends = [col, col + w - 1];
  const columns = Array.from({ length: gaps + 1 }, (_, i) => {
    const wanted = col + Math.round((i * (w - 1)) / gaps);
    if (!atDoor(wanted)) return [wanted];
    const beside = [door!.col - 1, doorEnd].filter((at) => at >= ends[0]! && at <= ends[1]!);
    // One on each side of a door in the middle; at an end, the nearest.
    return ends.includes(wanted) ? beside.slice(0, 1) : beside;
  }).flat();
  return [...new Set(columns)].sort((a, b) => a - b);
}

/** A game's railing: a left end, a middle that repeats and a right end. */
function railingArt(name: string): Prefab {
  const art = facadePrefab(name);
  if (!art) throw new Error(`unknown railing ${JSON.stringify(name)}`);
  if (art.w !== 3) throw new Error(`the railing ${name} is not three tiles wide`);
  return art;
}

function balconyCells(record: BuildingRecord, balcony: Balcony, base: number): IronCell[] {
  const { floor, col, w } = balcony;
  const depth = depthOf(balcony);
  const front = base - riseOf(record, floor) + depth;
  const x = record.x + col;
  const cells: IronCell[] = [];
  const across = (layer: IronCell["layer"], y: number, city: CityPiece) => {
    for (let i = 0; i < w; i++) {
      cells.push({ layer, x: x + i, y, piece: { city }, col: third(i, w), row: 0 });
    }
  };
  for (let y = front - depth + 1; y < front; y++) across("balcony", y, "BALCONY_DECK");
  across("balcony", front, "BALCONY_DECK_FRONT");
  across("balcony", front + 1, "BALCONY_SHADE");
  const own = balcony.railing === undefined ? undefined : railingArt(balcony.railing);
  if (own) {
    for (let row = 0; row < own.h; row++) {
      for (let i = 0; i < w; i++) {
        const y = front - own.h + 1 + row;
        const piece = { prefab: balcony.railing! };
        cells.push({ layer: "railing", x: x + i, y, piece, col: third(i, w), row });
      }
    }
    const sides = gamePieces().railings?.[balcony.railing!]?.sides;
    for (let y = front - depth; sides && y < front; y++) {
      for (const end of [0, w - 1]) {
        const piece = { prefab: sides };
        cells.push({ layer: "railing", x: x + end, y, piece, col: third(end, w), row: 0 });
      }
    }
  } else {
    for (let y = front - depth; y < front; y++) {
      const city = y === front - depth ? "BALCONY_SIDES_TOP" : "BALCONY_SIDES";
      for (const end of [0, w - 1]) {
        const piece = { city } as const;
        cells.push({ layer: "railing", x: x + end, y, piece, col: third(end, w), row: 0 });
      }
    }
    across("railing", front, "BALCONY_RAILING");
  }
  if (!balcony.posts) return cells;
  for (const at of postColumns(record, balcony)) {
    // The posts of a gallery over another stand on that one.
    const under = (record.balconies ?? [])
      .filter((one) => one.posts && one.floor < floor && at >= one.col && at < one.col + one.w)
      .sort((a, b) => b.floor - a.floor)[0];
    const foot = under ? base - riseOf(record, under.floor) + depth : base + depth;
    const side = at === col ? "LEFT" : at === col + w - 1 ? "RIGHT" : "CENTRE";
    for (let y = front + 1; y <= foot; y++) {
      const part = y === foot ? "FOOT" : y === front + 1 ? "TOP" : "MID";
      cells.push({
        layer: y === foot && !under ? "foot" : "posts",
        x: record.x + at,
        y,
        piece: { city: `GALLERY_${part}_${side}` },
        col: 0,
        row: 0,
      });
    }
  }
  return cells;
}

/** A landing at every upper floor, steps between them that turn at each, and a ladder that stops
 * short of the street, or of the roof `low` rows up that the wall stands on. */
function escapeCells(record: BuildingRecord, base: number, low = 0): IronCell[] {
  const x = record.x + record.fireEscape!.col;
  const cells: IronCell[] = [];
  const put = (layer: IronCell["layer"], y: number, city: CityPiece, only?: readonly number[]) => {
    const { w, h } = cityPiece(city);
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        if (only && !only.includes(col)) continue;
        cells.push({ layer, x: x + col, y: y + row, piece: { city }, col, row });
      }
    }
  };
  const floors = upperFloors(record);
  const lowest = Array.from({ length: floors }, (_, i) => i + 1).find(
    (floor) => riseOf(record, floor) > low,
  )!;
  // The steps down from a landing go right (A) and left (B) by turns.
  let steps: "A" | "B" = "A";
  for (let floor = floors; floor >= lowest; floor--) {
    const y = base - riseOf(record, floor) + 1;
    const came: "A" | "B" = steps === "A" ? "B" : "A";
    put("railing", y - 1, "BALCONY_SIDES_TOP", [0, 2]);
    put("railing", y, "BALCONY_RAILING");
    if (floor > lowest) {
      put("balcony", y, floor === floors ? `ESCAPE_TOP_${steps}` : `ESCAPE_BETWEEN_${steps}`);
      put("balcony", y + 1, `ESCAPE_FLIGHT_${steps}`);
      steps = came;
      continue;
    }
    put("balcony", y, floors === lowest ? "ESCAPE_ONLY" : `ESCAPE_LAST_${came}`);
    const ladder = floors > lowest && came === "B" ? FIRE_ESCAPE_WIDTH - 1 : 0;
    for (let row = y + 1; row <= base - low; row++) {
      const piece = { city: "ESCAPE_LADDER" } as const;
      cells.push({ layer: "balcony", x: x + ladder, y: row, piece, col: 0, row: 0 });
    }
  }
  return cells;
}

/** Everything of iron on a front, a group for each row it is sorted by. */
export function buildingIronwork(record: BuildingRecord): Ironwork[] {
  const base = record.y + record.depth - 1;
  const rows = new Map<number, IronCell[]>();
  const add = (row: number, cells: readonly IronCell[]) =>
    rows.set(row, [...(rows.get(row) ?? []), ...cells]);
  if (record.fireEscape) add(base + 1, escapeCells(record, base));
  for (const balcony of record.balconies ?? []) {
    add(base + depthOf(balcony), balconyCells(record, balcony, base));
  }
  return [...rows].map(([row, cells]) => ({ row, cells }));
}

/**
 * The same for flat blocks that are drawn together. Iron hangs only where all of the wall behind it
 * is seen, and `unseen` counts what is left out. A block on the roof of another has the lower roof
 * before it, so its iron goes over that, and its fire escape ends there.
 */
export function blockIronwork(blocks: readonly BuildingRecord[]): {
  ironwork: Ironwork[];
  unseen: number;
} {
  const rows = new Map<number, IronCell[]>();
  let unseen = 0;
  if (!blocks.some(({ balconies, fireEscape }) => balconies?.length || fireEscape)) {
    return { ironwork: [], unseen };
  }
  const { cells } = blockGroup(blocks);
  // A piece of a corner lies over the wall behind it, so the last one is what is seen.
  const seen = new Map(cells.map((cell) => [`${cell.x},${cell.y}`, cell]));
  const front = Math.max(...blocks.map(({ y, depth }) => y + depth - 1));
  /** Whether people walk on the roof right before this tile of a front, and so before its iron. */
  const isWalked = (x: number, y: number, height: number) =>
    blocks.some(
      (one) => one.terrace && blockWallRows(one) === height && covers(one, x, y),
    );
  blocks.forEach((block, of) => {
    const base = block.y + block.depth - 1;
    /** Whether these rows of its wall are seen, counted up from the ground. */
    const isSeen = (col: number, w: number, from: number, to: number) =>
      Array.from({ length: w * (to - from + 1) }, (_, i) => {
        const cell = seen.get(`${block.x + col + (i % w)},${base - from - Math.floor(i / w)}`);
        return cell?.of === of && cell.kind === "wall" && cell.bent === undefined && !cell.gone;
      }).every(Boolean);
    /** The lowest row that is seen all along these columns. */
    const lowOf = (col: number, w: number) => {
      let low = blockStoreys(block).at(-1)!;
      while (low > 0 && isSeen(col, w, low - 1, low - 1)) low--;
      return low;
    };
    const add = (col: number, depth: number, low: number, iron: readonly IronCell[]) => {
      const isOver = low > 0 && !isWalked(block.x + col, base + 1, low);
      const row = (isOver ? front : base) + depth;
      rows.set(row, [...(rows.get(row) ?? []), ...iron]);
    };
    if (block.fireEscape) {
      const { col } = block.fireEscape;
      const top = blockStoreys(block).at(-1)!;
      const low = lowOf(col, FIRE_ESCAPE_WIDTH);
      if (low < top && isSeen(col, FIRE_ESCAPE_WIDTH, low, top + 1)) {
        add(col, 1, low, escapeCells(block, base, low));
      } else unseen++;
    }
    for (const balcony of block.balconies ?? []) {
      const { col, w, posts } = balcony;
      const rise = riseOf(block, balcony.floor);
      const low = posts ? 0 : lowOf(col, w);
      if (low < rise && isSeen(col, w, posts ? 0 : rise - 1, rise + 1)) {
        add(col, depthOf(balcony), low, balconyCells(block, balcony, base));
      } else unseen++;
    }
  });
  return { ironwork: [...rows].map(([row, iron]) => ({ row, cells: iron })), unseen };
}
