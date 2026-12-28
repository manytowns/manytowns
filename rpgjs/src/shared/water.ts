/**
 * Water that moves on the ground.
 *
 * The artists drew shores and water several times, a little further each time, in blocks beside each
 * other on the one sheet. Our maps lay down the first drawing. Going through the others here moves
 * the water of every map, also of those that were built before.
 */

/** The sheet with the water on it, by its name in our maps (packages/wa-maps/packs/lpc-revised.ts). */
const SHEET = "lpcr-terrain";
const COLUMNS = 64;
/** The artists' own times didn't come with their pictures, so this is ours: slow, as a pond is. */
export const WATER_MS = 600;

/** A block of tiles, and from there to its other drawings in the order they are shown. */
type Block = readonly [
  column: number,
  row: number,
  width: number,
  height: number,
  others: readonly (readonly [columns: number, rows: number])[],
];
const BESIDE_3 = [[3, 0]] as const;
const BESIDE_2 = [[2, 0]] as const;
/** The sea comes up a beach over a middle drawing, and goes back over it. */
const TIDE = [
  [10, 0],
  [5, 0],
  [10, 0],
] as const;
/** The same beach once more, further to the right on the sheet, one under the other. */
const TIDE_DOWN = [
  [0, 6],
  [0, 3],
  [0, 6],
] as const;
const BLOCKS: readonly Block[] = [
  // Ponds and islands with grass or sand round them.
  [0, 17, 3, 3, BESIDE_3],
  [6, 17, 3, 3, BESIDE_3],
  [0, 20, 2, 2, BESIDE_2],
  [4, 20, 2, 2, BESIDE_2],
  [0, 22, 3, 3, BESIDE_3],
  [6, 22, 3, 3, BESIDE_3],
  [0, 25, 2, 2, BESIDE_2],
  [4, 25, 2, 2, BESIDE_2],
  // Banks, and open water.
  [8, 20, 2, 2, BESIDE_2],
  [8, 25, 2, 2, BESIDE_2],
  [12, 18, 2, 5, BESIDE_2],
  [12, 23, 2, 2, [[0, 2]]],
  [12, 33, 2, 3, BESIDE_2],
  [16, 33, 2, 2, [[0, 2]]],
  // Beaches, and where it gets deep.
  [0, 27, 3, 3, TIDE],
  [3, 27, 2, 2, TIDE],
  [0, 30, 3, 3, TIDE],
  [3, 30, 2, 2, TIDE],
  [0, 38, 3, 3, TIDE],
  [3, 38, 2, 2, TIDE],
  [15, 24, 3, 3, TIDE_DOWN],
  // The first of these again, for other neighbors.
  [0, 33, 12, 3, [[0, 8]]],
  [0, 36, 8, 2, [[8, 0]]],
];

/** The middles of these blocks were drawn once: open water, which stays still. */
const STILL = [
  [1, 18],
  [7, 18],
  [1, 28],
  [1, 31],
  [1, 39],
  [16, 25],
  [1, 34],
  [4, 34],
] as const;

/** The inner corners of a beach, each on its own: the first drawing, the sea up, and between. */
const CORNERS = [
  [24, 26, 28],
  [25, 27, 29],
  [30, 32, 34],
  [31, 33, 35],
] as const;

const cycles = new Map<number, readonly number[]>();
for (const [column, row, width, height, others] of BLOCKS)
  for (let down = 0; down < height; down++)
    for (let right = 0; right < width; right++) {
      const at = (columns: number, rows: number) =>
        (row + down + rows) * COLUMNS + column + right + columns;
      cycles.set(at(0, 0), [at(0, 0), ...others.map(([columns, rows]) => at(columns, rows))]);
    }
for (const [column, row] of STILL) cycles.delete(row * COLUMNS + column);
for (const [first, up, between] of CORNERS) {
  const at = (row: number) => row * COLUMNS + 18;
  cycles.set(at(first), [at(first), at(between), at(up), at(between)]);
}

/** Every drawing of a tile of water in turn, itself first. Undefined for what stays still. */
export const waterFrames = (
  sheet: string | undefined,
  tile: number,
): readonly number[] | undefined => (sheet === SHEET ? cycles.get(tile) : undefined);
/** All of them, for the test that looks at the picture. */
export const allWater: ReadonlyMap<number, readonly number[]> = cycles;
