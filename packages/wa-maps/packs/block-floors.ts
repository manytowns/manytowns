/**
 * A flat block whose walls change on the way up: stone below and brick above, with a ledge between
 * them. Each floor but the topmost says how many rows high it is; the last has what is left.
 */
import type { BuildingRecord } from "./building-bands.ts";

/** How many kinds of wall one block can have, one over the other. */
export const MOST_BLOCK_FLOORS = 3;
/** The least each takes, so that no tile of a slanted wall has more than two of them. */
export const LEAST_FLOOR_ROWS = 2;

export interface BlockFloor {
  family: string;
  /** Rows over the ground: its first, and the first that isn't its own any more. */
  from: number;
  to: number;
}

type Floors = Pick<BuildingRecord, "floors">;

/** The walls of a block that is so many rows high, from the ground up. */
export function blockFloors({ floors }: Floors, wallRows: number): BlockFloor[] {
  let from = 0;
  return floors.map(({ family, rows }, i) => {
    const to = i === floors.length - 1 ? wallRows : from + (rows ?? 0);
    const floor = { family, from, to };
    from = to;
    return floor;
  });
}

/** Why the walls of a block can't be like that, or null. */
export function floorsFault({ floors }: Floors, wallRows: number): string | null {
  if (floors.length > MOST_BLOCK_FLOORS) {
    return `a block has at most ${MOST_BLOCK_FLOORS} kinds of wall`;
  }
  if (floors.at(-1)?.rows !== undefined) return "the topmost wall has the rows that are left";
  const areWhole = floors.slice(0, -1).every(({ rows }) => Number.isInteger(rows));
  const isHigh = blockFloors({ floors }, wallRows).every(
    ({ from, to }) => to - from >= LEAST_FLOOR_ROWS,
  );
  return floors.length === 1 || (areWhole && isHigh)
    ? null
    : `each kind of wall is at least ${LEAST_FLOOR_ROWS} rows high`;
}

/** Walls that fit a block of another height: the lower ones give way, the highest of them first. */
export function fittedFloors({ floors }: Floors, wallRows: number): BuildingRecord["floors"] {
  let left = wallRows - LEAST_FLOOR_ROWS * floors.length;
  return floors.map(({ family, rows = LEAST_FLOOR_ROWS }, i) => {
    if (i === floors.length - 1) return { family };
    const more = Math.max(0, Math.min(left, rows - LEAST_FLOOR_ROWS));
    left -= more;
    return { family, rows: LEAST_FLOOR_ROWS + more };
  });
}

/** One more kind of wall above the others, as high as half of the topmost was. A block that is too
 * low for it gets higher. Null if it can't: `most` is how high a block can be. */
export function withWallAbove(
  record: BuildingRecord,
  { wallRows, most, family }: { wallRows: number; most: number; family: string },
): BuildingRecord | null {
  const last = blockFloors(record, wallRows).at(-1)!;
  const rows = Math.max(2 * LEAST_FLOOR_ROWS, last.to - last.from);
  if (record.floors.length >= MOST_BLOCK_FLOORS || last.from + rows > most) return null;
  const lower = [
    ...record.floors.slice(0, -1),
    { family: last.family, rows: Math.floor(rows / 2) },
  ];
  return { ...record, wallRows: last.from + rows, floors: [...lower, { family }], ledges: true };
}

/** The block without its topmost kind of wall: the one below goes on up. */
export function withoutWallAbove(record: BuildingRecord): BuildingRecord {
  const floors = record.floors.slice(0, -1);
  const { ledges, ...rest } = record;
  return {
    ...rest,
    floors: [...floors.slice(0, -1), { family: floors.at(-1)!.family }],
    ...(ledges && floors.length > 1 ? { ledges } : {}),
  };
}

/** The walls of a block that is lifted by so many rows, with what it stands on. */
export function raisedFloors(
  { floors }: Floors,
  rise: number,
  wallRows: number,
): BuildingRecord["floors"] {
  if (floors.length === 1) return floors;
  const [first, ...others] = floors;
  const rows = Math.max(LEAST_FLOOR_ROWS, first!.rows! + rise);
  return fittedFloors({ floors: [{ ...first!, rows }, ...others] }, wallRows);
}
