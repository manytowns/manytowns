/**
 * Timber building tables: log, board and sheet-metal walls under a gable that
 * faces the viewer, or a long hall with its slope facing the viewer. This is
 * the camp-cabin grammar for a camp of cabins, beside the brick town grammar in
 * building-bands.ts.
 *
 * Every ref is a raw [col, row] on the owning pack's sheet, as in
 * building-bands.ts. The pictures these tables reproduce were assembled from
 * the same tiles and approved before the code was written.
 */
import type { PNG } from "pngjs";
import type { BandRef } from "./building-bands.ts";

/** Wall art: one 3-row block with end columns and a repeating middle. */
export interface TimberWallFamily {
  id: string;
  name: string;
  pack: string;
  left: number;
  mids: readonly number[];
  right: number;
  /** Sheet row of the block's top row; +1 is the body, +2 the ground row. */
  topRow: number;
}

/** Siding block on the LPC Revised buildings sheet: 5 columns by 3 rows. */
const boards = (id: string, name: string, col: number, row: number): TimberWallFamily => {
  const left = 39 + 5 * col;
  return {
    id,
    name,
    pack: "lpcr-buildings",
    left,
    mids: [left + 1, left + 2, left + 3],
    right: left + 4,
    topRow: 3 * row,
  };
};

export const TIMBER_WALL_FAMILIES: readonly TimberWallFamily[] = [
  { id: "log", name: "Round Log", pack: "lpct-walls", left: 52, mids: [53], right: 54, topRow: 74 },
  {
    id: "sheet-metal",
    name: "Rusted Sheet Metal",
    pack: "lpct-walls",
    left: 36,
    mids: [37, 38],
    right: 38,
    topRow: 77,
  },
  boards("boards-brown", "Brown Boards", 2, 0),
  boards("boards-dark", "Dark Boards", 3, 2),
  boards("boards-grey", "Weathered Grey Boards", 0, 2),
  boards("boards-blue", "Faded Blue Boards", 1, 6),
  boards("boards-green", "Faded Green Boards", 0, 5),
  boards("boards-rust", "Rust Red Boards", 3, 6),
];

/** Roof material: a column offset between the four sibling gable blocks. */
export interface TimberRoofFamily {
  id: string;
  name: string;
  colOffset: number;
}
export const TIMBER_ROOF_FAMILIES: readonly TimberRoofFamily[] = [
  { id: "plank-brown", name: "Brown Plank", colOffset: 0 },
  { id: "metal-pale", name: "Pale Sheet Metal", colOffset: 8 },
  { id: "tile-rust", name: "Rust Tile", colOffset: 16 },
  { id: "tile-moss", name: "Moss Tile", colOffset: 24 },
];

export const TIMBER_ROOF_PACK = "lpct-roofs";

export interface TimberRecipe {
  id: string;
  name: string;
  minWidth: number;
  wallRows: number;
  /** Slope of a gable: one tile up per tile across, or one per two. */
  pitch?: "steep" | "low";
  /** Extra rows of roof between the slope line and the gable wall. */
  roofDepth: number;
  /** Rows of plank slope on a hall (no gable). */
  hallRows?: number;
  chimney: boolean;
  /** Rows of plank deck south of the wall, under the front of the roof. */
  deckRows?: number;
}

export const TIMBER_RECIPES = {
  "steep-gable": {
    id: "steep-gable",
    name: "Steep Front Gable",
    minWidth: 4,
    wallRows: 2,
    pitch: "steep",
    roofDepth: 1,
    chimney: true,
  },
  "low-gable": {
    id: "low-gable",
    name: "Low Front Gable",
    minWidth: 4,
    wallRows: 2,
    pitch: "low",
    roofDepth: 1,
    chimney: false,
  },
  "steep-porch": {
    id: "steep-porch",
    name: "Steep Front Gable With a Porch",
    minWidth: 6,
    wallRows: 2,
    pitch: "steep",
    roofDepth: 1,
    chimney: true,
    deckRows: 2,
  },
  "low-porch": {
    id: "low-porch",
    name: "Low Front Gable With a Porch",
    minWidth: 6,
    wallRows: 2,
    pitch: "low",
    roofDepth: 1,
    chimney: false,
    deckRows: 2,
  },
  /** No walls under the gable: a roof on posts over a deck. */
  pavilion: {
    id: "pavilion",
    name: "Open Pavilion",
    minWidth: 6,
    wallRows: 0,
    pitch: "low",
    roofDepth: 1,
    chimney: false,
    deckRows: 3,
  },
  "long-hall": {
    id: "long-hall",
    name: "Long Hall",
    minWidth: 8,
    wallRows: 3,
    roofDepth: 0,
    hallRows: 5,
    chimney: true,
  },
  "hall-and-wing": {
    id: "hall-and-wing",
    name: "Long Hall With a Gabled Wing",
    minWidth: 16,
    wallRows: 3,
    pitch: "low",
    roofDepth: 2,
    hallRows: 5,
    chimney: true,
  },
  /** The hall's own door opens onto a deck in the corner the wing makes; the
   * deck comes as far forward as the wing (TIMBER_WING_STEP). */
  "hall-and-wing-porch": {
    id: "hall-and-wing-porch",
    name: "Long Hall With a Gabled Wing and a Porch",
    minWidth: 16,
    wallRows: 3,
    pitch: "low",
    roofDepth: 2,
    hallRows: 5,
    chimney: true,
    deckRows: 2,
  },
} as const satisfies Record<string, TimberRecipe>;

export function timberRecipe(id: string | undefined): TimberRecipe | undefined {
  return Object.values(TIMBER_RECIPES).find((r) => r.id === id);
}

/** How far a hall's wing stands out to the south of the hall. */
export const TIMBER_WING_STEP = 2;

/**
 * Where a one-tile door goes when it hangs in the middle of an even front: over
 * the two middle columns, starting at this one. Undefined for any other column,
 * where the door stays on its own tile.
 */
export function timberDoorMiddle(width: number, col: number): number | undefined {
  const middle = width / 2 - 1;
  return width % 2 === 0 && (col === middle || col === middle + 1) ? middle : undefined;
}

/** The wing of a hall: an even width, about half the hall, one tile in from its east end. */
export function timberWing(width: number): { col: number; width: number } {
  const wing = 2 * Math.floor(width / 4);
  return { col: width - 1 - wing, width: wing };
}

export type TimberPart = "wall" | "roof" | "roof-detail";
/** One tile of a building, relative to the NW corner of its art. */
export interface TimberCell {
  part: TimberPart;
  x: number;
  y: number;
  pack: string;
  ref: BandRef;
}
export interface TimberArt {
  width: number;
  rows: number;
  wallRows: number;
  cells: TimberCell[];
}

const wallCell = (
  family: TimberWallFamily,
  width: number,
  x: number,
  y: number,
  row: 0 | 1 | 2,
): TimberCell => ({
  part: "wall",
  x,
  y,
  pack: family.pack,
  ref: [
    x === 0
      ? family.left
      : x === width - 1
        ? family.right
        : family.mids[(x - 1) % family.mids.length]!,
    family.topRow + row,
  ],
});

/** A gable that faces the viewer. Widths are even, so the peak falls between two tiles. */
export function timberGable(args: {
  width: number;
  wallRows: number;
  pitch: "steep" | "low";
  roofDepth: number;
  wall: TimberWallFamily;
  roof: TimberRoofFamily;
}): TimberArt {
  const { width, wallRows, pitch, roofDepth, wall, roof } = args;
  if (width < 4 || width % 2 !== 0) {
    throw new Error(`timberGable: width must be even and at least 4 (got ${width})`);
  }
  const half = width / 2;
  const slopeTop = (d: number) => (pitch === "low" ? Math.floor(d / 2) : d);
  const rows = slopeTop(half - 1) + 3 + roofDepth + wallRows;
  const eave = rows - wallRows;
  const cells: TimberCell[] = [];
  for (let x = 0; x < width; x++) {
    const left = x < half;
    const d = left ? half - 1 - x : x - half; // tiles out from the peak
    const top = slopeTop(d);
    // The gable wall, from behind the lower edge of the roof down to the eave.
    for (let y = top + 2 + roofDepth; y < eave; y++) {
      cells.push({
        part: "wall",
        x,
        y,
        pack: wall.pack,
        ref: [wall.mids[(x - 1 + wall.mids.length) % wall.mids.length]!, wall.topRow + 1],
      });
    }
    let col: number;
    let row: number;
    if (pitch === "low") {
      // The fourth tile of the slope draws the roof's outer edge, so further in
      // the second one takes its place.
      const step = d < 2 ? d : d % 2 === 0 ? 2 : d === half - 1 ? 3 : 1;
      col = left ? 31 - step : 32 + step;
      row = 53 + Math.floor(step / 2);
    } else {
      const step = Math.min(d, 1);
      col = left ? 31 - step : 32 + step;
      row = 49 + step;
    }
    col += roof.colOffset;
    const slope = (y: number, r: number) =>
      cells.push({ part: "roof", x, y, pack: TIMBER_ROOF_PACK, ref: [col, r] });
    slope(top, row);
    for (let q = 1; q < 2 + roofDepth; q++) slope(top + q, row + 1);
    slope(top + 2 + roofDepth, row + 2);
  }
  for (let k = 0; k < wallRows; k++) {
    for (let x = 0; x < width; x++) {
      cells.push(wallCell(wall, width, x, eave + k, k === wallRows - 1 ? 2 : 1));
    }
  }
  return { width, rows, wallRows, cells };
}

/** The plank deck on the LPC Revised terrain sheet: west, middle, east. */
const DECK = { pack: "lpcr-terrain", cols: [44, 45, 46], row: 9, frontRow: 10 } as const;
/** The two-beam rail on the medieval fence sheet, its posts mid-tile. */
const RAIL = { pack: "lpct-fence-med", west: 0, mid: 1, east: 2, row: 0 } as const;

export type DeckCell = Omit<TimberCell, "part">;
export interface TimberDeck {
  /** Plank floor, relative to the deck's NW corner. */
  floor: DeckCell[];
  /** Rail along the front, open in the middle. */
  rail: DeckCell[];
  /** Columns that carry a post from the eave to the front of the deck. */
  posts: number[];
}

/**
 * The deck under a porch or pavilion roof. A porch has a corner post at each
 * end and a rail on both sides of its doorway; a pavilion is open all round,
 * with a post about every four tiles.
 */
export function timberDeck(
  width: number,
  deckRows: number,
  /** Columns the rail leaves open; omit for a pavilion. */
  opening?: { col: number; w: number },
): TimberDeck {
  const floor: DeckCell[] = [];
  for (let y = 0; y < deckRows; y++) {
    for (let x = 0; x < width; x++) {
      const col = DECK.cols[x === 0 ? 0 : x === width - 1 ? 2 : 1];
      const row = y === deckRows - 1 ? DECK.frontRow : DECK.row;
      floor.push({ x, y, pack: DECK.pack, ref: [col, row] });
    }
  }
  if (!opening) {
    // An odd number of bays keeps the way in clear under the peak.
    const bays = 2 * Math.max(0, Math.round((width - 5) / 8)) + 1;
    const step = (width - 1) / bays;
    const west = Array.from({ length: (bays + 1) / 2 }, (_, i) => Math.floor(i * step));
    const posts = [...west, ...west.map((col) => width - 1 - col).reverse()];
    return { floor, rail: [], posts };
  }
  const rail: DeckCell[] = [];
  const run = (from: number, to: number) => {
    // A rail tile joins its neighbours, so one tile alone would dangle.
    if (to - from < 1) return;
    for (let x = from; x <= to; x++) {
      const col = x === from ? RAIL.west : x === to ? RAIL.east : RAIL.mid;
      rail.push({ x, y: deckRows - 1, pack: RAIL.pack, ref: [col, RAIL.row] });
    }
  };
  run(0, opening.col - 1);
  run(opening.col + opening.w, width - 1);
  return { floor, rail, posts: [0, width - 1] };
}

/** A long building seen from its eave side: a plank slope over a plain wall. */
export function timberHall(args: {
  width: number;
  wallRows: number;
  hallRows: number;
  wall: TimberWallFamily;
  roof: TimberRoofFamily;
}): TimberArt {
  const { width, wallRows, hallRows, wall, roof } = args;
  const cells: TimberCell[] = [];
  const o = roof.colOffset;
  const end = (x: number) => (x === 0 ? 0 : x === width - 1 ? 2 : 1);
  for (let y = 0; y < hallRows; y++) {
    for (let x = 0; x < width; x++) {
      const col = 31 + o + (x === 0 ? 0 : x === width - 1 ? 2 : 1);
      cells.push({ part: "roof", x, y, pack: TIMBER_ROOF_PACK, ref: [col, y === 0 ? 57 : 58] });
    }
  }
  for (let k = 0; k < wallRows; k++) {
    for (let x = 0; x < width; x++) {
      cells.push(wallCell(wall, width, x, hallRows + k, k === wallRows - 1 ? 2 : 1));
    }
  }
  // The eave board straddles the foot of the roof and the top of the wall.
  for (let x = 0; x < width; x++) {
    const eave = (y: number, row: number) =>
      cells.push({
        part: "roof-detail",
        x,
        y,
        pack: TIMBER_ROOF_PACK,
        ref: [28 + o + end(x), row],
      });
    eave(hallRows - 1, 57);
    eave(hallRows, 58);
  }
  return { width, rows: hallRows + wallRows, wallRows, cells };
}

/**
 * Window columns on a timber front: every second column in from both ends, in
 * mirrored pairs. A pair goes when either window would overlap the door, so
 * a front stays even.
 */
export function timberWindowColumns(
  width: number,
  windowWidth: number,
  door?: { col: number; w: number },
): number[] {
  const cols: number[] = [];
  const clear = (c: number) => !door || c + windowWidth <= door.col || c >= door.col + door.w;
  for (let c = 1; c + windowWidth < width / 2; c += windowWidth + 1) {
    const pair = [c, width - windowWidth - c];
    if (pair.every(clear)) cols.push(...pair);
  }
  return cols.sort((a, b) => a - b);
}

/**
 * The steep gable tiles were drawn to join a roof behind them, so the art
 * carries a stub of that roof above the slope. On a free-standing gable the
 * stub shows as a dark flap; cut it at the slope line. No wangset names these
 * tiles and nothing else in the build uses them.
 */
export function trimSteepGableTops(png: PNG): void {
  const T = 32;
  for (const { colOffset } of TIMBER_ROOF_FAMILIES) {
    for (const step of [0, 1]) {
      for (const side of ["left", "right"] as const) {
        const col = (side === "left" ? 31 - step : 32 + step) + colOffset;
        const row = 49 + step;
        for (let x = 0; x < T; x++) {
          const cut = side === "left" ? T - 2 - x : x - 1;
          for (let y = 0; y < cut; y++) {
            png.data[((row * T + y) * png.width + col * T + x) * 4 + 3] = 0;
          }
        }
      }
    }
  }
}

/** The shared palette pass turns the log walls purple-brown; these are the
 * sheet's own colours for the same ramp steps, as [after the pass, own]. */
const LOG_RAMP: readonly (readonly [string, readonly [number, number, number]])[] = [
  ["7,7,7", [26, 17, 17]],
  ["26,21,22", [43, 28, 29]],
  ["52,31,35", [91, 48, 38]],
  ["71,41,41", [98, 53, 28]],
  ["76,57,52", [102, 80, 48]],
  ["96,57,47", [143, 80, 48]],
  ["125,72,56", [157, 102, 57]],
  ["148,100,77", [184, 135, 81]],
  ["165,153,74", [217, 183, 92]],
  ["180,174,118", [222, 211, 135]],
];

/** Give the round-log wall block its warm wood colours back. */
export function warmLogWalls(png: PNG): void {
  const T = 32;
  const log = TIMBER_WALL_FAMILIES.find((f) => f.id === "log")!;
  const ramp = new Map(LOG_RAMP);
  for (let y = log.topRow * T; y < (log.topRow + 3) * T; y++) {
    for (let x = log.left * T; x < (log.right + 1) * T; x++) {
      const o = (y * png.width + x) * 4;
      const own = ramp.get(`${png.data[o]},${png.data[o + 1]},${png.data[o + 2]}`);
      if (own && png.data[o + 3]) png.data.set(own, o);
    }
  }
}
